import React, { useMemo, useState } from 'react';
import type { PermissionMode, ServerConfig, ServerTestResult } from '../../shared/types';

export interface ServerTestUiState {
  status: 'testing' | 'ok' | 'fail';
  result?: ServerTestResult;
  error?: string;
}

export interface ServerListProps {
  servers: ServerConfig[];
  loading: boolean;
  testStates: Record<string, ServerTestUiState>;
  togglingAiId: string | null;
  deletingId: string | null;
  onAdd: () => void;
  onEdit: (server: ServerConfig) => void;
  onDelete: (serverId: string) => Promise<void>;
  onTest: (serverId: string) => Promise<void>;
  onDismissTest: (serverId: string) => void;
  onOpenConsole: (serverId: string) => void;
  onToggleAi: (server: ServerConfig, enabled: boolean) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function getPermissionMeta(mode: PermissionMode): {
  label: string;
  badgeClass: string;
} {
  switch (mode) {
    case 'permissive':
      return { label: '宽松', badgeClass: 'badge-warning' };
    case 'readonly':
      return { label: '只读', badgeClass: 'badge-success' };
    case 'standard':
    default:
      return { label: '标准', badgeClass: 'badge-info' };
  }
}

export const ServerList: React.FC<ServerListProps> = ({
  servers,
  loading,
  testStates,
  togglingAiId,
  deletingId,
  onAdd,
  onEdit,
  onDelete,
  onTest,
  onDismissTest,
  onOpenConsole,
  onToggleAi,
  onRefresh,
}) => {
  const [query, setQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const filteredServers = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return servers;
    return servers.filter((srv) => {
      if (srv.alias.toLowerCase().includes(q)) return true;
      if (srv.host.toLowerCase().includes(q)) return true;
      if (srv.username.toLowerCase().includes(q)) return true;
      if (srv.description?.toLowerCase().includes(q)) return true;
      if (srv.tags.some((t) => t.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [servers, query]);

  const handleConfirmDelete = async (serverId: string) => {
    await onDelete(serverId);
    setConfirmDeleteId((curr) => (curr === serverId ? null : curr));
  };

  return (
    <div className="view-scroll">
      <div className="view-container">
        <div className="toolbar-row">
          <div className="toolbar-left" style={{ flex: 1, minWidth: 160 }}>
            {servers.length > 0 && (
              <div className="search-input-wrap">
                <span className="search-icon" aria-hidden="true">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                </span>
                <input
                  type="text"
                  className="input"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="筛选别名、主机或标签..."
                  aria-label="筛选服务器"
                />
              </div>
            )}
          </div>
          <div className="toolbar-right">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void onRefresh()}
              disabled={loading}
              title="刷新服务器列表"
            >
              {loading ? <span className="spinner" /> : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                  <path d="M21 3v6h-6" />
                </svg>
              )}
              刷新
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={onAdd}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M12 5v14M5 12h14" />
              </svg>
              添加服务器
            </button>
          </div>
        </div>

        {servers.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="3" y="4" width="18" height="6" rx="1.5" />
                <rect x="3" y="14" width="18" height="6" rx="1.5" />
                <circle cx="7" cy="7" r="1" fill="currentColor" />
                <circle cx="7" cy="17" r="1" fill="currentColor" />
              </svg>
            </div>
            <h3 className="empty-state-title">尚未配置 SSH 服务器</h3>
            <p className="empty-state-desc">
              添加服务器后，可以在内置终端执行命令，并按独立权限策略授权 AI 协助排查和运维。
            </p>
            <button type="button" className="btn btn-primary" onClick={onAdd}>
              + 添加第一台服务器
            </button>
          </div>
        ) : filteredServers.length === 0 ? (
          <div className="empty-state">
            <p className="empty-state-title">没有匹配的服务器</p>
            <button type="button" className="btn btn-sm" onClick={() => setQuery('')}>
              清除筛选条件
            </button>
          </div>
        ) : (
          <div className="server-grid">
            {filteredServers.map((server) => {
              const perm = getPermissionMeta(server.permissionMode);
              const testState = testStates[server.id];
              const isTesting = testState?.status === 'testing';
              const isTogglingAi = togglingAiId === server.id;
              const isDeleting = deletingId === server.id;
              const isConfirmingDelete = confirmDeleteId === server.id;

              return (
                <article key={server.id} className="server-card">
                  <div className="server-card-header">
                    <div className="server-identity">
                      <div className="server-title-row">
                        <span className="server-alias">{server.alias}</span>
                        <span className={`badge ${perm.badgeClass}`} title={`权限模式：${perm.label}`}>
                          {perm.label}
                        </span>
                        <span className="badge badge-neutral">
                          {server.authType === 'privateKey' ? '私钥' : '密码'}
                        </span>
                        {!server.aiEnabled && (
                          <span className="badge badge-danger">AI 已禁用</span>
                        )}
                      </div>
                      <div className="server-endpoint">
                        {server.username}@{server.host}:{server.port}
                      </div>
                    </div>

                    <label
                      className="ai-toggle"
                      title={server.aiEnabled ? 'AI 已启用，点击禁用' : 'AI 已禁用，点击启用'}
                    >
                      <span>AI</span>
                      <input
                        type="checkbox"
                        checked={server.aiEnabled}
                        disabled={isTogglingAi}
                        onChange={(e) => void onToggleAi(server, e.target.checked)}
                      />
                      <span className="toggle-track" aria-hidden="true">
                        <span className="toggle-thumb" />
                      </span>
                    </label>
                  </div>

                  {server.description && <p className="server-desc">{server.description}</p>}

                  {(server.tags.length > 0 || server.defaultCwd) && (
                    <div className="server-meta-row">
                      {server.defaultCwd && (
                        <span className="tag-chip" style={{ fontFamily: 'var(--font-code)' }} title="默认工作目录">
                          {server.defaultCwd}
                        </span>
                      )}
                      {server.tags.map((tag) => (
                        <span key={tag} className="tag-chip">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {testState && (
                    <div className={`test-feedback ${testState.status === 'testing' ? 'pending' : testState.status}`}>
                      <div className="test-feedback-top">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          {testState.status === 'testing' && <span className="spinner" />}
                          {testState.status === 'testing' && '正在测试 SSH 连通性...'}
                          {testState.status === 'ok' &&
                            `连接成功 (${testState.result?.latencyMs ?? 0} ms)`}
                          {testState.status === 'fail' &&
                            `连接失败：${testState.error || testState.result?.error || testState.result?.message || '未知错误'}`}
                        </span>
                        {testState.status !== 'testing' && (
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost"
                            onClick={() => onDismissTest(server.id)}
                            aria-label="关闭测试结果"
                          >
                            ×
                          </button>
                        )}
                      </div>
                      {testState.status === 'ok' && testState.result?.systemInfo && (
                        <div className="test-feedback-sys">
                          {[
                            testState.result.systemInfo.whoami && `user: ${testState.result.systemInfo.whoami}`,
                            testState.result.systemInfo.home && `home: ${testState.result.systemInfo.home}`,
                            testState.result.systemInfo.uname,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="server-card-actions">
                    <div className="action-group">
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => onOpenConsole(server.id)}
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <polyline points="4 17 10 11 4 5" />
                          <line x1="12" y1="19" x2="20" y2="19" />
                        </svg>
                        进入终端
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void onTest(server.id)}
                        disabled={isTesting}
                      >
                        {isTesting ? <span className="spinner" /> : null}
                        测试连接
                      </button>
                    </div>

                    <div className="action-group">
                      {isConfirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-xs btn-danger"
                            onClick={() => void handleConfirmDelete(server.id)}
                            disabled={isDeleting}
                          >
                            {isDeleting ? <span className="spinner" /> : '确认删除'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => setConfirmDeleteId(null)}
                            disabled={isDeleting}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn-xs"
                            onClick={() => onEdit(server)}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="btn btn-xs btn-ghost"
                            style={{ color: 'var(--text-danger)' }}
                            onClick={() => setConfirmDeleteId(server.id)}
                          >
                            删除
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
