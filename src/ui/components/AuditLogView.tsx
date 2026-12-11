import React, { useState } from 'react';
import type { AuditEntry, AuditSource, ServerConfig } from '../../shared/types';
import { t, type UiLocale } from '../i18n';

export interface AuditLogViewProps {
  locale: UiLocale;
  entries: AuditEntry[];
  servers: ServerConfig[];
  loading: boolean;
  sourceFilter: 'all' | AuditSource;
  serverFilter: string;
  onSourceFilterChange: (source: 'all' | AuditSource) => void;
  onServerFilterChange: (serverId: string) => void;
  onRefresh: () => Promise<void>;
  onClear: (serverId?: string) => Promise<void>;
}

function formatAuditTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${month}-${day} ${hh}:${mm}:${ss}`;
}

export const AuditLogView: React.FC<AuditLogViewProps> = ({
  locale,
  entries,
  servers,
  loading,
  sourceFilter,
  serverFilter,
  onSourceFilterChange,
  onServerFilterChange,
  onRefresh,
  onClear,
}) => {
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const visibleEntries = entries.filter((item) => {
    if (sourceFilter !== 'all' && item.source !== sourceFilter) return false;
    if (serverFilter && item.serverId !== serverFilter) return false;
    return true;
  });

  const handleConfirmClear = async () => {
    setClearing(true);
    try {
      await onClear(serverFilter || undefined);
      setConfirmClear(false);
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="view-scroll">
      <div className="view-container">
        <div className="audit-filters">
          <div className="toolbar-left">
            <div className="filter-pills" role="tablist" aria-label={t(locale, 'audit.filterSourceAria')}>
              <button
                type="button"
                className={`filter-pill ${sourceFilter === 'all' ? 'active' : ''}`}
                onClick={() => onSourceFilterChange('all')}
              >
                {t(locale, 'audit.filterAll')}
              </button>
              <button
                type="button"
                className={`filter-pill ${sourceFilter === 'ai' ? 'active' : ''}`}
                onClick={() => onSourceFilterChange('ai')}
              >
                {t(locale, 'audit.filterAi')}
              </button>
              <button
                type="button"
                className={`filter-pill ${sourceFilter === 'console' ? 'active' : ''}`}
                onClick={() => onSourceFilterChange('console')}
              >
                {t(locale, 'audit.filterConsole')}
              </button>
            </div>

            <select
              className="select"
              style={{ width: 'auto', minWidth: 130, paddingTop: 4, paddingBottom: 4 }}
              value={serverFilter}
              onChange={(e) => {
                onServerFilterChange(e.target.value);
                setConfirmClear(false);
              }}
              aria-label={t(locale, 'audit.filterServerAria')}
            >
              <option value="">{t(locale, 'audit.allServers')}</option>
              {servers.map((srv) => (
                <option key={srv.id} value={srv.id}>
                  {srv.alias}
                </option>
              ))}
            </select>
          </div>

          <div className="toolbar-right">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void onRefresh()}
              disabled={loading}
            >
              {loading ? <span className="spinner" /> : null}
              {t(locale, 'audit.refresh')}
            </button>

            {confirmClear ? (
              <div className="action-group">
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  onClick={() => void handleConfirmClear()}
                  disabled={clearing}
                >
                  {clearing ? <span className="spinner" /> : t(locale, 'audit.confirmClear')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setConfirmClear(false)}
                  disabled={clearing}
                >
                  {t(locale, 'audit.cancel')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-sm btn-danger-soft"
                onClick={() => setConfirmClear(true)}
                disabled={visibleEntries.length === 0}
              >
                {t(locale, 'audit.clear')}
              </button>
            )}
          </div>
        </div>

        {visibleEntries.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M12 8v4l3 3" />
                <circle cx="12" cy="12" r="9" />
              </svg>
            </div>
            <h3 className="empty-state-title">{t(locale, 'audit.emptyTitle')}</h3>
            <p className="empty-state-desc">{t(locale, 'audit.emptyDesc')}</p>
          </div>
        ) : (
          <div className="audit-list">
            {visibleEntries.map((entry) => (
              <article key={entry.id} className="audit-item">
                <div className="audit-item-top">
                  <div className="audit-item-tags">
                    <span className={`badge ${entry.source === 'ai' ? 'badge-info' : 'badge-neutral'}`}>
                      {entry.source === 'ai'
                        ? t(locale, 'audit.sourceAi')
                        : t(locale, 'audit.sourceConsole')}
                    </span>
                    <span className="badge badge-neutral" style={{ fontWeight: 600 }}>
                      {entry.serverAlias}
                    </span>
                    <span className="badge badge-neutral" style={{ fontFamily: 'var(--font-code)' }}>
                      {entry.action}
                    </span>
                    {typeof entry.exitCode === 'number' ? (
                      <span className={`badge ${entry.exitCode === 0 && entry.ok ? 'badge-success' : 'badge-danger'}`}>
                        exit {entry.exitCode}
                      </span>
                    ) : (
                      <span className={`badge ${entry.ok ? 'badge-success' : 'badge-danger'}`}>
                        {entry.ok ? t(locale, 'audit.statusOk') : t(locale, 'audit.statusFail')}
                      </span>
                    )}
                  </div>

                  <div className="audit-time">
                    <span>{entry.durationMs} ms</span>
                    <span> · </span>
                    <span>{formatAuditTime(entry.timestamp)}</span>
                  </div>
                </div>

                <div className="audit-summary">
                  {entry.cwd ? `[${entry.cwd}] ` : ''}
                  {entry.summary}
                </div>

                {entry.error && <div className="audit-error">{entry.error}</div>}
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
