import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import { PHASE_TWO_PLAN, trialRemaining, type HlbEntitlement } from '../../lib/phase-two';

interface PlanSheetProps {
  open: boolean;
  hlb: string;
  entitlement: HlbEntitlement;
  isSignedIn: boolean;
  message?: string;
  onClose: () => void;
  onStartTrial: () => void;
  onPay: () => void;
}

export default function PlanSheet({ open, hlb, entitlement, isSignedIn, message, onClose, onStartTrial, onPay }: PlanSheetProps) {
  return (
    <Sheet open={open} onClose={onClose} title="Phase 2 plans" maxWidth="lg" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
      <div className="phase2-sheet-content space-y-5">
        <div className="phase2-plan-hero rounded-[var(--radius-xl)] p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-accent)]">Household scan pack · HLB {hlb}</p>
              <div className="mt-2 flex items-end gap-1"><span className="text-4xl font-extrabold tracking-[-0.04em]">₹{PHASE_TWO_PLAN.priceInr}</span><span className="pb-1 text-xs text-[var(--color-ink-secondary)]">one time</span></div>
            </div>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-[var(--color-accent)] shadow-sm"><Icon name="plan" size={21} /></span>
          </div>
          <p className="mt-3 text-sm font-semibold">{PHASE_TWO_PLAN.householdScans} household scans, organised for one HLB</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">Includes document review, member editing and an accountable save history. Up to {PHASE_TWO_PLAN.membersPerHousehold} members per household.</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="phase2-panel p-4">
            <p className="text-2xl font-extrabold tracking-[-0.04em] text-[var(--color-ink)]">{PHASE_TWO_PLAN.trialHouseholdsPerHlb}</p>
            <p className="mt-1 text-xs font-semibold text-[var(--color-ink-secondary)]">free households per HLB</p>
            <p className="mt-2 text-[10px] leading-relaxed text-[var(--color-ink-tertiary)]">{trialRemaining(entitlement)} remaining</p>
          </div>
          <div className="phase2-panel p-4">
            <p className="text-2xl font-extrabold tracking-[-0.04em] text-[var(--color-ink)]">{entitlement.paidCredits}</p>
            <p className="mt-1 text-xs font-semibold text-[var(--color-ink-secondary)]">paid scans available</p>
            <p className="mt-2 text-[10px] leading-relaxed text-[var(--color-ink-tertiary)]">{entitlement.paid ? 'Pack unlocked' : 'Pay to unlock'}</p>
          </div>
        </div>

        <div className="space-y-3">
          <PlanPoint icon="scan" title="Scan and organise" text="Turn document images into reviewable family member drafts." />
          <PlanPoint icon="shield" title="Accountable records" text="Keep document numbers, edits and save history attached to the HLB." />
          <PlanPoint icon="users" title="A clear family tree" text="See the head first, then relatives in relationship and age order." />
        </div>

        {message && <p role="status" className="rounded-[var(--radius-md)] bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">{message}</p>}

        <div className="space-y-2">
          <Button fullWidth onClick={onPay} icon={<Icon name="lock" size={17} />}>
            {isSignedIn ? `Pay ₹${PHASE_TWO_PLAN.priceInr} securely` : 'Sign in to continue to payment'}
          </Button>
          {trialRemaining(entitlement) > 0 && <Button fullWidth variant="tinted" onClick={onStartTrial} icon={<Icon name="sparkles" size={16} />}>
            Start with {PHASE_TWO_PLAN.trialHouseholdsPerHlb} free households · up to {PHASE_TWO_PLAN.membersPerHousehold} members each
          </Button>}
          {!isSignedIn && <p className="text-center text-[11px] text-[var(--color-ink-tertiary)]">You can explore the trial without entering payment details. <a href="/sign-in" className="font-bold text-[var(--color-accent)]">Sign in</a></p>}
        </div>
        <p className="text-center text-[10px] leading-relaxed text-[var(--color-ink-tertiary)]">Scan credits are added only after the payment provider confirms the payment. No card details are collected in this sheet.</p>
      </div>
    </Sheet>
  );
}

function PlanPoint({ icon, title, text }: { icon: 'scan' | 'shield' | 'users'; title: string; text: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="phase2-icon-tile h-8 w-8 shrink-0"><Icon name={icon} size={16} /></span>
      <div><p className="text-xs font-bold text-[var(--color-ink)]">{title}</p><p className="mt-0.5 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">{text}</p></div>
    </div>
  );
}
