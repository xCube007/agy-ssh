import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type {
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
} from '../../shared/types';
import { t, type UiLocale } from '../i18n';
import { getPermissionMeta } from './ServerList';

export type PtyConnectionStatus = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error';

export interface TerminalExtractPayload {
  serverAlias: string;
  text: string;
  isSelection: boolean;
}

export interface CommandConsoleProps {
  locale: UiLocale;
  servers: ServerConfig[];
  selectedServerId: string | null;
  onSelectServer: (serverId: string) => void;
  theme: 'light' | 'dark';
  themeRevision: number;
  canUpdateContext: boolean;
  canSendMessage: boolean;
  onPtyOpen: (input: PtyOpenInput) => Promise<PtyOpenResult>;
  onPtyRead: (input: PtyReadInput) => Promise<PtyReadResult>;
  onPtyWrite: (input: PtyWriteInput) => Promise<PtyWriteResult>;
  onPtyResize: (input: PtyResizeInput) => Promise<PtyResizeResult>;
  onPtyClose: (sessionId: string) => Promise<PtyCloseResult>;
  onAttachContext: (payload: TerminalExtractPayload) => Promise<void>;
  onSendToAi: (payload: TerminalExtractPayload) => Promise<void>;
  onAddServer: () => void;
}

const MAX_FALLBACK_LINES = 80;
const WRITE_COALESCE_MS = 10;
const READ_POLL_WAIT_MS = 8000;
const RESIZE_DEBOUNCE_MS = 80;

function readCssVar(names: string | string[], fallback: string): string {
  if (typeof window === 'undefined' || !document.documentElement) return fallback;
  const style = getComputedStyle(document.documentElement);
  const list = Array.isArray(names) ? names : [names];
  for (const name of list) {
    const val = style.getPropertyValue(name).trim();
    if (val) return val;
  }
  return fallback;
}

function buildXtermTheme(mode: 'light' | 'dark'): ITheme {
  if (mode === 'light') {
    const bg = readCssVar(['--background', '--color-background-primary'], '#ffffff');
    const fg = readCssVar(['--foreground', '--color-text-primary'], '#171b21');
    return {
      background: bg,
      foreground: fg,
      cursor: '#2563eb',
      cursorAccent: bg,
      selectionBackground: 'rgba(37, 99, 235, 0.22)',
      selectionInactiveBackground: 'rgba(37, 99, 235, 0.14)',
      black: '#24292f',
      red: '#cf222e',
      green: '#1a7f37',
      yellow: '#9a6700',
      blue: '#0969da',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
      brightBlack: '#57606a',
      brightRed: '#e5534b',
      brightGreen: '#2da44e',
      brightYellow: '#bf8700',
      brightBlue: '#218bff',
      brightMagenta: '#a475f9',
      brightCyan: '#3192aa',
      brightWhite: '#1f2328',
    };
  }

  const bg = readCssVar(['--background', '--color-background-primary'], '#14171c');
  const fg = readCssVar(['--foreground', '--color-text-primary'], '#e6edf3');
  return {
    background: bg,
    foreground: fg,
    cursor: '#58a6ff',
    cursorAccent: bg,
    selectionBackground: 'rgba(88, 166, 255, 0.28)',
    selectionInactiveBackground: 'rgba(88, 166, 255, 0.16)',
    black: '#1f242c',
    red: '#ff7b72',
    green: '#56d364',
    yellow: '#e3b341',
    blue: '#79c0ff',
    magenta: '#d2a8ff',
    cyan: '#56d4dd',
    white: '#c9d1d9',
    brightBlack: '#6e7681',
    brightRed: '#ffa198',
    brightGreen: '#7ee787',
    brightYellow: '#f2cc60',
    brightBlue: '#a5d6ff',
    brightMagenta: '#e2c5ff',
    brightCyan: '#7ce8f0',
    brightWhite: '#f0f6fc',
  };
}

