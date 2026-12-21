import { useEffect, useState, type ReactNode } from 'react';
import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import { PHASE_TWO_PLAN } from '../../lib/phase-two';

interface ConsentSheetProps {
  open: boolean;
  hlb: string;
  onClose: () => void;
  onConsent: () => void;
}

export default function ConsentSheet({ open, hlb, onClose, onConsent }: ConsentSheetProps) {
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!open) setChecked(false);
  }, [open]);

  return (
    <Sheet open={open} onClose={onClose} title="Before we begin Phase 2" maxWidth="lg" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
      <div className="phase2-sheet-content space-y-5">
        <div className="phase2-soft-panel flex items-start gap-3 p-4">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white text-[var(--color-accent)] shadow-sm">
            <Icon name="shield" size={20} />
          </span>
          <div>
            <h3 className="text-sm font-bold text-[var(--color-ink)]">Your consent comes first</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
              Phase 2 organises family details from your documents. Nothing is added to a household until you agree.
            </p>
          </div>
        </div>

        <div className="space-y-3 text-sm text-[var(--color-ink-secondary)]">
          <ConsentPoint icon="scan" title="Scan with your permission">
            You choose which document image to scan. OCR runs in your browser; the image is not sent to our document API.
          </ConsentPoint>
          <ConsentPoint icon="edit" title="Review before saving">
            Names, dates, relationships, occupation and identification numbers are suggestions until you check and edit them.
          </ConsentPoint>
          <ConsentPoint icon="lock" title="Sensitive information">
            Family details and identity numbers are private. Keep your device and account access safe, and share backups carefully.
          </ConsentPoint>
          <ConsentPoint icon="hlb" title={`HLB ${hlb || '—'} workspace`}>
            Records and scan usage are tracked separately for each selected HLB.
          </ConsentPoint>
        </div>

        <div className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface-2)] p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-tertiary)]">Your starting allowance</p>
              <p className="mt-1 text-sm font-bold text-[var(--color-ink)]">{PHASE_TWO_PLAN.trialHouseholdsPerHlb} free households per HLB · up to {PHASE_TWO_PLAN.membersPerHousehold} members each</p>
            </div>
            <span className="rounded-full bg-white px-3 py-1 text-xs font-bold text-[var(--color-accent)]">Free to try</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
            After the trial, a ₹{PHASE_TWO_PLAN.priceInr} pack provides {PHASE_TWO_PLAN.householdScans} household scans and an accountable review history for the selected HLB.
          </p>
        </div>

        <label className="flex cursor-pointer items-start gap-3 rounded-[var(--radius-md)] border border-[var(--color-hairline)] p-3.5 transition-colors hover:bg-[var(--color-surface-2)]">
          <input
            type="checkbox"
            checked={checked}
            onChange={event => setChecked(event.target.checked)}
            className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-accent)]"
          />
          <span className="text-sm leading-relaxed text-[var(--color-ink)]">
            I consent to scan documents and save the family details I review in this workspace.
          </span>
        </label>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="plain" onClick={onClose}>Not now</Button>
          <Button onClick={onConsent} disabled={!checked} icon={<Icon name="arrow-right" size={17} />} iconPosition="right">
            I consent — continue
          </Button>
        </div>
      </div>
    </Sheet>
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
