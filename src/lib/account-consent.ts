import { supabase } from './supabase';

export const ACCOUNT_CONSENT_VERSION = 'account-consent-v3';
export const ACCOUNT_CONSENT_PURPOSE = 'platform_data_arrangement';

const PENDING_PREAUTH_KEY = 'nakshabot_pending_account_consent_v1';
const LOCAL_CONSENT_PREFIX = 'nakshabot_account_consent_v1_';

export interface AccountConsentAcknowledgements {
  arrangementOnlyNotVerification: boolean;
  voluntaryAndUserControlled: boolean;
  sensitiveIdsMaskedByDefault: boolean;
}

export interface PendingAccountConsent {
  consentVersion: string;
  purposeScope: string;
  acknowledgements: AccountConsentAcknowledgements;
  acceptedAt: string;
}

export interface AccountConsentRow {
  consentVersion: string;
  purposeScope: string;
  acknowledgements: AccountConsentAcknowledgements;
  acceptedAt: string;
  revokedAt?: string | null;
}

export const ACCOUNT_CONSENT_ITEMS: Array<{
  key: keyof AccountConsentAcknowledgements;
  title: string;
  detail: string;
}> = [
  {
    key: 'arrangementOnlyNotVerification',
    title: 'For arranging details only',
    detail: 'NakshaBot helps you keep family details in one place, sort them, make a family tree and draw maps. It does not verify anyone’s identity or documents. · यह केवल जानकारी व्यवस्थित करने के लिए है, पहचान जाँच के लिए नहीं।',
  },
  {
    key: 'voluntaryAndUserControlled',
    title: 'I add people only after they agree',
    detail: 'I will tell people why I am keeping their details and add only those who agree. I can export or delete records at any time. · लोगों की सहमति के बाद ही उनकी जानकारी लिखूँगा/लिखूँगी।',
  },
  {
    key: 'sensitiveIdsMaskedByDefault',
    title: 'Records are protected automatically',
    detail: 'Family records and scanned photos are encrypted on this phone. ID numbers are masked in the records; the photos show them as printed and stay on this phone. Nobody else, including NakshaBot, can read them, except when you ask for online help: “Translate” sends that person’s details, and “Describe work” sends your description, to an online service. ID and phone numbers are left out. · डेटा और फ़ोटो सुरक्षित (एन्क्रिप्ट) रहते हैं। केवल “Translate” और “काम बताएं” इस्तेमाल करने पर वह जानकारी ऑनलाइन सेवा को जाती है।',
  },
];

export function isCompleteAccountConsent(ack: AccountConsentAcknowledgements): boolean {
  return Boolean(
    ack.arrangementOnlyNotVerification &&
    ack.voluntaryAndUserControlled &&
    ack.sensitiveIdsMaskedByDefault,
  );
}

export function storePendingPreAuthConsent(acknowledgements: AccountConsentAcknowledgements): PendingAccountConsent | null {
  if (!isCompleteAccountConsent(acknowledgements)) return null;
  const record: PendingAccountConsent = {
    consentVersion: ACCOUNT_CONSENT_VERSION,
    purposeScope: ACCOUNT_CONSENT_PURPOSE,
    acknowledgements,
    acceptedAt: new Date().toISOString(),
  };
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(PENDING_PREAUTH_KEY, JSON.stringify(record));
    } catch {
      // ignore restricted sessionStorage
    }
  }
  return record;
}

export function readPendingPreAuthConsent(): PendingAccountConsent | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_PREAUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingAccountConsent;
    if (
      parsed &&
      parsed.consentVersion === ACCOUNT_CONSENT_VERSION &&
      parsed.acknowledgements &&
      isCompleteAccountConsent(parsed.acknowledgements)
    ) {
      return parsed;
    }
  } catch {
    // ignore corrupted sessionStorage
  }
  return null;
}

export function clearPendingPreAuthConsent(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_PREAUTH_KEY);
  } catch {
    // ignore
  }
}

