import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { emptyPhaseTwoState, normalizeHlb, type PhaseTwoState } from './phase-two';
import { sanitizeStateForStorage } from './phase-two-privacy';

export const VAULT_FORMAT_VERSION = 2;
export const VAULT_KDF_ITERATIONS = 600_000;
export const VAULT_MIN_PASSPHRASE_LENGTH = 8;
export const VAULT_IDLE_LOCK_MS = 15 * 60 * 1000; // 15 minutes

const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface VaultKeyringMetadata {
  version: number;
  kdf: 'PBKDF2-SHA256';
  cipher: 'AES-256-GCM';
  iterations: number;
  saltB64: string;
  wrappedDekB64: string;
  wrappedDekIvB64: string;
  recoverySaltB64: string;
  recoveryWrappedDekB64: string;
  recoveryWrappedDekIvB64: string;
  retentionDays: number;
  createdAt: string;
  updatedAt: string;
}

export interface EncryptedVaultRecord {
  userScope: string;
  version: number;
  kdf: 'PBKDF2-SHA256';
  cipher: 'AES-256-GCM';
  iterations: number;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  retentionDays: number;
  createdAt: string;
  updatedAt: string;
  // v2 KEK/DEK key hierarchy fields (absent in legacy v1 records)
  wrappedDekB64?: string;
  wrappedDekIvB64?: string;
  recoverySaltB64?: string;
  recoveryWrappedDekB64?: string;
  recoveryWrappedDekIvB64?: string;
  // Device-bound wrap: DEK wrapped by a non-extractable per-device key so the
  // vault opens automatically for the signed-in user on this device.
  deviceWrappedDekB64?: string;
  deviceWrappedDekIvB64?: string;
}

export interface VaultBackupEnvelope {
  format: 'nakshabot-phase2-encrypted-vault-backup';
  version: number;
  exportedAt: string;
  hlbFilter?: string;
  kdf: 'PBKDF2-SHA256';
  cipher: 'AES-256-GCM';
  iterations: number;
  saltB64: string;
  wrappedDekB64?: string;
  wrappedDekIvB64?: string;
  ivB64: string;
  ciphertextB64: string;
  note: string;
}

export interface UnlockedVaultSession {
  userScope: string;
  version: number;
  /** Non-extractable AES-256-GCM Data Encryption Key (DEK) kept strictly in memory. */
  key: CryptoKey;
  saltB64: string;
  iterations: number;
  retentionDays: number;
  createdAt: string;
  updatedAt: string;
  wrappedDekB64?: string;
  wrappedDekIvB64?: string;
  recoverySaltB64?: string;
  recoveryWrappedDekB64?: string;
  recoveryWrappedDekIvB64?: string;
  deviceWrappedDekB64?: string;
  deviceWrappedDekIvB64?: string;
}

interface DeviceKekRecord {
  userScope: string;
  kek: CryptoKey;
  createdAt: string;
}

interface PhaseTwoVaultDB extends DBSchema {
  vaults: {
    key: string;
    value: EncryptedVaultRecord;
  };
  device_keks: {
    key: string;
    value: DeviceKekRecord;
  };
}

let vaultDbPromise: Promise<IDBPDatabase<PhaseTwoVaultDB>> | null = null;

function getVaultDB(): Promise<IDBPDatabase<PhaseTwoVaultDB>> {
  if (!vaultDbPromise) {
    vaultDbPromise = openDB<PhaseTwoVaultDB>('nakshabot-phase2-vault', 2, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('vaults')) {
          db.createObjectStore('vaults', { keyPath: 'userScope' });
        }
        if (!db.objectStoreNames.contains('device_keks')) {
          db.createObjectStore('device_keks', { keyPath: 'userScope' });
        }
      },
    });
  }
  return vaultDbPromise;
}

function getWebCrypto(): Crypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.subtle) {
    throw new Error('Encrypted storage requires Web Crypto (HTTPS or localhost).');
  }
  return cryptoObj;
}

export function vaultUserScope(userId?: string | null): string {
  return userId ? `user:${userId}` : 'guest';
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBufferBytes(text: string): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.byteLength);
  const out = new Uint8Array(buffer);
  out.set(encoded);
  return out;
}

function aadForScope(userScope: string, version = VAULT_FORMAT_VERSION): Uint8Array<ArrayBuffer> {
  return toArrayBufferBytes(`nakshabot-phase2-vault:v${version}:${userScope}`);
}

type DekWrapPurpose = 'passphrase' | 'recovery' | 'device';

function aadForDekWrap(userScope: string, purpose: DekWrapPurpose): Uint8Array<ArrayBuffer> {
  return toArrayBufferBytes(`nakshabot-phase2-dek-wrap:v2:${userScope}:${purpose}`);
}

export function validateVaultPassphrase(passphrase: string): string | null {
  if (!passphrase || passphrase.length < VAULT_MIN_PASSPHRASE_LENGTH) {
    return `Use a passphrase of at least ${VAULT_MIN_PASSPHRASE_LENGTH} characters.`;
  }
  return null;
}

