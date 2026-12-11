import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import { useApp, useDocumentTheme, useHostStyles } from '@modelcontextprotocol/ext-apps/react';
import type {
  AppClearAuditLogResult,
  AppDeleteServerResult,
  AppGetAuditLogResult,
  AppSaveServerResult,
  AppStatePayload,
  AuditEntry,
  AuditSource,
  OpenPanelPayload,
  OpenPanelPrefill,
  OpenPanelToolResult,
  PanelTab,
  PtyCloseResult,
  PtyOpenInput,
  PtyOpenResult,
  PtyReadInput,
  PtyReadResult,
  PtyResizeInput,
  PtyResizeResult,
  PtyWriteInput,
  PtyWriteResult,
  ServerConfig,
  ServerSaveInput,
  ServerTestInput,
  ServerTestResult,
} from '../shared/types';
import { AuditLogView } from './components/AuditLogView';
import { CommandConsole, type TerminalExtractPayload } from './components/CommandConsole';
import { ServerFormModal } from './components/ServerFormModal';
import { ServerList, type ServerTestUiState } from './components/ServerList';
import { detectLocale, t, type UiLocale } from './i18n';

interface BannerMessage {
  kind: 'info' | 'success' | 'error' | 'warning';
  text: string;
}

interface CallToolResultLike {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

function extractToolError(result: CallToolResultLike, fallback: string): string {
  const texts = (result.content || [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text!.trim())
    .filter(Boolean);
  return texts.join('\n') || fallback;
}

function extractStructuredPayload<T>(result: CallToolResultLike): T | null {
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent as unknown as T;
  }
  const textBlock = (result.content || []).find(
    (block) => block.type === 'text' && typeof block.text === 'string',
  );
  if (textBlock?.text) {
    try {
      const parsed = JSON.parse(textBlock.text);
      if (parsed && typeof parsed === 'object') {
        return parsed as T;
      }
    } catch {
      // Non-JSON text content; ignore fallback parse error.
    }
  }
  return null;
}

function hasPrefillContent(prefill?: OpenPanelPrefill): prefill is OpenPanelPrefill {
  if (!prefill) return false;
  return Boolean(
    prefill.alias ||
      prefill.host ||
      prefill.port ||
      prefill.username ||
      prefill.description ||
      (prefill.tags && prefill.tags.length > 0),
  );
}

function formatTerminalPayloadForModel(
  payload: TerminalExtractPayload,
  locale: UiLocale,
): string {
  const header = payload.isSelection
    ? t(locale, 'console.contextHeaderSelection', { alias: payload.serverAlias })
    : t(locale, 'console.contextHeaderRecent', { alias: payload.serverAlias });
  return `${header}\n\n${payload.text}`;
}

function applyContextStyling(ctx?: McpUiHostContext | null): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles?.css?.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
}

