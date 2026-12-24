import { Button, Sheet } from '../ui';
import { Icon } from './Icons';
import {
  formatInrFromPaise,
  PHASE_TWO_PLAN,
  type HlbEntitlement,
  type PhaseTwoPlanConfig,
} from '../../lib/phase-two';

interface PlanSheetProps {
  open: boolean;
  hlb: string;
  entitlement: HlbEntitlement;
  accountTrialUsed?: number;
  accountTrialLimit?: number;
  plan?: PhaseTwoPlanConfig;
  isSignedIn: boolean;
  paying?: boolean;
  verifying?: boolean;
  pendingOrderId?: string | null;
  signInHref?: string;
  message?: string;
  onClose: () => void;
  onStartTrial: () => void;
  onPay: () => void;
  onRetryVerify?: () => void;
}

export default function PlanSheet({
  open,
  hlb,
  entitlement,
  accountTrialUsed,
  accountTrialLimit,
  plan = PHASE_TWO_PLAN,
  isSignedIn,
  paying = false,
  verifying = false,
  pendingOrderId = null,
  signInHref = '/sign-in?returnTo=%2Fphase-two',
  message,
  onClose,
  onStartTrial,
  onPay,
  onRetryVerify,
}: PlanSheetProps) {
  const priceLabel = formatInrFromPaise(plan.pricePaise);
  const packsCount = entitlement.packsPurchased ?? (entitlement.paid ? 1 : 0);
  const sharedLimit = accountTrialLimit ?? plan.trialHouseholdsPerHlb;
  const sharedUsed = accountTrialUsed ?? entitlement.trialUsed;
  const freeLeft = entitlement.trialLimit <= 0 ? 0 : Math.max(0, sharedLimit - sharedUsed);
  const payLabel = !isSignedIn
    ? 'Sign in to continue to payment'
    : paying
      ? 'Opening Cashfree sandbox…'
      : entitlement.paid
        ? `Add ${plan.householdScans} more households · ${priceLabel}`
        : `Pay ${priceLabel} securely`;

  return (
    <Sheet open={open} onClose={onClose} title="Plans" maxWidth="lg" className="phase2-sheet" panelClassName="phase2-sheet-panel" closeIcon={<Icon name="close" size={18} />}>
      <div className="phase2-sheet-content space-y-5">
        <div className="phase2-plan-hero rounded-[var(--radius-xl)] p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-widest text-[var(--color-accent)]">
                {plan.displayName} · Folder {hlb}
              </p>
              <div className="mt-2 flex items-end gap-1">
                <span className="text-4xl font-extrabold tracking-[-0.04em]">{priceLabel}</span>
                <span className="pb-1 text-xs text-[var(--color-ink-secondary)]">per {plan.householdScans} households</span>
              </div>
            </div>
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-[var(--color-accent)] shadow-sm"><Icon name="plan" size={21} /></span>
          </div>
          <p className="mt-3 text-sm font-semibold">{plan.householdScans} households, organised in folder {hlb}</p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--color-ink-secondary)]">
            1 household credit covers up to {plan.membersPerHousehold} distinct people (even if you scan multiple documents per person). Top-up packs add +{plan.householdScans} households anytime.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="phase2-panel p-4">
            <p className="text-2xl font-extrabold tracking-[-0.04em] text-[var(--color-ink)]">{sharedLimit}</p>
            <p className="mt-1 text-xs font-semibold text-[var(--color-ink-secondary)]">free households total (all 3 folders)</p>
            <p className="mt-2 text-[10px] leading-relaxed text-[var(--color-ink-tertiary)]">{freeLeft} remaining</p>
          </div>
          <div className="phase2-panel p-4">
            <p className="text-2xl font-extrabold tracking-[-0.04em] text-[var(--color-ink)]">{entitlement.paidCredits}</p>
            <p className="mt-1 text-xs font-semibold text-[var(--color-ink-secondary)]">paid households available</p>
            <p className="mt-2 text-[10px] leading-relaxed text-[var(--color-ink-tertiary)]">
              {packsCount > 0 ? `${packsCount} pack${packsCount === 1 ? '' : 's'} unlocked` : 'Pay to unlock'}
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <PlanPoint icon="scan" title="Scan and arrange information" text="Turn document images into reviewable family member drafts. NakshaBot arranges information and does not verify identity or documents." />
          <PlanPoint icon="shield" title="Accountable records" text="Keep edits and save history attached to the selected folder with server-confirmed scan credits." />
          <PlanPoint icon="users" title="A clear family tree" text="See everyone by generation or by age, with the head of the family marked." />
        </div>

        {message && <p role="status" className="rounded-[var(--radius-md)] bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">{message}</p>}

        <div className="space-y-2">
          <Button fullWidth onClick={onPay} disabled={paying || verifying} icon={<Icon name="lock" size={17} />}>
            {payLabel}
          </Button>
          {pendingOrderId && onRetryVerify && isSignedIn && (
            <Button fullWidth variant="tinted" onClick={onRetryVerify} disabled={verifying} icon={<Icon name="check" size={16} />}>
              {verifying ? 'Checking payment status…' : 'Retry payment verification'}
            </Button>
          )}
          {freeLeft > 0 && (
            <Button fullWidth variant="tinted" onClick={onStartTrial} icon={<Icon name="sparkles" size={16} />}>
              Start with {freeLeft} free household{freeLeft === 1 ? '' : 's'} · up to {plan.membersPerHousehold} people each
            </Button>
          )}
          {!isSignedIn && (
            <p className="text-center text-[11px] text-[var(--color-ink-tertiary)]">
              You can explore the trial without entering payment details.{' '}
              <a href={signInHref} className="font-bold text-[var(--color-accent)]">Sign in</a>
            </p>
          )}
        </div>
        <p className="text-center text-[10px] leading-relaxed text-[var(--color-ink-tertiary)]">
          Scan credits are added only after Cashfree confirms the exact order amount on our server. No card details are collected in this sheet.
        </p>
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