/**
 * Generates a high-entropy 160-bit recovery key formatted into readable 4-char blocks:
 * NB27-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX
 */
export function generateRecoveryKey(): string {
  const cryptoObj = getWebCrypto();
  const bytes = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < 32; i += 1) {
    raw += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  }
  const chunks = raw.match(/.{1,4}/g) || [raw];
  return `NB27-${chunks.join('-')}`;
}

export function normalizeRecoveryKey(input: string): string {
  const cleaned = String(input || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!cleaned) return '';
  return cleaned.startsWith('NB27') ? cleaned : `NB27${cleaned}`;
}

export async function deriveVaultKey(
  passphrase: string,
  saltBytes: Uint8Array<ArrayBuffer>,
  iterations = VAULT_KDF_ITERATIONS,
): Promise<CryptoKey> {
  const cryptoObj = getWebCrypto();
  const baseKey = await cryptoObj.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return cryptoObj.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function importNonExtractableDek(rawBytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const cryptoObj = getWebCrypto();
  return cryptoObj.subtle.importKey(
    'raw',
    rawBytes,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function wrapDekBytesWithKek(
  dekRawBytes: Uint8Array<ArrayBuffer>,
  kek: CryptoKey,
  userScope: string,
  purpose: DekWrapPurpose,
): Promise<{ wrappedDekB64: string; wrappedDekIvB64: string }> {
  const cryptoObj = getWebCrypto();
  const iv = new Uint8Array(new ArrayBuffer(12));
  cryptoObj.getRandomValues(iv);
  const encrypted = await cryptoObj.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: aadForDekWrap(userScope, purpose),
    },
    kek,
    dekRawBytes,
  );
  return {
    wrappedDekB64: bytesToBase64(new Uint8Array(encrypted)),
    wrappedDekIvB64: bytesToBase64(iv),
  };
}

async function unwrapDekBytesWithKek(
  wrappedDekB64: string,
  wrappedDekIvB64: string,
  kek: CryptoKey,
  userScope: string,
  purpose: DekWrapPurpose,
): Promise<Uint8Array<ArrayBuffer>> {
  const cryptoObj = getWebCrypto();
  const iv = base64ToBytes(wrappedDekIvB64);
  const wrapped = base64ToBytes(wrappedDekB64);
  try {
    const plain = await cryptoObj.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: aadForDekWrap(userScope, purpose),
      },
      kek,
      wrapped,
    );
    const out = new Uint8Array(new ArrayBuffer(plain.byteLength));
    out.set(new Uint8Array(plain));
    return out;
  } catch {
    throw new Error(
      purpose === 'recovery'
        ? 'Invalid recovery key or corrupted vault keyring.'
        : purpose === 'device'
          ? 'This device key could not open the vault.'
          : 'Incorrect passphrase or corrupted vault data.',
    );
  }
}

// ---------------------------------------------------------------------------
// Device-bound key (automatic safeguards at sign-in)
// ---------------------------------------------------------------------------
// A random, NON-EXTRACTABLE AES-256-GCM key is generated once per user on each
// device and kept in IndexedDB. It wraps the vault DEK so the encrypted vault
// opens automatically for the signed-in user — no passphrase prompt. Records stay
// AES-256-GCM encrypted at rest; the raw key bytes can never be read by script.
// Cloud backup still needs a separate backup passphrase (zero-knowledge).

const memoryDeviceKeks = new Map<string, CryptoKey>();

async function getDeviceKek(userScope: string, create: boolean): Promise<CryptoKey | null> {
  const cached = memoryDeviceKeks.get(userScope);
  if (cached) return cached;
  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await getVaultDB();
      const existing = await db.get('device_keks', userScope);
      if (existing?.kek) {
        memoryDeviceKeks.set(userScope, existing.kek);
        return existing.kek;
      }
    } catch {
      // fall through to in-memory key
    }
  }
  if (!create) return null;
  const kek = await getWebCrypto().subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  ) as CryptoKey;
  memoryDeviceKeks.set(userScope, kek);
  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await getVaultDB();
      await db.put('device_keks', { userScope, kek, createdAt: new Date().toISOString() });
    } catch {
      // Private browsing / storage blocked: key lives for this tab only.
    }
  }
  return kek;
}

async function forgetDeviceKek(userScope: string): Promise<void> {
  memoryDeviceKeks.delete(userScope);
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await getVaultDB();
    await db.delete('device_keks', userScope);
  } catch {
    // ignore
  }
}

/** Wraps raw DEK bytes with this device's key. Never throws — returns {} on failure. */
async function deviceWrapFields(
  dekRaw: Uint8Array<ArrayBuffer>,
  userScope: string,
): Promise<{ deviceWrappedDekB64?: string; deviceWrappedDekIvB64?: string }> {
  try {
    const kek = await getDeviceKek(userScope, true);
    if (!kek) return {};
    const wrapped = await wrapDekBytesWithKek(dekRaw, kek, userScope, 'device');
    return { deviceWrappedDekB64: wrapped.wrappedDekB64, deviceWrappedDekIvB64: wrapped.wrappedDekIvB64 };
  } catch {
    return {};
  }
}

