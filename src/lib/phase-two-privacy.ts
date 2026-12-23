import type { FamilyMember, FamilyRecord, PhaseTwoDocument, PhaseTwoState } from './phase-two';

/**
 * Fields that hold government-issued or financial identifiers.
 * Full values are masked/excluded from storage and exports unless an approved
 * retention policy explicitly authorizes full retention.
 */
export const SENSITIVE_ID_FIELDS = [
  'aadhaarNumber',
  'voterIdNumber',
  'passportNumber',
  'drivingLicence',
  'bankAccounts',
] as const;

export type SensitiveIdFieldKey = (typeof SENSITIVE_ID_FIELDS)[number];

export interface PhaseTwoPolicyGate {
  realScansEnabled: boolean;
  authoritativeQuestionsApproved: boolean;
  consentPolicyApproved: boolean;
  sensitiveIdRetentionAuthorized: boolean;
  defaultRetentionDays: number;
}

export const DEFAULT_PHASE_TWO_POLICY_GATE: PhaseTwoPolicyGate = {
  realScansEnabled: false,
  authoritativeQuestionsApproved: false,
  consentPolicyApproved: false,
  sensitiveIdRetentionAuthorized: false,
  defaultRetentionDays: 30,
};

export function policyGateFromServer(
  record: Record<string, unknown> | null | undefined,
  fallback: PhaseTwoPolicyGate = DEFAULT_PHASE_TWO_POLICY_GATE,
): PhaseTwoPolicyGate {
  if (!record || typeof record !== 'object') return fallback;
  return {
    realScansEnabled: Boolean(record.real_scans_enabled),
    authoritativeQuestionsApproved: Boolean(record.authoritative_questions_approved),
    consentPolicyApproved: Boolean(record.consent_policy_approved),
    sensitiveIdRetentionAuthorized: Boolean(record.sensitive_id_retention_authorized),
    defaultRetentionDays:
      typeof record.default_retention_days === 'number' && record.default_retention_days >= 1
        ? Math.min(365, Math.round(record.default_retention_days))
        : fallback.defaultRetentionDays,
  };
}

export function isSensitiveIdField(key: string): key is SensitiveIdFieldKey {
  return (SENSITIVE_ID_FIELDS as readonly string[]).includes(key);
}

/**
 * Mask a sensitive identifier so full Aadhaar, voter ID, passport, licence,
 * or bank account numbers are never stored or exported in plaintext.
 */
export function maskSensitiveIdentifier(fieldKey: string, rawValue: string): string {
  const value = String(rawValue || '').trim();
  if (!value) return '';

  // Already masked (idempotent)
  if (/^(XXXX\sXXXX\s\d{4}|••••[\w-]{0,4}|REDACTED)$/i.test(value)) {
    return value;
  }

  if (fieldKey === 'aadhaarNumber') {
    const digits = value.replace(/\D/g, '');
    if (digits.length >= 4) {
      return `XXXX XXXX ${digits.slice(-4)}`;
    }
    return 'REDACTED';
  }

  const compact = value.replace(/\s+/g, '');
  if (compact.length <= 4) {
    return '••••';
  }
  return `••••${compact.slice(-4)}`;
}

/**
 * Redact full Aadhaar numbers (12 digits), PAN numbers, and long bank account
 * digit runs from raw OCR/pasted document text before storage or export.
 */
export function redactRawOcrText(rawText: string): string {
  if (!rawText) return '';
  let text = String(rawText);

  // 12-digit Aadhaar patterns (with optional spaces or hyphens: 1234 5678 9012 or 1234-5678-9012 or 123456789012)
  text = text.replace(/\b(\d{4})[\s-]?(\d{4})[\s-]?(\d{4})\b/g, (_match, _g1, _g2, g3: string) => {
    return `XXXX XXXX ${g3}`;
  });

  // 10-character Indian PAN pattern (e.g. ABCDE1234F)
  text = text.replace(/\b([A-Z]{5})(\d{4})([A-Z])\b/g, 'XXXXX****$3');

  // Long numeric bank/account identifiers (11 to 18 contiguous digits)
  text = text.replace(/\b\d{11,18}\b/g, (match) => `••••${match.slice(-4)}`);

  return text;
}

