import { describe, expect, it } from 'vitest';
import {
  createConsentRecord,
  createSampleFamily,
  emptyPhaseTwoState,
  isActiveConsent,
  PHASE_TWO_CONSENT_VERSION,
  PHASE_TWO_POLICY_VERSION,
  type ConsentAcknowledgements,
  type FamilyRecord,
} from '../phase-two';
import {
  containsUnmaskedSensitiveId,
  DEFAULT_PHASE_TWO_POLICY_GATE,
  maskSensitiveIdentifier,
  policyGateFromServer,
  purgeExpiredFamilies,
  redactRawOcrText,
  sanitizeFamilyForStorage,
  sanitizeStateForStorage,
} from '../phase-two-privacy';
import {
  loadPhaseTwoState,
  persistPhaseTwoState,
} from '../phase-two-storage';
import {
  buildEncryptedBackupEnvelope,
  createAutoVaultWithRecoveryKey,
  createEncryptedVault,
  decryptBackupEnvelope,
  decryptPayloadWithKey,
  deriveVaultKey,
  encryptPayloadWithKey,
  sessionHasBackupPassphrase,
  sessionHasRecoveryKey,
  validateVaultPassphrase,
  vaultUserScope,
} from '../phase-two-vault';

const FULL_ACKS: ConsentAcknowledgements = {
  purposeArrangementNotVerification: true,
  onDeviceOcrAndVaultEncryption: true,
  sensitiveIdsRedactedByDefault: true,
  revocableAndRetentionBound: true,
};

function makeSensitiveFamily(updatedAt = new Date().toISOString()): FamilyRecord {
  const sample = createSampleFamily('0042');
  return {
    ...sample,
    id: 'fam-real-1',
    isSample: false,
    updatedAt,
    members: [
      {
        ...sample.members[0],
        fields: {
          ...sample.members[0].fields,
          name: 'Asha Devi',
          aadhaarNumber: '2345 6789 9012',
          voterIdNumber: 'UP/12/099/887766',
          passportNumber: 'Z1234567',
          drivingLicence: 'UP32 20180012345',
          bankAccounts: 'SBI 30987654321012',
          permanentAddress: 'House 14, Ward 5, Lucknow',
        },
      },
    ],
    documents: [
      {
        id: 'doc-1',
        hlb: '0042',
        fileName: 'synthetic-id.jpg',
        documentNumber: '2345 6789 9012',
        extractedText: 'Name: Asha Devi\nAadhaar: 2345 6789 9012\nPAN: ABCDE1234F\nAccount: 30987654321012',
        createdAt: updatedAt,
      },
    ],
  };
}

