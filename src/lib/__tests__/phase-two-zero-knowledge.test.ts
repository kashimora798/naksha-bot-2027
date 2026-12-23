import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_CONSENT_ITEMS,
  ACCOUNT_CONSENT_VERSION,
  clearPendingPreAuthConsent,
  hashUserAgent,
  isCompleteAccountConsent,
  readPendingPreAuthConsent,
  storePendingPreAuthConsent,
} from '../account-consent';
import { emptyPhaseTwoState, createSampleFamily } from '../phase-two';
import {
  buildEncryptedBackupEnvelope,
  createEncryptedVault,
  decryptBackupEnvelope,
  generateRecoveryKey,
  normalizeRecoveryKey,
  rotateVaultPassphrase,
  unlockEncryptedVaultRecord,
  unlockVaultWithRecoveryKey,
  VAULT_FORMAT_VERSION,
  VAULT_KDF_ITERATIONS,
  type EncryptedVaultRecord,
} from '../phase-two-vault';
import {
  buildRecordAad,
  decryptRecordWithAad,
  encryptRecordWithAad,
  hashHlbScope,
} from '../phase-two-sync';

// Use a fast KDF iteration count in unit tests while asserting the production default is 600,000.
const TEST_KDF_ITERATIONS = 10_000;

describe('account-consent (pre-auth & account-level disclosures)', () => {
  it('requires all three explicit disclosures before consent is valid', () => {
    expect(ACCOUNT_CONSENT_ITEMS).toHaveLength(3);
    expect(
      isCompleteAccountConsent({
        arrangementOnlyNotVerification: true,
        voluntaryAndUserControlled: true,
        sensitiveIdsMaskedByDefault: false,
      }),
    ).toBe(false);
    expect(
      isCompleteAccountConsent({
        arrangementOnlyNotVerification: true,
        voluntaryAndUserControlled: true,
        sensitiveIdsMaskedByDefault: true,
      }),
    ).toBe(true);
  });

  it('stores and reads pending pre-auth consent only when complete', () => {
    clearPendingPreAuthConsent();
    expect(
      storePendingPreAuthConsent({
        arrangementOnlyNotVerification: true,
        voluntaryAndUserControlled: false,
        sensitiveIdsMaskedByDefault: true,
      }),
    ).toBeNull();

    const stored = storePendingPreAuthConsent({
      arrangementOnlyNotVerification: true,
      voluntaryAndUserControlled: true,
      sensitiveIdsMaskedByDefault: true,
    });
    expect(stored?.consentVersion).toBe(ACCOUNT_CONSENT_VERSION);

    if (typeof window !== 'undefined') {
      expect(readPendingPreAuthConsent()?.consentVersion).toBe(ACCOUNT_CONSENT_VERSION);
      clearPendingPreAuthConsent();
      expect(readPendingPreAuthConsent()).toBeNull();
    }
  });

  it('hashes user-agent strings deterministically to 32 hex chars', async () => {
    const h1 = await hashUserAgent('Mozilla/5.0 TestAgent');
    const h2 = await hashUserAgent('Mozilla/5.0 TestAgent');
    const h3 = await hashUserAgent('OtherAgent');
    expect(h1).toHaveLength(32);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });
});

