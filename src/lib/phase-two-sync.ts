import { supabase } from './supabase';
import { normalizeHlb, type PhaseTwoState } from './phase-two';
import { sanitizeStateForStorage } from './phase-two-privacy';
import {
  base64ToBytes,
  decryptPayloadWithKey,
  deriveVaultKey,
  encryptPayloadWithKey,
  normalizeRecoveryKey,
  putVaultRecord,
  unlockEncryptedVaultRecord,
  unlockVaultWithRecoveryKey,
  VAULT_FORMAT_VERSION,
  vaultUserScope,
  type EncryptedVaultRecord,
  type UnlockedVaultSession,
} from './phase-two-vault';

export const VAULT_ROOT_RECORD_ID = 'vault_state';
export const VAULT_ROOT_HLB_SCOPE = 'vault_root';

export interface ServerKeyringRow {
  user_id: string;
  key_version: number;
  kdf: 'PBKDF2-SHA256';
  kdf_iterations: number;
  kdf_salt: string;
  wrapped_dek: string;
  wrapped_dek_iv: string;
  recovery_salt: string;
  recovery_wrapped_dek: string;
  recovery_wrapped_dek_iv: string;
  retention_days: number;
  created_at: string;
  updated_at: string;
}

export interface ServerEncryptedRecordRow {
  id: string;
  user_id: string;
  hlb_key_hash: string;
  record_type: 'vault_state' | 'hlb_bundle' | 'household' | 'attachment';
  schema_version: number;
  iv: string;
  ciphertext: string;
  updated_at: string;
}

/**
 * Builds strict Authenticated Associated Data (AAD) binding every ciphertext to
 * userId + hlbScope + recordId + schemaVersion so ciphertexts cannot be swapped across users or HLBs.
 */
export function buildRecordAad(
  userId: string,
  hlbScope: string,
  recordId: string,
  schemaVersion = VAULT_FORMAT_VERSION,
): string {
  const safeHlb = hlbScope === VAULT_ROOT_HLB_SCOPE ? VAULT_ROOT_HLB_SCOPE : normalizeHlb(hlbScope) || hlbScope;
  return `nakshabot-zk:v${schemaVersion}:${userId}:${safeHlb}:${recordId}`;
}

/**
 * One-way SHA-256 hash of userId + hlbScope so even HLB codes are obfuscated in server metadata.
 */
