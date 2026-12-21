import {
  emptyPhaseTwoState,
  PHASE_TWO_PLAN,
  type FamilyRecord,
  type HlbEntitlement,
  type PhaseTwoState,
} from './phase-two';

const PREFIX = 'nakshabot_phase2_v1';

export function phaseTwoStorageKey(userId?: string | null): string {
  return `${PREFIX}_${userId || 'guest'}`;
}

export function loadPhaseTwoState(userId?: string | null): PhaseTwoState {
  if (typeof window === 'undefined') return emptyPhaseTwoState();
  try {
    const raw = window.localStorage.getItem(phaseTwoStorageKey(userId));
    if (!raw) return emptyPhaseTwoState();
    const parsed = JSON.parse(raw) as Partial<PhaseTwoState>;
    const families = Array.isArray(parsed.families)
      ? parsed.families.filter(isFamilyRecord).map(normaliseFamily)
      : [];
    const entitlements = parsed.entitlements && typeof parsed.entitlements === 'object'
      ? Object.fromEntries(Object.entries(parsed.entitlements).map(([hlb, value]) => [hlb, normaliseEntitlement(value)]))
      : {};
    return {
      families,
      entitlements,
      consents: parsed.consents && typeof parsed.consents === 'object' ? parsed.consents : {},
    };
  } catch {
    return emptyPhaseTwoState();
  }
}

export function persistPhaseTwoState(state: PhaseTwoState, userId?: string | null): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(phaseTwoStorageKey(userId), JSON.stringify(state));
    return true;
  } catch (error) {
    console.warn('Phase 2 records could not be saved on this device', error);
    return false;
  }
}

export function clearPhaseTwoState(userId?: string | null): void {
  if (typeof window === 'undefined') return;
  window.localStorage.removeItem(phaseTwoStorageKey(userId));
}

function normaliseFamily(family: FamilyRecord): FamilyRecord {
  return {
    ...family,
    name: family.name || 'New household',
    headMemberId: family.headMemberId || family.members[0]?.id || '',
    members: family.members.filter(member => member && typeof member === 'object').map(member => ({
      ...member,
      fields: member.fields && typeof member.fields === 'object' ? member.fields : {},
    })),
    documents: Array.isArray(family.documents) ? family.documents : [],
    audit: Array.isArray(family.audit) ? family.audit : [],
    status: family.status === 'reviewed' ? 'reviewed' : 'draft',
  };
}

function normaliseEntitlement(value: unknown): HlbEntitlement {
  const record = value && typeof value === 'object' ? value as Partial<HlbEntitlement> : {};
  return {
    id: typeof record.id === 'string' ? record.id : undefined,
    trialUsed: typeof record.trialUsed === 'number' && record.trialUsed >= 0 ? record.trialUsed : 0,
    trialLimit: typeof record.trialLimit === 'number' && record.trialLimit >= 0 ? record.trialLimit : 10,
    paidCredits: typeof record.paidCredits === 'number' && record.paidCredits >= 0 ? record.paidCredits : 0,
    paid: Boolean(record.paid),
    updatedAt: record.updatedAt || new Date().toISOString(),
  };
}

function isFamilyRecord(value: unknown): value is FamilyRecord {
  if (!value || typeof value !== 'object') return false;
  const family = value as Partial<FamilyRecord>;
  return typeof family.id === 'string' && typeof family.hlb === 'string' && Array.isArray(family.members);
}

export function downloadPhaseTwoBackup(state: PhaseTwoState, hlb?: string): void {
  const records = hlb ? state.families.filter(family => family.hlb === hlb) : state.families;
  const payload = {
    product: 'NakshaBot Phase 2',
    exportedAt: new Date().toISOString(),
    plan: PHASE_TWO_PLAN,
    records,
    entitlement: hlb ? state.entitlements[hlb] : undefined,
    note: 'Backup contains sensitive family information. Store it safely.',
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `nakshabot-phase2${hlb ? `-hlb-${hlb}` : ''}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
