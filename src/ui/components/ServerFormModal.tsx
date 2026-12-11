import React, { useEffect, useState } from 'react';
import {
  DEFAULT_SSH_PORT,
  type AuthType,
  type OpenPanelPrefill,
  type PermissionMode,
  type ServerConfig,
  type ServerSaveInput,
  type ServerTestInput,
  type ServerTestResult,
} from '../../shared/types';

export interface ServerFormModalProps {
  isOpen: boolean;
  mode: 'add' | 'edit';
  server?: ServerConfig | null;
  prefill?: OpenPanelPrefill | null;
  onClose: () => void;
  onSave: (input: ServerSaveInput) => Promise<void>;
  onTest: (input: ServerTestInput) => Promise<ServerTestResult>;
}

const PERMISSION_OPTIONS: Array<{
  value: PermissionMode;
  title: string;
  badge?: string;
  desc: string;
}> = [
  {
    value: 'standard',
    title: '标准模式',
    badge: '推荐',
    desc: '常规读写与诊断直接放行；命中高危命令或系统敏感目录写入时弹窗确认。',
  },
  {
    value: 'readonly',
    title: '只读模式',
    desc: '仅允许 AI 执行查询和文件读取；服务端硬拒绝所有写入、上传与变更命令。',
  },
  {
    value: 'permissive',
    title: '宽松模式',
    desc: '允许 AI 直接执行所有命令与文件操作，不做高危命令确认拦截。',
  },
];

const EyeIcon: React.FC = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const EyeOffIcon: React.FC = () => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
    <path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" />
    <path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
    <line x1="2" y1="2" x2="22" y2="22" />
  </svg>
);