describe('zero-knowledge E2EE v2 vault (KEK/DEK, Recovery Key, Passphrase Rotation, AAD)', () => {
  it('defaults production PBKDF2 iterations to 600,000 and format version to 2', () => {
    expect(VAULT_KDF_ITERATIONS).toBe(600_000);
    expect(VAULT_FORMAT_VERSION).toBe(2);
  });

  it('generates readable, normalizable NB27 recovery keys', () => {
    const key = generateRecoveryKey();
    expect(key).toMatch(/^NB27(-[A-Z0-9]{4}){8}$/);
    expect(normalizeRecoveryKey(key.toLowerCase().replace(/-/g, ' '))).toBe(key.replace(/-/g, ''));
  });

  it('creates a v2 vault with a non-extractable DEK, wraps it for passphrase & recovery key, and supports rotation + recovery', async () => {
    const initial = {
      ...emptyPhaseTwoState(),
      families: [createSampleFamily('0042')],
    };

    const created = await createEncryptedVault(
      'user-zk-1',
      'first-strong-passphrase',
      initial,
      30,
      false,
      TEST_KDF_ITERATIONS,
    );

    expect(created.session.version).toBe(2);
    expect(created.session.key.extractable).toBe(false);
    expect(created.session.wrappedDekB64).toBeTruthy();
    expect(created.session.recoveryWrappedDekB64).toBeTruthy();
    expect(created.recoveryKey).toMatch(/^NB27-/);

    // Build an equivalent persisted record (since Node test env has no IndexedDB)
    const backupEnvelope = await buildEncryptedBackupEnvelope(created.session, created.state, '0042', false);
    expect(backupEnvelope.version).toBe(2);
    expect(backupEnvelope.wrappedDekB64).toBeTruthy();

    // Backup decrypts with passphrase and fails with wrong passphrase
    const decryptedBackup = await decryptBackupEnvelope<{ records: unknown[] }>(
      backupEnvelope,
      'first-strong-passphrase',
      'user-zk-1',
    );
    expect(decryptedBackup.records).toHaveLength(1);
    await expect(
      decryptBackupEnvelope(backupEnvelope, 'wrong-passphrase', 'user-zk-1'),
    ).rejects.toThrow(/Incorrect passphrase/);

    // Construct an EncryptedVaultRecord to test direct unlock, passphrase rotation, and recovery key unlock
    const localEnc = await encryptRecordWithAad(created.session.key, created.state, {
      userId: 'user-zk-1',
      hlbScope: '0042',
      recordId: 'fam-1',
    });
    const decryptedWithAad = await decryptRecordWithAad<typeof created.state>(created.session.key, localEnc, {
      userId: 'user-zk-1',
      hlbScope: '0042',
      recordId: 'fam-1',
    });
    expect(decryptedWithAad.families).toHaveLength(1);

    // Create a standard local vault record for passphrase rotation & recovery tests
    const { encryptPayloadWithKey } = await import('../phase-two-vault');
    const payloadEnc = await encryptPayloadWithKey(created.session.key, created.state, created.session.userScope);
    const record: EncryptedVaultRecord = {
      userScope: created.session.userScope,
      version: 2,
      kdf: 'PBKDF2-SHA256',
      cipher: 'AES-256-GCM',
      iterations: TEST_KDF_ITERATIONS,
      saltB64: created.session.saltB64,
      wrappedDekB64: created.session.wrappedDekB64,
      wrappedDekIvB64: created.session.wrappedDekIvB64,
      recoverySaltB64: created.session.recoverySaltB64,
      recoveryWrappedDekB64: created.session.recoveryWrappedDekB64,
      recoveryWrappedDekIvB64: created.session.recoveryWrappedDekIvB64,
      ivB64: payloadEnc.ivB64,
      ciphertextB64: payloadEnc.ciphertextB64,
      retentionDays: 30,
      createdAt: created.session.createdAt,
      updatedAt: created.session.updatedAt,
    };

    // 1. Rotate passphrase: old passphrase stops working, new passphrase unlocks the exact same DEK + payload
    const rotated = await rotateVaultPassphrase(
      'user-zk-1',
      'first-strong-passphrase',
      'rotated-second-passphrase',
      record,
    );
    expect(rotated.session.saltB64).not.toBe(record.saltB64);
    expect(rotated.session.wrappedDekB64).not.toBe(record.wrappedDekB64);
    expect(rotated.session.key.extractable).toBe(false);

    const rotatedRecord: EncryptedVaultRecord = {
      ...record,
      saltB64: rotated.session.saltB64,
      wrappedDekB64: rotated.session.wrappedDekB64,
      wrappedDekIvB64: rotated.session.wrappedDekIvB64,
    };

    await expect(
      unlockEncryptedVaultRecord(rotatedRecord, 'first-strong-passphrase'),
    ).rejects.toThrow(/Incorrect passphrase/);

    const unlockedAfterRotate = await unlockEncryptedVaultRecord(rotatedRecord, 'rotated-second-passphrase');
    expect(unlockedAfterRotate.state.families).toHaveLength(1);
    // Previously encrypted AAD record is still decryptable by the rotated session's DEK!
    const stillDecrypts = await decryptRecordWithAad<typeof created.state>(unlockedAfterRotate.session.key, localEnc, {
      userId: 'user-zk-1',
      hlbScope: '0042',
      recordId: 'fam-1',
    });
    expect(stillDecrypts.families).toHaveLength(1);

    // 2. Recover with Recovery Key & set a third passphrase
    await expect(
      unlockVaultWithRecoveryKey('user-zk-1', 'NB27-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH', 'third-passphrase', rotatedRecord),
    ).rejects.toThrow(/Invalid recovery key/);

    const recovered = await unlockVaultWithRecoveryKey(
      'user-zk-1',
      created.recoveryKey,
      'third-recovered-passphrase',
      rotatedRecord,
    );
    expect(recovered.state.families).toHaveLength(1);
    expect(recovered.session.key.extractable).toBe(false);
  });

  it('rejects cross-user, cross-HLB, and cross-record ciphertext swapping via strict AAD', async () => {
    const { session } = await createEncryptedVault(
      'user-aad-1',
      'aad-test-passphrase',
      emptyPhaseTwoState(),
      30,
      false,
      TEST_KDF_ITERATIONS,
    );

    const encrypted = await encryptRecordWithAad(
      session.key,
      { headName: 'Sita Devi', members: 4 },
      { userId: 'user-aad-1', hlbScope: '0042', recordId: 'house-01' },
    );

    expect(encrypted.ciphertext).not.toContain('Sita Devi');
    expect(buildRecordAad('user-aad-1', 'HLB 0042', 'house-01')).toBe('nakshabot-zk:v2:user-aad-1:0042:house-01');

    // Exact metadata succeeds
    const ok = await decryptRecordWithAad<{ headName: string }>(session.key, encrypted, {
      userId: 'user-aad-1',
      hlbScope: '0042',
      recordId: 'house-01',
    });
    expect(ok.headName).toBe('Sita Devi');

    // Cross-HLB swap fails
    await expect(
      decryptRecordWithAad(session.key, encrypted, {
        userId: 'user-aad-1',
        hlbScope: '0099',
        recordId: 'house-01',
      }),
    ).rejects.toThrow();

    // Cross-user swap fails
    await expect(
      decryptRecordWithAad(session.key, encrypted, {
        userId: 'user-aad-2',
        hlbScope: '0042',
        recordId: 'house-01',
      }),
    ).rejects.toThrow();

    // Cross-record-id swap fails
    await expect(
      decryptRecordWithAad(session.key, encrypted, {
        userId: 'user-aad-1',
        hlbScope: '0042',
        recordId: 'house-02',
      }),
    ).rejects.toThrow();

    // HLB scope hash is opaque 64-char SHA-256 hex and differs across users & HLBs
    const h1 = await hashHlbScope('user-aad-1', '0042');
    const h2 = await hashHlbScope('user-aad-1', 'HLB 0042');
    const hOtherUser = await hashHlbScope('user-aad-2', '0042');
    expect(h1).toHaveLength(64);
    expect(h1).toBe(h2);
    expect(h1).not.toContain('0042');
    expect(h1).not.toBe(hOtherUser);
  });
});
