import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import {
  applySidecarThemeVariables,
  callSidecarApi,
  canSendSidecarMessage,
  detectSidecarTheme,
  sendSidecarMessage,
  type ThemeMode,
} from './sidecar-client';

interface BannerMessage {
  kind: 'info' | 'success' | 'error' | 'warning';
  text: string;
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

export const App: React.FC = () => {
  const [locale, setLocale] = useState<UiLocale>(() => detectLocale());
  const localeRef = useRef<UiLocale>(locale);
  localeRef.current = locale;

  const [activeTab, setActiveTab] = useState<PanelTab>('servers');
  const [servers, setServers] = useState<ServerConfig[]>([]);
  const serversRef = useRef<ServerConfig[]>(servers);
  serversRef.current = servers;

  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => detectSidecarTheme());
  const [themeRevision, setThemeRevision] = useState(0);

  const [testStates, setTestStates] = useState<Record<string, ServerTestUiState>>({});
  const [togglingAiId, setTogglingAiId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [loadingState, setLoadingState] = useState(true);
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [auditSourceFilter, setAuditSourceFilter] = useState<'all' | AuditSource>('all');
  const [auditServerFilter, setAuditServerFilter] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'add' | 'edit'>('add');
  const [editingServer, setEditingServer] = useState<ServerConfig | null>(null);
  const [prefillData, setPrefillData] = useState<OpenPanelPrefill | null>(null);

  const [banner, setBanner] = useState<BannerMessage | null>(null);
  const bannerTimerRef = useRef<number | null>(null);

  const [canSendMessage, setCanSendMessage] = useState<boolean>(() => canSendSidecarMessage());

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
    }
  }, [locale]);

  useEffect(() => {
    const syncTheme = (vars?: Record<string, string | undefined>) => {
      const next = applySidecarThemeVariables(vars);
      setThemeMode(next);
      setThemeRevision((r) => r + 1);
    };

    syncTheme();
    setCanSendMessage(canSendSidecarMessage());

    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'theme-change') {
        const cssVariables = event.data?.payload?.cssVariables as
          | Record<string, string | undefined>
          | undefined;
        syncTheme(cssVariables);
      }
    };
    window.addEventListener('message', onMessage);

    const mediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onMediaChange = () => syncTheme();
    mediaQuery?.addEventListener?.('change', onMediaChange);

    // preload.js applies theme-change variables directly on documentElement.style
    const observer = new MutationObserver(() => {
      const next = detectSidecarTheme();
      const currentAttr = document.documentElement.getAttribute('data-theme');
      if (currentAttr !== next) {
        document.documentElement.setAttribute('data-theme', next);
        document.documentElement.style.colorScheme = next;
      }
      setThemeMode(next);
      setThemeRevision((r) => r + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class'],
    });

    return () => {
      window.removeEventListener('message', onMessage);
      mediaQuery?.removeEventListener?.('change', onMediaChange);
      observer.disconnect();
    };
  }, []);

  const handleToggleLocale = useCallback(() => {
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

  const fetchFullState = useCallback(
    async (consumeIntent = false) => {
      setLoadingState(true);
      try {
        const state = await callSidecarApi<AppStatePayload>('/api/state', { consumeIntent });
        applyAppState(state);
        if (state.intent) {
          applyPanelDirective(state.intent, state.servers);
        }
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
    },
    [applyAppState, applyPanelDirective, showBanner],
  );

  const checkPendingIntent = useCallback(async () => {
    try {
      const res = await callSidecarApi<{ intent: OpenPanelPayload | null }>('/api/intent', {});
      if (res.intent) {
        await fetchFullState(false);
        applyPanelDirective(res.intent, serversRef.current);
      }
    } catch {
      // Ignore transient background intent check errors
    }
  }, [applyPanelDirective, fetchFullState]);

  // Initial load on mount
  useEffect(() => {
    void fetchFullState(true);
  }, [fetchFullState]);

  // Pick up open_ssh_panel intents while the Sidecar pane stays open or regains focus
  useEffect(() => {
    const onFocusOrVisible = () => {
      if (!document.hidden) {
        setCanSendMessage(canSendSidecarMessage());
        void checkPendingIntent();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    const timer = window.setInterval(() => {
      if (!document.hidden) {
        void checkPendingIntent();
      }
    }, 2000);

    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.clearInterval(timer);
    };
  }, [checkPendingIntent]);

  const fetchAuditLog = useCallback(
    async (opts?: { serverId?: string; source?: 'all' | AuditSource }) => {
      setLoadingAudit(true);
      try {
        const src = opts?.source ?? auditSourceFilter;
        const srv = opts?.serverId ?? auditServerFilter;
        const res = await callSidecarApi<AppGetAuditLogResult>('/api/audit/list', {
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
    [auditSourceFilter, auditServerFilter, showBanner],
  );

  // Refresh audit log when entering Activity tab.
  useEffect(() => {
    if (activeTab === 'activity') {
      void fetchAuditLog();
    }
  }, [activeTab, fetchAuditLog]);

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
      const res = await callSidecarApi<AppSaveServerResult>(
        '/api/servers/save',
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
    [applyAppState, showBanner],
  );

  const handleDeleteServer = useCallback(
    async (serverId: string) => {
      setDeletingId(serverId);
      try {
        const res = await callSidecarApi<AppDeleteServerResult>('/api/servers/delete', {
          serverId,
        });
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
    [applyAppState, showBanner],
  );

  const handleTestServerById = useCallback(async (serverId: string) => {
    setTestStates((prev) => ({
      ...prev,
      [serverId]: { status: 'testing' },
    }));
    try {
      const result = await callSidecarApi<ServerTestResult>('/api/servers/test', { serverId });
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
  }, []);

  const handleTestServerInput = useCallback((input: ServerTestInput): Promise<ServerTestResult> => {
    return callSidecarApi<ServerTestResult>(
      '/api/servers/test',
      input as unknown as Record<string, unknown>,
    );
  }, []);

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
        const res = await callSidecarApi<AppSaveServerResult>(
          '/api/servers/save',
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
    [applyAppState, showBanner],
  );

  const handleOpenConsoleForServer = useCallback((serverId: string) => {
    setSelectedServerId(serverId);
    setActiveTab('console');
  }, []);

  const handlePtyOpen = useCallback(
    (input: PtyOpenInput) =>
      callSidecarApi<PtyOpenResult>('/api/pty/open', input as unknown as Record<string, unknown>),
    [],
  );

  const handlePtyRead = useCallback(
    (input: PtyReadInput) =>
      callSidecarApi<PtyReadResult>('/api/pty/read', input as unknown as Record<string, unknown>),
    [],
  );

  const handlePtyWrite = useCallback(
    (input: PtyWriteInput) =>
      callSidecarApi<PtyWriteResult>('/api/pty/write', input as unknown as Record<string, unknown>),
    [],
  );

  const handlePtyResize = useCallback(
    (input: PtyResizeInput) =>
      callSidecarApi<PtyResizeResult>(
        '/api/pty/resize',
        input as unknown as Record<string, unknown>,
      ),
    [],
  );

  const handlePtyClose = useCallback(
    (sessionId: string) => callSidecarApi<PtyCloseResult>('/api/pty/close', { sessionId }),
    [],
  );

  const handleAttachContext = useCallback(async () => {
    // Sidecar SDK does not expose updateModelContext; button is hidden via canUpdateContext=false.
  }, []);

  const handleSendToAi = useCallback(
    async (payload: TerminalExtractPayload) => {
      if (!canSendMessage) return;
      const loc = localeRef.current;
      try {
        const body = formatTerminalPayloadForModel(payload, loc);
        const prompt = t(loc, 'console.askAiPrompt', {
          alias: payload.serverAlias,
          body,
        });
        await sendSidecarMessage(prompt);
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
    [canSendMessage, showBanner],
  );

  const handleClearAudit = useCallback(
    async (serverId?: string) => {
      try {
        const res = await callSidecarApi<AppClearAuditLogResult>('/api/audit/clear', {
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
    [showBanner],
  );

  const activeConsoleServerId =
    selectedServerId && servers.some((s) => s.id === selectedServerId)
      ? selectedServerId
      : servers[0]?.id ?? null;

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
            onRefresh={() => fetchFullState(false)}
          />
        )}

        {activeTab === 'console' && (
          <CommandConsole
            locale={locale}
            servers={servers}
            selectedServerId={activeConsoleServerId}
            onSelectServer={setSelectedServerId}
            theme={themeMode}
            themeRevision={themeRevision}
            canUpdateContext={false}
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
