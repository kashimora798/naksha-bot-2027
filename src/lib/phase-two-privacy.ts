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
 * True when a value needs no masking: it is masked already, or it is an answer rather
 * than a number ("Available", or how many bank accounts a person has).
 */
function isMaskedOrHarmless(fieldKey: string, value: string): boolean {
  if (/^(XXXX\sXXXX\s\d{4}|••••[\w-]{0,4}|REDACTED)$/i.test(value)) return true;
  if (fieldKey === 'drivingLicence') return /^(?:available|not available|not stated)$/i.test(value);
  if (fieldKey === 'bankAccounts') return /^\d{1,2}$/.test(value);
  return false;
}

/**
 * Mask a sensitive identifier so full Aadhaar, voter ID, passport, licence,
 * or bank account numbers are never stored or exported in plaintext.
 */
export function maskSensitiveIdentifier(fieldKey: string, rawValue: string): string {
  const value = String(rawValue || '').trim();
  if (!value) return '';

  if (isMaskedOrHarmless(fieldKey, value)) return value;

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
 * Redact Aadhaar numbers, VIDs, PAN, voter ID, licence, passport and long account
 * numbers from raw OCR/pasted text before storage, display or export.
 * OCR often mixes Hindi digits or look-alike letters into a number, so those count too.
 */
export function redactRawOcrText(rawText: string): string {
  if (!rawText) return '';
  // Same length as the input, so Hindi digits cannot hide a number.
  let text = String(rawText).replace(/[०-९]/g, d => String('०१२३४५६७८९'.indexOf(d)));
  const mostlyDigits = (value: string, least: number) => value.replace(/\D/g, '').length >= least;

  // 16-digit VID, then 12-digit Aadhaar, with optional spaces or hyphens.
  text = text.replace(/\b(?:\d{4}[\s-]?){3}\d{4}\b/g, match => `XXXX XXXX XXXX ${match.slice(-4)}`);
  text = text.replace(/(?<![A-Za-z0-9])([0-9OoIl|SBZ]{4})[\s-]?([0-9OoIl|SBZ]{4})[\s-]?([0-9OoIl|SBZ]{4})(?![A-Za-z0-9])/g, (match, _g1, _g2, g3: string) =>
    (mostlyDigits(match, 9) ? `XXXX XXXX ${g3}` : match));

  // 10-character PAN (ABCDE1234F)
  text = text.replace(/\b([A-Z]{5})(\d{4})([A-Z])\b/g, 'XXXXX****$3');

  // Driving licence (UP78 20110047312)
  text = text.replace(/\b[A-Z]{2}[\s-]?\d{2}[\s-]?(?:19|20)\d{2}[\s-]?\d{7}\b/g, match => `••••${match.slice(-4)}`);

  // Voter ID: three letters and seven digits, where O may stand for 0.
  text = text.replace(/\b[A-Z][A-Z0-9]{2}\s?[0-9OISB]{7}\b/g, match =>
    (mostlyDigits(match.slice(-7), 5) && /^[A-Z]{2}/.test(match) ? `••••${match.slice(-4)}` : match));

  // Passport: one letter and seven digits.
  text = text.replace(/\b[A-Z]\d{7}\b/g, match => `••••${match.slice(-4)}`);

  // Long numeric bank/account identifiers (11 to 18 contiguous digits)
  text = text.replace(/\b\d{11,18}\b/g, match => `••••${match.slice(-4)}`);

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
      if (isSensitiveIdField(key) && !isMaskedOrHarmless(key, trimmed)) {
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