/** True when the vault has a backup passphrase (needed for password-protected portable backups). */
export function sessionHasBackupPassphrase(session: UnlockedVaultSession | null | undefined): boolean {
  return Boolean(
    session?.wrappedDekB64 &&
    session.wrappedDekIvB64 &&
    session.saltB64 &&
    session.recoveryWrappedDekB64,
  );
}

/** True when the vault has a zero-knowledge recovery code wrap (enables automatic cloud backup). */
export function sessionHasRecoveryKey(session: UnlockedVaultSession | null | undefined): boolean {
  return Boolean(
    session?.recoverySaltB64 &&
    session.recoveryWrappedDekB64 &&
    session.recoveryWrappedDekIvB64,
  );
}

/**
 * First-login automatic vault setup:
 * - Creates a random 256-bit AES-GCM Data Encryption Key (non-extractable in memory).
 * - Wraps it with this device's non-extractable key so it opens automatically with zero prompts.
 * - Wraps it with a high-entropy Recovery Code (`NB27-...`) via 600k-round PBKDF2-SHA256
 *   so the user can always restore their encrypted cloud box on a new device.
 * - Never sends plaintext records or the recovery code to the server.
 */
export async function createAutoVaultWithRecoveryKey(
  userId: string | null | undefined,
  initialState: PhaseTwoState = emptyPhaseTwoState(),
  retentionDays = 30,
  allowSensitiveIdRetention = false,
  kdfIterations = VAULT_KDF_ITERATIONS,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState; recoveryKey: string }> {
  const cryptoObj = getWebCrypto();
  const userScope = vaultUserScope(userId);
  const dekRaw = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(dekRaw);

  const recoverySalt = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(recoverySalt);
  const recoverySaltB64 = bytesToBase64(recoverySalt);
  const recoveryKey = generateRecoveryKey();
  const recoveryKek = await deriveVaultKey(normalizeRecoveryKey(recoveryKey), recoverySalt, kdfIterations);

  const [recoveryWrapped, dekKey, device] = await Promise.all([
    wrapDekBytesWithKek(dekRaw, recoveryKek, userScope, 'recovery'),
    importNonExtractableDek(dekRaw),
    deviceWrapFields(dekRaw, userScope),
  ]);
  dekRaw.fill(0);

  if (!device.deviceWrappedDekB64) {
    throw new Error('This browser could not create a private lock key.');
  }

  const sanitized = sanitizeStateForStorage(initialState, allowSensitiveIdRetention);
  const { ivB64, ciphertextB64 } = await encryptPayloadWithKey(dekKey, sanitized, userScope, undefined, VAULT_FORMAT_VERSION);
  const now = new Date().toISOString();
  const safeRetention = Math.max(1, Math.min(365, Math.round(retentionDays || 30)));

  const record: EncryptedVaultRecord = {
    userScope,
    version: VAULT_FORMAT_VERSION,
    kdf: 'PBKDF2-SHA256',
    cipher: 'AES-256-GCM',
    iterations: kdfIterations,
    saltB64: '',
    wrappedDekB64: '',
    wrappedDekIvB64: '',
    recoverySaltB64,
    recoveryWrappedDekB64: recoveryWrapped.wrappedDekB64,
    recoveryWrappedDekIvB64: recoveryWrapped.wrappedDekIvB64,
    ...device,
    ivB64,
    ciphertextB64,
    retentionDays: safeRetention,
    createdAt: now,
    updatedAt: now,
  };
  await putVaultRecord(record);
  return { session: sessionFromRecord(record, dekKey), state: sanitized, recoveryKey };
}

function sessionFromRecord(record: EncryptedVaultRecord, key: CryptoKey): UnlockedVaultSession {
  return {
    userScope: record.userScope,
    version: record.version || VAULT_FORMAT_VERSION,
    key,
    saltB64: record.saltB64,
    iterations: record.iterations || VAULT_KDF_ITERATIONS,
    retentionDays: record.retentionDays || 30,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    wrappedDekB64: record.wrappedDekB64,
    wrappedDekIvB64: record.wrappedDekIvB64,
    recoverySaltB64: record.recoverySaltB64,
    recoveryWrappedDekB64: record.recoveryWrappedDekB64,
    recoveryWrappedDekIvB64: record.recoveryWrappedDekIvB64,
    deviceWrappedDekB64: record.deviceWrappedDekB64,
    deviceWrappedDekIvB64: record.deviceWrappedDekIvB64,
  };
}

/**
 * Opens the vault silently with this device's key. Returns null when there is no
 * vault yet, or when the vault was created elsewhere / with an older version and
 * must be opened once with its passphrase (after which it is bound to this device).
 */
