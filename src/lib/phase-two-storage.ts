import {
  emptyPhaseTwoState,
  normalizeHlb,
  PHASE_TWO_PLAN,
  type ConsentRecord,
  type FamilyRecord,
  type HlbEntitlement,
  type PhaseTwoState,
} from './phase-two';
import { sanitizeStateForStorage } from './phase-two-privacy';

const LEGACY_PLAINTEXT_PREFIX = 'nakshabot_phase2_v1';

export function phaseTwoStorageKey(userId?: string | null): string {
  return `${LEGACY_PLAINTEXT_PREFIX}_${userId || 'guest'}`;
}

/**
 * Returns true if legacy unencrypted Phase 2 data still exists in localStorage
 * and needs to be migrated into the encrypted IndexedDB vault and wiped.
 */
export function hasLegacyPlaintextState(userId?: string | null): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(window.localStorage.getItem(phaseTwoStorageKey(userId)));
  } catch {
    return false;
  }
}

/**
 * Reads and normalizes legacy plaintext localStorage state (used strictly for
 * one-time migration into the AES-256-GCM vault).
 */
export function loadLegacyPlaintextState(userId?: string | null): PhaseTwoState {
  if (typeof window === 'undefined') return emptyPhaseTwoState();
  try {
    const raw = window.localStorage.getItem(phaseTwoStorageKey(userId));
    if (!raw) return emptyPhaseTwoState();
    const parsed = JSON.parse(raw) as Partial<PhaseTwoState>;
    return normalisePhaseTwoState(parsed);
  } catch {
    return emptyPhaseTwoState();
  }
}

export function normalisePhaseTwoState(parsed: Partial<PhaseTwoState> | null | undefined): PhaseTwoState {
  if (!parsed || typeof parsed !== 'object') return emptyPhaseTwoState();
  const families = Array.isArray(parsed.families)
    ? parsed.families.filter(isFamilyRecord).map(normaliseFamily)
    : [];
  const entitlements: Record<string, HlbEntitlement> = {};
  if (parsed.entitlements && typeof parsed.entitlements === 'object') {
    for (const [rawHlb, value] of Object.entries(parsed.entitlements)) {
      const key = normalizeHlb(rawHlb) || rawHlb;
      const norm = normaliseEntitlement(value);
      const existing = entitlements[key];
      entitlements[key] = existing
        ? {
          ...existing,
          id: norm.id || existing.id,
          trialUsed: Math.max(existing.trialUsed, norm.trialUsed),
          trialLimit: Math.max(existing.trialLimit, norm.trialLimit),
          paidCredits: Math.max(existing.paidCredits, norm.paidCredits),
          paidCreditsUsed: Math.max(existing.paidCreditsUsed ?? 0, norm.paidCreditsUsed ?? 0),
          packsPurchased: Math.max(existing.packsPurchased ?? 0, norm.packsPurchased ?? 0),
          paid: existing.paid || norm.paid,
          paymentStatus: norm.paid ? 'paid' : (existing.paymentStatus || norm.paymentStatus),
          updatedAt: norm.updatedAt > existing.updatedAt ? norm.updatedAt : existing.updatedAt,
        }
        : norm;
    }
  }
  const consents: Record<string, ConsentRecord> = {};
  if (parsed.consents && typeof parsed.consents === 'object') {
    for (const [rawHlb, value] of Object.entries(parsed.consents)) {
      if (!value || typeof value !== 'object') continue;
      const key = normalizeHlb(rawHlb) || rawHlb;
      consents[key] = { ...(value as ConsentRecord), hlb: key };
    }
  }
  return { families, entitlements, consents };
}

/**
 * Legacy helper retained for compatibility; returns an empty state so family
 * PII is never loaded silently from unencrypted storage without vault setup.
 */
export function loadPhaseTwoState(_userId?: string | null): PhaseTwoState {
  return emptyPhaseTwoState();
}

/**
 * Plaintext persistence to localStorage is intentionally disabled in Step 2.
 * All Phase 2 records are stored exclusively inside the AES-256-GCM IndexedDB vault.
 */
export function persistPhaseTwoState(_state: PhaseTwoState, _userId?: string | null): boolean {
  return false;
}

export function clearPhaseTwoState(userId?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(phaseTwoStorageKey(userId));
  } catch {
    // ignore storage errors
  }
}

function normaliseFamily(family: FamilyRecord): FamilyRecord {
  const normalizedHlb = normalizeHlb(family.hlb) || family.hlb;
  return {
    ...family,
    hlb: normalizedHlb,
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
    paidCreditsUsed: typeof record.paidCreditsUsed === 'number' && record.paidCreditsUsed >= 0 ? record.paidCreditsUsed : 0,
    packsPurchased: typeof record.packsPurchased === 'number' && record.packsPurchased >= 0 ? record.packsPurchased : 0,
    paid: Boolean(record.paid),
    paymentStatus: typeof record.paymentStatus === 'string' ? record.paymentStatus : (record.paid ? 'paid' : 'trial'),
    updatedAt: record.updatedAt || new Date().toISOString(),
  };
}

function isFamilyRecord(value: unknown): value is FamilyRecord {
  if (!value || typeof value !== 'object') return false;
  const family = value as Partial<FamilyRecord>;
  return typeof family.id === 'string' && typeof family.hlb === 'string' && Array.isArray(family.members);
}

/**
 * Fallback redacted JSON export (never includes full Aadhaar or unmasked IDs).
 * Prefer encrypted vault backups via buildEncryptedBackupEnvelope + downloadEncryptedBackupFile.
 */
export function downloadPhaseTwoBackup(state: PhaseTwoState, hlb?: string): void {
  const sanitized = sanitizeStateForStorage(state, false);
  const normalizedHlb = hlb ? normalizeHlb(hlb) : undefined;
  const records = normalizedHlb
    ? sanitized.families.filter(family => normalizeHlb(family.hlb) === normalizedHlb)
    : sanitized.families;
  const payload = {
    product: 'NakshaBot Phase 2',
    exportedAt: new Date().toISOString(),
    plan: PHASE_TWO_PLAN,
    records,
    entitlement: normalizedHlb ? sanitized.entitlements[normalizedHlb] : undefined,
    note: 'Redacted export: full Aadhaar and sensitive identifiers are masked by policy.',
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `nakshabot-phase2-redacted${normalizedHlb ? `-hlb-${normalizedHlb}` : ''}-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
