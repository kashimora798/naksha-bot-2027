import { useEffect, useRef, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import {
  downloadRecoveryKeyFile,
  VAULT_MIN_PASSPHRASE_LENGTH,
} from '../../lib/phase-two-vault';

export type VaultStatus = 'checking' | 'uninitialized' | 'locked' | 'unlocked';

interface VaultSheetProps {
  open: boolean;
  status: VaultStatus;
  hlb: string;
  userEmail?: string | null;
  isSignedIn?: boolean;
  hasLegacyPlaintext: boolean;
  hasCloudVault?: boolean;
  lastCloudSyncAt?: string | null;
  generatedRecoveryKey?: string;
  retentionDays: number;
  consentActive: boolean;
  busy?: boolean;
  error?: string;
  notice?: string;
  onClose: () => void;
  onAcknowledgeRecoveryKey?: () => void;
  onCreateVault: (passphrase: string, retentionDays: number) => Promise<void>;
  onUnlockVault: (passphrase: string) => Promise<void>;
  onRecoverVault?: (recoveryKey: string, newPassphrase: string) => Promise<void>;
  onRotatePassphrase?: (currentPassphrase: string, newPassphrase: string) => Promise<void>;
  onSyncToCloud?: () => Promise<void>;
  onPullFromCloud?: (
    credentials: { mode: 'passphrase'; passphrase: string } | { mode: 'recovery'; recoveryKey: string; newPassphrase: string },
  ) => Promise<void>;
  onRestoreBackupFile?: (file: File, passphrase: string) => Promise<void>;
  onLockVault: () => void;
  onExportEncryptedBackup: () => Promise<void>;
  onExportEncryptedZip?: () => Promise<void>;
  onOpenHlbWipe?: () => void;
  onPurgeExpired: () => Promise<void>;
  onRevokeConsent?: () => Promise<void>;
  onResetVault: () => Promise<void>;
  hasBackupPassphrase?: boolean;
  hasRecoveryKey?: boolean;
  onAddBackupPassphrase?: (passphrase: string) => Promise<void>;
}

/**
 * Simple, jargon-free Safety & Backup sheet.
 * Same strong AES-256-GCM + 600k-round PBKDF2-SHA256 + zero-knowledge security underneath,
 * explained in everyday words any user can understand.
 */
export default function VaultSheet({
  open,
  status,
  hlb,
  userEmail,
  isSignedIn = false,
  hasCloudVault = false,
  lastCloudSyncAt = null,
  generatedRecoveryKey = '',
  retentionDays,
  consentActive,
  busy = false,
  error = '',
  notice = '',
  onClose,
  onAcknowledgeRecoveryKey,
  onUnlockVault,
  onRecoverVault,
  onRotatePassphrase,
  onSyncToCloud,
  onPullFromCloud,
  onRestoreBackupFile,
  onLockVault,
  onExportEncryptedZip,
  onOpenHlbWipe,
  onPurgeExpired,
  onRevokeConsent,
  onResetVault,
  hasBackupPassphrase = false,
  hasRecoveryKey = false,
  onAddBackupPassphrase,
}: VaultSheetProps) {
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [restoreMode, setRestoreMode] = useState<'code' | 'password'>('code');
  const [savedChecked, setSavedChecked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePassword, setRestorePassword] = useState('');
  const [localError, setLocalError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setRecoveryCode('');
      setRestorePassword('');
      setRestoreFile(null);
      setLocalError('');
      setMoreOpen(false);
      setPasswordOpen(false);
      setRestoreOpen(false);
      setConfirmReset(false);
      setCopied(false);
      setSavedChecked(false);
    }
  }, [open]);

  useEffect(() => {
    if (generatedRecoveryKey) {
      setCopied(false);
      setSavedChecked(false);
    }
  }, [generatedRecoveryKey]);

  const copyCode = async () => {
    if (!generatedRecoveryKey) return;
    try {
      await navigator.clipboard.writeText(generatedRecoveryKey);
      setCopied(true);
    } catch {
      setLocalError('Tap "Save file" to download your code.');
    }
  };

  const handleRestoreCloud = async () => {
    if (!onPullFromCloud) return;
    setLocalError('');
    if (restoreMode === 'password') {
      if (!password) { setLocalError('Enter your password.'); return; }
      await onPullFromCloud({ mode: 'passphrase', passphrase: password });
      setPassword('');
      return;
    }
    if (!recoveryCode.trim()) { setLocalError('Paste your saved secret code (NB27-…).'); return; }
    if (newPassword.length < VAULT_MIN_PASSPHRASE_LENGTH) {
      setLocalError(`Pick a short password (at least ${VAULT_MIN_PASSPHRASE_LENGTH} letters/numbers).`);
      return;
    }
    if (newPassword !== confirmPassword) { setLocalError('Passwords do not match.'); return; }
    await onPullFromCloud({ mode: 'recovery', recoveryKey: recoveryCode.trim(), newPassphrase: newPassword });
    setRecoveryCode('');
    setNewPassword('');
    setConfirmPassword('');
  };

  const handleUnlockLocal = async () => {
    setLocalError('');
    if (restoreMode === 'code' && onRecoverVault) {
      if (!recoveryCode.trim()) { setLocalError('Paste your saved secret code.'); return; }
      if (newPassword.length < VAULT_MIN_PASSPHRASE_LENGTH) {
        setLocalError(`Pick a password (at least ${VAULT_MIN_PASSPHRASE_LENGTH} chars).`);
        return;
      }
      if (newPassword !== confirmPassword) { setLocalError('Passwords do not match.'); return; }
      await onRecoverVault(recoveryCode.trim(), newPassword);
      setRecoveryCode('');
      setNewPassword('');
      setConfirmPassword('');
      return;
    }
    if (!password) { setLocalError('Enter your password.'); return; }
    await onUnlockVault(password);
    setPassword('');
  };

  const handleSavePassword = async () => {
    setLocalError('');
    if (newPassword.length < VAULT_MIN_PASSPHRASE_LENGTH) {
      setLocalError(`Use at least ${VAULT_MIN_PASSPHRASE_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) { setLocalError('Passwords do not match.'); return; }
    if (hasBackupPassphrase && onRotatePassphrase) {
      if (!password) { setLocalError('Enter your current password first.'); return; }
      await onRotatePassphrase(password, newPassword);
    } else if (onAddBackupPassphrase) {
      await onAddBackupPassphrase(newPassword);
    }
    setPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordOpen(false);
  };

  const handleRestoreFile = async () => {
    if (!onRestoreBackupFile) return;
    setLocalError('');
    if (!restoreFile) { setLocalError('Choose a backup file first.'); return; }
    if (!restorePassword) { setLocalError('Enter the password for this file.'); return; }
    await onRestoreBackupFile(restoreFile, restorePassword);
    setRestoreFile(null);
    setRestorePassword('');
    setRestoreOpen(false);
  };

  const title = generatedRecoveryKey
    ? 'Save your secret code'
    : status === 'unlocked'
      ? 'Safety & Backup'
      : 'Open your records';

  const activeError = localError || error;
  const canCloudSync = isSignedIn && Boolean(onSyncToCloud) && (hasRecoveryKey || hasBackupPassphrase);

  return (
    <Sheet
      open={open}
      onClose={generatedRecoveryKey ? () => {} : onClose}
      title={title}
      maxWidth="md"
      className="phase2-sheet"
      panelClassName="phase2-sheet-panel"
      closeIcon={<Icon name="close" size={18} />}
    >
      <div className="phase2-sheet-content space-y-4">
        {generatedRecoveryKey ? (
          <div className="space-y-4">
            <div className="rounded-[var(--radius-xl)] border border-amber-300 bg-amber-50 p-4 space-y-3">
              <p className="text-sm font-bold text-amber-950">
                Your private box is ready and locked.
              </p>
              <p className="text-xs leading-relaxed text-amber-900">
                Save this secret code somewhere safe. You will only see it once — it lets you restore your families on a new phone.
              </p>
              <div className="rounded-xl border border-amber-300 bg-white px-3.5 py-3 font-mono text-xs sm:text-sm font-bold tracking-wider text-slate-900 break-all select-all">
                {generatedRecoveryKey}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button size="sm" variant="tinted" onClick={() => void copyCode()}>
                  {copied ? 'Copied!' : 'Copy code'}
                </Button>
                <Button
                  size="sm"
                  variant="plain"
                  onClick={() => downloadRecoveryKeyFile(generatedRecoveryKey, userEmail)}
                  icon={<Icon name="download" size={15} />}
                >
                  Save file
                </Button>
              </div>
            </div>

            <label className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-hairline)] p-3 cursor-pointer text-xs text-[var(--color-ink-secondary)]">
              <input
                type="checkbox"
                checked={savedChecked}
                onChange={e => setSavedChecked(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0"
              />
              <span>I saved this code safely.</span>
            </label>

            <Button
              fullWidth
              size="lg"
              disabled={!savedChecked}
              onClick={() => onAcknowledgeRecoveryKey?.()}
              icon={<Icon name="check" size={18} />}
            >
              Start working
            </Button>
          </div>
        ) : (
          <>
            {notice && (
              <p role="status" className="rounded-[var(--radius-md)] bg-emerald-50 p-3 text-xs text-emerald-800">
                {notice}
              </p>
            )}
            {activeError && (
              <p role="alert" className="rounded-[var(--radius-md)] bg-rose-50 p-3 text-xs text-[var(--color-danger)]">
                {activeError}
              </p>
            )}

            {status === 'unlocked' && (
              <div className="space-y-3">
                <div className="flex items-center gap-3 rounded-[var(--radius-xl)] bg-emerald-50 p-4 text-emerald-950">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-emerald-700 shadow-sm">
                    <Icon name="shield" size={20} />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-bold">Locked &amp; private</p>
                    <p className="text-xs text-emerald-800">
                      {lastCloudSyncAt
                        ? `Backed up online at ${new Date(lastCloudSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                        : 'Saved safely on this phone. IDs stay hidden.'}
                    </p>
                  </div>
                </div>

                {canCloudSync && (
                  <Button
                    fullWidth
                    size="lg"
                    variant="filled"
                    onClick={() => void onSyncToCloud!()}
                    disabled={busy}
                    icon={<Icon name="shield" size={18} />}
                  >
                    {busy ? 'Backing up…' : 'Back up online'}
                  </Button>
                )}

                {onExportEncryptedZip && hasBackupPassphrase && (
                  <Button
                    fullWidth
                    size="lg"
                    variant="tinted"
                    onClick={() => void onExportEncryptedZip()}
                    disabled={busy}
                    icon={<Icon name="download" size={18} />}
                  >
                    Download backup (.zip)
                  </Button>
                )}

                {!hasBackupPassphrase && onAddBackupPassphrase && (
                  <Button
                    fullWidth
                    variant="tinted"
                    onClick={() => { setPasswordOpen(v => !v); setLocalError(''); }}
                    disabled={busy}
                    icon={<Icon name="lock" size={16} />}
                  >
                    {passwordOpen ? 'Hide password' : 'Set backup password (for .zip files)'}
                  </Button>
                )}

                {passwordOpen && (
                  <div className="space-y-2.5 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] p-3.5">
                    {hasBackupPassphrase && (
                      <input
                        type="password"
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                        placeholder="Current password"
                        className="phase2-field min-h-11 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm outline-none"
                      />
                    )}
                    <input
                      type="password"
                      value={newPassword}
                      onChange={e => setNewPassword(e.target.value)}
                      placeholder={`New password (min. ${VAULT_MIN_PASSPHRASE_LENGTH} chars)`}
                      className="phase2-field min-h-11 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm outline-none"
                    />
                    <input
                      type="password"
                      value={confirmPassword}
                      onChange={e => setConfirmPassword(e.target.value)}
                      placeholder="Type it again"
                      className="phase2-field min-h-11 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm outline-none"
                    />
                    <Button fullWidth onClick={() => void handleSavePassword()} disabled={busy}>
                      {busy ? 'Saving…' : 'Save password'}
                    </Button>
                  </div>
                )}

                <div className="border-t border-[var(--color-hairline)] pt-2">
                  <button
                    type="button"
                    onClick={() => setMoreOpen(v => !v)}
                    className="w-full py-2 text-center text-xs font-semibold text-[var(--color-ink-secondary)]"
                  >
                    {moreOpen ? 'Hide more options' : 'More options'}
                  </button>

                  {moreOpen && (
                    <div className="mt-2 space-y-2">
                      {hasBackupPassphrase && onRotatePassphrase && (
                        <Button fullWidth variant="plain" onClick={() => setPasswordOpen(v => !v)} disabled={busy}>
                          Change password
                        </Button>
                      )}
                      {onRestoreBackupFile && (
                        <Button fullWidth variant="plain" onClick={() => setRestoreOpen(v => !v)} disabled={busy}>
                          Restore from backup file
                        </Button>
                      )}
                      {restoreOpen && onRestoreBackupFile && (
                        <div className="space-y-2 rounded-[var(--radius-md)] border border-[var(--color-hairline)] p-3">
                          <input
                            ref={fileInputRef}
                            type="file"
                            accept=".zip,.json,.nakshavault.json"
                            onChange={e => setRestoreFile(e.target.files?.[0] || null)}
                            className="block w-full text-xs"
                          />
                          <input
                            type="password"
                            value={restorePassword}
                            onChange={e => setRestorePassword(e.target.value)}
                            placeholder="Backup password"
                            className="phase2-field min-h-10 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-xs outline-none"
                          />
                          <Button size="sm" fullWidth onClick={() => void handleRestoreFile()} disabled={busy}>
                            Restore
                          </Button>
                        </div>
                      )}
                      <Button fullWidth variant="plain" onClick={() => void onPurgeExpired()} disabled={busy} icon={<Icon name="clock" size={16} />}>
                        Clean up drafts older than {retentionDays} days
                      </Button>
                      {hasBackupPassphrase && (
                        <Button fullWidth variant="plain" onClick={onLockVault} disabled={busy} icon={<Icon name="lock" size={16} />}>
                          Lock now
                        </Button>
                      )}
                      {consentActive && onRevokeConsent && (
                        <Button fullWidth variant="plain" onClick={() => void onRevokeConsent()} disabled={busy}>
                          Withdraw consent for folder {hlb}
                        </Button>
                      )}
                      {onOpenHlbWipe && (
                        <Button
                          fullWidth
                          variant="plain"
                          onClick={() => { onClose(); onOpenHlbWipe(); }}
                          disabled={busy}
                          className="text-[var(--color-danger)]"
                          icon={<Icon name="trash" size={16} />}
                        >
                          Delete family records in folder {hlb}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {(status === 'locked' || status === 'uninitialized') && (
              <div className="space-y-4">
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  {hasCloudVault && status === 'uninitialized'
                    ? 'Enter your saved secret code (or password) to bring back your families.'
                    : 'Enter your password or saved secret code to open your records on this phone.'}
                </p>

                <div className="flex rounded-full border border-[var(--color-hairline)] p-0.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => { setRestoreMode('code'); setLocalError(''); }}
                    className={`flex-1 rounded-full py-2 ${restoreMode === 'code' ? 'bg-[var(--color-accent)] text-white' : 'text-[var(--color-ink-secondary)]'}`}
                  >
                    Secret code
                  </button>
                  <button
                    type="button"
                    onClick={() => { setRestoreMode('password'); setLocalError(''); }}
                    className={`flex-1 rounded-full py-2 ${restoreMode === 'password' ? 'bg-[var(--color-accent)] text-white' : 'text-[var(--color-ink-secondary)]'}`}
                  >
                    Password
                  </button>
                </div>

                {restoreMode === 'code' ? (
                  <div className="space-y-2.5">
                    <input
                      type="text"
                      value={recoveryCode}
                      onChange={e => { setRecoveryCode(e.target.value); setLocalError(''); }}
                      placeholder="NB27-XXXX-XXXX-…"
                      className="phase2-field min-h-12 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 font-mono text-xs outline-none"
                    />
                    <input
                      type="password"
                      value={newPassword}
                      onChange={e => setNewPassword(e.target.value)}
                      placeholder={`New password (min. ${VAULT_MIN_PASSPHRASE_LENGTH} chars)`}
                      className="phase2-field min-h-11 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm outline-none"
                    />
                    <input
                      type="password"
                      value={confirmPassword}
                      onChange={e => setConfirmPassword(e.target.value)}
                      placeholder="Type it again"
                      className="phase2-field min-h-11 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm outline-none"
                    />
                  </div>
                ) : (
                  <input
                    type="password"
                    value={password}
                    onChange={e => { setPassword(e.target.value); setLocalError(''); }}
                    placeholder="Enter your password"
                    className="phase2-field min-h-12 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 text-sm outline-none"
                  />
                )}

                <Button
                  fullWidth
                  size="lg"
                  disabled={busy}
                  onClick={() => void (hasCloudVault && status === 'uninitialized' ? handleRestoreCloud() : handleUnlockLocal())}
                >
                  {busy ? 'Opening…' : 'Open records'}
                </Button>

                {status === 'locked' && (
                  <div className="border-t border-[var(--color-hairline)] pt-3">
                    {!confirmReset ? (
                      <button
                        type="button"
                        onClick={() => setConfirmReset(true)}
                        className="w-full text-center text-xs font-semibold text-[var(--color-ink-tertiary)] underline"
                      >
                        Lost your code? Start fresh on this phone
                      </button>
                    ) : (
                      <div className="space-y-2 rounded-[var(--radius-md)] bg-rose-50 p-3">
                        <p className="text-xs text-rose-800">
                          This clears old drafts on this phone only. Your household credits stay safe on your account.
                        </p>
                        <div className="grid grid-cols-2 gap-2">
                          <Button size="sm" variant="plain" onClick={() => setConfirmReset(false)}>Cancel</Button>
                          <Button size="sm" onClick={() => void onResetVault()} className="!bg-rose-600">Start fresh</Button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Sheet>
  );
}