export async function openVaultWithDeviceKey(
  userId: string | null | undefined,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState } | null> {
  const record = await getVaultRecord(userId);
  if (!record?.deviceWrappedDekB64 || !record.deviceWrappedDekIvB64) return null;
  const kek = await getDeviceKek(record.userScope, false);
  if (!kek) return null;
  try {
    const dekRaw = await unwrapDekBytesWithKek(
      record.deviceWrappedDekB64,
      record.deviceWrappedDekIvB64,
      kek,
      record.userScope,
      'device',
    );
    const dekKey = await importNonExtractableDek(dekRaw);
    dekRaw.fill(0);
    const state = await decryptPayloadWithKey<PhaseTwoState>(
      dekKey,
      record.ivB64,
      record.ciphertextB64,
      record.userScope,
      undefined,
      record.version || VAULT_FORMAT_VERSION,
    );
    return { session: sessionFromRecord(record, dekKey), state };
  } catch {
    return null;
  }
}

/** Creates a new encrypted vault that opens automatically on this device (no passphrase). */
export async function createDeviceVault(
  userId: string | null | undefined,
  initialState: PhaseTwoState = emptyPhaseTwoState(),
  retentionDays = 30,
  allowSensitiveIdRetention = false,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState }> {
  const cryptoObj = getWebCrypto();
  const userScope = vaultUserScope(userId);
  const dekRaw = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(dekRaw);
  const [device, dekKey] = await Promise.all([
    deviceWrapFields(dekRaw, userScope),
    importNonExtractableDek(dekRaw),
  ]);
  dekRaw.fill(0);
  if (!device.deviceWrappedDekB64) {
    throw new Error('This browser could not create a device key for encrypted storage.');
  }

  const sanitized = sanitizeStateForStorage(initialState, allowSensitiveIdRetention);
  const { ivB64, ciphertextB64 } = await encryptPayloadWithKey(dekKey, sanitized, userScope, undefined, VAULT_FORMAT_VERSION);
  const now = new Date().toISOString();
  const record: EncryptedVaultRecord = {
    userScope,
    version: VAULT_FORMAT_VERSION,
    kdf: 'PBKDF2-SHA256',
    cipher: 'AES-256-GCM',
    iterations: VAULT_KDF_ITERATIONS,
    saltB64: '',
    ivB64,
    ciphertextB64,
    retentionDays: Math.max(1, Math.min(365, Math.round(retentionDays || 30))),
    createdAt: now,
    updatedAt: now,
    ...device,
  };
  await putVaultRecord(record);
  return { session: sessionFromRecord(record, dekKey), state: sanitized };
}

/**
 * Adds a backup passphrase (+ Recovery Key) to a device-bound vault so it can be
 * synced to the cloud or exported as a portable backup. The DEK is unchanged, so
 * no record needs re-encryption.
 */
export async function addBackupPassphrase(
  session: UnlockedVaultSession,
  passphrase: string,
  kdfIterations = VAULT_KDF_ITERATIONS,
): Promise<{ session: UnlockedVaultSession; recoveryKey: string }> {
  const validationError = validateVaultPassphrase(passphrase);
  if (validationError) throw new Error(validationError);
  if (!session.deviceWrappedDekB64 || !session.deviceWrappedDekIvB64) {
    throw new Error('Open the vault on this device first.');
  }
  const kek = await getDeviceKek(session.userScope, false);
  if (!kek) throw new Error('This device key is missing. Sign in again on this device.');
  const dekRaw = await unwrapDekBytesWithKek(
    session.deviceWrappedDekB64,
    session.deviceWrappedDekIvB64,
    kek,
    session.userScope,
    'device',
  );
  const cryptoObj = getWebCrypto();
  const salt = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(salt);
  const recoverySalt = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(recoverySalt);
  const recoveryKey = generateRecoveryKey();
  const [passKek, recoveryKek] = await Promise.all([
    deriveVaultKey(passphrase, salt, kdfIterations),
    deriveVaultKey(normalizeRecoveryKey(recoveryKey), recoverySalt, kdfIterations),
  ]);
  const [passWrapped, recoveryWrapped] = await Promise.all([
    wrapDekBytesWithKek(dekRaw, passKek, session.userScope, 'passphrase'),
    wrapDekBytesWithKek(dekRaw, recoveryKek, session.userScope, 'recovery'),
  ]);
  dekRaw.fill(0);

  const now = new Date().toISOString();
  const nextSession: UnlockedVaultSession = {
    ...session,
    saltB64: bytesToBase64(salt),
    iterations: kdfIterations,
    wrappedDekB64: passWrapped.wrappedDekB64,
    wrappedDekIvB64: passWrapped.wrappedDekIvB64,
    recoverySaltB64: bytesToBase64(recoverySalt),
    recoveryWrappedDekB64: recoveryWrapped.wrappedDekB64,
    recoveryWrappedDekIvB64: recoveryWrapped.wrappedDekIvB64,
    updatedAt: now,
  };
  const existing = await getVaultRecordByScope(session.userScope);
  if (existing) {
    await putVaultRecord({
      ...existing,
      iterations: kdfIterations,
      saltB64: nextSession.saltB64,
      wrappedDekB64: nextSession.wrappedDekB64,
      wrappedDekIvB64: nextSession.wrappedDekIvB64,
      recoverySaltB64: nextSession.recoverySaltB64,
      recoveryWrappedDekB64: nextSession.recoveryWrappedDekB64,
      recoveryWrappedDekIvB64: nextSession.recoveryWrappedDekIvB64,
      updatedAt: now,
    });
  }
  return { session: nextSession, recoveryKey };
}