describe('Phase 2 Step 2 sensitive-ID masking & privacy safeguards', () => {
  it('masks Aadhaar, voter ID, passport, licence, and bank account numbers idempotently', () => {
    expect(maskSensitiveIdentifier('aadhaarNumber', '2345 6789 9012')).toBe('XXXX XXXX 9012');
    expect(maskSensitiveIdentifier('aadhaarNumber', '2345-6789-9012')).toBe('XXXX XXXX 9012');
    expect(maskSensitiveIdentifier('aadhaarNumber', 'XXXX XXXX 9012')).toBe('XXXX XXXX 9012');
    expect(maskSensitiveIdentifier('aadhaarNumber', '12')).toBe('REDACTED');

    expect(maskSensitiveIdentifier('voterIdNumber', 'ABC1234567')).toBe('••••4567');
    expect(maskSensitiveIdentifier('voterIdNumber', '••••4567')).toBe('••••4567');
    expect(maskSensitiveIdentifier('passportNumber', 'Z1234567')).toBe('••••4567');
    expect(maskSensitiveIdentifier('bankAccounts', '30987654321012')).toBe('••••1012');
    expect(maskSensitiveIdentifier('passportNumber', '123')).toBe('••••');
    expect(maskSensitiveIdentifier('aadhaarNumber', '')).toBe('');
  });

  it('redacts 12-digit Aadhaar, PAN, and long numeric account numbers from raw OCR text', () => {
    const raw = 'Name: Ramu\nAadhaar: 2345 6789 9012\nAlt: 9876-5432-1098\nPAN: ABCDE1234F\nBank: 30987654321012\nAge: 38';
    const redacted = redactRawOcrText(raw);
    expect(redacted).toContain('XXXX XXXX 9012');
    expect(redacted).toContain('XXXX XXXX 1098');
    expect(redacted).toContain('XXXXX****F');
    expect(redacted).toContain('••••1012');
    expect(redacted).not.toContain('2345 6789 9012');
    expect(redacted).not.toContain('ABCDE1234F');
    expect(redacted).not.toContain('30987654321012');
    expect(redacted).toContain('Name: Ramu');
    expect(redacted).toContain('Age: 38');
  });

  it('strips all full sensitive IDs from families by default and flags unmasked records', () => {
    const rawFamily = makeSensitiveFamily();
    expect(containsUnmaskedSensitiveId(rawFamily)).toBe(true);

    const sanitized = sanitizeFamilyForStorage(rawFamily, false);
    expect(containsUnmaskedSensitiveId(sanitized)).toBe(false);
    expect(sanitized.members[0].fields.aadhaarNumber).toBe('XXXX XXXX 9012');
    expect(sanitized.members[0].fields.voterIdNumber).toBe('••••7766');
    expect(sanitized.members[0].fields.passportNumber).toBe('••••4567');
    expect(sanitized.members[0].fields.drivingLicence).toBe('••••2345');
    expect(sanitized.members[0].fields.bankAccounts).toBe('••••1012');
    expect(sanitized.members[0].fields.permanentAddress).toBe('House 14, Ward 5, Lucknow');
    expect(sanitized.documents[0].documentNumber).toBe('XXXX XXXX 9012');
    expect(sanitized.documents[0].extractedText).not.toContain('2345 6789 9012');
    expect(sanitized.documents[0].extractedText).not.toContain('ABCDE1234F');

    // Explicit policy authorization retains raw fields unchanged.
    const authorized = sanitizeFamilyForStorage(rawFamily, true);
    expect(authorized.members[0].fields.aadhaarNumber).toBe('2345 6789 9012');
  });

  it('purges expired non-sample drafts while preserving recent and sample drafts', () => {
    const now = Date.parse('2026-12-21T12:00:00.000Z');
    const oldDate = '2026-10-01T12:00:00.000Z';
    const recentDate = '2026-12-15T12:00:00.000Z';

    const sample = { ...createSampleFamily('0042'), updatedAt: oldDate };
    const expired = { ...makeSensitiveFamily(oldDate), id: 'fam-old' };
    const recent = { ...makeSensitiveFamily(recentDate), id: 'fam-recent' };

    const state = {
      ...emptyPhaseTwoState(),
      families: [sample, expired, recent],
    };

    const { state: pruned, purgedCount } = purgeExpiredFamilies(state, 30, now);
    expect(purgedCount).toBe(1);
    expect(pruned.families.map(f => f.id)).toEqual([sample.id, 'fam-recent']);
  });

  it('defaults policy readiness gates closed and parses server gate rows safely', () => {
    expect(DEFAULT_PHASE_TWO_POLICY_GATE.realScansEnabled).toBe(false);
    expect(DEFAULT_PHASE_TWO_POLICY_GATE.sensitiveIdRetentionAuthorized).toBe(false);
    expect(policyGateFromServer(null)).toEqual(DEFAULT_PHASE_TWO_POLICY_GATE);

    const enabled = policyGateFromServer({
      real_scans_enabled: true,
      authoritative_questions_approved: true,
      consent_policy_approved: true,
      sensitive_id_retention_authorized: false,
      default_retention_days: 14,
    });
    expect(enabled.realScansEnabled).toBe(true);
    expect(enabled.authoritativeQuestionsApproved).toBe(true);
    expect(enabled.consentPolicyApproved).toBe(true);
    expect(enabled.sensitiveIdRetentionAuthorized).toBe(false);
    expect(enabled.defaultRetentionDays).toBe(14);
  });
});

describe('Phase 2 Step 2 structured revocable consent', () => {
  it('accepts complete v2 consent and rejects legacy v1, incomplete, or revoked consent', () => {
    const valid = createConsentRecord('HLB 0042', 30, FULL_ACKS, true);
    expect(valid.hlb).toBe('0042');
    expect(valid.version).toBe(PHASE_TWO_CONSENT_VERSION);
    expect(valid.policyVersion).toBe(PHASE_TWO_POLICY_VERSION);
    expect(isActiveConsent(valid)).toBe(true);

    // Legacy v1 blanket consent is rejected
    expect(isActiveConsent({ hlb: '0042', givenAt: '2026-12-01T00:00:00Z', version: 1 })).toBe(false);

    // Revoked consent is rejected
    expect(isActiveConsent({ ...valid, revokedAt: '2026-12-21T12:00:00Z' })).toBe(false);

    // Missing respondent consent confirmation is rejected
    expect(isActiveConsent({ ...valid, respondentConsentConfirmed: false })).toBe(false);

    // Missing any individual acknowledgement is rejected
    expect(isActiveConsent({
      ...valid,
      acknowledgements: { ...FULL_ACKS, sensitiveIdsRedactedByDefault: false },
    })).toBe(false);
  });

  it('refuses plaintext localStorage persistence for Phase 2 family drafts', () => {
    const state = {
      ...emptyPhaseTwoState(),
      families: [makeSensitiveFamily()],
    };
    expect(persistPhaseTwoState(state, 'user-1')).toBe(false);
    expect(loadPhaseTwoState('user-1')).toEqual(emptyPhaseTwoState());
  });
});