export const ServerFormModal: React.FC<ServerFormModalProps> = ({
  isOpen,
  mode,
  server,
  prefill,
  onClose,
  onSave,
  onTest,
}) => {
  const [alias, setAlias] = useState('');
  const [aliasAutoSync, setAliasAutoSync] = useState(true);
  const [host, setHost] = useState('');
  const [port, setPort] = useState(String(DEFAULT_SSH_PORT));
  const [username, setUsername] = useState('root');
  const [authType, setAuthType] = useState<AuthType>('password');
  const [password, setPassword] = useState('');
  const [privateKeyPath, setPrivateKeyPath] = useState('~/.ssh/id_ed25519');
  const [passphrase, setPassphrase] = useState('');
  const [clearPassphrase, setClearPassphrase] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [permissionMode, setPermissionMode] = useState<PermissionMode>('standard');
  const [aiEnabled, setAiEnabled] = useState(true);
  const [defaultCwd, setDefaultCwd] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [description, setDescription] = useState('');

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<ServerTestResult | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFormError(null);
    setTestResult(null);
    setShowPassword(false);
    setShowPassphrase(false);
    setPassword('');
    setPassphrase('');
    setClearPassphrase(false);

    if (mode === 'edit' && server) {
      setAlias(server.alias);
      setHost(server.host);
      setAliasAutoSync(
        server.alias.trim() === '' || server.alias.trim() === server.host.trim(),
      );
      setPort(String(server.port || DEFAULT_SSH_PORT));
      setUsername(server.username);
      setAuthType(server.authType);
      setPrivateKeyPath(server.privateKeyPath || '~/.ssh/id_ed25519');
      setPermissionMode(server.permissionMode);
      setAiEnabled(server.aiEnabled);
      setDefaultCwd(server.defaultCwd || '');
      setTagsText(server.tags.join(', '));
      setDescription(server.description || '');
    } else {
      const initialHost = prefill?.host || '';
      const initialAlias = prefill?.alias || initialHost.trim();
      setHost(initialHost);
      setAlias(initialAlias);
      setAliasAutoSync(
        !prefill?.alias || prefill.alias.trim() === initialHost.trim(),
      );
      setPort(String(prefill?.port || DEFAULT_SSH_PORT));
      setUsername(prefill?.username || 'root');
      setAuthType('password');
      setPrivateKeyPath('~/.ssh/id_ed25519');
      setPermissionMode('standard');
      setAiEnabled(true);
      setDefaultCwd('');
      setTagsText(prefill?.tags ? prefill.tags.join(', ') : '');
      setDescription(prefill?.description || '');
    }
  }, [isOpen, mode, server, prefill]);

  const handleHostChange = (nextHost: string) => {
    setHost(nextHost);
    if (aliasAutoSync) {
      setAlias(nextHost.trim());
    }
  };

  const handleAliasChange = (nextAlias: string) => {
    setAlias(nextAlias);
    const trimmedAlias = nextAlias.trim();
    if (trimmedAlias === '') {
      setAliasAutoSync(true);
    } else if (trimmedAlias !== host.trim()) {
      setAliasAutoSync(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, saving, onClose]);

  if (!isOpen) return null;

  const parsePort = (): number | null => {
    const parsed = Number.parseInt(port.trim(), 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      return null;
    }
    return parsed;
  };

  const validateBasic = (): string | null => {
    if (!alias.trim()) return '请输入服务器别名（如 prod-web）。';
    if (!host.trim()) return '请输入主机地址或 IP。';
    if (parsePort() === null) return '端口必须是 1 到 65535 之间的整数。';
    if (!username.trim()) return '请输入 SSH 用户名。';
    if (authType === 'privateKey' && !privateKeyPath.trim()) {
      return '请输入本地私钥文件路径（如 ~/.ssh/id_ed25519）。';
    }
    if (authType === 'password' && mode === 'add' && !password) {
      return '密码认证模式下请输入登录密码。';
    }
    return null;
  };

  const handleTest = async () => {
    setFormError(null);
    setTestResult(null);
    const err = validateBasic();
    if (err) {
      setFormError(err);
      return;
    }
    const parsedPort = parsePort() ?? DEFAULT_SSH_PORT;
    const input: ServerTestInput = {
      serverId: mode === 'edit' && server ? server.id : undefined,
      alias: alias.trim(),
      host: host.trim(),
      port: parsedPort,
      username: username.trim(),
      authType,
      privateKeyPath: authType === 'privateKey' ? privateKeyPath.trim() : undefined,
      password: authType === 'password' && password !== '' ? password : undefined,
      passphrase: authType === 'privateKey' && passphrase !== '' ? passphrase : undefined,
    };

    setTesting(true);
    try {
      const res = await onTest(input);
      setTestResult(res);
    } catch (e) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        message: e instanceof Error ? e.message : String(e),
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const err = validateBasic();
    if (err) {
      setFormError(err);
      return;
    }

    const parsedPort = parsePort() ?? DEFAULT_SSH_PORT;
    const tags = tagsText
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const payload: ServerSaveInput = {
      id: mode === 'edit' && server ? server.id : undefined,
      alias: alias.trim(),
      host: host.trim(),
      port: parsedPort,
      username: username.trim(),
      authType,
      privateKeyPath: authType === 'privateKey' ? privateKeyPath.trim() : undefined,
      password: authType === 'password' && password !== '' ? password : undefined,
      passphrase:
        authType === 'privateKey' && !clearPassphrase && passphrase !== ''
          ? passphrase
          : undefined,
      clearPassphrase: authType === 'privateKey' && clearPassphrase ? true : undefined,
      defaultCwd: defaultCwd.trim() || undefined,
      description: description.trim() || undefined,
      tags,
      permissionMode,
      aiEnabled,
    };

    setSaving(true);
    try {
      await onSave(payload);
      onClose();
    } catch (errObj) {
      setFormError(errObj instanceof Error ? errObj.message : String(errObj));
    } finally {
      setSaving(false);
    }
  };

  const isEditWithSavedPassword = mode === 'edit' && Boolean(server?.hasPassword);
  const isEditWithSavedPassphrase = mode === 'edit' && Boolean(server?.hasPassphrase);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="server-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) onClose();
      }}
    >
      <form className="modal-dialog" onSubmit={(e) => void handleSubmit(e)}>
        <div className="modal-header">
          <h2 id="server-modal-title" className="modal-title">
            {mode === 'edit' ? `编辑服务器 · ${server?.alias ?? ''}` : '添加 SSH 服务器'}
          </h2>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={onClose}
            disabled={saving}
            aria-label="关闭弹窗"
          >
            ✕
          </button>
        </div>

        <div className="modal-body">
          <div className="security-note">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ flexShrink: 0, marginTop: 1 }}>
              <rect x="3" y="11" width="18" height="11" rx="2" />
              <path d="M7 11V7a5 5 0 0 1 10 0v4" />
            </svg>
            <span>密码与私钥口令仅通过加密通道写入本地加密库，AI 对话永远无法读取明文凭据。</span>
          </div>

          <div className="form-grid-2 form-grid-host">
            <div className="form-field">
              <label className="form-label" htmlFor="srv-host">
                主机地址 *
              </label>
              <input
                id="srv-host"
                className="input input-mono"
                value={host}
                onChange={(e) => handleHostChange(e.target.value)}
                placeholder="192.168.1.10 或 example.com"
                autoFocus
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="srv-port">
                端口
              </label>
              <input
                id="srv-port"
                type="number"
                min={1}
                max={65535}
                className="input input-mono"
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
          </div>

          <div className="form-grid-2">
            <div className="form-field">
              <label className="form-label" htmlFor="srv-alias">
                <span>别名 *</span>
                {aliasAutoSync && host.trim() !== '' && (
                  <span className="form-hint">随主机自动同步</span>
                )}
              </label>
              <input
                id="srv-alias"
                className="input"
                value={alias}
                onChange={(e) => handleAliasChange(e.target.value)}
                placeholder="例如 prod-web（默认同主机）"
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="srv-user">
                用户名 *
              </label>
              <input
                id="srv-user"
                className="input input-mono"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="root / ubuntu"
              />
            </div>
          </div>

          <div className="form-field">
            <span className="form-label">认证方式</span>
            <div className="segmented" role="tablist" aria-label="认证方式">
              <button
                type="button"
                className={`segmented-btn ${authType === 'password' ? 'active' : ''}`}
                onClick={() => setAuthType('password')}
              >
                密码认证
              </button>
              <button
                type="button"
                className={`segmented-btn ${authType === 'privateKey' ? 'active' : ''}`}
                onClick={() => setAuthType('privateKey')}
              >
                私钥文件
              </button>
            </div>
          </div>

          {authType === 'password' ? (
            <div className="form-field">
              <label className="form-label" htmlFor="srv-password">
                <span>登录密码 {mode === 'add' ? '*' : ''}</span>
                {isEditWithSavedPassword && <span className="badge badge-success">已加密保存</span>}
              </label>
              <div className="password-wrap">
                <input
                  id="srv-password"
                  type={showPassword ? 'text' : 'password'}
                  className="input input-mono"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isEditWithSavedPassword ? '留空保持原密码不变' : '输入 SSH 登录密码'}
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword((v) => !v)}
                  title={showPassword ? '隐藏密码' : '显示密码'}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="form-field">
                <label className="form-label" htmlFor="srv-keypath">
                  私钥文件路径 *
                </label>
                <input
                  id="srv-keypath"
                  className="input input-mono"
                  value={privateKeyPath}
                  onChange={(e) => setPrivateKeyPath(e.target.value)}
                  placeholder="~/.ssh/id_ed25519"
                />
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="srv-passphrase">
                  <span>私钥口令（可选）</span>
                  {isEditWithSavedPassphrase && !clearPassphrase && (
                    <span className="badge badge-success">已加密保存</span>
                  )}
                </label>
                <div className="password-wrap">
                  <input
                    id="srv-passphrase"
                    type={showPassphrase ? 'text' : 'password'}
                    className="input input-mono"
                    value={passphrase}
                    disabled={clearPassphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder={isEditWithSavedPassphrase ? '留空保持原密码不变' : '如私钥无口令可留空'}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    onClick={() => setShowPassphrase((v) => !v)}
                    disabled={clearPassphrase}
                    title={showPassphrase ? '隐藏口令' : '显示口令'}
                    aria-label={showPassphrase ? '隐藏口令' : '显示口令'}
                    aria-pressed={showPassphrase}
                  >
                    {showPassphrase ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
                {isEditWithSavedPassphrase && (
                  <label className="checkbox-row" style={{ fontSize: 11.5, marginTop: 2 }}>
                    <input
                      type="checkbox"
                      checked={clearPassphrase}
                      onChange={(e) => {
                        setClearPassphrase(e.target.checked);
                        if (e.target.checked) setPassphrase('');
                      }}
                    />
                    <span>清除已保存的私钥口令</span>
                  </label>
                )}
              </div>
            </>
          )}

          <div className="form-field">
            <span className="form-label">AI 安全权限模式</span>
            <div className="perm-options">
              {PERMISSION_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className={`perm-card ${permissionMode === opt.value ? 'selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="permissionMode"
                    value={opt.value}
                    checked={permissionMode === opt.value}
                    onChange={() => setPermissionMode(opt.value)}
                  />
                  <div>
                    <div className="perm-card-title">
                      <span>{opt.title}</span>
                      {opt.badge && <span className="badge badge-info">{opt.badge}</span>}
                    </div>
                    <div className="perm-card-desc">{opt.desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={aiEnabled}
              onChange={(e) => setAiEnabled(e.target.checked)}
            />
            <span>允许 AI 在对话中操作此服务器（关闭后仅可在本终端手动操作）</span>
          </label>

          <div className="form-grid-2">
            <div className="form-field">
              <label className="form-label" htmlFor="srv-cwd">
                默认工作目录 <span className="form-hint">可选</span>
              </label>
              <input
                id="srv-cwd"
                className="input input-mono"
                value={defaultCwd}
                onChange={(e) => setDefaultCwd(e.target.value)}
                placeholder="~ 或 /var/www/app"
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="srv-tags">
                标签 <span className="form-hint">逗号分隔</span>
              </label>
              <input
                id="srv-tags"
                className="input"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="prod, web, nginx"
              />
            </div>
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="srv-desc">
              备注说明 <span className="form-hint">可选</span>
            </label>
            <textarea
              id="srv-desc"
              className="textarea"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="例如：生产环境 Nginx + API 网关主机"
            />
          </div>

          {testResult && (
            <div className={`test-feedback ${testResult.ok ? 'ok' : 'fail'}`}>
              <div className="test-feedback-top">
                <span>
                  {testResult.ok
                    ? `连接测试成功 (${testResult.latencyMs} ms)`
                    : `连接测试失败：${testResult.error || testResult.message}`}
                </span>
              </div>
              {testResult.ok && testResult.systemInfo && (
                <div className="test-feedback-sys">
                  {[
                    testResult.systemInfo.whoami && `user: ${testResult.systemInfo.whoami}`,
                    testResult.systemInfo.home && `home: ${testResult.systemInfo.home}`,
                    testResult.systemInfo.uname,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )}
            </div>
          )}

          {formError && (
            <div className="test-feedback fail">
              <span>{formError}</span>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void handleTest()}
            disabled={testing || saving}
          >
            {testing ? <span className="spinner" /> : null}
            测试连接
          </button>

          <div className="action-group">
            <button type="button" className="btn btn-sm" onClick={onClose} disabled={saving}>
              取消
            </button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
              {saving ? <span className="spinner" /> : null}
              {mode === 'edit' ? '保存修改' : '添加服务器'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