async function getVaultRecordByScope(userScope: string): Promise<EncryptedVaultRecord | null> {
  if (typeof indexedDB === 'undefined') return null;
  const db = await getVaultDB();
  return (await db.get('vaults', userScope)) || null;
}

export async function encryptPayloadWithKey(
  key: CryptoKey,
  payload: unknown,
  userScope: string,
  customAad?: string,
  formatVersion = VAULT_FORMAT_VERSION,
): Promise<{ ivB64: string; ciphertextB64: string }> {
  const cryptoObj = getWebCrypto();
  const iv = new Uint8Array(new ArrayBuffer(12));
  cryptoObj.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const encrypted = await cryptoObj.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: customAad ? toArrayBufferBytes(customAad) : aadForScope(userScope, formatVersion),
    },
    key,
    plaintext,
  );
  return {
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptPayloadWithKey<T>(
  key: CryptoKey,
  ivB64: string,
  ciphertextB64: string,
  userScope: string,
  customAad?: string,
  formatVersion = VAULT_FORMAT_VERSION,
): Promise<T> {
  const cryptoObj = getWebCrypto();
  const iv = base64ToBytes(ivB64);
  const ciphertext = base64ToBytes(ciphertextB64);
  try {
    const decrypted = await cryptoObj.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: customAad ? toArrayBufferBytes(customAad) : aadForScope(userScope, formatVersion),
      },
      key,
      ciphertext,
    );
    return JSON.parse(new TextDecoder().decode(decrypted)) as T;
  } catch {
    throw new Error('Incorrect passphrase or corrupted vault data.');
  }
}

export async function getVaultRecord(userId?: string | null): Promise<EncryptedVaultRecord | null> {
  if (typeof indexedDB === 'undefined') return null;
  const db = await getVaultDB();
  const record = await db.get('vaults', vaultUserScope(userId));
  return record || null;
}

export async function putVaultRecord(record: EncryptedVaultRecord): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await getVaultDB();
  await db.put('vaults', record);
}

export async function hasEncryptedVault(userId?: string | null): Promise<boolean> {
  const record = await getVaultRecord(userId);
  return Boolean(record);
}

export async function createEncryptedVault(
  userId: string | null | undefined,
  passphrase: string,
  initialState: PhaseTwoState = emptyPhaseTwoState(),
  retentionDays = 30,
  allowSensitiveIdRetention = false,
  kdfIterations = VAULT_KDF_ITERATIONS,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState; recoveryKey: string }> {
  const validationError = validateVaultPassphrase(passphrase);
  if (validationError) throw new Error(validationError);

  const cryptoObj = getWebCrypto();
  const userScope = vaultUserScope(userId);

  // 1. Generate random 256-bit DEK raw bytes, wrap independently with Passphrase KEK and Recovery KEK,
  //    then import as a non-extractable CryptoKey and zero out raw bytes immediately.
  const dekRaw = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(dekRaw);

  const salt = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(salt);
  const saltB64 = bytesToBase64(salt);

  const recoverySalt = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(recoverySalt);
  const recoverySaltB64 = bytesToBase64(recoverySalt);

  const recoveryKey = generateRecoveryKey();
  const normalizedRecovery = normalizeRecoveryKey(recoveryKey);

  const [passKek, recoveryKek] = await Promise.all([
    deriveVaultKey(passphrase, salt, kdfIterations),
    deriveVaultKey(normalizedRecovery, recoverySalt, kdfIterations),
  ]);

  const [passWrapped, recoveryWrapped, dekKey, device] = await Promise.all([
    wrapDekBytesWithKek(dekRaw, passKek, userScope, 'passphrase'),
    wrapDekBytesWithKek(dekRaw, recoveryKek, userScope, 'recovery'),
    importNonExtractableDek(dekRaw),
    deviceWrapFields(dekRaw, userScope),
  ]);
  dekRaw.fill(0);

  const sanitized = sanitizeStateForStorage(initialState, allowSensitiveIdRetention);
  const { ivB64, ciphertextB64 } = await encryptPayloadWithKey(dekKey, sanitized, userScope, undefined, VAULT_FORMAT_VERSION);
  const now = new Date().toISOString();
  const safeRetention = Math.max(1, Math.min(365, Math.round(retentionDays || 30)));

  const record: EncryptedVaultRecord = {
    userScope,
    version: VAULT_FORMAT_VERSION,
    kdf: 'PBKDF2-SHA256',
    cipher: 'AES-256-GCM',
    iterations: kdfIterations,
    saltB64,
    wrappedDekB64: passWrapped.wrappedDekB64,
    wrappedDekIvB64: passWrapped.wrappedDekIvB64,
    recoverySaltB64,
    recoveryWrappedDekB64: recoveryWrapped.wrappedDekB64,
    recoveryWrappedDekIvB64: recoveryWrapped.wrappedDekIvB64,
    ...device,
    ivB64,
    ciphertextB64,
    retentionDays: safeRetention,
    createdAt: now,
    updatedAt: now,
  };

  await putVaultRecord(record);

  return {
    session: {
      userScope,
      version: VAULT_FORMAT_VERSION,
      key: dekKey,
      saltB64,
      iterations: kdfIterations,
      retentionDays: safeRetention,
      createdAt: now,
      updatedAt: now,
      wrappedDekB64: passWrapped.wrappedDekB64,
      wrappedDekIvB64: passWrapped.wrappedDekIvB64,
      recoverySaltB64,
      recoveryWrappedDekB64: recoveryWrapped.wrappedDekB64,
      recoveryWrappedDekIvB64: recoveryWrapped.wrappedDekIvB64,
      ...device,
    },
    state: sanitized,
    recoveryKey,
  };
}

