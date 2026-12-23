import { useEffect, useState } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import { normalizeHlb } from '../../lib/phase-two';

interface HlbWipeSheetProps {
  open: boolean;
  hlb: string;
  householdCount: number;
  memberCount: number;
  documentCount: number;
  isSignedIn: boolean;
  busy?: boolean;
  error?: string;
  onClose: () => void;
  onExportZipFirst?: () => Promise<void>;
  onConfirmWipe: () => Promise<void>;
}

/**
 * Double-confirmed full HLB wipe modal.
 * Displays strictly PII-free aggregate counts only (zero names, zero IDs, zero phones)
 * and requires BOTH exact HLB code typing AND an explicit permanent-erasure acknowledgement.
 */
export default function HlbWipeSheet({
  open,
  hlb,
  householdCount,
  memberCount,
  documentCount,
  isSignedIn,
  busy = false,
  error = '',
  onClose,
  onExportZipFirst,
  onConfirmWipe,
}: HlbWipeSheetProps) {
  const expectedCode = normalizeHlb(hlb) || hlb.trim();
  const [typedCode, setTypedCode] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [backupDone, setBackupDone] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTypedCode('');
    setAcknowledged(false);
    setBackupDone(false);
  }, [open, hlb]);

  const codeMatches = normalizeHlb(typedCode) === expectedCode && expectedCode.length > 0;
  const canConfirm = codeMatches && acknowledged && !busy;

  const handleBackupFirst = async () => {
    if (!onExportZipFirst) return;
    await onExportZipFirst();
    setBackupDone(true);
  };

  return (
    <Sheet
      open={open}
      onClose={busy ? () => {} : onClose}
      title={`Wipe all data for HLB ${expectedCode}`}
      maxWidth="md"
      className="phase2-sheet"
      panelClassName="phase2-sheet-panel"
      closeIcon={<Icon name="close" size={18} />}
    >
      <div className="space-y-4">
        <p className="text-xs text-[var(--color-ink-secondary)]">
          Double-confirmed permanent deletion of local and synced Phase 2 records for this HLB.
        </p>
        <div className="rounded-[var(--radius-md)] border border-rose-200 bg-rose-50 p-3.5 text-xs leading-relaxed text-rose-900">
          <p className="font-bold">Permanent HLB wipe — cannot be undone</p>
          <p className="mt-1">
            This will permanently erase all Phase 2 records stored under <strong>HLB {expectedCode}</strong>:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-4 text-[11px]">
            <li>
              <strong>{householdCount}</strong> household{householdCount === 1 ? '' : 's'},{' '}
              <strong>{memberCount}</strong> member card{memberCount === 1 ? '' : 's'}, and{' '}
              <strong>{documentCount}</strong> attached document{documentCount === 1 ? '' : 's'} from this device&apos;s encrypted IndexedDB vault.
            </li>
            <li>Local per-HLB consent record for HLB {expectedCode}.</li>
            {isSignedIn && (
              <li>Remote encrypted ciphertext rows for HLB {expectedCode} in cloud sync storage.</li>
            )}
          </ul>
          <p className="mt-2 text-[11px] font-semibold text-rose-800">
            Other HLBs and your account&apos;s paid household scan credits are NOT affected.
          </p>
        </div>

        {onExportZipFirst && householdCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-3">
            <div className="text-[11px] text-[var(--color-ink-secondary)]">
              <p className="font-bold text-[var(--color-ink)]">Recommended before wiping</p>
              <p className="mt-0.5">Save an AES-256-GCM encrypted HLB backup (.zip) to restore later if needed.</p>
            </div>
            <Button
              size="sm"
              variant="tinted"
              disabled={busy}
              onClick={() => void handleBackupFirst()}
              icon={<Icon name={backupDone ? 'check' : 'download'} size={14} />}
            >
              {backupDone ? 'Backup saved' : 'Export .zip first'}
            </Button>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <label htmlFor="hlb-wipe-code-input" className="block text-xs font-bold text-[var(--color-ink)]">
              1. Type <span className="rounded bg-[var(--color-surface-2)] px-1.5 py-0.5 font-mono text-[var(--color-danger)]">{expectedCode}</span> to confirm the HLB code
            </label>
            <input
              id="hlb-wipe-code-input"
              type="text"
              value={typedCode}
              onChange={e => setTypedCode(e.target.value)}
              placeholder={`Enter ${expectedCode}`}
              autoComplete="off"
              className="phase2-field mt-1.5 min-h-11 w-full rounded-[var(--radius-md)] border bg-[var(--color-surface)] px-3 font-mono text-sm outline-none focus:ring-2 focus:ring-rose-500"
            />
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--color-hairline)] p-3 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={e => setAcknowledged(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-rose-600"
            />
            <span>
              2. I confirm that I want to permanently wipe all Phase 2 households, documents, and consent for{' '}
              <strong>HLB {expectedCode}</strong>{isSignedIn ? ' from this device and encrypted cloud storage' : ' from this device'}.
            </span>
          </label>
        </div>

        {error && (
          <div role="alert" className="rounded-[var(--radius-md)] border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
            {error}
          </div>
        )}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <Button variant="plain" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            onClick={() => void onConfirmWipe()}
            disabled={!canConfirm}
            className="!bg-rose-600 hover:!bg-rose-700 disabled:!opacity-50"
            icon={<Icon name="trash" size={16} />}
          >
            {busy ? 'Wiping HLB data…' : `Permanently wipe HLB ${expectedCode}`}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