export async function hashHlbScope(userId: string, hlbScope: string): Promise<string> {
  const normalized = hlbScope === VAULT_ROOT_HLB_SCOPE ? VAULT_ROOT_HLB_SCOPE : normalizeHlb(hlbScope) || hlbScope;
  const input = new TextEncoder().encode(`nakshabot-hlb-hash:v1:${userId}:${normalized}`);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function encryptRecordWithAad(
  dek: CryptoKey,
  payload: unknown,
  meta: { userId: string; hlbScope: string; recordId: string; schemaVersion?: number },
): Promise<{ iv: string; ciphertext: string; hlbKeyHash: string; aad: string }> {
  const schemaVersion = meta.schemaVersion ?? VAULT_FORMAT_VERSION;
  const aad = buildRecordAad(meta.userId, meta.hlbScope, meta.recordId, schemaVersion);
  const [encrypted, hlbKeyHash] = await Promise.all([
    encryptPayloadWithKey(dek, payload, vaultUserScope(meta.userId), aad, schemaVersion),
    hashHlbScope(meta.userId, meta.hlbScope),
  ]);
  return {
    iv: encrypted.ivB64,
    ciphertext: encrypted.ciphertextB64,
    hlbKeyHash,
    aad,
  };
}

export async function decryptRecordWithAad<T>(
  dek: CryptoKey,
  encrypted: { iv: string; ciphertext: string },
  meta: { userId: string; hlbScope: string; recordId: string; schemaVersion?: number },
): Promise<T> {
  const schemaVersion = meta.schemaVersion ?? VAULT_FORMAT_VERSION;
  const aad = buildRecordAad(meta.userId, meta.hlbScope, meta.recordId, schemaVersion);
  return decryptPayloadWithKey<T>(dek, encrypted.iv, encrypted.ciphertext, vaultUserScope(meta.userId), aad, schemaVersion);
}

/**
 * Checks whether the signed-in user already has a zero-knowledge vault keyring on the server.
 */
export async function hasServerKeyring(userId?: string | null): Promise<boolean> {
  if (!userId) return false;
  try {
    const { data, error } = await supabase
      .from('phase2_vault_keyrings')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle();
    return !error && Boolean(data);
  } catch {
    return false;
  }
}

/**
 * Pushes ONLY wrapped DEK keyring metadata and 100% client-side AES-256-GCM ciphertext
 * to Supabase (`phase2_vault_keyrings` + `phase2_encrypted_records`).
 * Zero plaintext names, phones, addresses, IDs, or passphrases ever leave the browser.
 */
export async function pushZeroKnowledgeVault(
  userId: string | null | undefined,
  session: UnlockedVaultSession,
  state: PhaseTwoState,
  allowSensitiveIdRetention = false,
): Promise<{ ok: boolean; syncedAt?: string; error?: string }> {
  if (!userId) return { ok: false, error: 'Sign in to sync your encrypted vault.' };
  if (
    !session.recoverySaltB64 ||
    !session.recoveryWrappedDekB64 ||
    !session.recoveryWrappedDekIvB64
  ) {
    return { ok: false, error: 'Create your secret recovery code first to enable online backup.' };
  }

  try {
    const sanitized = sanitizeStateForStorage(state, allowSensitiveIdRetention);
    const { iv, ciphertext, hlbKeyHash } = await encryptRecordWithAad(session.key, sanitized, {
      userId,
      hlbScope: VAULT_ROOT_HLB_SCOPE,
      recordId: VAULT_ROOT_RECORD_ID,
      schemaVersion: VAULT_FORMAT_VERSION,
    });

    const now = new Date().toISOString();
    const { error: keyringError } = await supabase.from('phase2_vault_keyrings').upsert(
      {
        user_id: userId,
        key_version: VAULT_FORMAT_VERSION,
        kdf: 'PBKDF2-SHA256',
        kdf_iterations: session.iterations,
        kdf_salt: session.saltB64 || '',
        wrapped_dek: session.wrappedDekB64 || '',
        wrapped_dek_iv: session.wrappedDekIvB64 || '',
        recovery_salt: session.recoverySaltB64,
        recovery_wrapped_dek: session.recoveryWrappedDekB64,
        recovery_wrapped_dek_iv: session.recoveryWrappedDekIvB64,
        retention_days: session.retentionDays,
        updated_at: now,
      },
      { onConflict: 'user_id' },
    );
    if (keyringError) {
      return { ok: false, error: keyringError.message || 'Could not sync vault keyring.' };
    }

    const { error: recordError } = await supabase.from('phase2_encrypted_records').upsert(
      {
        id: VAULT_ROOT_RECORD_ID,
        user_id: userId,
        hlb_key_hash: hlbKeyHash,
        record_type: 'vault_state',
        schema_version: VAULT_FORMAT_VERSION,
        iv,
        ciphertext,
        updated_at: now,
      },
      { onConflict: 'user_id,id' },
    );
    if (recordError) {
      return { ok: false, error: recordError.message || 'Could not sync encrypted vault payload.' };
    }

    return { ok: true, syncedAt: now };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Encrypted cloud sync unavailable offline.' };
  }
}

/**
 * Fetches wrapped keyring + encrypted ciphertext from Supabase and unlocks it strictly
 * client-side on a new device, hydrating the local IndexedDB vault.
 */
export async function pullZeroKnowledgeVault(
  userId: string,
  credentials: { mode: 'passphrase'; passphrase: string } | { mode: 'recovery'; recoveryKey: string; newPassphrase: string },
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState }> {
  const [{ data: keyring, error: keyringErr }, { data: encryptedRow, error: recordErr }] = await Promise.all([
    supabase.from('phase2_vault_keyrings').select('*').eq('user_id', userId).maybeSingle(),
    supabase
      .from('phase2_encrypted_records')
      .select('*')
      .eq('user_id', userId)
      .eq('id', VAULT_ROOT_RECORD_ID)
      .maybeSingle(),
  ]);

  if (keyringErr || !keyring) {
    throw new Error('No cloud encrypted vault found for this account.');
  }
  if (recordErr || !encryptedRow) {
    throw new Error('Cloud vault keyring exists, but no encrypted payload was found.');
  }

  const kr = keyring as ServerKeyringRow;
  const er = encryptedRow as ServerEncryptedRecordRow;

  // Build an ephemeral local record structure with the server's wrapped keyring,
  // unwrap the DEK client-side, then decrypt the server payload with strict AAD.
  const dummyLocalRecord: EncryptedVaultRecord = {
    userScope: vaultUserScope(userId),
    version: kr.key_version || VAULT_FORMAT_VERSION,
    kdf: 'PBKDF2-SHA256',
    cipher: 'AES-256-GCM',
    iterations: kr.kdf_iterations,
    saltB64: kr.kdf_salt,
    wrappedDekB64: kr.wrapped_dek,
    wrappedDekIvB64: kr.wrapped_dek_iv,
    recoverySaltB64: kr.recovery_salt,
    recoveryWrappedDekB64: kr.recovery_wrapped_dek,
    recoveryWrappedDekIvB64: kr.recovery_wrapped_dek_iv,
    ivB64: er.iv,
    ciphertextB64: er.ciphertext,
    retentionDays: kr.retention_days || 30,
    createdAt: kr.created_at,
    updatedAt: er.updated_at,
  };

  // Decrypt using record-bound AAD after unwrapping DEK
  let session: UnlockedVaultSession;
  if (credentials.mode === 'passphrase') {
    // Re-encrypt an empty probe isn't needed: derive/unwrap via helper by decrypting with server AAD directly
    const probeEncrypted = await unwrapOnlyAndDecrypt(userId, dummyLocalRecord, credentials.passphrase);
    session = probeEncrypted.session;
    const state = probeEncrypted.state;
    // Persist hydrated encrypted copy into local IndexedDB
    const localEncrypted = await encryptPayloadWithKey(session.key, state, session.userScope, undefined, VAULT_FORMAT_VERSION);
    await putVaultRecord({
      ...dummyLocalRecord,
      ivB64: localEncrypted.ivB64,
      ciphertextB64: localEncrypted.ciphertextB64,
    });
    return { session, state };
  }

  // Recovery key path: unwrap DEK with recovery key and re-wrap under new passphrase
  const recovered = await recoverServerRecord(userId, dummyLocalRecord, er, credentials.recoveryKey, credentials.newPassphrase);
  await pushZeroKnowledgeVault(userId, recovered.session, recovered.state, false);
  return recovered;
}

async function unwrapOnlyAndDecrypt(
  userId: string,
  keyringRecord: EncryptedVaultRecord,
  passphrase: string,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState }> {
  if (!keyringRecord.saltB64 || !keyringRecord.wrappedDekB64 || !keyringRecord.wrappedDekIvB64) {
    throw new Error('No password is set for this backup yet. Use your secret code instead.');
  }
  const salt = base64ToBytes(keyringRecord.saltB64);
  const kek = await deriveVaultKey(passphrase, salt, keyringRecord.iterations);
  const iv = base64ToBytes(keyringRecord.wrappedDekIvB64!);
  const wrapped = base64ToBytes(keyringRecord.wrappedDekB64!);
  const aad = new TextEncoder().encode(`nakshabot-phase2-dek-wrap:v2:${keyringRecord.userScope}:passphrase`);
  let dekRaw: ArrayBuffer;
  try {
    dekRaw = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, kek, wrapped);
  } catch {
    throw new Error('Incorrect passphrase or corrupted cloud vault.');
  }
  const dekKey = await globalThis.crypto.subtle.importKey('raw', dekRaw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  new Uint8Array(dekRaw).fill(0);

  const state = await decryptRecordWithAad<PhaseTwoState>(
    dekKey,
    { iv: keyringRecord.ivB64, ciphertext: keyringRecord.ciphertextB64 },
    {
      userId,
      hlbScope: VAULT_ROOT_HLB_SCOPE,
      recordId: VAULT_ROOT_RECORD_ID,
      schemaVersion: keyringRecord.version || VAULT_FORMAT_VERSION,
    },
  );

  return {
    session: {
      userScope: keyringRecord.userScope,
      version: keyringRecord.version || VAULT_FORMAT_VERSION,
      key: dekKey,
      saltB64: keyringRecord.saltB64,
      iterations: keyringRecord.iterations,
      retentionDays: keyringRecord.retentionDays,
      createdAt: keyringRecord.createdAt,
      updatedAt: keyringRecord.updatedAt,
      wrappedDekB64: keyringRecord.wrappedDekB64,
      wrappedDekIvB64: keyringRecord.wrappedDekIvB64,
      recoverySaltB64: keyringRecord.recoverySaltB64,
      recoveryWrappedDekB64: keyringRecord.recoveryWrappedDekB64,
      recoveryWrappedDekIvB64: keyringRecord.recoveryWrappedDekIvB64,
    },
    state,
  };
}

async function recoverServerRecord(
  userId: string,
  keyringRecord: EncryptedVaultRecord,
  er: ServerEncryptedRecordRow,
  recoveryKey: string,
  newPassphrase: string,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState }> {
  const recSalt = base64ToBytes(keyringRecord.recoverySaltB64!);
  const recKek = await deriveVaultKey(normalizeRecoveryKey(recoveryKey), recSalt, keyringRecord.iterations);
  const recIv = base64ToBytes(keyringRecord.recoveryWrappedDekIvB64!);
  const recWrapped = base64ToBytes(keyringRecord.recoveryWrappedDekB64!);
  const recAad = new TextEncoder().encode(`nakshabot-phase2-dek-wrap:v2:${keyringRecord.userScope}:recovery`);
  let dekRaw: ArrayBuffer;
  try {
    dekRaw = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: recIv, additionalData: recAad }, recKek, recWrapped);
  } catch {
    throw new Error('Invalid recovery key or corrupted cloud vault keyring.');
  }
  const dekKey = await globalThis.crypto.subtle.importKey('raw', dekRaw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  new Uint8Array(dekRaw).fill(0);

  const state = await decryptRecordWithAad<PhaseTwoState>(
    dekKey,
    { iv: er.iv, ciphertext: er.ciphertext },
    {
      userId,
      hlbScope: VAULT_ROOT_HLB_SCOPE,
      recordId: VAULT_ROOT_RECORD_ID,
      schemaVersion: er.schema_version || VAULT_FORMAT_VERSION,
    },
  );

  // Save locally with local AAD then delegate passphrase re-wrapping cleanly to unlockVaultWithRecoveryKey
  const localEnc = await encryptPayloadWithKey(dekKey, state, keyringRecord.userScope, undefined, VAULT_FORMAT_VERSION);
  const localRec: EncryptedVaultRecord = {
    ...keyringRecord,
    ivB64: localEnc.ivB64,
    ciphertextB64: localEnc.ciphertextB64,
  };
  await putVaultRecord(localRec);
  return unlockVaultWithRecoveryKey(userId, recoveryKey, newPassphrase, localRec);
}