export async function unlockEncryptedVaultRecord(
  record: EncryptedVaultRecord,
  passphrase: string,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState }> {
  const salt = base64ToBytes(record.saltB64);
  const iterations = record.iterations || VAULT_KDF_ITERATIONS;
  const formatVersion = record.version || 1;

  let dekKey: CryptoKey;
  let device: { deviceWrappedDekB64?: string; deviceWrappedDekIvB64?: string } = {
    deviceWrappedDekB64: record.deviceWrappedDekB64,
    deviceWrappedDekIvB64: record.deviceWrappedDekIvB64,
  };
  if (formatVersion >= 2 && record.wrappedDekB64 && record.wrappedDekIvB64) {
    const passKek = await deriveVaultKey(passphrase, salt, iterations);
    const dekRaw = await unwrapDekBytesWithKek(
      record.wrappedDekB64,
      record.wrappedDekIvB64,
      passKek,
      record.userScope,
      'passphrase',
    );
    dekKey = await importNonExtractableDek(dekRaw);
    // Bind to this device so the vault opens automatically next time.
    const fresh = await deviceWrapFields(dekRaw, record.userScope);
    if (fresh.deviceWrappedDekB64) device = fresh;
    dekRaw.fill(0);
  } else {
    // Backwards-compatible v1 unlock
    dekKey = await deriveVaultKey(passphrase, salt, iterations);
  }

  const state = await decryptPayloadWithKey<PhaseTwoState>(
    dekKey,
    record.ivB64,
    record.ciphertextB64,
    record.userScope,
    undefined,
    formatVersion,
  );

  return {
    session: {
      userScope: record.userScope,
      version: formatVersion,
      key: dekKey,
      saltB64: record.saltB64,
      iterations,
      retentionDays: record.retentionDays || 30,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      wrappedDekB64: record.wrappedDekB64,
      wrappedDekIvB64: record.wrappedDekIvB64,
      recoverySaltB64: record.recoverySaltB64,
      recoveryWrappedDekB64: record.recoveryWrappedDekB64,
      recoveryWrappedDekIvB64: record.recoveryWrappedDekIvB64,
      ...device,
    },
    state,
  };
}

export async function unlockEncryptedVault(
  userId: string | null | undefined,
  passphrase: string,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState }> {
  const record = await getVaultRecord(userId);
  if (!record) {
    throw new Error('No encrypted vault exists on this device yet.');
  }
  const unlocked = await unlockEncryptedVaultRecord(record, passphrase);
  if (
    unlocked.session.deviceWrappedDekB64 &&
    unlocked.session.deviceWrappedDekB64 !== record.deviceWrappedDekB64
  ) {
    await putVaultRecord({
      ...record,
      deviceWrappedDekB64: unlocked.session.deviceWrappedDekB64,
      deviceWrappedDekIvB64: unlocked.session.deviceWrappedDekIvB64,
    });
  }
  return unlocked;
}

/**
 * Recovers an encrypted v2 vault using the saved Recovery Key and sets a new vault passphrase.
 * Re-wraps the existing DEK without needing to re-encrypt every household record.
 */