export const App: React.FC = () => {
  const [locale, setLocale] = useState<UiLocale>(() => detectLocale());
  const manualLocaleRef = useRef(false);
  const localeRef = useRef<UiLocale>(locale);
  localeRef.current = locale;

  const [activeTab, setActiveTab] = useState<PanelTab>('servers');
  const [servers, setServers] = useState<ServerConfig[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [themeRevision, setThemeRevision] = useState(0);

  const [testStates, setTestStates] = useState<Record<string, ServerTestUiState>>({});
  const [togglingAiId, setTogglingAiId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [loadingState, setLoadingState] = useState(false);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditSourceFilter, setAuditSourceFilter] = useState<'all' | AuditSource>('all');
  const [auditServerFilter, setAuditServerFilter] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'add' | 'edit'>('add');
  const [editingServer, setEditingServer] = useState<ServerConfig | null>(null);
  const [prefillData, setPrefillData] = useState<OpenPanelPrefill | null>(null);

  const [banner, setBanner] = useState<BannerMessage | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const receivedToolResultRef = useRef(false);

  const documentTheme = useDocumentTheme();

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    }
  }, [locale]);

  const syncHostLocale = useCallback((hostLocale?: string | null) => {
    if (manualLocaleRef.current) return;
    if (hostLocale && hostLocale.trim()) {
      setLocale(detectLocale(hostLocale));
    }
  }, []);

  const handleToggleLocale = useCallback(() => {
    manualLocaleRef.current = true;
    setLocale((prev) => (prev === 'zh' ? 'en' : 'zh'));
  }, []);

  const showBanner = useCallback((kind: BannerMessage['kind'], text: string, durationMs = 4000) => {
    setBanner({ kind, text });
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = null;
    }
    if (durationMs > 0) {
      bannerTimerRef.current = window.setTimeout(() => {
        setBanner(null);
        bannerTimerRef.current = null;
      }, durationMs);
    }
  }, []);

  const applyAppState = useCallback((state: Partial<AppStatePayload>) => {
    if (Array.isArray(state.servers)) {
      setServers(state.servers);
      setSelectedServerId((prev) => {
        if (prev && state.servers!.some((s) => s.id === prev)) {
          return prev;
        }
        return state.servers![0]?.id ?? null;
      });
    }
    if (Array.isArray(state.audit)) {
      setAudit(state.audit);
    }
  }, []);

  const applyPanelDirective = useCallback(
    (payload: Partial<OpenPanelPayload>, currentServers: ServerConfig[]) => {
      if (payload.serverAlias) {
        const target = currentServers.find(
          (s) => s.alias.toLowerCase() === payload.serverAlias!.toLowerCase(),
        );
        if (target) {
          setSelectedServerId(target.id);
        }
      }

      if (hasPrefillContent(payload.prefill)) {
        setModalMode('add');
        setEditingServer(null);
        setPrefillData(payload.prefill);
        setModalOpen(true);
        setActiveTab(payload.tab ?? 'servers');
        return;
      }

      if (payload.tab === 'servers' || payload.tab === 'console' || payload.tab === 'activity') {
        setActiveTab(payload.tab);
      }
    },
    [],
  );

  const handleToolResultRef = useRef<(params: CallToolResultLike) => void>(() => {});
  const handleToolInputRef = useRef<(args?: Record<string, unknown>) => void>(() => {});
  const syncHostLocaleRef = useRef<(hostLocale?: string | null) => void>(syncHostLocale);
  syncHostLocaleRef.current = syncHostLocale;

  handleToolResultRef.current = (params: CallToolResultLike) => {
    if (params.isError) {
      showBanner('error', extractToolError(params, t(localeRef.current, 'err.toolFailed')));
      return;
    }
    const payload = extractStructuredPayload<Partial<OpenPanelToolResult>>(params);
    if (!payload) return;

    receivedToolResultRef.current = true;
    applyAppState(payload);
    const nextServers = Array.isArray(payload.servers) ? payload.servers : servers;
    applyPanelDirective(payload, nextServers);
  };

  handleToolInputRef.current = (args?: Record<string, unknown>) => {
    if (!args || typeof args !== 'object') return;
    const partial = args as Partial<OpenPanelPayload>;
    if (partial.tab === 'servers' || partial.tab === 'console' || partial.tab === 'activity') {
      setActiveTab(partial.tab);
    }
  };

  const { app, isConnected, error: connectError } = useApp({
    appInfo: { name: 'agy-ssh', version: '0.1.1' },
    capabilities: {},
    autoResize: true,
    onAppCreated: (appInstance) => {
      // Register all listeners BEFORE connect() completes so no initial notifications are missed.
      appInstance.addEventListener('hostcontextchanged', (ctx) => {
        applyContextStyling(ctx);
        if (ctx.locale) {
          syncHostLocaleRef.current(ctx.locale);
        }
        setThemeRevision((r) => r + 1);
      });
      appInstance.addEventListener('toolinput', (params) => {
        handleToolInputRef.current(params.arguments);
      });
      appInstance.addEventListener('toolresult', (params) => {
        handleToolResultRef.current(params as unknown as CallToolResultLike);
      });
    },
  });

  // Apply host theme & CSS variables immediately on connect and on subsequent updates.
  useHostStyles(app, isConnected ? app?.getHostContext() : null);

  useEffect(() => {
    if (isConnected && app) {
      const ctx = app.getHostContext();
      applyContextStyling(ctx);
      if (ctx?.locale) {
        syncHostLocale(ctx.locale);
      }
      setThemeRevision((r) => r + 1);
    }
  }, [isConnected, app, syncHostLocale]);

  const hostCapabilities = useMemo(
    () => (isConnected && app ? app.getHostCapabilities() : undefined),
    [isConnected, app],
  );

  const canUpdateContext = Boolean(hostCapabilities?.updateModelContext);
  const canSendMessage = Boolean(hostCapabilities?.message);

  const callAppTool = useCallback(
    async <T,>(name: string, args: Record<string, unknown> = {}): Promise<T> => {
      if (!app || !isConnected) {
        throw new Error(t(localeRef.current, 'err.notConnected'));
      }
      const result = (await app.callServerTool({
        name,
        arguments: args,
      })) as CallToolResultLike;

      if (result.isError) {
        throw new Error(extractToolError(result, t(localeRef.current, 'err.toolFailed')));
      }
      const payload = extractStructuredPayload<T>(result);
      if (payload === null) {
        throw new Error(t(localeRef.current, 'err.emptyResponse', { name }));
      }
      return payload;
    },
    [app, isConnected],
  );

  const fetchFullState = useCallback(async () => {
    setLoadingState(true);
    try {
      const state = await callAppTool<AppStatePayload>('app_get_state', {});
      applyAppState(state);
    } catch (err) {
      showBanner(
        'error',
        t(localeRef.current, 'notice.loadStateFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setLoadingState(false);
    }
  }, [callAppTool, applyAppState, showBanner]);

  // Fallback initial fetch if open_ssh_panel toolresult wasn't delivered right after connect.
  useEffect(() => {
    if (!isConnected || !app) return;
    const timer = window.setTimeout(() => {
      if (!receivedToolResultRef.current) {
        void fetchFullState();
      }
    }, 120);
    return () => window.clearTimeout(timer);
  }, [isConnected, app, fetchFullState]);

  const fetchAuditLog = useCallback(
    async (opts?: { serverId?: string; source?: 'all' | AuditSource }) => {
      setLoadingAudit(true);
      try {
        const src = opts?.source ?? auditSourceFilter;
        const srv = opts?.serverId ?? auditServerFilter;
        const res = await callAppTool<AppGetAuditLogResult>('app_get_audit_log', {
          serverId: srv || undefined,
          source: src === 'all' ? undefined : src,
          limit: 200,
        });
        setAudit(res.audit);
      } catch (err) {
        showBanner(
          'error',
          t(localeRef.current, 'notice.loadAuditFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      } finally {
        setLoadingAudit(false);
      }
    },
    [callAppTool, auditSourceFilter, auditServerFilter, showBanner],
  );

  // Refresh audit log when entering Activity tab.
  useEffect(() => {
    if (isConnected && activeTab === 'activity') {
      void fetchAuditLog();
    }
  }, [isConnected, activeTab, fetchAuditLog]);

  const handleOpenAddModal = useCallback(() => {
    setModalMode('add');
    setEditingServer(null);
    setPrefillData(null);
    setModalOpen(true);
  }, []);

  const handleOpenEditModal = useCallback((server: ServerConfig) => {
    setModalMode('edit');
    setEditingServer(server);
    setPrefillData(null);
    setModalOpen(true);
  }, []);

  const handleSaveServer = useCallback(
    async (input: ServerSaveInput) => {
      const res = await callAppTool<AppSaveServerResult>(
        'app_save_server',
        input as unknown as Record<string, unknown>,
      );
      applyAppState(res.state);
      setSelectedServerId(res.server.id);
      showBanner(
        'success',
        input.id
          ? t(localeRef.current, 'notice.serverUpdated', { alias: res.server.alias })
          : t(localeRef.current, 'notice.serverAdded', { alias: res.server.alias }),
      );
    },
    [callAppTool, applyAppState, showBanner],
  );

  const handleDeleteServer = useCallback(
    async (serverId: string) => {
      setDeletingId(serverId);
      try {
        const res = await callAppTool<AppDeleteServerResult>('app_delete_server', { serverId });
        applyAppState(res.state);
        setTestStates((prev) => {
          const next = { ...prev };
          delete next[serverId];
          return next;
        });
        showBanner('info', t(localeRef.current, 'notice.serverDeleted'));
      } catch (err) {
        showBanner(
          'error',
          t(localeRef.current, 'notice.deleteFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      } finally {
        setDeletingId(null);
      }
    },
    [callAppTool, applyAppState, showBanner],
  );

  const handleTestServerById = useCallback(
    async (serverId: string) => {
      setTestStates((prev) => ({
        ...prev,
        [serverId]: { status: 'testing' },
      }));
      try {
        const result = await callAppTool<ServerTestResult>('app_test_server', { serverId });
        setTestStates((prev) => ({
          ...prev,
          [serverId]: {
            status: result.ok ? 'ok' : 'fail',
            result,
            error: result.ok ? undefined : result.error || result.message,
          },
        }));
      } catch (err) {
        setTestStates((prev) => ({
          ...prev,
          [serverId]: {
            status: 'fail',
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      }
    },
    [callAppTool],
  );

  const handleTestServerInput = useCallback(
    async (input: ServerTestInput): Promise<ServerTestResult> => {
      return callAppTool<ServerTestResult>(
        'app_test_server',
        input as unknown as Record<string, unknown>,
      );
    },
    [callAppTool],
  );

  const handleToggleAi = useCallback(
    async (server: ServerConfig, enabled: boolean) => {
      setTogglingAiId(server.id);
      try {
        const payload: ServerSaveInput = {
          id: server.id,
          alias: server.alias,
          host: server.host,
          port: server.port,
          username: server.username,
          authType: server.authType,
          privateKeyPath: server.privateKeyPath,
          defaultCwd: server.defaultCwd,
          description: server.description,
          tags: server.tags,
          permissionMode: server.permissionMode,
          aiEnabled: enabled,
        };
        const res = await callAppTool<AppSaveServerResult>(
          'app_save_server',
          payload as unknown as Record<string, unknown>,
        );
        applyAppState(res.state);
        showBanner(
          'info',
          enabled
            ? t(localeRef.current, 'notice.aiEnabled', { alias: server.alias })
            : t(localeRef.current, 'notice.aiDisabled', { alias: server.alias }),
        );
      } catch (err) {
        showBanner(
          'error',
          t(localeRef.current, 'notice.toggleAiFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      } finally {
        setTogglingAiId(null);
      }
    },
    [callAppTool, applyAppState, showBanner],
  );

  const handleOpenConsoleForServer = useCallback((serverId: string) => {
    setSelectedServerId(serverId);
    setActiveTab('console');
  }, []);

  const handlePtyOpen = useCallback(
    (input: PtyOpenInput) =>
      callAppTool<PtyOpenResult>('app_pty_open', input as unknown as Record<string, unknown>),
    [callAppTool],
  );

  const handlePtyRead = useCallback(
    (input: PtyReadInput) =>
      callAppTool<PtyReadResult>('app_pty_read', input as unknown as Record<string, unknown>),
    [callAppTool],
  );

  const handlePtyWrite = useCallback(
    (input: PtyWriteInput) =>
      callAppTool<PtyWriteResult>('app_pty_write', input as unknown as Record<string, unknown>),
    [callAppTool],
  );

  const handlePtyResize = useCallback(
    (input: PtyResizeInput) =>
      callAppTool<PtyResizeResult>('app_pty_resize', input as unknown as Record<string, unknown>),
    [callAppTool],
  );

  const handlePtyClose = useCallback(
    (sessionId: string) => callAppTool<PtyCloseResult>('app_pty_close', { sessionId }),
    [callAppTool],
  );

  const handleAttachContext = useCallback(
    async (payload: TerminalExtractPayload) => {
      if (!app || !canUpdateContext) return;
      const loc = localeRef.current;
      try {
        const label = payload.isSelection
          ? t(loc, 'console.contextLabelSelection', { alias: payload.serverAlias })
          : t(loc, 'console.contextLabelRecent', { alias: payload.serverAlias });
        await app.updateModelContext({
          content: [
            {
              type: 'text',
              text: formatTerminalPayloadForModel(payload, loc),
              _meta: {
                'com.google.antigravity/ui': {
                  label,
                },
              },
            },
          ],
        });
        showBanner('success', t(loc, 'notice.contextAttached'));
      } catch (err) {
        showBanner(
          'error',
          t(loc, 'notice.attachFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [app, canUpdateContext, showBanner],
  );

  const handleSendToAi = useCallback(
    async (payload: TerminalExtractPayload) => {
      if (!app || !canSendMessage) return;
      const loc = localeRef.current;
      try {
        const body = formatTerminalPayloadForModel(payload, loc);
        const prompt = t(loc, 'console.askAiPrompt', {
          alias: payload.serverAlias,
          body,
        });
        const res = await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: prompt }],
        });
        if (res.isError) {
          showBanner('error', t(loc, 'notice.messageRejected'));
          return;
        }
        showBanner('success', t(loc, 'notice.sentToAi'));
      } catch (err) {
        showBanner(
          'error',
          t(loc, 'notice.sendFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [app, canSendMessage, showBanner],
  );

  const handleClearAudit = useCallback(
    async (serverId?: string) => {
      try {
        const res = await callAppTool<AppClearAuditLogResult>('app_clear_audit_log', {
          serverId: serverId || undefined,
        });
        setAudit(res.audit);
        showBanner('info', t(localeRef.current, 'notice.auditCleared'));
      } catch (err) {
        showBanner(
          'error',
          t(localeRef.current, 'notice.clearAuditFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [callAppTool, showBanner],
  );

  const activeConsoleServerId =
    selectedServerId && servers.some((s) => s.id === selectedServerId)
      ? selectedServerId
      : servers[0]?.id ?? null;

  if (connectError) {
    return (
      <div className="app-shell">
        <div className="empty-state" style={{ flex: 1 }}>
          <h3 className="empty-state-title">{t(locale, 'app.connectErrorTitle')}</h3>
          <p className="empty-state-desc">{connectError.message}</p>
        </div>
      </div>
    );
  }

  if (!isConnected) {
    return (
      <div className="app-shell">
        <div className="empty-state" style={{ flex: 1 }}>
          <span className="spinner" style={{ width: 20, height: 20 }} />
          <p className="empty-state-desc">{t(locale, 'app.connecting')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-brand">
          <span className="app-brand-icon" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </svg>
          </span>
          <span>{t(locale, 'app.title')}</span>
        </div>

        <div className="header-actions">
          <nav className="tab-nav" role="tablist" aria-label={t(locale, 'app.navAria')}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'servers'}
              className={`tab-btn ${activeTab === 'servers' ? 'active' : ''}`}
              onClick={() => setActiveTab('servers')}
            >
              <span>{t(locale, 'app.tabServers')}</span>
              <span className="tab-count">{servers.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'console'}
              className={`tab-btn ${activeTab === 'console' ? 'active' : ''}`}
              onClick={() => setActiveTab('console')}
            >
              <span>{t(locale, 'app.tabConsole')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'activity'}
              className={`tab-btn ${activeTab === 'activity' ? 'active' : ''}`}
              onClick={() => setActiveTab('activity')}
            >
              <span>{t(locale, 'app.tabActivity')}</span>
              {audit.length > 0 && <span className="tab-count">{audit.length}</span>}
            </button>
          </nav>

          <button
            type="button"
            className="lang-toggle"
            onClick={handleToggleLocale}
            title={t(locale, 'app.langToggleTitle')}
            aria-label={t(locale, 'app.langToggleAria')}
          >
            <span className={locale === 'zh' ? 'lang-active' : undefined}>中</span>
            <span className="lang-sep">/</span>
            <span className={locale === 'en' ? 'lang-active' : undefined}>EN</span>
          </button>
        </div>
      </header>

      {banner && (
        <div className={`status-banner ${banner.kind}`} role="status">
          <span>{banner.text}</span>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={() => setBanner(null)}
            aria-label={t(locale, 'app.closeBannerAria')}
          >
            ×
          </button>
        </div>
      )}

      <main className="app-main">
        {activeTab === 'servers' && (
          <ServerList
            locale={locale}
            servers={servers}
            loading={loadingState}
            testStates={testStates}
            togglingAiId={togglingAiId}
            deletingId={deletingId}
            onAdd={handleOpenAddModal}
            onEdit={handleOpenEditModal}
            onDelete={handleDeleteServer}
            onTest={handleTestServerById}
            onDismissTest={(serverId) =>
              setTestStates((prev) => {
                const next = { ...prev };
                delete next[serverId];
                return next;
              })
            }
            onOpenConsole={handleOpenConsoleForServer}
            onToggleAi={handleToggleAi}
            onRefresh={fetchFullState}
          />
        )}

        {activeTab === 'console' && (
          <CommandConsole
            locale={locale}
            servers={servers}
            selectedServerId={activeConsoleServerId}
            onSelectServer={setSelectedServerId}
            theme={documentTheme}
            themeRevision={themeRevision}
            canUpdateContext={canUpdateContext}
            canSendMessage={canSendMessage}
            onPtyOpen={handlePtyOpen}
            onPtyRead={handlePtyRead}
            onPtyWrite={handlePtyWrite}
            onPtyResize={handlePtyResize}
            onPtyClose={handlePtyClose}
            onAttachContext={handleAttachContext}
            onSendToAi={handleSendToAi}
            onAddServer={() => {
              setActiveTab('servers');
              handleOpenAddModal();
            }}
          />
        )}

        {activeTab === 'activity' && (
          <AuditLogView
            locale={locale}
            entries={audit}
            servers={servers}
            loading={loadingAudit}
            sourceFilter={auditSourceFilter}
            serverFilter={auditServerFilter}
            onSourceFilterChange={(src) => {
              setAuditSourceFilter(src);
              void fetchAuditLog({ source: src });
            }}
            onServerFilterChange={(srv) => {
              setAuditServerFilter(srv);
              void fetchAuditLog({ serverId: srv });
            }}
            onRefresh={() => fetchAuditLog()}
            onClear={handleClearAudit}
          />
        )}
      </main>

      <ServerFormModal
        locale={locale}
        isOpen={modalOpen}
        mode={modalMode}
        server={editingServer}
        prefill={prefillData}
        onClose={() => setModalOpen(false)}
        onSave={handleSaveServer}
        onTest={handleTestServerInput}
      />
    </div>
  );
};