/**
 * Deletes any HLB-scoped remote ciphertext rows in `phase2_encrypted_records` matching
 * `hashHlbScope(userId, hlb)` and pushes the updated encrypted vault root payload so the
 * wiped HLB is removed from both local IndexedDB and cloud storage.
 */
export async function wipeRemoteHlbCiphertext(
  userId: string | null | undefined,
  session: UnlockedVaultSession,
  updatedStateWithoutHlb: PhaseTwoState,
  hlb: string,
  allowSensitiveIdRetention = false,
): Promise<{ ok: boolean; deletedRemoteRows: number; error?: string }> {
  if (!userId) return { ok: true, deletedRemoteRows: 0 };
  try {
    const hlbHash = await hashHlbScope(userId, hlb);
    const { data, error: delError } = await supabase
      .from('phase2_encrypted_records')
      .delete()
      .eq('user_id', userId)
      .eq('hlb_key_hash', hlbHash)
      .select('id');

    if (delError) {
      return { ok: false, deletedRemoteRows: 0, error: delError.message || 'Could not delete remote HLB records.' };
    }

    // Re-sync the root encrypted vault blob so the wiped HLB is no longer inside vault_state
    const syncRes = await pushZeroKnowledgeVault(userId, session, updatedStateWithoutHlb, allowSensitiveIdRetention);
    return {
      ok: syncRes.ok,
      deletedRemoteRows: Array.isArray(data) ? data.length : 0,
      error: syncRes.error,
    };
  } catch (err: any) {
    return { ok: false, deletedRemoteRows: 0, error: err?.message || 'Remote HLB wipe unavailable offline.' };
  }
}

// Re-export helper so callers don't need extra imports
export { unlockEncryptedVaultRecord };