export async function unlockVaultWithRecoveryKey(
  userId: string | null | undefined,
  recoveryKeyInput: string,
  newPassphrase: string,
  recordOverride?: EncryptedVaultRecord | null,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState }> {
  const validationError = validateVaultPassphrase(newPassphrase);
  if (validationError) throw new Error(validationError);

  const record = recordOverride || (await getVaultRecord(userId));
  if (!record) {
    throw new Error('No encrypted vault exists on this device yet.');
  }
  if (!record.recoverySaltB64 || !record.recoveryWrappedDekB64 || !record.recoveryWrappedDekIvB64) {
    throw new Error('This vault was created before recovery keys were enabled.');
  }

  const normalizedRecovery = normalizeRecoveryKey(recoveryKeyInput);
  const recoverySalt = base64ToBytes(record.recoverySaltB64);
  const iterations = record.iterations || VAULT_KDF_ITERATIONS;
  const recoveryKek = await deriveVaultKey(normalizedRecovery, recoverySalt, iterations);
  const dekRaw = await unwrapDekBytesWithKek(
    record.recoveryWrappedDekB64,
    record.recoveryWrappedDekIvB64,
    recoveryKek,
    record.userScope,
    'recovery',
  );

  // Re-wrap the same DEK with the new passphrase and a fresh 32-byte salt
  const cryptoObj = getWebCrypto();
  const newSalt = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(newSalt);
  const newSaltB64 = bytesToBase64(newSalt);
  const newPassKek = await deriveVaultKey(newPassphrase, newSalt, iterations);
  const [newPassWrapped, dekKey, device] = await Promise.all([
    wrapDekBytesWithKek(dekRaw, newPassKek, record.userScope, 'passphrase'),
    importNonExtractableDek(dekRaw),
    deviceWrapFields(dekRaw, record.userScope),
  ]);
  dekRaw.fill(0);

  const state = await decryptPayloadWithKey<PhaseTwoState>(
    dekKey,
    record.ivB64,
    record.ciphertextB64,
    record.userScope,
    undefined,
    record.version || VAULT_FORMAT_VERSION,
  );

  const now = new Date().toISOString();
  const updatedRecord: EncryptedVaultRecord = {
    ...record,
    saltB64: newSaltB64,
    wrappedDekB64: newPassWrapped.wrappedDekB64,
    wrappedDekIvB64: newPassWrapped.wrappedDekIvB64,
    ...(device.deviceWrappedDekB64 ? device : {}),
    updatedAt: now,
  };
  await putVaultRecord(updatedRecord);

  return {
    session: sessionFromRecord(updatedRecord, dekKey),
    state,
  };
}

/**
 * Rotates the vault passphrase by verifying the current passphrase and re-wrapping the DEK
 * under a brand-new 32-byte salt and KEK. Existing encrypted records do not need re-encryption.
 */
export async function rotateVaultPassphrase(
  userId: string | null | undefined,
  currentPassphrase: string,
  newPassphrase: string,
  recordOverride?: EncryptedVaultRecord | null,
): Promise<{ session: UnlockedVaultSession; recoveryKey?: string }> {
  const validationError = validateVaultPassphrase(newPassphrase);
  if (validationError) throw new Error(validationError);

  const record = recordOverride || (await getVaultRecord(userId));
  if (!record) {
    throw new Error('No encrypted vault exists on this device.');
  }

  const cryptoObj = getWebCrypto();
  const iterations = record.iterations || VAULT_KDF_ITERATIONS;
  const now = new Date().toISOString();

  // Upgrade legacy v1 vault seamlessly to v2 KEK/DEK hierarchy if needed
  if ((record.version || 1) < 2 || !record.wrappedDekB64 || !record.wrappedDekIvB64) {
    const { state } = await unlockEncryptedVaultRecord(record, currentPassphrase);
    const created = await createEncryptedVault(
      userId,
      newPassphrase,
      state,
      record.retentionDays || 30,
      false,
      iterations,
    );
    return { session: created.session, recoveryKey: created.recoveryKey };
  }

  const oldSalt = base64ToBytes(record.saltB64);
  const oldKek = await deriveVaultKey(currentPassphrase, oldSalt, iterations);
  const dekRaw = await unwrapDekBytesWithKek(
    record.wrappedDekB64,
    record.wrappedDekIvB64,
    oldKek,
    record.userScope,
    'passphrase',
  );

  const newSalt = new Uint8Array(new ArrayBuffer(32));
  cryptoObj.getRandomValues(newSalt);
  const newSaltB64 = bytesToBase64(newSalt);
  const newKek = await deriveVaultKey(newPassphrase, newSalt, iterations);

  const [newPassWrapped, dekKey, device] = await Promise.all([
    wrapDekBytesWithKek(dekRaw, newKek, record.userScope, 'passphrase'),
    importNonExtractableDek(dekRaw),
    deviceWrapFields(dekRaw, record.userScope),
  ]);
  dekRaw.fill(0);

  const updatedRecord: EncryptedVaultRecord = {
    ...record,
    saltB64: newSaltB64,
    wrappedDekB64: newPassWrapped.wrappedDekB64,
    wrappedDekIvB64: newPassWrapped.wrappedDekIvB64,
    ...(device.deviceWrappedDekB64 ? device : {}),
    updatedAt: now,
  };
  await putVaultRecord(updatedRecord);

  return {
    session: { ...sessionFromRecord(updatedRecord, dekKey), updatedAt: now },
  };
}

export async function saveEncryptedVaultState(
  session: UnlockedVaultSession,
  state: PhaseTwoState,
  allowSensitiveIdRetention = false,
): Promise<{ session: UnlockedVaultSession; state: PhaseTwoState; record: EncryptedVaultRecord }> {
  const sanitized = sanitizeStateForStorage(state, allowSensitiveIdRetention);
  const formatVersion = session.version || VAULT_FORMAT_VERSION;
  const { ivB64, ciphertextB64 } = await encryptPayloadWithKey(session.key, sanitized, session.userScope, undefined, formatVersion);
  const now = new Date().toISOString();

  const record: EncryptedVaultRecord = {
    userScope: session.userScope,
    version: formatVersion,
    kdf: 'PBKDF2-SHA256',
    cipher: 'AES-256-GCM',
    iterations: session.iterations,
    saltB64: session.saltB64,
    wrappedDekB64: session.wrappedDekB64,
    wrappedDekIvB64: session.wrappedDekIvB64,
    recoverySaltB64: session.recoverySaltB64,
    recoveryWrappedDekB64: session.recoveryWrappedDekB64,
    recoveryWrappedDekIvB64: session.recoveryWrappedDekIvB64,
    deviceWrappedDekB64: session.deviceWrappedDekB64,
    deviceWrappedDekIvB64: session.deviceWrappedDekIvB64,
    ivB64,
    ciphertextB64,
    retentionDays: session.retentionDays,
    createdAt: session.createdAt,
    updatedAt: now,
  };

  await putVaultRecord(record);

  return {
    session: { ...session, updatedAt: now },
    state: sanitized,
    record,
  };
}

