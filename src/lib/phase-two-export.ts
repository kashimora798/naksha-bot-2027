/**
 * NakshaBot Phase 2 — Step 8: Exports, Encrypted HLB ZIP Backup/Restore & Safe Deletion
 *
 * Security & privacy guarantees:
 * 1. Every export (PDF, JSON, Encrypted ZIP) runs `sanitizeFamilyForStorage` first so
 *    full Aadhaar, Voter ID, Passport, and Driving Licence numbers NEVER appear unless
 *    `sensitiveIdRetentionAuthorized === true`.
 * 2. Phase 2 is for scanning and arranging information, not identity/document verification —
 *    every PDF footer carries this clear notice.
 * 3. Encrypted HLB `.zip` backups contain ONLY a PII-free `manifest.json` (with SHA-256
 *    integrity digest), `vault-backup.enc.json` (AES-256-GCM ciphertext), and `README.txt`.
 * 4. Individual member deletion removes orphaned documents (`doc.memberId === member.id`)
 *    and automatically promotes a fallback Head of Household with kinship recalculation
 *    when the Head is removed.
 */

import { jsPDF } from 'jspdf';
import autoTable, { type RowInput } from 'jspdf-autotable';
import {
  familyHead,
  makeId,
  memberName,
  normalizeHlb,
  nowIso,
  type ConsentRecord,
  type FamilyMember,
  type FamilyRecord,
  type PhaseTwoState,
} from './phase-two';
import {
  sanitizeFamilyForStorage,
  sanitizeStateForStorage,
} from './phase-two-privacy';
import {
  buildEncryptedBackupEnvelope,
  decryptBackupEnvelope,
  type UnlockedVaultSession,
  type VaultBackupEnvelope,
} from './phase-two-vault';
import {
  ALL_40_QUESTIONS,
  QUESTION_BY_KEY,
  codeForAnswer,
  evaluateQuestionVisibility,
  plainLabelForAnswer,
  type QuestionDefinition,
} from './questions-schema';
import {
  KINSHIP_LABELS,
  formatMemberAge,
  memberAgeNumber,
  orderMembersForRegister,
  parseKinshipRole,
  resolveHeadMemberId,
  swapHouseholdHead,
} from './family-tree';

// ============================================================================
// 1. Zero-Dependency Standard PKZIP (Store mode + IEEE 802.3 CRC-32 + UTF-8)
// ============================================================================

export interface ZipEntryInput {
  name: string;
  data: Uint8Array | string;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const prepared = entries.map(entry => {
    const nameBytes = encoder.encode(entry.name.replace(/^\/+/, ''));
    const dataBytes = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    const crc = computeCrc32(dataBytes);
    return { nameBytes, dataBytes, crc, offset: 0 };
  });

  // Compute total size
  let localTotal = 0;
  let centralTotal = 0;
  for (const item of prepared) {
    item.offset = localTotal;
    localTotal += 30 + item.nameBytes.length + item.dataBytes.length;
    centralTotal += 46 + item.nameBytes.length;
  }
  const totalSize = localTotal + centralTotal + 22;
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);

  const now = new Date();
  const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

  // Local file headers + file data
  let pos = 0;
  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true); // Local file header signature
    view.setUint16(pos + 4, 20, true);     // Version needed (2.0)
    view.setUint16(pos + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(pos + 8, 0, true);      // Compression: store (0)
    view.setUint16(pos + 10, dosTime, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, item.crc, true);
    view.setUint32(pos + 18, item.dataBytes.length, true);
    view.setUint32(pos + 22, item.dataBytes.length, true);
    view.setUint16(pos + 26, item.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true);     // Extra length
    output.set(item.nameBytes, pos + 30);
    output.set(item.dataBytes, pos + 30 + item.nameBytes.length);
    pos += 30 + item.nameBytes.length + item.dataBytes.length;
  }

  // Central directory headers
  const centralOffset = pos;
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true); // Central directory signature
    view.setUint16(pos + 4, 20, true);     // Version made by
    view.setUint16(pos + 6, 20, true);     // Version needed
    view.setUint16(pos + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(pos + 10, 0, true);     // Store
    view.setUint16(pos + 12, dosTime, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, item.crc, true);
    view.setUint32(pos + 20, item.dataBytes.length, true);
    view.setUint32(pos + 24, item.dataBytes.length, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true);     // Extra
    view.setUint16(pos + 32, 0, true);     // Comment
    view.setUint16(pos + 34, 0, true);     // Disk start
    view.setUint16(pos + 36, 0, true);     // Internal attrs
    view.setUint32(pos + 38, 0, true);     // External attrs
    view.setUint32(pos + 42, item.offset, true);
    output.set(item.nameBytes, pos + 46);
    pos += 46 + item.nameBytes.length;
  }

  // End of Central Directory (EOCD)
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 4, 0, true);
  view.setUint16(pos + 6, 0, true);
  view.setUint16(pos + 8, prepared.length, true);
  view.setUint16(pos + 10, prepared.length, true);
  view.setUint32(pos + 12, centralTotal, true);
  view.setUint32(pos + 16, centralOffset, true);
  view.setUint16(pos + 20, 0, true);

  return output;
}

