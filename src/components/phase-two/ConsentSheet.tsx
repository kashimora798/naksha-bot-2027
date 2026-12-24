import { useEffect, useState, type ReactNode } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import {
  formatInrFromPaise,
  PHASE_TWO_PLAN,
  type ConsentAcknowledgements,
  type PhaseTwoPlanConfig,
} from '../../lib/phase-two';

interface ConsentSheetProps {
  open: boolean;
  hlb: string;
  plan?: PhaseTwoPlanConfig;
  defaultRetentionDays?: number;
  realScansEnabled?: boolean;
  onClose: () => void;
  onConsent: (payload: {
    retentionDays: number;
    acknowledgements: ConsentAcknowledgements;
    respondentConsentConfirmed: boolean;
  }) => void;
}

const RETENTION_OPTIONS = [7, 14, 30, 90];

export default function ConsentSheet({
  open,
  hlb,
  plan = PHASE_TWO_PLAN,
  defaultRetentionDays = 30,
  realScansEnabled = false,
  onClose,
  onConsent,
}: ConsentSheetProps) {
  const [ackPurpose, setAckPurpose] = useState(false);
  const [ackVault, setAckVault] = useState(false);
  const [ackSensitiveIds, setAckSensitiveIds] = useState(false);
  const [ackRetention, setAckRetention] = useState(false);
  const [respondentConsent, setRespondentConsent] = useState(false);
  const [retentionDays, setRetentionDays] = useState(defaultRetentionDays);

  useEffect(() => {
    if (!open) {
      setAckPurpose(false);
      setAckVault(false);
      setAckSensitiveIds(false);
      setAckRetention(false);
      setRespondentConsent(false);
    } else {
      setRetentionDays(defaultRetentionDays || 30);
    }
  }, [open, defaultRetentionDays]);

  const allChecked =
    ackPurpose && ackVault && ackSensitiveIds && ackRetention && respondentConsent;

  const handleConfirm = () => {
    if (!allChecked) return;
    onConsent({
      retentionDays,
      acknowledgements: {
        purposeArrangementNotVerification: ackPurpose,
        onDeviceOcrAndVaultEncryption: ackVault,
        sensitiveIdsRedactedByDefault: ackSensitiveIds,
        revocableAndRetentionBound: ackRetention,
      },
      respondentConsentConfirmed: respondentConsent,
    });
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Informed consent & safeguards"
      maxWidth="lg"
      className="phase2-sheet"
      panelClassName="phase2-sheet-panel"
      closeIcon={<Icon name="close" size={18} />}
    >
      <div className="phase2-sheet-content space-y-5">
        <div className="phase2-soft-panel flex items-start gap-3 p-4">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-[var(--color-accent)] shadow-sm">
            <Icon name="shield" size={20} />
          </span>
          <div>
            <h3 className="text-sm font-bold text-[var(--color-ink)]">Explicit consent & technical safeguards</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
              Phase 2 is for scanning and arranging information into family drafts — it does not verify identity or authenticate documents. Consent is recorded per HLB, can be revoked anytime, and is paired with AES-256-GCM vault encryption and automatic sensitive-ID masking.
            </p>
          </div>
        </div>

        {!realScansEnabled && (
          <div className="rounded-[var(--radius-md)] border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900">
            <strong>Sandbox & synthetic preview mode:</strong> Live household document photo capture stays paused until the authoritative 40-question schema, synthetic test fixtures, and approved consent/retention policy are enabled. You can still test the encrypted vault and sample drafts now.
          </div>
        )}

        <div className="space-y-3 text-sm text-[var(--color-ink-secondary)]">
          <ConsentPoint icon="scan" title="Information arrangement only">
            OCR runs on your device and turns text into editable suggestions. You review and correct every field before saving.
          </ConsentPoint>
          <ConsentPoint icon="lock" title="Encrypted local vault & masked IDs">
            Drafts are encrypted with AES-256-GCM inside IndexedDB. Full Aadhaar, voter ID, passport, licence, and bank account numbers are masked in records and exports by default. Scanned photos show them as printed; they are encrypted, stay on this phone, and are deleted with the family.
          </ConsentPoint>
          <ConsentPoint icon="hlb" title={`HLB ${hlb || '—'} · Revocable & retention-bound`}>
            Consent is scoped to HLB {hlb || '—'}. You can revoke consent, lock the vault, or wipe local records at any time from the Vault sheet.
          </ConsentPoint>
        </div>

        <div className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-tertiary)]">Allowance & retention</p>
              <p className="mt-1 text-sm font-bold text-[var(--color-ink)]">
                {plan.trialHouseholdsPerHlb} free households per HLB · {formatInrFromPaise(plan.pricePaise)} / {plan.householdScans} scans
              </p>
            </div>
            <span className="rounded-full bg-white px-3 py-1 text-xs font-bold text-[var(--color-accent)]">Revocable</span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold text-[var(--color-ink-secondary)]">Auto-purge drafts after:</span>
            {RETENTION_OPTIONS.map(days => (
              <button
                key={days}
                type="button"
                onClick={() => setRetentionDays(days)}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                  retentionDays === days
                    ? 'border-[var(--color-accent)] bg-white text-[var(--color-accent)]'
                    : 'border-[var(--color-hairline)] text-[var(--color-ink-secondary)]'
                }`}
              >
                {days} days
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5">
          <ConsentCheckbox
            checked={ackPurpose}
            onChange={setAckPurpose}
            text="I understand Phase 2 is only for scanning and arranging information, not identity or document verification."
          />
          <ConsentCheckbox
            checked={ackVault}
            onChange={setAckVault}
            text="I understand OCR runs on my device and household drafts are stored locally inside my AES-256-GCM encrypted vault."
          />
          <ConsentCheckbox
            checked={ackSensitiveIds}
            onChange={setAckSensitiveIds}
            text="I understand full Aadhaar and other sensitive identifiers are masked in records and exports unless explicitly authorized by policy, and that the encrypted photos on this phone still show them."
          />
          <ConsentCheckbox
            checked={ackRetention}
            onChange={setAckRetention}
            text={`I choose a ${retentionDays}-day local retention window for HLB ${hlb || '—'} and know I can revoke this consent and wipe local records anytime.`}
          />
          <ConsentCheckbox
            checked={respondentConsent}
            onChange={setRespondentConsent}
            text="Before recording any real household details, I will obtain informed consent from the respondent and review every field for accuracy."
          />
        </div>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="plain" onClick={onClose}>Not now</Button>
          <Button onClick={handleConfirm} disabled={!allChecked} icon={<Icon name="arrow-right" size={17} />} iconPosition="right">
            Record consent & continue
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

function ConsentCheckbox({
  checked,
  onChange,
  text,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  text: string;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-md)] border border-[var(--color-hairline)] p-3 transition-colors hover:bg-[var(--color-surface-2)]">
      <input
        type="checkbox"
        checked={checked}
        onChange={event => onChange(event.target.checked)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
      />
      <span className="text-xs leading-relaxed text-[var(--color-ink)]">{text}</span>
    </label>
  );
}

function ConsentPoint({ icon, title, children }: { icon: 'scan' | 'edit' | 'lock' | 'hlb'; title: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--color-surface-2)] text-[var(--color-accent)]">
        <Icon name={icon} size={15} />
      </span>
      <div>
        <p className="font-semibold text-[var(--color-ink)]">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed">{children}</p>
      </div>
    </div>
  );
}