export function sanitizeDocumentForStorage(
  doc: PhaseTwoDocument,
  allowSensitiveIdRetention = false,
): PhaseTwoDocument {
  if (allowSensitiveIdRetention) return doc;
  return {
    ...doc,
    documentNumber: redactRawOcrText(doc.documentNumber || ''),
    extractedText: redactRawOcrText(doc.extractedText || ''),
  };
}

export function sanitizeMemberForStorage(
  member: FamilyMember,
  allowSensitiveIdRetention = false,
): FamilyMember {
  if (allowSensitiveIdRetention) return member;
  const nextFields: Record<string, string> = {};
  for (const [key, val] of Object.entries(member.fields || {})) {
    if (isSensitiveIdField(key)) {
      nextFields[key] = maskSensitiveIdentifier(key, val);
    } else {
      nextFields[key] = redactRawOcrText(val);
    }
  }
  return {
    ...member,
    fields: nextFields,
  };
}

export function sanitizeFamilyForStorage(
  family: FamilyRecord,
  allowSensitiveIdRetention = false,
): FamilyRecord {
  if (allowSensitiveIdRetention) return family;
  return {
    ...family,
    members: family.members.map(member => sanitizeMemberForStorage(member, false)),
    documents: family.documents.map(doc => sanitizeDocumentForStorage(doc, false)),
  };
}

export function sanitizeStateForStorage(
  state: PhaseTwoState,
  allowSensitiveIdRetention = false,
): PhaseTwoState {
  if (allowSensitiveIdRetention) return state;
  return {
    ...state,
    families: state.families.map(family => sanitizeFamilyForStorage(family, false)),
  };
}

/**
 * Returns true if any member field or document text still contains an unmasked
 * 12-digit Aadhaar number or an unmasked sensitive identifier field value.
 */
export function containsUnmaskedSensitiveId(family: FamilyRecord): boolean {
  const aadhaarPattern = /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/;
  for (const member of family.members) {
    for (const [key, val] of Object.entries(member.fields || {})) {
      const trimmed = String(val || '').trim();
      if (!trimmed) continue;
      if (aadhaarPattern.test(trimmed)) return true;
      if (isSensitiveIdField(key) && !/^(XXXX\sXXXX\s\d{4}|••••[\w-]{0,4}|REDACTED)$/i.test(trimmed)) {
        return true;
      }
    }
  }
  for (const doc of family.documents) {
    if (aadhaarPattern.test(doc.extractedText || '') || aadhaarPattern.test(doc.documentNumber || '')) {
      return true;
    }
  }
  return false;
}

/**
 * Remove non-sample records whose updatedAt timestamp is older than retentionDays.
 * Returns the pruned state and the count of purged household records.
 */
export function purgeExpiredFamilies(
  state: PhaseTwoState,
  retentionDays: number,
  nowMs = Date.now(),
): { state: PhaseTwoState; purgedCount: number } {
  const safeDays = Math.max(1, Math.min(365, Math.round(retentionDays || 30)));
  const cutoffMs = nowMs - safeDays * 24 * 60 * 60 * 1000;
  let purgedCount = 0;

  const families = state.families.filter(family => {
    if (family.isSample) return true;
    const updatedMs = Date.parse(family.updatedAt || family.createdAt || '');
    if (!Number.isFinite(updatedMs)) return true;
    if (updatedMs < cutoffMs) {
      purgedCount += 1;
      return false;
    }
    return true;
  });

  if (purgedCount === 0) return { state, purgedCount: 0 };
  return {
    state: { ...state, families },
    purgedCount,
  };
}