function localConsentKey(userId: string): string {
  return `${LOCAL_CONSENT_PREFIX}${userId}`;
}

export function readCachedAccountConsent(userId: string): AccountConsentRow | null {
  if (typeof window === 'undefined' || !userId) return null;
  try {
    const raw = window.localStorage.getItem(localConsentKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AccountConsentRow;
    if (parsed && parsed.consentVersion === ACCOUNT_CONSENT_VERSION && !parsed.revokedAt) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function writeCachedAccountConsent(userId: string, row: AccountConsentRow): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(localConsentKey(userId), JSON.stringify(row));
  } catch {
    // ignore
  }
}

export async function hashUserAgent(ua?: string): Promise<string> {
  const input = ua ?? (typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown');
  try {
    if (globalThis.crypto?.subtle) {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
      return Array.from(new Uint8Array(digest))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 32);
    }
  } catch {
    // fallback below
  }
  return 'unavailable';
}

export async function recordAccountConsent(
  userId: string,
  acknowledgements: AccountConsentAcknowledgements,
  acceptedAt = new Date().toISOString(),
): Promise<AccountConsentRow> {
  if (!isCompleteAccountConsent(acknowledgements)) {
    throw new Error('All consent disclosures must be explicitly confirmed.');
  }
  const row: AccountConsentRow = {
    consentVersion: ACCOUNT_CONSENT_VERSION,
    purposeScope: ACCOUNT_CONSENT_PURPOSE,
    acknowledgements,
    acceptedAt,
    revokedAt: null,
  };
  writeCachedAccountConsent(userId, row);
  clearPendingPreAuthConsent();

  try {
    const uaHash = await hashUserAgent();
    await supabase.from('user_consents').insert({
      user_id: userId,
      consent_version: ACCOUNT_CONSENT_VERSION,
      purpose_scope: ACCOUNT_CONSENT_PURPOSE,
      acknowledgements,
      accepted_at: acceptedAt,
      user_agent_hash: uaHash,
    });
  } catch {
    // If table migration hasn't been applied in sandbox yet, local cache still records the user's explicit consent.
  }

  return row;
}

export async function checkOrSyncAccountConsent(userId: string): Promise<AccountConsentRow | null> {
  if (!userId) return null;

  // 1. Check server-side user_consents for current active consent version.
  try {
    const { data, error } = await supabase
      .from('user_consents')
      .select('consent_version, purpose_scope, acknowledgements, accepted_at, revoked_at')
      .eq('user_id', userId)
      .eq('consent_version', ACCOUNT_CONSENT_VERSION)
      .is('revoked_at', null)
      .order('accepted_at', { ascending: false })
      .limit(1);

    if (!error && Array.isArray(data) && data.length > 0) {
      const serverRow: AccountConsentRow = {
        consentVersion: data[0].consent_version,
        purposeScope: data[0].purpose_scope,
        acknowledgements: data[0].acknowledgements as AccountConsentAcknowledgements,
        acceptedAt: data[0].accepted_at,
        revokedAt: data[0].revoked_at,
      };
      writeCachedAccountConsent(userId, serverRow);
      clearPendingPreAuthConsent();
      return serverRow;
    }

    // 2. If user accepted pre-auth consent on SignIn/SignUp right before Google OAuth, persist it now.
    const pending = readPendingPreAuthConsent();
    if (pending) {
      return await recordAccountConsent(userId, pending.acknowledgements, pending.acceptedAt);
    }

    // If the table exists and explicitly returned 0 active rows, do not let a stale local cache bypass revocation.
    if (!error) {
      return null;
    }
  } catch {
    // Fall through to pending / local fallback when offline or before migration is applied.
  }

  const pending = readPendingPreAuthConsent();
  if (pending) {
    return await recordAccountConsent(userId, pending.acknowledgements, pending.acceptedAt);
  }

  return readCachedAccountConsent(userId);
}