export function readZipArchive(zipBytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const decoder = new TextDecoder();

  // Locate EOCD signature scanning backward
  let eocdPos = -1;
  const minPos = Math.max(0, zipBytes.byteLength - 65557);
  for (let i = zipBytes.byteLength - 22; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error('Invalid ZIP archive: missing End of Central Directory.');
  }

  const entryCount = view.getUint16(eocdPos + 10, true);
  const centralOffset = view.getUint32(eocdPos + 16, true);
  const entries = new Map<string, Uint8Array>();

  let pos = centralOffset;
  for (let idx = 0; idx < entryCount; idx += 1) {
    if (pos + 46 > zipBytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('Corrupted ZIP archive: invalid Central Directory header.');
    }
    const compression = view.getUint16(pos + 10, true);
    if (compression !== 0) {
      throw new Error(`Unsupported ZIP compression method (${compression}). Expected store mode.`);
    }
    const expectedCrc = view.getUint32(pos + 16, true);
    const size = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const name = decoder.decode(zipBytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (localOffset + 30 > zipBytes.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Corrupted ZIP entry "${name}": missing local header.`);
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + size > zipBytes.byteLength) {
      throw new Error(`Corrupted ZIP entry "${name}": truncated payload.`);
    }
    const data = zipBytes.slice(dataStart, dataStart + size);
    const actualCrc = computeCrc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP integrity check failed (CRC-32 mismatch) for "${name}".`);
    }
    entries.set(name, data);
  }

  return entries;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// ============================================================================
// 2. Encrypted HLB ZIP Backup & Verified Restore
// ============================================================================

/** Strictly PII-free manifest stored alongside ciphertext inside the `.zip`. */
export interface EncryptedHlbZipManifest {
  format: 'nakshabot-phase2-encrypted-hlb-zip';
  version: 2;
  hlb: string;
  exportedAt: string;
  householdCount: number;
  memberCount: number;
  documentCount: number;
  encryption: 'AES-256-GCM / PBKDF2-SHA256';
  sensitiveIdsRedacted: boolean;
  envelopeFile: 'vault-backup.enc.json';
  envelopeSha256: string;
  notice: string;
}

export interface EncryptedHlbZipResult {
  fileName: string;
  zipBytes: Uint8Array;
  manifest: EncryptedHlbZipManifest;
}

export interface RestoredHlbBackup {
  sourceFormat: 'zip' | 'json';
  hlb: string | null;
  manifest: EncryptedHlbZipManifest | null;
  records: FamilyRecord[];
  consents: Record<string, ConsentRecord>;
}

export async function buildEncryptedHlbZipBackup(
  session: UnlockedVaultSession,
  state: PhaseTwoState,
  hlb: string,
  sensitiveIdRetentionAuthorized = false,
): Promise<EncryptedHlbZipResult> {
  const normalizedHlb = normalizeHlb(hlb) || hlb;
  const sanitized = sanitizeStateForStorage(state, sensitiveIdRetentionAuthorized);
  const hlbFamilies = sanitized.families.filter(f => normalizeHlb(f.hlb) === normalizedHlb);

  const envelope = await buildEncryptedBackupEnvelope(
    session,
    sanitized,
    normalizedHlb,
    sensitiveIdRetentionAuthorized,
  );
  const envelopeJson = JSON.stringify(envelope, null, 2);
  const envelopeBytes = new TextEncoder().encode(envelopeJson);
  const envelopeSha256 = await sha256Hex(envelopeBytes);

  const manifest: EncryptedHlbZipManifest = {
    format: 'nakshabot-phase2-encrypted-hlb-zip',
    version: 2,
    hlb: normalizedHlb,
    exportedAt: envelope.exportedAt,
    householdCount: hlbFamilies.length,
    memberCount: hlbFamilies.reduce((sum, f) => sum + f.members.length, 0),
    documentCount: hlbFamilies.reduce((sum, f) => sum + f.documents.length, 0),
    encryption: 'AES-256-GCM / PBKDF2-SHA256',
    sensitiveIdsRedacted: !sensitiveIdRetentionAuthorized,
    envelopeFile: 'vault-backup.enc.json',
    envelopeSha256,
    notice: 'NakshaBot Phase 2 encrypted HLB backup. Arrangement records only — not identity or document verification.',
  };

  const readme = [
    'NakshaBot Phase 2 — Encrypted HLB Backup Archive',
    '================================================',
    `HLB Code: ${normalizedHlb}`,
    `Exported At: ${manifest.exportedAt}`,
    `Households: ${manifest.householdCount} | Members: ${manifest.memberCount} | Attached Docs: ${manifest.documentCount}`,
    `Encryption: ${manifest.encryption}`,
    `Sensitive IDs Redacted: ${manifest.sensitiveIdsRedacted ? 'Yes (default privacy safeguard)' : 'Authorized retention'}`,
    '',
    'CONTENTS:',
    '  - manifest.json         PII-free archive metadata & SHA-256 integrity hash',
    '  - vault-backup.enc.json AES-256-GCM encrypted zero-knowledge payload',
    '',
    'HOW TO RESTORE:',
    '  1. Open NakshaBot Phase 2 and unlock your vault.',
    '  2. Open "Encrypted vault & privacy" -> "Restore encrypted backup (.zip or .nakshavault.json)".',
    '  3. Choose this .zip file and enter the passphrase that encrypted it.',
  ].join('\n');

  const zipBytes = createZipArchive([
    { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
    { name: 'vault-backup.enc.json', data: envelopeBytes },
    { name: 'README.txt', data: readme },
  ]);

  const dateTag = manifest.exportedAt.slice(0, 10);
  return {
    fileName: `nakshabot-phase2-hlb-${normalizedHlb}-${dateTag}.zip`,
    zipBytes,
    manifest,
  };
}

export function downloadEncryptedHlbZipBackup(result: EncryptedHlbZipResult): void {
  const copy = new Uint8Array(new ArrayBuffer(result.zipBytes.byteLength));
  copy.set(result.zipBytes);
  const blob = new Blob([copy], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = result.fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Restores either an encrypted HLB `.zip` archive OR a legacy `.nakshavault.json` envelope,
 * validating integrity (CRC-32 + SHA-256) and decrypting client-side with the passphrase.
 */
export async function restoreEncryptedHlbBackupBytes(
  fileBytes: Uint8Array,
  passphrase: string,
  userId?: string | null,
  sensitiveIdRetentionAuthorized = false,
): Promise<RestoredHlbBackup> {
  const isZip =
    fileBytes.byteLength >= 4 &&
    fileBytes[0] === 0x50 &&
    fileBytes[1] === 0x4b &&
    fileBytes[2] === 0x03 &&
    fileBytes[3] === 0x04;

  const decoder = new TextDecoder();
  let envelope: VaultBackupEnvelope;
  let manifest: EncryptedHlbZipManifest | null = null;
  let sourceFormat: 'zip' | 'json' = 'json';

  if (isZip) {
    sourceFormat = 'zip';
    const entries = readZipArchive(fileBytes);
    const manifestBytes = entries.get('manifest.json');
    const envelopeBytes = entries.get('vault-backup.enc.json');
    if (!manifestBytes || !envelopeBytes) {
      throw new Error('ZIP archive is missing manifest.json or vault-backup.enc.json.');
    }
    manifest = JSON.parse(decoder.decode(manifestBytes)) as EncryptedHlbZipManifest;
    if (manifest.format !== 'nakshabot-phase2-encrypted-hlb-zip') {
      throw new Error('Unsupported ZIP backup format.');
    }
    const actualHash = await sha256Hex(envelopeBytes);
    if (manifest.envelopeSha256 && actualHash !== manifest.envelopeSha256) {
      throw new Error('Encrypted backup integrity check failed (SHA-256 mismatch).');
    }
    envelope = JSON.parse(decoder.decode(envelopeBytes)) as VaultBackupEnvelope;
  } else {
    envelope = JSON.parse(decoder.decode(fileBytes)) as VaultBackupEnvelope;
  }

  if (envelope.format !== 'nakshabot-phase2-encrypted-vault-backup') {
    throw new Error('Invalid backup payload: expected a NakshaBot encrypted vault backup.');
  }

  const decrypted = await decryptBackupEnvelope<{
    hlbFilter?: string | null;
    records?: FamilyRecord[];
    consents?: Record<string, ConsentRecord>;
  }>(envelope, passphrase, userId);

  const sanitizedRecords = (Array.isArray(decrypted.records) ? decrypted.records : [])
    .filter((f): f is FamilyRecord => Boolean(f && f.id))
    .map(f => sanitizeFamilyForStorage(f, sensitiveIdRetentionAuthorized));

  return {
    sourceFormat,
    hlb: manifest?.hlb || decrypted.hlbFilter || envelope.hlbFilter || null,
    manifest,
    records: sanitizedRecords,
    consents: decrypted.consents || {},
  };
}

// ============================================================================
// 3. Unicode Bilingual Family & HLB Register PDF Export (Privacy-Sanitized)
// ============================================================================

/**
 * Register PDF formats:
 * - `words` (default): plain readable answers only — "Son", "Male", "Currently married".
 *   No answer codes anywhere (question numbers only label the detail rows).
 * - `codes`: official census answer codes from the Page-3 code chips (Son -> 3, Male -> 1,
 *   Currently married -> 2) so the enumerator can copy them onto the paper form. Column
 *   headers carry the question number (Q2, Q3 …). Non-coded answers (name, age, written
 *   occupation, religion name …) stay as text; unknown/unmatched coded answers print "—"
 *   (drawn as "-" by the PDF's Latin font) and skipped questions print "N/A".
 */
export type RegisterExportFormat = 'words' | 'codes';

export interface RegisterExportOptions {
  /** Defaults to `'words'`. */
  format?: RegisterExportFormat;
}

function resolveRegisterFormat(options?: RegisterExportOptions): RegisterExportFormat {
  return options?.format === 'codes' ? 'codes' : 'words';
}

export interface FamilyExportQuestionRow {
  key: string;
  qCode: string;
  qHindi: string;
  englishLabel: string;
  hindiLabel: string;
  /** Recorded (sanitized) value as stored, `N/A (Skipped)` or `—` (legacy field). */
  value: string;
  /** True when a skip rule makes the question not applicable to this member. */
  skipped: boolean;
  /** `words` cell: plain readable answer, never a code. */
  plainValue: string;
  /** Matched census answer code; null when not a coded question, blank or unmatched. */
  code: string | null;
  /** `codes` cell: the code; text for non-coded/written answers; `—` unmatched; `N/A` skipped. */
  codedValue: string;
  pdfPage: 1 | 2;
}

export interface FamilyExportMemberSection {
  order: number;
  memberId: string;
  displayName: string;
  isHead: boolean;
  /** Recorded relation text, e.g. "Son / बेटा" (legacy field). */
  relationToHead: string;
  relationPlain: string;
  relationCode: string | null;
  ageLabel: string;
  ageNumber: number | null;
  /** Recorded gender (legacy field). */
  gender: string;
  genderPlain: string;
  genderCode: string | null;
  maritalPlain: string;
  maritalCode: string | null;
  rows: FamilyExportQuestionRow[];
}

export interface FamilyRegisterExportPayload {
  hlb: string;
  familyName: string;
  exportedAt: string;
  format: RegisterExportFormat;
  sensitiveIdsRedacted: boolean;
  memberCount: number;
  members: FamilyExportMemberSection[];
}

/** Select-type questions whose answers are commonly written as free text on the paper form. */
const WRITTEN_ANSWER_SELECT_KEYS = new Set<string>(['occupation']);

function isWrittenAnswerQuestion(question: QuestionDefinition): boolean {
  return question.type !== 'select' || WRITTEN_ANSWER_SELECT_KEYS.has(question.key);
}

function buildQuestionRow(
  question: QuestionDefinition,
  member: FamilyMember,
  isHead: boolean,
  referenceDate: Date,
): FamilyExportQuestionRow {
  const visibility = evaluateQuestionVisibility(question, member);
  const recorded = member.fields[question.key]?.trim() || '';
  const base = {
    key: question.key,
    qCode: question.qCode,
    qHindi: question.qHindi,
    englishLabel: question.english,
    hindiLabel: question.hindi,
    pdfPage: question.pdfPage,
    value: !visibility.visible ? 'N/A (Skipped)' : recorded || '—',
  };

  if (!visibility.visible) {
    return { ...base, skipped: true, plainValue: 'N/A (Skipped)', code: null, codedValue: 'N/A' };
  }

  if (question.key === 'age') {
    // DOB-aware; infant 0 is a valid age, unknown stays "—"
    const age = memberAgeNumber(member, referenceDate);
    return {
      ...base,
      skipped: false,
      plainValue: formatMemberAge(member, { compact: true, referenceDate }),
      code: null,
      codedValue: age === null ? '—' : String(age),
    };
  }

  // The Head of Household is always "Head" on the register, whatever stale text Q2 holds.
  // Masked IDs ("••••4567") print as "****4567" because the PDF's Latin font has no bullet.
  const answer = (question.key === 'relationToHead' && isHead ? KINSHIP_LABELS.head : recorded).replace(/•/g, '*');
  if (!answer || answer === '—') {
    return { ...base, skipped: false, plainValue: '—', code: null, codedValue: '—' };
  }

  const code = codeForAnswer(question.key, answer);
  const plainValue = plainLabelForAnswer(question.key, answer) || '—';
  const isCodedQuestion = Boolean(question.codeChips?.length);
  const codedValue = !isCodedQuestion
    ? plainValue
    : code ?? (isWrittenAnswerQuestion(question) ? plainValue : '—');
  return { ...base, skipped: false, plainValue, code, codedValue };
}

/**
 * Prepares the strictly sanitized Q1–Q40 structured data for a family register export.
 * Members are in census register order (`orderMembersForRegister`); every row carries both the
 * plain word (`plainValue`) and the census code cell (`codedValue`).
 */
export function prepareFamilyRegisterExportData(
  family: FamilyRecord,
  sensitiveIdRetentionAuthorized = false,
  options: RegisterExportOptions = {},
): FamilyRegisterExportPayload {
  const format = resolveRegisterFormat(options);
  const safeFamily = sanitizeFamilyForStorage(family, sensitiveIdRetentionAuthorized);
  const referenceDate = new Date();
  const headId = resolveHeadMemberId(safeFamily.members, safeFamily.headMemberId);
  const ordered = orderMembersForRegister(safeFamily.members, { headMemberId: headId, referenceDate });

  const members: FamilyExportMemberSection[] = ordered.map((member, idx) => {
    const isHead = member.id === headId;
    const rows = ALL_40_QUESTIONS.map(question => buildQuestionRow(question, member, isHead, referenceDate));
    const rowFor = (key: string) => rows.find(row => row.key === key);
    const relation = rowFor('relationToHead');
    const gender = rowFor('gender');
    const marital = rowFor('maritalStatus');

    return {
      order: idx + 1,
      memberId: member.id,
      displayName: memberName(member),
      isHead,
      relationToHead: member.fields.relationToHead || (isHead ? 'Head' : '—'),
      relationPlain: relation?.plainValue ?? '—',
      relationCode: relation?.code ?? null,
      ageLabel: formatMemberAge(member, { referenceDate }),
      ageNumber: memberAgeNumber(member, referenceDate),
      gender: member.fields.gender || '—',
      genderPlain: gender?.plainValue ?? '—',
      genderCode: gender?.code ?? null,
      maritalPlain: marital?.plainValue ?? '—',
      maritalCode: marital?.code ?? null,
      rows,
    };
  });

  return {
    hlb: normalizeHlb(safeFamily.hlb) || safeFamily.hlb,
    familyName: safeFamily.name,
    exportedAt: nowIso(),
    format,
    sensitiveIdsRedacted: !sensitiveIdRetentionAuthorized,
    memberCount: ordered.length,
    members,
  };
}

// ---------------------------------------------------------------------------
// Register grids (exactly the cell text drawn into the PDF tables)
// ---------------------------------------------------------------------------

const REGISTER_COLUMN_LABELS: Record<string, string> = {
  name: 'Name',
  relationToHead: 'Relation',
  gender: 'Sex',
  age: 'Age',
  maritalStatus: 'Marital status',
  religion: 'Religion',
  literacy: 'Literacy',
  highestEducation: 'Education',
  economicCategory: 'Work category',
  occupation: 'Work',
};

/** Overview columns of the per-family register (portrait). */
export const FAMILY_REGISTER_COLUMNS: readonly string[] = [
  'name', 'relationToHead', 'gender', 'age', 'maritalStatus', 'occupation',
];

/** Columns of the HLB-wide register (landscape). */
export const HLB_REGISTER_COLUMNS: readonly string[] = [
  'name', 'relationToHead', 'gender', 'age', 'maritalStatus',
  'religion', 'literacy', 'highestEducation', 'economicCategory', 'occupation',
];

export interface RegisterGrid {
  headers: string[];
  rows: string[][];
}

/** Words: "Relation"; codes: "Q2 Relation" (question number + short label). */
export function registerColumnHeaders(columns: readonly string[], format: RegisterExportFormat): string[] {
  return columns.map(key => {
    const question = QUESTION_BY_KEY[key];
    const label = REGISTER_COLUMN_LABELS[key] || question?.english || key;
    return format === 'codes' && question ? `${question.qCode} ${label}` : label;
  });
}

export function registerCellsForMember(
  member: FamilyExportMemberSection,
  columns: readonly string[],
  format: RegisterExportFormat,
): string[] {
  return columns.map(key => {
    const row = member.rows.find(r => r.key === key);
    return toPdfSafeText(row ? (format === 'codes' ? row.codedValue : row.plainValue) : '—');
  });
}

export function buildFamilyRegisterGrid(
  payload: FamilyRegisterExportPayload,
  format: RegisterExportFormat = payload.format,
  columns: readonly string[] = FAMILY_REGISTER_COLUMNS,
): RegisterGrid {
  return {
    headers: ['#', ...registerColumnHeaders(columns, format)],
    rows: payload.members.map(member => [String(member.order), ...registerCellsForMember(member, columns, format)]),
  };
}

/** Per-member Q1–Q40 detail rows: [Q#, question, answer-or-code]. */
export function buildMemberDetailRows(member: FamilyExportMemberSection, format: RegisterExportFormat): string[][] {
  return member.rows.map(row => [
    row.qCode,
    toPdfSafeText(row.englishLabel),
    toPdfSafeText(format === 'codes' ? row.codedValue : row.plainValue),
  ]);
}

/**
 * Renders a crisp high-DPI Unicode (Hindi Devanagari + English) banner onto an HTML5 Canvas
 * when running in a browser so Devanagari names and bilingual titles never garble in jsPDF.
 * Returns null safely in non-DOM / Node test environments.
 */
function renderUnicodeBannerDataUrl(
  titleLine: string,
  subtitleLine: string,
  badgeLine: string,
): { dataUrl: string; aspectRatio: number } | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    const width = 1400;
    const height = 190;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    // Clean warm paper card background
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#0f766e';
    ctx.fillRect(0, 0, 14, height);
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 38px "Noto Sans Devanagari", "Nirmala UI", "Mangal", system-ui, sans-serif';
    ctx.fillText(titleLine, 42, 66);

    ctx.fillStyle = '#334155';
    ctx.font = '500 26px "Noto Sans Devanagari", "Nirmala UI", "Mangal", system-ui, sans-serif';
    ctx.fillText(subtitleLine, 42, 114);

    ctx.fillStyle = '#0f766e';
    ctx.font = '600 22px "Noto Sans Devanagari", "Nirmala UI", "Mangal", system-ui, sans-serif';
    ctx.fillText(badgeLine, 42, 158);

    return { dataUrl: canvas.toDataURL('image/png'), aspectRatio: height / width };
  } catch {
    return null;
  }
}

/**
 * Strips non-Latin characters cleanly for jsPDF's built-in Helvetica fallback cells while
 * preserving English + numbers + punctuation; Devanagari strings with no Latin fallback are
 * kept readable via simple transliteration so no garbled PDF byte glyphs ever appear.
 */
const DEVANAGARI_CONSONANTS: Record<string, string> = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'ng',
  'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'ny',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
  'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
  'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h',
  'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au',
  'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ं': 'n', 'ँ': 'n', 'ः': 'h', '्': '',
  '०': '0', '१': '1', '२': '2', '३': '3', '४': '4', '५': '5', '६': '6', '७': '7', '८': '8', '९': '9',
};

export function toPdfSafeText(input: string): string {
  const value = String(input || '').trim();
  if (!value) return '—';
  // If value has "English / हिंदी" bilingual slash format, prefer the English side for Helvetica table cells
  if (value.includes(' / ') && /[ऀ-ॿ]/.test(value)) {
    const parts = value.split(' / ').map(p => p.trim());
    const latinPart = parts.find(p => p && !/[ऀ-ॿ]/.test(p));
    if (latinPart) return latinPart;
  }
  if (!/[^\x20-\x7E -ÿ—–·•]/.test(value)) {
    return value.replace(/[—–]/g, '-').replace(/[·•]/g, '|');
  }
  let out = '';
  for (const ch of value) {
    if (DEVANAGARI_CONSONANTS[ch] !== undefined) {
      out += DEVANAGARI_CONSONANTS[ch];
    } else if (/[\x20-\x7E]/.test(ch)) {
      out += ch;
    } else if (ch === '—' || ch === '–') {
      out += '-';
    } else if (ch === '·' || ch === '•') {
      out += '|';
    }
  }
  return out.replace(/\s+/g, ' ').trim() || '-';
}

// ---------------------------------------------------------------------------
// Shared PDF drawing helpers
// ---------------------------------------------------------------------------

const PDF_MARGIN_X = 14;

const REGISTER_FORMAT_TITLES: Record<RegisterExportFormat, { english: string; hindi: string; hint: string }> = {
  words: { english: 'Plain words', hindi: 'सरल शब्दों में', hint: 'Answers in plain words' },
  codes: { english: 'Census answer codes', hindi: 'जनगणना उत्तर कोड', hint: 'Copy these codes onto the paper form' },
};

function privacyBadgeLine(sensitiveIdsRedacted: boolean): string {
  return sensitiveIdsRedacted
    ? 'गोपनीयता सुरक्षा सक्रिय · Sensitive IDs masked by default · Arrangement only (not verification)'
    : 'Authorized retention mode · Arrangement only (not verification)';
}

/**
 * Draws the Unicode canvas banner (browser) or a Helvetica text header (Node/tests) and
 * returns the next free Y position.
 */
function drawRegisterHeader(
  doc: jsPDF,
  startY: number,
  banner: { title: string; subtitle: string; badge: string },
  fallback: { title: string; subtitle: string },
): number {
  const contentWidth = doc.internal.pageSize.getWidth() - PDF_MARGIN_X * 2;
  const image = renderUnicodeBannerDataUrl(banner.title, banner.subtitle, banner.badge);
  if (image) {
    const bannerHeight = contentWidth * image.aspectRatio;
    doc.addImage(image.dataUrl, 'PNG', PDF_MARGIN_X, startY, contentWidth, bannerHeight);
    return startY + bannerHeight + 6;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(toPdfSafeText(fallback.title), PDF_MARGIN_X, startY + 5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(toPdfSafeText(fallback.subtitle), PDF_MARGIN_X, startY + 11);
  return startY + 16;
}

/** Stamps the privacy & non-verification footer plus page numbers on every page. */
function stampRegisterFooters(doc: jsPDF): void {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const pageCount = doc.getNumberOfPages();
  for (let p = 1; p <= pageCount; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'NakshaBot Phase 2 - Information arrangement draft only (not identity or document verification). Sensitive IDs masked by default.',
      PDF_MARGIN_X,
      pageHeight - 8,
    );
    doc.text(`Page ${p} / ${pageCount}`, pageWidth - PDF_MARGIN_X, pageHeight - 8, { align: 'right' });
  }
}

/** File-name-safe token ("0042" stays "0042"; anything unsafe becomes "-"). */
function safeFileToken(text: string, fallback: string): string {
  const token = toPdfSafeText(text).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return token || fallback;
}

// ---------------------------------------------------------------------------
// Per-family register PDF
// ---------------------------------------------------------------------------

export interface FamilyRegisterPdfResult {
  doc: jsPDF;
  fileName: string;
  payload: FamilyRegisterExportPayload;
  pdfBytes: Uint8Array;
  format: RegisterExportFormat;
}

/**
 * One household register PDF: overview grid (register order) + one Q1–Q40 page per member.
 * File name: `nakshabot-hlb-<HLB>-<family>-<words|codes>-<YYYY-MM-DD>.pdf`.
 */
export function buildFamilyRegisterPdf(
  family: FamilyRecord,
  sensitiveIdRetentionAuthorized = false,
  options: RegisterExportOptions = {},
): FamilyRegisterPdfResult {
  const format = resolveRegisterFormat(options);
  const payload = prepareFamilyRegisterExportData(family, sensitiveIdRetentionAuthorized, { format });
  const formatTitle = REGISTER_FORMAT_TITLES[format];
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  const cursorY = drawRegisterHeader(
    doc,
    14,
    {
      title: `नक्शाबॉट फेज़ 2 · परिवार रजिस्टर (${payload.familyName})`,
      subtitle: `HLB ${payload.hlb} · ${payload.memberCount} Member${payload.memberCount === 1 ? '' : 's'} · ${formatTitle.english} / ${formatTitle.hindi}`,
      badge: privacyBadgeLine(payload.sensitiveIdsRedacted),
    },
    {
      title: `NakshaBot Phase 2 - Family Register (${toPdfSafeText(payload.familyName)}) - ${formatTitle.english}`,
      subtitle: `HLB ${payload.hlb} | ${payload.memberCount} member(s) | Exported ${payload.exportedAt.slice(0, 10)} | ${
        payload.sensitiveIdsRedacted ? 'Sensitive IDs masked' : 'Authorized ID retention'
      }`,
    },
  );

  // Household overview grid in census register order
  const grid = buildFamilyRegisterGrid(payload, format);
  autoTable(doc, {
    startY: cursorY,
    margin: { left: PDF_MARGIN_X, right: PDF_MARGIN_X, bottom: 16 },
    head: [grid.headers],
    body: grid.rows,
    styles: { fontSize: 8.5, cellPadding: 2, overflow: 'linebreak' },
    columnStyles: { 0: { cellWidth: 9, fontStyle: 'bold' } },
    headStyles: { fillColor: [15, 118, 110], textColor: 255, fontStyle: 'bold' },
  });

  // Per-member Q1–Q40 register tables
  for (const member of payload.members) {
    doc.addPage();
    const memberY = drawRegisterHeader(
      doc,
      14,
      {
        title: `सदस्य #${member.order}: ${member.displayName}${member.isHead ? ' (मुखिया / HEAD)' : ''}`,
        subtitle: `${member.relationPlain} · ${member.ageLabel} · ${member.genderPlain}`,
        badge: `HLB ${payload.hlb} · Q1–Q40 · ${formatTitle.hint}`,
      },
      {
        title: `Member #${member.order}: ${toPdfSafeText(member.displayName)}${member.isHead ? ' (HEAD)' : ''}`,
        subtitle: `${member.relationPlain} | ${member.ageLabel} | ${member.genderPlain} | ${formatTitle.english}`,
      },
    );

    autoTable(doc, {
      startY: memberY,
      margin: { left: PDF_MARGIN_X, right: PDF_MARGIN_X, bottom: 18 },
      head: [['Q#', 'Question (Page 1-2)', format === 'codes' ? 'Code / entry for form' : 'Answer']],
      body: buildMemberDetailRows(member, format),
      styles: { fontSize: 8, cellPadding: 1.8, overflow: 'linebreak' },
      columnStyles: {
        0: { cellWidth: 16, fontStyle: 'bold' },
        1: { cellWidth: 74 },
        2: { cellWidth: 'auto', fontStyle: format === 'codes' ? 'bold' : 'normal' },
      },
      headStyles: { fillColor: [30, 41, 59], textColor: 255 },
    });
  }

  stampRegisterFooters(doc);

  const safeSlug = toPdfSafeText(payload.familyName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'family';
  const fileName = `nakshabot-hlb-${safeFileToken(payload.hlb, 'HLB')}-${safeSlug}-${format}-${payload.exportedAt.slice(0, 10)}.pdf`;
  const pdfBytes = new Uint8Array(doc.output('arraybuffer'));

  return { doc, fileName, payload, pdfBytes, format };
}

export function downloadFamilyRegisterPdf(
  family: FamilyRecord,
  sensitiveIdRetentionAuthorized = false,
  options: RegisterExportOptions = {},
): string {
  const { doc, fileName } = buildFamilyRegisterPdf(family, sensitiveIdRetentionAuthorized, options);
  doc.save(fileName);
  return fileName;
}

// ---------------------------------------------------------------------------
// HLB-wide register PDF (every non-sample household of one HLB)
// ---------------------------------------------------------------------------

export interface HlbRegisterHousehold {
  /** 1-based household serial within the HLB register. */
  serial: number;
  familyId: string;
  familyName: string;
  memberCount: number;
  payload: FamilyRegisterExportPayload;
}

export interface HlbRegisterExportPayload {
  hlb: string;
  exportedAt: string;
  format: RegisterExportFormat;
  sensitiveIdsRedacted: boolean;
  householdCount: number;
  memberCount: number;
  households: HlbRegisterHousehold[];
}

function registerTimestamp(value: string | undefined): number {
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

/** Stable household order: enumeration order (createdAt ascending), then name, then id. */
export function compareHouseholdsForRegister(a: FamilyRecord, b: FamilyRecord): number {
  const timeA = registerTimestamp(a.createdAt);
  const timeB = registerTimestamp(b.createdAt);
  if (timeA !== timeB) return timeA < timeB ? -1 : 1;
  const byName = (a.name || '').localeCompare(b.name || '');
  if (byName !== 0) return byName;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Sanitized register data for every non-sample household whose HLB matches `hlb`
 * (compared with `normalizeHlb`), households in `compareHouseholdsForRegister` order and
 * members in census register order inside each household.
 */
export function prepareHlbRegisterExportData(
  families: FamilyRecord[],
  hlb: string,
  sensitiveIdRetentionAuthorized = false,
  options: RegisterExportOptions = {},
): HlbRegisterExportPayload {
  const format = resolveRegisterFormat(options);
  const targetHlb = normalizeHlb(hlb);
  const households: HlbRegisterHousehold[] = (families || [])
    .filter(family => Boolean(family) && !family.isSample && normalizeHlb(family.hlb) === targetHlb)
    .sort(compareHouseholdsForRegister)
    .map((family, index) => {
      const payload = prepareFamilyRegisterExportData(family, sensitiveIdRetentionAuthorized, { format });
      return {
        serial: index + 1,
        familyId: family.id,
        familyName: payload.familyName,
        memberCount: payload.memberCount,
        payload,
      };
    });

  return {
    hlb: targetHlb || String(hlb || '').trim(),
    exportedAt: nowIso(),
    format,
    sensitiveIdsRedacted: !sensitiveIdRetentionAuthorized,
    householdCount: households.length,
    memberCount: households.reduce((sum, household) => sum + household.memberCount, 0),
    households,
  };
}

export interface HlbRegisterGridSection {
  householdSerial: number;
  /** Household separator row text, e.g. "Household 1: Verma family - 3 members". */
  title: string;
  rows: string[][];
}

export interface HlbRegisterGrid {
  headers: string[];
  sections: HlbRegisterGridSection[];
}

export function buildHlbRegisterGrid(
  payload: HlbRegisterExportPayload,
  format: RegisterExportFormat = payload.format,
  columns: readonly string[] = HLB_REGISTER_COLUMNS,
): HlbRegisterGrid {
  return {
    headers: ['HH', '#', ...registerColumnHeaders(columns, format)],
    sections: payload.households.map(household => ({
      householdSerial: household.serial,
      title: `Household ${household.serial}: ${toPdfSafeText(household.familyName)} - ${household.memberCount} member${
        household.memberCount === 1 ? '' : 's'
      }`,
      rows: household.payload.members.map(member => [
        String(household.serial),
        String(member.order),
        ...registerCellsForMember(member, columns, format),
      ]),
    })),
  };
}

export interface HlbRegisterPdfResult {
  doc: jsPDF;
  fileName: string;
  payload: HlbRegisterExportPayload;
  pdfBytes: Uint8Array;
  format: RegisterExportFormat;
}

/**
 * One landscape PDF listing every (non-sample) household of an HLB with its members in
 * register order. Sensitive IDs stay masked unless retention is authorized.
 * File name: `nakshabot-hlb-<HLB>-register-<words|codes>-<YYYY-MM-DD>.pdf`.
 */
export function buildHlbRegisterPdf(
  families: FamilyRecord[],
  hlb: string,
  sensitiveIdRetentionAuthorized = false,
  options: RegisterExportOptions = {},
): HlbRegisterPdfResult {
  const format = resolveRegisterFormat(options);
  const payload = prepareHlbRegisterExportData(families, hlb, sensitiveIdRetentionAuthorized, { format });
  const formatTitle = REGISTER_FORMAT_TITLES[format];
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const householdsLabel = `${payload.householdCount} household${payload.householdCount === 1 ? '' : 's'}`;
  const personsLabel = `${payload.memberCount} person${payload.memberCount === 1 ? '' : 's'}`;

  const cursorY = drawRegisterHeader(
    doc,
    12,
    {
      title: `नक्शाबॉट फेज़ 2 · HLB ${payload.hlb} · सभी परिवार रजिस्टर`,
      subtitle: `HLB ${payload.hlb} · ${householdsLabel} · ${personsLabel} · ${formatTitle.english} / ${formatTitle.hindi}`,
      badge: privacyBadgeLine(payload.sensitiveIdsRedacted),
    },
    {
      title: `NakshaBot Phase 2 - HLB ${payload.hlb} Household Register - ${formatTitle.english}`,
      subtitle: `${householdsLabel} | ${personsLabel} | Exported ${payload.exportedAt.slice(0, 10)} | ${
        payload.sensitiveIdsRedacted ? 'Sensitive IDs masked' : 'Authorized ID retention'
      }`,
    },
  );

  const grid = buildHlbRegisterGrid(payload, format);
  if (grid.sections.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(11);
    doc.setTextColor(71, 85, 105);
    doc.text(`No households recorded for HLB ${toPdfSafeText(payload.hlb)} yet.`, PDF_MARGIN_X, cursorY + 6);
  } else {
    const body: RowInput[] = [];
    for (const section of grid.sections) {
      body.push([
        {
          content: section.title,
          colSpan: grid.headers.length,
          styles: { fillColor: [226, 232, 240], textColor: [15, 23, 42], fontStyle: 'bold', halign: 'left' },
        },
      ]);
      body.push(...section.rows);
    }
    autoTable(doc, {
      startY: cursorY,
      margin: { left: PDF_MARGIN_X, right: PDF_MARGIN_X, bottom: 16 },
      head: [grid.headers],
      body,
      styles: { fontSize: format === 'codes' ? 8.5 : 7.5, cellPadding: 1.6, overflow: 'linebreak' },
      columnStyles: {
        0: { cellWidth: 9, fontStyle: 'bold' },
        1: { cellWidth: 7 },
        2: { cellWidth: format === 'codes' ? 46 : 38 },
      },
      headStyles: { fillColor: [15, 118, 110], textColor: 255, fontStyle: 'bold', fontSize: 7.5 },
    });
  }

  stampRegisterFooters(doc);

  const fileName = `nakshabot-hlb-${safeFileToken(payload.hlb, 'HLB')}-register-${format}-${payload.exportedAt.slice(0, 10)}.pdf`;
  const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
  return { doc, fileName, payload, pdfBytes, format };
}

export function downloadHlbRegisterPdf(
  families: FamilyRecord[],
  hlb: string,
  sensitiveIdRetentionAuthorized = false,
  options: RegisterExportOptions = {},
): string {
  const { doc, fileName } = buildHlbRegisterPdf(families, hlb, sensitiveIdRetentionAuthorized, options);
  doc.save(fileName);
  return fileName;
}

// ============================================================================
// 4. PII-Free Individual Member Delete & Fallback Head Promotion
// ============================================================================

/** Strictly PII-free summary for member delete confirmation UI (zero IDs/phones/DOBs). */
export interface PiiFreeDeleteSummary {
  memberId: string;
  displayName: string;
  roleLabel: string;
  isHead: boolean;
  attachedDocumentCount: number;
  remainingMemberCount: number;
  willRemoveHousehold: boolean;
  fallbackHeadId: string | null;
  fallbackHeadName: string | null;
}

export interface SafeMemberDeleteResult {
  deletedHousehold: boolean;
  family: FamilyRecord | null;
  removedDocumentsCount: number;
  promotedHeadId: string | null;
  promotedHeadName: string | null;
}

/**
 * Deterministically picks the best fallback Head of Household when the current Head is removed:
 * 1. Spouse (if present)
 * 2. Otherwise oldest remaining member by numeric age descending (ties broken by array order).
 */
export function selectFallbackHead(remainingMembers: FamilyMember[]): FamilyMember | null {
  if (remainingMembers.length === 0) return null;
  const spouse = remainingMembers.find(
    m => parseKinshipRole(m.fields.relationToHead, false) === 'spouse',
  );
  if (spouse) return spouse;

  const sorted = [...remainingMembers].sort((a, b) => {
    const ageA = memberAgeNumber(a);
    const ageB = memberAgeNumber(b);
    if (ageA !== null && ageB !== null && ageA !== ageB) return ageB - ageA;
    if (ageA !== null && ageB === null) return -1;
    if (ageA === null && ageB !== null) return 1;
    return 0;
  });
  return sorted[0] || remainingMembers[0];
}

export function buildPiiFreeDeleteSummary(
  family: FamilyRecord,
  memberId: string,
): PiiFreeDeleteSummary | null {
  const target = family.members.find(m => m.id === memberId);
  if (!target) return null;

  const remaining = family.members.filter(m => m.id !== memberId);
  const attachedDocumentCount = family.documents.filter(d => d.memberId === memberId).length;
  const isHead = target.isHead || familyHead(family)?.id === target.id;
  const fallback = isHead ? selectFallbackHead(remaining) : null;

  return {
    memberId: target.id,
    displayName: memberName(target),
    roleLabel: isHead ? 'Head of Household' : (target.fields.relationToHead || 'Household member'),
    isHead,
    attachedDocumentCount,
    remainingMemberCount: remaining.length,
    willRemoveHousehold: remaining.length === 0,
    fallbackHeadId: fallback?.id || null,
    fallbackHeadName: fallback ? memberName(fallback) : null,
  };
}

export function removeMemberSafely(
  family: FamilyRecord,
  memberId: string,
): SafeMemberDeleteResult {
  const summary = buildPiiFreeDeleteSummary(family, memberId);
  if (!summary) {
    return {
      deletedHousehold: false,
      family,
      removedDocumentsCount: 0,
      promotedHeadId: null,
      promotedHeadName: null,
    };
  }

  const remainingDocuments = family.documents.filter(doc => doc.memberId !== memberId);
  const removedDocumentsCount = family.documents.length - remainingDocuments.length;

  // Deleting the final member removes the empty household cleanly.
  if (summary.willRemoveHousehold) {
    return {
      deletedHousehold: true,
      family: null,
      removedDocumentsCount,
      promotedHeadId: null,
      promotedHeadName: null,
    };
  }

  const timestamp = nowIso();
  const remainingMembers = family.members.filter(m => m.id !== memberId);

  // If deleting the Head, swap Head BEFORE removing so kinship BFS recalculates all
  // surviving members cleanly against the new Head, then strip the deleted former Head.
  if (summary.isHead && summary.fallbackHeadId) {
    const promotedFirst = swapHouseholdHead(family, summary.fallbackHeadId);
    const cleanedMembers = promotedFirst.members.filter(m => m.id !== memberId);
    const newHead = cleanedMembers.find(m => m.id === summary.fallbackHeadId) || cleanedMembers[0];
    const nextFamily: FamilyRecord = {
      ...promotedFirst,
      headMemberId: newHead?.id || '',
      members: cleanedMembers,
      documents: remainingDocuments,
      updatedAt: timestamp,
      audit: [
        ...promotedFirst.audit,
        {
          id: makeId('audit'),
          action: 'updated',
          at: timestamp,
          note: `Removed former Head (${summary.displayName})${
            removedDocumentsCount > 0 ? ` and ${removedDocumentsCount} linked document(s)` : ''
          }; ${summary.fallbackHeadName || 'next member'} promoted to Head`,
        },
      ],
    };
    return {
      deletedHousehold: false,
      family: nextFamily,
      removedDocumentsCount,
      promotedHeadId: newHead?.id || null,
      promotedHeadName: newHead ? memberName(newHead) : null,
    };
  }

  const nextFamily: FamilyRecord = {
    ...family,
    members: remainingMembers,
    documents: remainingDocuments,
    updatedAt: timestamp,
    audit: [
      ...family.audit,
      {
        id: makeId('audit'),
        action: 'updated',
        at: timestamp,
        note: `Removed member ${summary.displayName}${
          removedDocumentsCount > 0 ? ` and ${removedDocumentsCount} linked document(s)` : ''
        }`,
      },
    ],
  };

  return {
    deletedHousehold: false,
    family: nextFamily,
    removedDocumentsCount,
    promotedHeadId: null,
    promotedHeadName: null,
  };
}

// ============================================================================
// 5. Full HLB Wipe State Helper (Local Vault + Consent Scope)
// ============================================================================

export interface HlbWipeStats {
  hlb: string;
  removedHouseholds: number;
  removedMembers: number;
  removedDocuments: number;
}

/**
 * Purges every household, member, attached document, and local consent record for `hlb`
 * while preserving all other HLBs and server-backed paid scan entitlements.
 */
export function wipeHlbFromState(
  state: PhaseTwoState,
  hlb: string,
): { nextState: PhaseTwoState; stats: HlbWipeStats } {
  const targetHlb = normalizeHlb(hlb);
  const matching = state.families.filter(f => normalizeHlb(f.hlb) === targetHlb);
  const remaining = state.families.filter(f => normalizeHlb(f.hlb) !== targetHlb);

  const nextConsents = { ...state.consents };
  delete nextConsents[targetHlb];

  const stats: HlbWipeStats = {
    hlb: targetHlb,
    removedHouseholds: matching.length,
    removedMembers: matching.reduce((sum, f) => sum + f.members.length, 0),
    removedDocuments: matching.reduce((sum, f) => sum + f.documents.length, 0),
  };

  return {
    nextState: {
      ...state,
      families: remaining,
      consents: nextConsents,
    },
    stats,
  };
}
