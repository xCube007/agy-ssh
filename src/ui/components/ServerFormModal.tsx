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
import { t, type MessageKey, type UiLocale } from '../i18n';

export interface ServerFormModalProps {
  locale: UiLocale;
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
  titleKey: MessageKey;
  badgeKey?: MessageKey;
  descKey: MessageKey;
}> = [
  {
    value: 'standard',
    titleKey: 'perm.standardTitle',
    badgeKey: 'perm.recommended',
    descKey: 'perm.standardDesc',
  },
  {
    value: 'readonly',
    titleKey: 'perm.readonlyTitle',
    descKey: 'perm.readonlyDesc',
  },
  {
    value: 'permissive',
    titleKey: 'perm.permissiveTitle',
    descKey: 'perm.permissiveDesc',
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
  locale,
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
    if (!alias.trim()) return t(locale, 'modal.errAliasRequired');
    if (!host.trim()) return t(locale, 'modal.errHostRequired');
    if (parsePort() === null) return t(locale, 'modal.errPortInvalid');
    if (!username.trim()) return t(locale, 'modal.errUsernameRequired');
    if (authType === 'privateKey' && !privateKeyPath.trim()) {
      return t(locale, 'modal.errKeyPathRequired');
    }
    if (authType === 'password' && mode === 'add' && !password) {
      return t(locale, 'modal.errPasswordRequired');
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
      .map((tag) => tag.trim())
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
            {mode === 'edit'
              ? t(locale, 'modal.editTitle', { alias: server?.alias ?? '' })
              : t(locale, 'modal.addTitle')}
          </h2>
          <button
            type="button"
            className="btn btn-xs btn-ghost"
            onClick={onClose}
            disabled={saving}
            aria-label={t(locale, 'modal.closeAria')}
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
            <span>{t(locale, 'modal.securityNote')}</span>
          </div>

          <div className="form-grid-2 form-grid-host">
            <div className="form-field">
              <label className="form-label" htmlFor="srv-host">
                {t(locale, 'modal.hostLabel')}
              </label>
              <input
                id="srv-host"
                className="input input-mono"
                value={host}
                onChange={(e) => handleHostChange(e.target.value)}
                placeholder={t(locale, 'modal.hostPlaceholder')}
                autoFocus
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="srv-port">
                {t(locale, 'modal.portLabel')}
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
                <span>{t(locale, 'modal.aliasLabel')}</span>
                {aliasAutoSync && host.trim() !== '' && (
                  <span className="form-hint">{t(locale, 'modal.aliasAutoSyncHint')}</span>
                )}
              </label>
              <input
                id="srv-alias"
                className="input"
                value={alias}
                onChange={(e) => handleAliasChange(e.target.value)}
                placeholder={t(locale, 'modal.aliasPlaceholder')}
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="srv-user">
                {t(locale, 'modal.usernameLabel')}
              </label>
              <input
                id="srv-user"
                className="input input-mono"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={t(locale, 'modal.usernamePlaceholder')}
              />
            </div>
          </div>

          <div className="form-field">
            <span className="form-label">{t(locale, 'modal.authLabel')}</span>
            <div className="segmented" role="tablist" aria-label={t(locale, 'modal.authAria')}>
              <button
                type="button"
                className={`segmented-btn ${authType === 'password' ? 'active' : ''}`}
                onClick={() => setAuthType('password')}
              >
                {t(locale, 'modal.authPasswordTab')}
              </button>
              <button
                type="button"
                className={`segmented-btn ${authType === 'privateKey' ? 'active' : ''}`}
                onClick={() => setAuthType('privateKey')}
              >
                {t(locale, 'modal.authKeyTab')}
              </button>
            </div>
          </div>

          {authType === 'password' ? (
            <div className="form-field">
              <label className="form-label" htmlFor="srv-password">
                <span>
                  {t(locale, 'modal.passwordLabel')} {mode === 'add' ? '*' : ''}
                </span>
                {isEditWithSavedPassword && (
                  <span className="badge badge-success">{t(locale, 'modal.savedBadge')}</span>
                )}
              </label>
              <div className="password-wrap">
                <input
                  id="srv-password"
                  type={showPassword ? 'text' : 'password'}
                  className="input input-mono"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    isEditWithSavedPassword
                      ? t(locale, 'modal.passwordKeepPlaceholder')
                      : t(locale, 'modal.passwordInputPlaceholder')
                  }
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword((v) => !v)}
                  title={
                    showPassword
                      ? t(locale, 'modal.hidePasswordAria')
                      : t(locale, 'modal.showPasswordAria')
                  }
                  aria-label={
                    showPassword
                      ? t(locale, 'modal.hidePasswordAria')
                      : t(locale, 'modal.showPasswordAria')
                  }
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
                  {t(locale, 'modal.keyPathLabel')}
                </label>
                <input
                  id="srv-keypath"
                  className="input input-mono"
                  value={privateKeyPath}
                  onChange={(e) => setPrivateKeyPath(e.target.value)}
                  placeholder={t(locale, 'modal.keyPathPlaceholder')}
                />
              </div>

              <div className="form-field">
                <label className="form-label" htmlFor="srv-passphrase">
                  <span>{t(locale, 'modal.passphraseLabel')}</span>
                  {isEditWithSavedPassphrase && !clearPassphrase && (
                    <span className="badge badge-success">{t(locale, 'modal.savedBadge')}</span>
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
                    placeholder={
                      isEditWithSavedPassphrase
                        ? t(locale, 'modal.passphraseKeepPlaceholder')
                        : t(locale, 'modal.passphraseInputPlaceholder')
                    }
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="password-toggle"
                    onClick={() => setShowPassphrase((v) => !v)}
                    disabled={clearPassphrase}
                    title={
                      showPassphrase
                        ? t(locale, 'modal.hidePassphraseAria')
                        : t(locale, 'modal.showPassphraseAria')
                    }
                    aria-label={
                      showPassphrase
                        ? t(locale, 'modal.hidePassphraseAria')
                        : t(locale, 'modal.showPassphraseAria')
                    }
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
                    <span>{t(locale, 'modal.clearPassphrase')}</span>
                  </label>
                )}
              </div>
            </>
          )}

          <div className="form-field">
            <span className="form-label">{t(locale, 'modal.permissionLabel')}</span>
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
                      <span>{t(locale, opt.titleKey)}</span>
                      {opt.badgeKey && (
                        <span className="badge badge-info">{t(locale, opt.badgeKey)}</span>
                      )}
                    </div>
                    <div className="perm-card-desc">{t(locale, opt.descKey)}</div>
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
            <span>{t(locale, 'modal.aiEnabledLabel')}</span>
          </label>

          <div className="form-grid-2">
            <div className="form-field">
              <label className="form-label" htmlFor="srv-cwd">
                {t(locale, 'modal.defaultCwdLabel')}{' '}
                <span className="form-hint">{t(locale, 'modal.optionalHint')}</span>
              </label>
              <input
                id="srv-cwd"
                className="input input-mono"
                value={defaultCwd}
                onChange={(e) => setDefaultCwd(e.target.value)}
                placeholder={t(locale, 'modal.defaultCwdPlaceholder')}
              />
            </div>

            <div className="form-field">
              <label className="form-label" htmlFor="srv-tags">
                {t(locale, 'modal.tagsLabel')}{' '}
                <span className="form-hint">{t(locale, 'modal.tagsHint')}</span>
              </label>
              <input
                id="srv-tags"
                className="input"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder={t(locale, 'modal.tagsPlaceholder')}
              />
            </div>
          </div>

          <div className="form-field">
            <label className="form-label" htmlFor="srv-desc">
              {t(locale, 'modal.descLabel')}{' '}
              <span className="form-hint">{t(locale, 'modal.optionalHint')}</span>
            </label>
            <textarea
              id="srv-desc"
              className="textarea"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t(locale, 'modal.descPlaceholder')}
            />
          </div>

          {testResult && (
            <div className={`test-feedback ${testResult.ok ? 'ok' : 'fail'}`}>
              <div className="test-feedback-top">
                <span>
                  {testResult.ok
                    ? t(locale, 'modal.testSuccess', { ms: testResult.latencyMs })
                    : t(locale, 'modal.testFailed', {
                        error: testResult.error || testResult.message,
                      })}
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
            {t(locale, 'modal.testBtn')}
          </button>

          <div className="action-group">
            <button type="button" className="btn btn-sm" onClick={onClose} disabled={saving}>
              {t(locale, 'servers.cancel')}
            </button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
              {saving ? <span className="spinner" /> : null}
              {mode === 'edit' ? t(locale, 'modal.saveChanges') : t(locale, 'modal.addSubmit')}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