export async function deleteEncryptedVault(userId?: string | null): Promise<void> {
  await forgetDeviceKek(vaultUserScope(userId));
  if (typeof indexedDB === 'undefined') return;
  const db = await getVaultDB();
  await db.delete('vaults', vaultUserScope(userId));
}

export async function buildEncryptedBackupEnvelope(
  session: UnlockedVaultSession,
  state: PhaseTwoState,
  hlb?: string,
  allowSensitiveIdRetention = false,
): Promise<VaultBackupEnvelope> {
  const sanitized = sanitizeStateForStorage(state, allowSensitiveIdRetention);
  const normalizedHlb = hlb ? normalizeHlb(hlb) : '';
  const records = normalizedHlb
    ? sanitized.families.filter(family => normalizeHlb(family.hlb) === normalizedHlb)
    : sanitized.families;
  const backupPayload = {
    product: 'NakshaBot Phase 2',
    exportedAt: new Date().toISOString(),
    hlbFilter: normalizedHlb || null,
    records,
    consents: normalizedHlb
      ? (sanitized.consents[normalizedHlb] ? { [normalizedHlb]: sanitized.consents[normalizedHlb] } : {})
      : sanitized.consents,
    entitlement: normalizedHlb ? sanitized.entitlements[normalizedHlb] : undefined,
  };
  const formatVersion = session.version || VAULT_FORMAT_VERSION;
  const { ivB64, ciphertextB64 } = await encryptPayloadWithKey(session.key, backupPayload, session.userScope, undefined, formatVersion);
  return {
    format: 'nakshabot-phase2-encrypted-vault-backup',
    version: formatVersion,
    exportedAt: backupPayload.exportedAt,
    hlbFilter: hlb,
    kdf: 'PBKDF2-SHA256',
    cipher: 'AES-256-GCM',
    iterations: session.iterations,
    saltB64: session.saltB64,
    wrappedDekB64: session.wrappedDekB64,
    wrappedDekIvB64: session.wrappedDekIvB64,
    ivB64,
    ciphertextB64,
    note: 'Encrypted AES-256-GCM zero-knowledge backup. Sensitive identifiers are redacted by default unless explicitly authorized.',
  };
}

export async function decryptBackupEnvelope<T = Record<string, unknown>>(
  envelope: VaultBackupEnvelope,
  passphrase: string,
  userId?: string | null,
): Promise<T> {
  const userScope = vaultUserScope(userId);
  const salt = base64ToBytes(envelope.saltB64);
  const iterations = envelope.iterations || VAULT_KDF_ITERATIONS;
  const formatVersion = envelope.version || 1;

  let dekKey: CryptoKey;
  if (formatVersion >= 2 && envelope.wrappedDekB64 && envelope.wrappedDekIvB64) {
    const passKek = await deriveVaultKey(passphrase, salt, iterations);
    const dekRaw = await unwrapDekBytesWithKek(
      envelope.wrappedDekB64,
      envelope.wrappedDekIvB64,
      passKek,
      userScope,
      'passphrase',
    );
    dekKey = await importNonExtractableDek(dekRaw);
    dekRaw.fill(0);
  } else {
    dekKey = await deriveVaultKey(passphrase, salt, iterations);
  }

  return decryptPayloadWithKey<T>(dekKey, envelope.ivB64, envelope.ciphertextB64, userScope, undefined, formatVersion);
}

export function downloadEncryptedBackupFile(envelope: VaultBackupEnvelope, hlb?: string): void {
  const blob = new Blob([JSON.stringify(envelope, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `nakshabot-phase2-vault${hlb ? `-hlb-${hlb}` : ''}-${new Date().toISOString().slice(0, 10)}.nakshavault.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function downloadRecoveryKeyFile(recoveryKey: string, email?: string | null): void {
  const content = [
    'NakshaBot — Your Secret Recovery Code',
    '=====================================',
    `Account: ${email || 'This device'}`,
    `Created: ${new Date().toISOString().slice(0, 10)}`,
    '',
    `SECRET CODE: ${recoveryKey}`,
    '',
    'KEEP THIS SAFE:',
    '- Only YOU have this code. NakshaBot cannot see or reset it.',
    '- Use this code to open your saved family records on a new phone.',
    '- If you lose this code and clear your phone data, old records cannot be recovered.',
  ].join('\n');
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `nakshabot-secret-code-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