function shouldFlushImmediately(data: string): boolean {
  if (data.length >= 64) return true;
  for (let i = 0; i < data.length; i += 1) {
    const code = data.charCodeAt(i);
    // Enter, Tab, Esc, Ctrl+A..Ctrl+Z, DEL
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback for sandboxed iframes where Clipboard API may be blocked.
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function extractTerminalBufferTail(term: Terminal, maxLines = MAX_FALLBACK_LINES): string {
  const buf = term.buffer.active;
  const totalLines = buf.length;
  const collected: string[] = [];

  for (let i = totalLines - 1; i >= 0 && collected.length < maxLines; i -= 1) {
    const line = buf.getLine(i);
    if (!line) continue;
    const text = line.translateToString(true);
    if (text.trim().length === 0) continue;
    collected.push(text);
  }

  collected.reverse();
  return collected.join('\n');
}

export const CommandConsole: React.FC<CommandConsoleProps> = ({
  locale,
  servers,
  selectedServerId,
  onSelectServer,
  theme,
  themeRevision,
  canUpdateContext,
  canSendMessage,
  onPtyOpen,
  onPtyRead,
  onPtyWrite,
  onPtyResize,
  onPtyClose,
  onAttachContext,
  onSendToAi,
  onAddServer,
}) => {
  const selectedServer = servers.find((s) => s.id === selectedServerId) || servers[0] || null;
  const activeServerId = selectedServer?.id ?? null;

  const [status, setStatus] = useState<PtyConnectionStatus>('idle');
  const [statusError, setStatusError] = useState<string | null>(null);
  const [toolbarHint, setToolbarHint] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);

  const sessionIdRef = useRef<string | null>(null);
  const generationRef = useRef<number>(0);
  const lastSentDimsRef = useRef<{ cols: number; rows: number } | null>(null);
  const writeBufferRef = useRef<string>('');
  const writeTimerRef = useRef<number | null>(null);
  const writeInFlightRef = useRef<boolean>(false);
  const hintTimerRef = useRef<number | null>(null);
  const localeRef = useRef<UiLocale>(locale);
  localeRef.current = locale;

  const callbacksRef = useRef({
    onPtyOpen,
    onPtyRead,
    onPtyWrite,
    onPtyResize,
    onPtyClose,
  });
  callbacksRef.current = {
    onPtyOpen,
    onPtyRead,
    onPtyWrite,
    onPtyResize,
    onPtyClose,
  };

  const flashHint = useCallback((text: string) => {
    setToolbarHint(text);
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
    }
    hintTimerRef.current = window.setTimeout(() => {
      setToolbarHint(null);
      hintTimerRef.current = null;
    }, 1800);
  }, []);

  const clearWriteQueue = useCallback(() => {
    writeBufferRef.current = '';
    if (writeTimerRef.current !== null) {
      window.clearTimeout(writeTimerRef.current);
      writeTimerRef.current = null;
    }
  }, []);

  const flushWriteQueue = useCallback(async () => {
    if (writeInFlightRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid || !writeBufferRef.current) return;

    const gen = generationRef.current;
    writeInFlightRef.current = true;
    try {
      while (
        writeBufferRef.current.length > 0 &&
        sessionIdRef.current === sid &&
        generationRef.current === gen
      ) {
        const chunk = writeBufferRef.current;
        writeBufferRef.current = '';
        const res = await callbacksRef.current.onPtyWrite({ sessionId: sid, data: chunk });
        if (generationRef.current !== gen || sessionIdRef.current !== sid) {
          break;
        }
        if (res.closed) {
          sessionIdRef.current = null;
          setStatus('disconnected');
          break;
        }
      }
    } catch (err) {
      if (generationRef.current === gen && sessionIdRef.current === sid) {
        const msg = err instanceof Error ? err.message : String(err);
        setStatusError(msg);
      }
    } finally {
      writeInFlightRef.current = false;
      if (
        writeBufferRef.current.length > 0 &&
        sessionIdRef.current === sid &&
        generationRef.current === gen
      ) {
        void flushWriteQueue();
      }
    }
  }, []);

  const enqueueWrite = useCallback(
    (data: string) => {
      if (!data || !sessionIdRef.current) return;
      writeBufferRef.current += data;

      if (writeInFlightRef.current) {
        return;
      }

      if (shouldFlushImmediately(data)) {
        if (writeTimerRef.current !== null) {
          window.clearTimeout(writeTimerRef.current);
          writeTimerRef.current = null;
        }
        void flushWriteQueue();
        return;
      }

      if (writeTimerRef.current === null) {
        writeTimerRef.current = window.setTimeout(() => {
          writeTimerRef.current = null;
          void flushWriteQueue();
        }, WRITE_COALESCE_MS);
      }
    },
    [flushWriteQueue],
  );

  const sendResizeIfNeeded = useCallback((cols: number, rows: number) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    const safeCols = Math.max(20, Math.min(500, Math.floor(cols)));
    const safeRows = Math.max(5, Math.min(200, Math.floor(rows)));
    const prev = lastSentDimsRef.current;
    if (prev && prev.cols === safeCols && prev.rows === safeRows) {
      return;
    }
    lastSentDimsRef.current = { cols: safeCols, rows: safeRows };
    const gen = generationRef.current;
    void callbacksRef.current
      .onPtyResize({ sessionId: sid, cols: safeCols, rows: safeRows })
      .catch(() => {
        if (generationRef.current === gen) {
          lastSentDimsRef.current = null;
        }
      });
  }, []);

  const startReadLoop = useCallback((sessionId: string, initialCursor: number, gen: number) => {
    void (async () => {
      let cursor = initialCursor;
      while (generationRef.current === gen && sessionIdRef.current === sessionId) {
        try {
          const res = await callbacksRef.current.onPtyRead({
            sessionId,
            cursor,
            waitMs: READ_POLL_WAIT_MS,
          });
          if (generationRef.current !== gen || sessionIdRef.current !== sessionId) {
            return;
          }
          if (res.data && termRef.current) {
            termRef.current.write(res.data);
          }
          cursor = res.cursor;
          if (res.closed) {
            sessionIdRef.current = null;
            setStatus('disconnected');
            const detailText =
              res.signal
                ? ` (signal: ${res.signal})`
                : typeof res.exitCode === 'number'
                  ? ` (exit ${res.exitCode})`
                  : '';
            if (termRef.current) {
              termRef.current.write(
                `\r\n\x1b[90m${t(localeRef.current, 'console.sessionClosed', { detail: detailText })}\x1b[0m\r\n`,
              );
            }
            return;
          }
        } catch (err) {
          if (generationRef.current !== gen || sessionIdRef.current !== sessionId) {
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          sessionIdRef.current = null;
          setStatus('error');
          setStatusError(msg);
          if (termRef.current) {
            termRef.current.write(
              `\r\n\x1b[31m${t(localeRef.current, 'console.readInterrupted', { error: msg })}\x1b[0m\r\n`,
            );
          }
          return;
        }
      }
    })();
  }, []);

  const connectServer = useCallback(
    async (serverId: string, forceNew: boolean) => {
      const gen = ++generationRef.current;
      sessionIdRef.current = null;
      lastSentDimsRef.current = null;
      clearWriteQueue();

      setStatus('connecting');
      setStatusError(null);

      const term = termRef.current;
      const fitAddon = fitAddonRef.current;
      if (term) {
        term.reset();
        try {
          fitAddon?.fit();
        } catch {
          // Ignore fit errors while hidden/zero-sized.
        }
      }

      const cols = Math.max(40, term?.cols || 80);
      const rows = Math.max(10, term?.rows || 24);

      try {
        const opened = await callbacksRef.current.onPtyOpen({
          serverId,
          cols,
          rows,
          forceNew,
        });
        if (generationRef.current !== gen) {
          return;
        }

        sessionIdRef.current = opened.sessionId;
        lastSentDimsRef.current = { cols: opened.cols, rows: opened.rows };
        setStatus('connected');

        if (termRef.current) {
          if (opened.bufferedData) {
            termRef.current.write(opened.bufferedData);
          }
          termRef.current.focus();
          try {
            fitAddonRef.current?.fit();
            sendResizeIfNeeded(termRef.current.cols, termRef.current.rows);
          } catch {
            // Ignore transient layout error.
          }
        }

        startReadLoop(opened.sessionId, opened.cursor, gen);
      } catch (err) {
        if (generationRef.current !== gen) {
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        setStatus('error');
        setStatusError(msg);
        if (termRef.current) {
          termRef.current.write(
            `\x1b[31m${t(localeRef.current, 'console.connectFailed', { error: msg })}\x1b[0m\r\n`,
          );
        }
      }
    },
    [clearWriteQueue, sendResizeIfNeeded, startReadLoop],
  );

  // Initialize xterm.js instance once when terminal container mounts.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !activeServerId) return;

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily: readCssVar(
        '--font-code',
        'ui-monospace, SFMono-Regular, "Cascadia Code", "JetBrains Mono", Consolas, Menlo, monospace',
      ),
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 5000,
      theme: buildXtermTheme(theme),
      allowProposedApi: false,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);

    try {
      fitAddon.fit();
    } catch {
      // Container might not have final layout on first frame.
    }

    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== 'keydown') return true;
      const key = ev.key.toLowerCase();
      const hasSelection = term.hasSelection();

      // Ctrl+Shift+C or Cmd+C (with selection) or Ctrl+C (only when selection exists) -> copy
      if (
        (ev.ctrlKey && ev.shiftKey && !ev.altKey && key === 'c') ||
        (ev.metaKey && !ev.ctrlKey && !ev.altKey && key === 'c' && hasSelection) ||
        (ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey && key === 'c' && hasSelection)
      ) {
        const selected = term.getSelection();
        if (selected) {
          ev.preventDefault();
          void copyTextToClipboard(selected).then((ok) => {
            if (ok) flashHint(t(localeRef.current, 'console.copiedHint'));
          });
          term.clearSelection();
        }
        return false;
      }

      // Ctrl+Shift+V -> clipboard paste
      if (ev.ctrlKey && ev.shiftKey && !ev.altKey && key === 'v') {
        ev.preventDefault();
        if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
          void navigator.clipboard
            .readText()
            .then((text) => {
              if (text) term.paste(text);
            })
            .catch(() => {
              flashHint(t(localeRef.current, 'console.clipboardHint'));
            });
        }
        return false;
      }

      // Allow browser native paste on Ctrl+V / Cmd+V so xterm's paste listener receives it.
      if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && key === 'v') {
        return false;
      }

      // Raw Ctrl+C (when nothing is selected) and all other keys go straight to the PTY.
      return true;
    });

    const dataDisposable = term.onData((data) => {
      enqueueWrite(data);
    });

    termRef.current = term;
    fitAddonRef.current = fitAddon;

    let resizeTimer: number | null = null;
    const scheduleFit = () => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        if (!termRef.current || !fitAddonRef.current) return;
        const rect = container.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 20) return;
        try {
          fitAddonRef.current.fit();
          sendResizeIfNeeded(termRef.current.cols, termRef.current.rows);
        } catch {
          // Ignore transient resize errors.
        }
      }, RESIZE_DEBOUNCE_MS);
    };

    const observer = new ResizeObserver(scheduleFit);
    observer.observe(container);
    window.addEventListener('resize', scheduleFit);

    return () => {
      generationRef.current += 1;
      sessionIdRef.current = null;
      lastSentDimsRef.current = null;
      clearWriteQueue();
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
      observer.disconnect();
      window.removeEventListener('resize', scheduleFit);
      dataDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitAddonRef.current = null;
    };
  }, [Boolean(activeServerId), clearWriteQueue, enqueueWrite, flashHint, sendResizeIfNeeded]);

  // Live-sync xterm theme whenever Antigravity switches light/dark or CSS variables change.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const raf = window.requestAnimationFrame(() => {
      if (termRef.current) {
        termRef.current.options.theme = buildXtermTheme(theme);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [theme, themeRevision]);

  // Open or reattach PTY whenever the selected server changes.
  useEffect(() => {
    if (!activeServerId || !termRef.current) return;
    void connectServer(activeServerId, false);
  }, [activeServerId, connectServer]);

  const handleDisconnect = async () => {
    const sid = sessionIdRef.current;
    if (!sid || disconnecting) return;
    setDisconnecting(true);
    generationRef.current += 1;
    sessionIdRef.current = null;
    clearWriteQueue();
    try {
      await callbacksRef.current.onPtyClose(sid);
    } catch {
      // Ignore close errors if already closed.
    } finally {
      setDisconnecting(false);
      setStatus('disconnected');
      if (termRef.current) {
        termRef.current.write(
          `\r\n\x1b[90m${t(localeRef.current, 'console.manualDisconnect')}\x1b[0m\r\n`,
        );
      }
    }
  };

  const handleReconnect = () => {
    if (!activeServerId || status === 'connecting') return;
    void connectServer(activeServerId, true);
  };

  const handleClear = () => {
    termRef.current?.clear();
    termRef.current?.focus();
  };

  const extractForModel = (): TerminalExtractPayload | null => {
    const term = termRef.current;
    if (!term || !selectedServer) return null;
    const selection = term.getSelection().trim();
    if (selection) {
      return {
        serverAlias: selectedServer.alias,
        text: selection,
        isSelection: true,
      };
    }
    const tail = extractTerminalBufferTail(term, MAX_FALLBACK_LINES);
    if (!tail.trim()) {
      flashHint(t(locale, 'console.emptyBufferHint'));
      return null;
    }
    return {
      serverAlias: selectedServer.alias,
      text: tail,
      isSelection: false,
    };
  };

  const handleAttachToContext = async () => {
    const payload = extractForModel();
    if (!payload) return;
    await onAttachContext(payload);
    flashHint(
      payload.isSelection
        ? t(locale, 'console.attachedSelectionHint')
        : t(locale, 'console.attachedRecentHint'),
    );
  };

  const handleSendToAi = async () => {
    const payload = extractForModel();
    if (!payload) return;
    await onSendToAi(payload);
    flashHint(t(locale, 'console.sentToAiHint'));
  };

  if (servers.length === 0 || !selectedServer || !activeServerId) {
    return (
      <div className="view-scroll">
        <div className="empty-state">
          <div className="empty-state-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </svg>
          </div>
          <h3 className="empty-state-title">{t(locale, 'console.emptyTitle')}</h3>
          <p className="empty-state-desc">{t(locale, 'console.emptyDesc')}</p>
          <button type="button" className="btn btn-primary" onClick={onAddServer}>
            {t(locale, 'console.addServerBtn')}
          </button>
        </div>
      </div>
    );
  }

  const perm = getPermissionMeta(selectedServer.permissionMode, locale);
  const statusLabel =
    status === 'connected'
      ? t(locale, 'console.statusConnected')
      : status === 'connecting'
        ? t(locale, 'console.statusConnecting')
        : status === 'error'
          ? t(locale, 'console.statusError')
          : t(locale, 'console.statusDisconnected');

  return (
    <div className="pty-layout">
      <div className="pty-toolbar">
        <div className="pty-toolbar-group pty-toolbar-left">
          <select
            className="select pty-server-select"
            value={activeServerId}
            onChange={(e) => onSelectServer(e.target.value)}
            aria-label={t(locale, 'console.selectServerAria')}
          >
            {servers.map((srv) => (
              <option key={srv.id} value={srv.id}>
                {srv.alias} ({srv.username}@{srv.host}:{srv.port})
              </option>
            ))}
          </select>

          <span
            className={`pty-status-pill pty-status-${status}`}
            title={statusError || statusLabel}
          >
            <span className="pty-status-dot" aria-hidden="true" />
            <span>{statusLabel}</span>
          </span>

          <span className={`badge ${perm.badgeClass}`}>{perm.label}</span>
        </div>

        <div className="pty-toolbar-group pty-toolbar-right">
          {toolbarHint && <span className="pty-hint">{toolbarHint}</span>}

          {status === 'connected' ? (
            <>
              <button
                type="button"
                className="btn btn-xs"
                onClick={handleReconnect}
                title={t(locale, 'console.reconnectTitle')}
              >
                {t(locale, 'console.reconnectShort')}
              </button>
              <button
                type="button"
                className="btn btn-xs btn-danger-soft"
                onClick={() => void handleDisconnect()}
                disabled={disconnecting}
                title={t(locale, 'console.disconnectTitle')}
              >
                {disconnecting ? <span className="spinner" /> : t(locale, 'console.disconnect')}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-xs btn-primary"
              onClick={handleReconnect}
              disabled={status === 'connecting'}
            >
              {status === 'connecting' ? <span className="spinner" /> : null}
              {t(locale, 'console.reconnectFull')}
            </button>
          )}

          <button
            type="button"
            className="btn btn-xs"
            onClick={handleClear}
            title={t(locale, 'console.clearTitle')}
          >
            {t(locale, 'console.clear')}
          </button>

          {canUpdateContext && (
            <button
              type="button"
              className="btn btn-xs"
              onClick={() => void handleAttachToContext()}
              title={t(locale, 'console.attachTitle')}
            >
              {t(locale, 'console.attach')}
            </button>
          )}

          {canSendMessage && (
            <button
              type="button"
              className="btn btn-xs btn-primary"
              onClick={() => void handleSendToAi()}
              title={t(locale, 'console.askAiTitle')}
            >
              {t(locale, 'console.askAi')}
            </button>
          )}
        </div>
      </div>

      <div
        className="pty-viewport"
        ref={containerRef}
        onClick={() => termRef.current?.focus()}
        aria-label={t(locale, 'console.viewportAria', { alias: selectedServer.alias })}
      />
    </div>
  );
};