describe('Phase 2 Step 2 Web Crypto AES-256-GCM encrypted vault', () => {
  it('enforces minimum passphrase length', () => {
    expect(validateVaultPassphrase('')).toBeTruthy();
    expect(validateVaultPassphrase('short')).toBeTruthy();
    expect(validateVaultPassphrase('strong-passphrase-2027')).toBeNull();
  });

  it('encrypts and decrypts payloads with PBKDF2-SHA256 + AES-256-GCM and rejects wrong keys or scopes', async () => {
    const salt = new Uint8Array(new ArrayBuffer(16));
    globalThis.crypto.getRandomValues(salt);

    // Use lower iterations only in this low-level unit check for fast test runtime
    const key = await deriveVaultKey('correct-horse-battery', salt, 10_000);
    const wrongKey = await deriveVaultKey('wrong-passphrase-999', salt, 10_000);

    const scope = vaultUserScope('user-abc');
    const payload = { hello: 'encrypted-world', count: 42 };
    const { ivB64, ciphertextB64 } = await encryptPayloadWithKey(key, payload, scope);

    // Ciphertext must not contain plaintext strings
    expect(ciphertextB64).not.toContain('encrypted-world');

    const roundTrip = await decryptPayloadWithKey<typeof payload>(key, ivB64, ciphertextB64, scope);
    expect(roundTrip).toEqual(payload);

    // Wrong passphrase must fail GCM authentication
    await expect(decryptPayloadWithKey(wrongKey, ivB64, ciphertextB64, scope)).rejects.toThrow(/Incorrect passphrase/);

    // Wrong user scope AAD must also fail GCM authentication
    await expect(decryptPayloadWithKey(key, ivB64, ciphertextB64, vaultUserScope('other-user'))).rejects.toThrow(/Incorrect passphrase/);
  });

  it('creates an encrypted vault, masks sensitive IDs, and builds decryptable encrypted backup envelopes', async () => {
    const rawState = sanitizeStateForStorage(emptyPhaseTwoState(), false);
    rawState.families = [makeSensitiveFamily()];
    rawState.consents['0042'] = createConsentRecord('0042', 30, FULL_ACKS, true);

    const passphrase = 'census-vault-passphrase';
    const { session, state } = await createEncryptedVault('user-42', passphrase, rawState, 30, false);

    // Saved state must never retain unmasked sensitive IDs
    expect(containsUnmaskedSensitiveId(state.families[0])).toBe(false);
    expect(state.families[0].members[0].fields.aadhaarNumber).toBe('XXXX XXXX 9012');

    // Encrypted backup envelope must not expose plaintext names or IDs
    const envelope = await buildEncryptedBackupEnvelope(session, state, 'HLB 0042', false);
    const serialized = JSON.stringify(envelope);
    expect(envelope.format).toBe('nakshabot-phase2-encrypted-vault-backup');
    expect(envelope.cipher).toBe('AES-256-GCM');
    expect(serialized).not.toContain('Asha Devi');
    expect(serialized).not.toContain('2345 6789 9012');

    // Valid passphrase + user scope decrypts the envelope cleanly
    const decrypted = await decryptBackupEnvelope<{ records: FamilyRecord[] }>(envelope, passphrase, 'user-42');
    expect(decrypted.records).toHaveLength(1);
    expect(decrypted.records[0].members[0].fields.name).toBe('Asha Devi');
    expect(decrypted.records[0].members[0].fields.aadhaarNumber).toBe('XXXX XXXX 9012');

    // Wrong passphrase fails backup decryption
    await expect(decryptBackupEnvelope(envelope, 'wrong-passphrase', 'user-42')).rejects.toThrow(/Incorrect passphrase/);
  }, 30_000);

  it('auto-creates a device vault with a recovery code and no mandatory passphrase', async () => {
    const rawState = emptyPhaseTwoState();
    rawState.families = [makeSensitiveFamily()];
    const { session, state, recoveryKey } = await createAutoVaultWithRecoveryKey(
      'user-auto-1',
      rawState,
      30,
      false,
      10_000,
    );

    expect(recoveryKey.startsWith('NB27-')).toBe(true);
    expect(sessionHasRecoveryKey(session)).toBe(true);
    expect(sessionHasBackupPassphrase(session)).toBe(false);
    expect(session.saltB64).toBe('');
    expect(session.wrappedDekB64).toBe('');
    expect(containsUnmaskedSensitiveId(state.families[0])).toBe(false);
    expect(state.families[0].members[0].fields.aadhaarNumber).toBe('XXXX XXXX 9012');
  }, 15_000);
});
