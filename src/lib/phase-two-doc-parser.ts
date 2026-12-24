import {
  ALL_MEMBER_FIELDS,
  parseDate,
  type DetailSuggestion,
} from './phase-two';
import {
  isSensitiveIdField,
  maskSensitiveIdentifier,
  redactRawOcrText,
} from './phase-two-privacy';

export type DocumentType =
  | 'aadhaar'
  | 'voter_id'
  | 'ration_card'
  | 'birth_certificate'
  | 'driving_licence'
  | 'passport'
  | 'pan_card'
  | 'marksheet'
  | 'bank_passbook'
  | 'utility_bill'
  | 'other';

export type ExtractionTier = 'tier1_qr' | 'tier1_structured' | 'tier2_ocr' | 'manual';

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  aadhaar: 'Aadhaar Card',
  voter_id: 'Voter ID (EPIC)',
  ration_card: 'Ration Card',
  birth_certificate: 'Birth Certificate',
  driving_licence: 'Driving Licence',
  passport: 'Passport',
  pan_card: 'PAN Card',
  marksheet: 'Marksheet / Certificate',
  bank_passbook: 'Bank Passbook',
  utility_bill: 'Address / Utility Proof',
  other: 'Other Document',
};

export interface DetectedCode {
  format: string;
  rawValue: string;
}

export interface ParsedDocumentResult {
  documentType: DocumentType;
  documentTypeConfidence: 'high' | 'medium' | 'low';
  tier: ExtractionTier;
  fields: Record<string, string>;
  suggestions: DetailSuggestion[];
  documentNumber: string;
  extractedText: string;
  warnings: string[];
  detectedCodes?: DetectedCode[];
  /** "C/O" name. The card does not say how this person is related. */
  careOf?: string;
}

function buildSuggestions(
  fields: Record<string, string>,
  confidence: DetailSuggestion['confidence'],
): DetailSuggestion[] {
  return Object.entries(fields)
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => {
      const def = ALL_MEMBER_FIELDS.find(f => f.key === key);
      return {
        key,
        label: def?.english || key,
        value,
        confidence,
      };
    });
}

function computeAgeFromIsoDob(isoDob: string): string {
  if (!isoDob) return '';
  const birth = new Date(`${isoDob}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return '';
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    age -= 1;
  }
  return age >= 0 && age < 130 ? String(age) : '';
}

function normalizeGenderCode(raw: string): string {
  const v = (raw || '').trim().toUpperCase();
  if (v === 'M' || v === 'MALE' || v === 'पुरुष') return 'Male';
  if (v === 'F' || v === 'FEMALE' || v === 'महिला') return 'Female';
  if (v === 'T' || v === 'O' || v === 'OTHER' || v === 'TRANSGENDER') return 'Other';
  return '';
}

/** Reads S/O, D/O and W/O. Returns the name when only "C/O" is printed, because that states no relation. */
function applyCareOfFields(careOf: string, fields: Record<string, string>): string | undefined {
  const cleaned = careOf.trim();
  if (!cleaned) return undefined;
  const wifeMatch = cleaned.match(/^(?:W\/O|Wife of|पत्नी)\s*[:\-.]?\s*(.+)$/i);
  if (wifeMatch?.[1]) {
    fields.spouseName = wifeMatch[1].trim();
    if (!fields.maritalStatus) fields.maritalStatus = 'Currently married';
    return undefined;
  }
  const childMatch = cleaned.match(/^(?:S\/O|D\/O|Son of|Daughter of|पुत्र|पुत्री|पिता)\s*[:\-.]?\s*(.+)$/i);
  if (childMatch?.[1]) {
    fields.fatherDetails = childMatch[1].trim();
    return undefined;
  }
  return cleaned.replace(/^(?:C\/O|Care of)\s*[:\-.]?\s*/i, '').trim() || undefined;
}

/**
 * Converts a non-negative base-10 integer string (as found in UIDAI Secure QR)
 * to a big-endian byte array using native BigInt.
 */
export function bigIntDecimalToBytes(decimalStr: string): Uint8Array {
  const trimmed = decimalStr.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error('Aadhaar Secure QR payload must be a decimal integer.');
  }
  let hex = BigInt(trimmed).toString(16);
  if (hex.length % 2 !== 0) hex = `0${hex}`;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Converts a byte array into a base-10 BigInt decimal string (used for synthetic QR fixtures & tests).
 */
export function bytesToBigIntDecimal(bytes: Uint8Array): string {
  if (bytes.length === 0) return '0';
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return BigInt(`0x${hex}`).toString(10);
}

async function decompressBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Browser DecompressionStream API is not available for Aadhaar Secure QR decoding.');
  }
  const formats: CompressionFormat[] = ['deflate', 'deflate-raw', 'gzip'];
  let lastError: unknown;
  for (const format of formats) {
    try {
      const ds = new DecompressionStream(format);
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(compressed.byteLength);
      copy.set(compressed);
      const writePromise = writer.write(copy).then(() => writer.close());
      const reader = ds.readable.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
        }
      }
      await writePromise;
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      if (merged.byteLength > 0) return merged;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Could not decompress Aadhaar Secure QR bytes.');
}

function splitByDelimiter(bytes: Uint8Array, delimiter = 0xff, maxFields = 18): string[] {
  const fields: string[] = [];
  let start = 0;
  for (let i = 0; i < bytes.length && fields.length < maxFields; i += 1) {
    if (bytes[i] === delimiter) {
      fields.push(decodeIso88591(bytes.subarray(start, i)));
      start = i + 1;
    }
  }
  if (start < bytes.length && fields.length < maxFields) {
    fields.push(decodeIso88591(bytes.subarray(start)));
  }
  return fields;
}

function decodeIso88591(slice: Uint8Array): string {
  let out = '';
  for (let i = 0; i < slice.length; i += 1) {
    out += String.fromCharCode(slice[i]);
  }
  return out.trim();
}

/**
 * Tier 1 parser for UIDAI Aadhaar Secure QR (v1 / v2 / v3 / v4).
 * Decodes BigInt -> bytes -> zlib deflate -> ISO-8859-1 0xFF-delimited fields.
 * Never retains binary photo/signature bytes and masks the Reference ID's last-4 Aadhaar digits.
 */
export async function parseAadhaarSecureQr(
  rawPayload: string,
  allowSensitiveIdRetention = false,
): Promise<ParsedDocumentResult | null> {
  const trimmed = (rawPayload || '').trim();
  // UIDAI Secure QR is a large decimal integer (typically >= 80 digits; allow >= 40 for compact synthetic tests)
  if (!/^\d{40,}$/.test(trimmed)) return null;

  let compressed: Uint8Array;
  let inflated: Uint8Array;
  try {
    compressed = bigIntDecimalToBytes(trimmed);
    inflated = await decompressBytes(compressed);
  } catch {
    return null;
  }

  const tokens = splitByDelimiter(inflated, 0xff, 18);
  if (tokens.length < 6) return null;

  let offset = 0;
  const isVersioned = /^V\d+$/i.test(tokens[0]);
  if (isVersioned) {
    offset = 1; // skip 'V2' / 'V3' / 'V4'
  }
  // Email/mobile indicator byte ('0', '1', '2', or '3')
  const indicator = tokens[offset];
  if (/^[0-3]$/.test(indicator)) {
    offset += 1;
  }

  const referenceId = tokens[offset] || '';
  const name = tokens[offset + 1] || '';
  const dobRaw = tokens[offset + 2] || '';
  const genderRaw = tokens[offset + 3] || '';
  const careOf = tokens[offset + 4] || '';
  const district = tokens[offset + 5] || '';
  const landmark = tokens[offset + 6] || '';
  const house = tokens[offset + 7] || '';
  const location = tokens[offset + 8] || '';
  const pincode = tokens[offset + 9] || '';
  const postOffice = tokens[offset + 10] || '';
  const state = tokens[offset + 11] || '';
  const street = tokens[offset + 12] || '';
  const subDistrict = tokens[offset + 13] || '';
  const vtc = tokens[offset + 14] || '';

  if (!name && !dobRaw && !referenceId) return null;

  const fields: Record<string, string> = {};
  if (name) fields.name = name;
  const isoDob = parseDate(dobRaw);
  if (isoDob) {
    fields.dateOfBirth = isoDob;
    const computedAge = computeAgeFromIsoDob(isoDob);
    if (computedAge !== '') fields.age = computedAge;
  }
  const gender = normalizeGenderCode(genderRaw);
  if (gender) fields.gender = gender;
  const relative = applyCareOfFields(careOf, fields);

  const addressParts = [house, street, landmark, location, vtc, postOffice, subDistrict, district, state, pincode]
    .map(p => p.trim())
    .filter(Boolean);
  // Deduplicate adjacent identical address segments (common in UIDAI data where vtc == postOffice)
  const dedupedAddress = addressParts.filter((part, idx) => idx === 0 || part.toLowerCase() !== addressParts[idx - 1].toLowerCase());
  if (dedupedAddress.length > 0) {
    fields.permanentAddress = dedupedAddress.join(', ');
  }

  // First 4 digits of UIDAI Reference ID are the last 4 digits of Aadhaar
  const last4Match = referenceId.match(/^(\d{4})/);
  if (last4Match?.[1]) {
    fields.aadhaarNumber = `XXXX XXXX ${last4Match[1]}`;
  }
  // Aadhaar is not proof of citizenship, so nationality stays blank.

  const summaryLines = [
    'Source: Aadhaar Secure QR (Tier 1 on-device decode)',
    name ? `Name: ${name}` : '',
    isoDob ? `DOB: ${isoDob}` : '',
    gender ? `Gender: ${gender}` : '',
    careOf ? `Care Of: ${careOf}` : '',
    fields.permanentAddress ? `Address: ${fields.permanentAddress}` : '',
    fields.aadhaarNumber ? `Aadhaar (last 4): ${fields.aadhaarNumber}` : '',
  ].filter(Boolean);

  return sanitizeParsedDocument(
    {
      documentType: 'aadhaar',
      documentTypeConfidence: 'high',
      tier: 'tier1_qr',
      fields,
      suggestions: buildSuggestions(fields, 'high'),
      documentNumber: fields.aadhaarNumber || '',
      extractedText: summaryLines.join('\n'),
      warnings: [],
      ...(relative ? { careOf: relative } : {}),
    },
    allowSensitiveIdRetention,
  );
}

/**
 * Tier 1 parser for legacy Aadhaar XML QR (`<PrintLetterBarcodeData ... />`).
 * Uses strict attribute extraction (no DOM/XML entity parsing) and masks UID immediately.
 */
export function parseAadhaarXmlQr(
  rawPayload: string,
  allowSensitiveIdRetention = false,
): ParsedDocumentResult | null {
  const trimmed = (rawPayload || '').trim();
  if (!/<PrintLetterBarcodeData\b/i.test(trimmed)) return null;

  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w-]*)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(trimmed)) !== null) {
    attrs[match[1].toLowerCase()] = match[2].trim();
  }

  const fields: Record<string, string> = {};
  if (attrs.name) fields.name = attrs.name;
  const gender = normalizeGenderCode(attrs.gender || '');
  if (gender) fields.gender = gender;

  const isoDob = attrs.dob ? parseDate(attrs.dob) : '';
  if (isoDob) {
    fields.dateOfBirth = isoDob;
    const computedAge = computeAgeFromIsoDob(isoDob);
    if (computedAge !== '') fields.age = computedAge;
  } else if (attrs.yob && /^\d{4}$/.test(attrs.yob)) {
    const approxAge = new Date().getFullYear() - Number(attrs.yob);
    if (approxAge >= 0 && approxAge < 130) fields.age = String(approxAge);
  }

  const relative = attrs.co ? applyCareOfFields(attrs.co, fields) : undefined;
  if (!attrs.co && attrs.gname) fields.fatherDetails = attrs.gname;

  const addrParts = [attrs.house, attrs.street, attrs.lm, attrs.loc, attrs.vtc, attrs.po, attrs.subdist, attrs.dist, attrs.state, attrs.pc]
    .map(p => (p || '').trim())
    .filter(Boolean);
  const deduped = addrParts.filter((part, idx) => idx === 0 || part.toLowerCase() !== addrParts[idx - 1].toLowerCase());
  if (deduped.length > 0) fields.permanentAddress = deduped.join(', ');

  if (attrs.uid) {
    fields.aadhaarNumber = allowSensitiveIdRetention
      ? attrs.uid
      : maskSensitiveIdentifier('aadhaarNumber', attrs.uid);
  }

  const summaryLines = [
    'Source: Aadhaar XML QR (Tier 1 on-device decode)',
    fields.name ? `Name: ${fields.name}` : '',
    fields.dateOfBirth ? `DOB: ${fields.dateOfBirth}` : attrs.yob ? `Year of birth: ${attrs.yob}` : '',
    fields.gender ? `Gender: ${fields.gender}` : '',
    fields.fatherDetails ? `Father / Guardian: ${fields.fatherDetails}` : '',
    fields.spouseName ? `Spouse: ${fields.spouseName}` : '',
    fields.permanentAddress ? `Address: ${fields.permanentAddress}` : '',
    fields.aadhaarNumber ? `Aadhaar: ${fields.aadhaarNumber}` : '',
  ].filter(Boolean);

  return sanitizeParsedDocument(
    {
      documentType: 'aadhaar',
      documentTypeConfidence: 'high',
      tier: 'tier1_qr',
      fields,
      suggestions: buildSuggestions(fields, 'high'),
      documentNumber: fields.aadhaarNumber || '',
      extractedText: summaryLines.join('\n'),
      warnings: [],
      ...(relative ? { careOf: relative } : {}),
    },
    allowSensitiveIdRetention,
  );
}

/**
 * Tier 1 parser for ICAO 9303 TD3 Passport MRZ (2 lines of 44 characters).
 */
export function parsePassportMrz(
  rawText: string,
  allowSensitiveIdRetention = false,
): ParsedDocumentResult | null {
  const lines = (rawText || '')
    .split(/\r?\n/)
    .map(l => l.replace(/\s+/g, '').toUpperCase())
    .filter(Boolean);

  const line1Idx = lines.findIndex(l => /^P<[A-Z]{3}[A-Z<]{10,}/.test(l));
  if (line1Idx < 0 || !lines[line1Idx + 1]) return null;

  const line1 = lines[line1Idx];
  const line2 = lines[line1Idx + 1];
  if (line2.length < 28) return null;

  const issuingCountry = line1.slice(2, 5);
  const nameRaw = line1.slice(5);
  const [surnameRaw, givenRaw = ''] = nameRaw.split('<<');
  const surname = surnameRaw.replace(/</g, ' ').trim();
  const given = givenRaw.replace(/</g, ' ').replace(/\s+/g, ' ').trim();
  const fullName = [given, surname].filter(Boolean).join(' ').trim();

  const passportNo = line2.slice(0, 9).replace(/</g, '').trim();
  const nationalityCode = line2.slice(10, 13).replace(/</g, '');
  const dobYyMmDd = line2.slice(13, 19);
  const genderChar = line2.slice(20, 21);

  const fields: Record<string, string> = {};
  if (fullName) fields.name = fullName;
  if (passportNo) fields.passportNumber = passportNo;
  if (nationalityCode === 'IND' || issuingCountry === 'IND') fields.nationality = 'Indian';
  const gender = normalizeGenderCode(genderChar);
  if (gender) fields.gender = gender;

  if (/^\d{6}$/.test(dobYyMmDd)) {
    const yy = Number(dobYyMmDd.slice(0, 2));
    const mm = dobYyMmDd.slice(2, 4);
    const dd = dobYyMmDd.slice(4, 6);
    const currentYy = new Date().getFullYear() % 100;
    const century = yy > currentYy ? 1900 : 2000;
    const isoDob = `${century + yy}-${mm}-${dd}`;
    fields.dateOfBirth = isoDob;
    const computedAge = computeAgeFromIsoDob(isoDob);
    if (computedAge !== '') fields.age = computedAge;
  }

  return sanitizeParsedDocument(
    {
      documentType: 'passport',
      documentTypeConfidence: 'high',
      tier: 'tier1_structured',
      fields,
      suggestions: buildSuggestions(fields, 'high'),
      documentNumber: passportNo,
      extractedText: [
        'Source: Passport MRZ (Tier 1 structured decode)',
        fullName ? `Name: ${fullName}` : '',
        fields.dateOfBirth ? `DOB: ${fields.dateOfBirth}` : '',
        gender ? `Gender: ${gender}` : '',
        passportNo ? `Passport: ${allowSensitiveIdRetention ? passportNo : maskSensitiveIdentifier('passportNumber', passportNo)}` : '',
      ].filter(Boolean).join('\n'),
      warnings: [],
    },
    allowSensitiveIdRetention,
  );
}

/**
 * Tier 1 parser for JSON or structured Voter ID (e-EPIC) / Ration Card QR payloads.
 */
export function parseStructuredQrPayload(
  rawPayload: string,
  allowSensitiveIdRetention = false,
): ParsedDocumentResult | null {
  const trimmed = (rawPayload || '').trim();
  if (!trimmed) return null;

  // JSON QR payload (e.g. e-EPIC, state Ration Card, birth certificate QR)
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const str = (keys: string[]): string => {
        for (const k of keys) {
          const found = Object.entries(obj).find(([ok]) => ok.toLowerCase() === k.toLowerCase());
          if (found && typeof found[1] === 'string' && found[1].trim()) return found[1].trim();
          if (found && typeof found[1] === 'number') return String(found[1]);
        }
        return '';
      };

      const fields: Record<string, string> = {};
      const name = str(['name', 'full_name', 'elector_name', 'applicant_name', 'head_name']);
      if (name) fields.name = name;
      const dob = parseDate(str(['dob', 'date_of_birth', 'dateOfBirth', 'birth_date']));
      if (dob) {
        fields.dateOfBirth = dob;
        const computedAge = computeAgeFromIsoDob(dob);
        if (computedAge !== '') fields.age = computedAge;
      }
      const gender = normalizeGenderCode(str(['gender', 'sex']));
      if (gender) fields.gender = gender;
      const epic = str(['epic', 'epic_no', 'voter_id', 'voterIdNumber']);
      if (epic) fields.voterIdNumber = epic;
      const dl = str(['dl', 'dl_no', 'driving_licence', 'licence_no']);
      if (dl) fields.drivingLicence = 'Available';
      const father = str(['father', 'father_name', 'guardian', 'relative_name']);
      if (father) fields.fatherDetails = father;
      const mother = str(['mother', 'mother_name']);
      if (mother) fields.motherDetails = mother;
      const address = str(['address', 'permanent_address', 'residential_address']);
      if (address) fields.permanentAddress = address;
      const mobile = str(['mobile', 'phone', 'mobile_number']);
      if (mobile) fields.mobileNumber = mobile;
      const birthPlace = str(['birth_place', 'place_of_birth']);
      if (birthPlace) fields.birthPlace = birthPlace;
      const rationNo = str(['ration_card_no', 'rc_no', 'card_no']);
      const docNum = epic || dl || rationNo || str(['document_number', 'certificate_no', 'reg_no']);

      if (Object.keys(fields).length === 0 && !docNum) return null;

      let hint: DocumentType | undefined;
      if (epic) hint = 'voter_id';
      else if (rationNo) hint = 'ration_card';
      else if (dl) hint = 'driving_licence';
      else if (birthPlace || str(['certificate_no'])) hint = 'birth_certificate';

      return sanitizeParsedDocument(
        {
          documentType: hint ?? 'other',
          documentTypeConfidence: hint ? 'high' : 'low',
          tier: 'tier1_qr',
          fields,
          suggestions: buildSuggestions(fields, 'high'),
          documentNumber: docNum,
          extractedText: Object.entries(fields)
            .map(([k, v]) => `${k}: ${v}`)
            .join('\n'),
          warnings: [],
        },
        allowSensitiveIdRetention,
      );
    } catch {
      return null;
    }
  }

  // vCard QR payload (BEGIN:VCARD)
  if (/^BEGIN:VCARD/i.test(trimmed)) {
    const pickLine = (pattern: RegExp): string => {
      const match = trimmed.match(pattern);
      return match?.[1]?.trim() || '';
    };
    const fields: Record<string, string> = {};
    const fn = pickLine(/^FN(?:;[^:]*)?:(.+)$/im);
    const nRaw = pickLine(/^N(?:;[^:]*)?:(.+)$/im);
    const nameFromN = nRaw
      ? nRaw.split(';').slice(0, 2).reverse().map(s => s.trim()).filter(Boolean).join(' ')
      : '';
    if (fn || nameFromN) fields.name = fn || nameFromN;
    const tel = pickLine(/^TEL(?:;[^:]*)?:(.+)$/im);
    if (tel) fields.mobileNumber = tel;
    const adr = pickLine(/^ADR(?:;[^:]*)?:(.+)$/im);
    if (adr) {
      const addrClean = adr.split(';').map(s => s.trim()).filter(Boolean).join(', ');
      if (addrClean) fields.permanentAddress = addrClean;
    }
    const bday = parseDate(pickLine(/^BDAY(?:;[^:]*)?:(.+)$/im));
    if (bday) {
      fields.dateOfBirth = bday;
      const computedAge = computeAgeFromIsoDob(bday);
      if (computedAge !== '') fields.age = computedAge;
    }
    if (Object.keys(fields).length > 0) {
      return sanitizeParsedDocument(
        {
          documentType: 'other',
          documentTypeConfidence: 'medium',
          tier: 'tier1_qr',
          fields,
          suggestions: buildSuggestions(fields, 'high'),
          documentNumber: '',
          extractedText: Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n'),
          warnings: [],
        },
        allowSensitiveIdRetention,
      );
    }
  }

  return null;
}

/**
 * Enforces the Phase 2 privacy boundary immediately after extraction:
 * masks sensitive IDs and redacts raw OCR text unless retention is explicitly authorized.
 */
export function sanitizeParsedDocument(
  parsed: ParsedDocumentResult,
  allowSensitiveIdRetention = false,
): ParsedDocumentResult {
  const safeFields: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.fields)) {
    if (!value) continue;
    if (!allowSensitiveIdRetention && isSensitiveIdField(key)) {
      safeFields[key] = maskSensitiveIdentifier(key, value);
    } else {
      safeFields[key] = allowSensitiveIdRetention ? value : redactRawOcrText(value);
    }
  }

  const safeSuggestions = parsed.suggestions.map(item => ({
    ...item,
    value:
      !allowSensitiveIdRetention && isSensitiveIdField(item.key)
        ? maskSensitiveIdentifier(item.key, item.value)
        : allowSensitiveIdRetention
          ? item.value
          : redactRawOcrText(item.value),
  }));

  const safeExtractedText = allowSensitiveIdRetention
    ? parsed.extractedText
    : redactRawOcrText(parsed.extractedText);

  let safeDocNumber = parsed.documentNumber || '';
  if (!allowSensitiveIdRetention && safeDocNumber) {
    if (/^\d{4}[ -]?\d{4}[ -]?\d{4}$/.test(safeDocNumber.trim())) {
      safeDocNumber = maskSensitiveIdentifier('aadhaarNumber', safeDocNumber);
    } else if (parsed.documentType === 'voter_id') {
      safeDocNumber = maskSensitiveIdentifier('voterIdNumber', safeDocNumber);
    } else if (parsed.documentType === 'passport') {
      safeDocNumber = maskSensitiveIdentifier('passportNumber', safeDocNumber);
    } else {
      safeDocNumber = redactRawOcrText(safeDocNumber);
    }
  }

  const safeDetectedCodes = parsed.detectedCodes?.map(code => ({
    format: code.format,
    rawValue: allowSensitiveIdRetention
      ? code.rawValue
      : /^\d{4}[ -]?\d{4}[ -]?\d{4}$/.test(code.rawValue.trim())
        ? maskSensitiveIdentifier('aadhaarNumber', code.rawValue)
        : /^[A-Z]{3}\d{7}$/i.test(code.rawValue.trim())
          ? maskSensitiveIdentifier('voterIdNumber', code.rawValue)
          : redactRawOcrText(code.rawValue),
  }));

  return {
    ...parsed,
    fields: safeFields,
    suggestions: safeSuggestions,
    documentNumber: safeDocNumber,
    extractedText: safeExtractedText,
    ...(safeDetectedCodes && safeDetectedCodes.length > 0 ? { detectedCodes: safeDetectedCodes } : {}),
  };
}

/**
 * Parses spelled-out English birth dates found on Indian CRS Birth Certificates
 * (e.g. "FOURTEENTH MARCH TWO THOUSAND TWENTY ONE" -> "2021-03-14"), which stays accurate
 * even when OCR misreads "10" as "16" on the numeric line.
 */
function parseSpelledOutDate(raw: string): string {
  const MONTHS: Record<string, string> = {
    january: '01', february: '02', march: '03', april: '04', may: '05', june: '06',
    july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
  };
  const DAYS: Record<string, number> = {
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
    eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17,
    eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30,
  };
  const TENS_ORD: Record<string, number> = { twenty: 20, thirty: 30 };
  const SMALL_NUM: Record<string, number> = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
    seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
    sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  };

  const monthRegex = /\b((?:twenty|thirty)[\s-]+(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|thirty[\s-]+first)\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+([a-z\s-]{4,45})/i;
  const match = raw.match(monthRegex);
  if (!match) return '';

  const dayStr = match[1].toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ').trim();
  let day = DAYS[dayStr] || 0;
  if (!day) {
    const [tens, ones] = dayStr.split(' ');
    if (TENS_ORD[tens] && DAYS[ones]) day = TENS_ORD[tens] + DAYS[ones];
  }
  const month = MONTHS[match[2].toLowerCase()] || '';
  if (!day || !month) return '';

  const yearTokens = match[3].toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  let year = 0;
  let current = 0;
  for (const tok of yearTokens) {
    if (tok === 'and') continue;
    if (tok === 'thousand') {
      year += (current || 1) * 1000;
      current = 0;
    } else if (tok === 'hundred') {
      current = (current || 1) * 100;
    } else if (tok in SMALL_NUM) {
      current += SMALL_NUM[tok];
    } else {
      break;
    }
  }
  year += current;
  if (year < 1900 || year > 2100) return '';
  return `${year}-${month}-${String(day).padStart(2, '0')}`;
}

function splitRowColumns(line: string): string[] {
  return line
    .split(/\s{3,}|\s*\|\s*/)
    .map(part => part.trim())
    .filter(Boolean);
}

/**
 * Dedicated extractor for two-column Indian CRS Birth Certificates (English + Hindi).
 * Avoids column bleeding ("NAME ... SEX: MALE"), skips label headers in address rows,
 * never confuses father/mother Aadhaar fields with the child's ID, and prefers the
 * spelled-out birth date line when OCR garbles a digit.
 */
export function parseBirthCertificateOcr(rawText: string): Record<string, string> {
  const fields: Record<string, string> = {};
  const lines = rawText.split(/\r?\n/).map(l => l.replace(/\s+$/g, ''));

  const isStopLine = (line: string) =>
    /(?:name\s+of\s+(?:mother|father)|माता\s+का\s+नाम|पिता\s+का\s+नाम|aadhaar\s+number|आधार|address\s+of\s+parents|permanent\s+address|registration\s+number|पंजीकरण\s+संख्या|date\s+of\s+registration|remarks|टिप्पणी|date\s+of\s+issue|जारी\s+करने)/i.test(line);

  // 1. Name & Gender (usually on the same two-column line)
  for (const line of lines) {
    if (!fields.name && /\bNAME\s*[:;]/i.test(line) && !/NAME\s+OF\s+(?:MOTHER|FATHER|EATHER)/i.test(line)) {
      const afterName = line.split(/\bNAME\s*[:;]/i)[1] || '';
      const rawName = splitRowColumns(afterName)[0] || '';
      const cleaned = rawName.replace(/\s+(?:sex|gender|लिंग|ron\s*sm)\s*[:;]?.*/i, '').replace(/[.,;:]+$/, '').trim();
      if (cleaned && cleaned.length >= 2) fields.name = cleaned;
    }
    if (!fields.gender && /\b(?:SEX|GENDER|लिंग)\s*[:;]\s*/i.test(line)) {
      const g = line.match(/\b(?:SEX|GENDER|लिंग)\s*[:;]\s*(MALE|FEMALE|TRANSGENDER|OTHER|पुरुष|महिला)/i);
      if (g?.[1]) fields.gender = normalizeGenderCode(g[1]);
    } else if (!fields.gender && /\bNAME\s*[:;]/i.test(line) && /\b(FEMALE|MALE)\b/i.test(line)) {
      const g = line.match(/\b(FEMALE|MALE)\b/i);
      if (g?.[1]) fields.gender = normalizeGenderCode(g[1]);
    }
  }

  // 2. Date of Birth (prefer exact spelled-out line; else numeric line right below DATE OF BIRTH)
  const spelledDob = parseSpelledOutDate(rawText);
  if (spelledDob) {
    fields.dateOfBirth = spelledDob;
  } else {
    const dobIdx = lines.findIndex(l => /DATE\s+OF\s+BIRTH|जन्म\s*तिथि/i.test(l));
    if (dobIdx >= 0) {
      for (let i = dobIdx; i < Math.min(lines.length, dobIdx + 3); i += 1) {
        const raw = lines[i];
        const parsed = parseDate(raw) || (() => {
          const m = raw.match(/\b(\d{1,2})\s+(\d{1,2})[-/.](\d{4})\b/);
          return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
        })();
        if (parsed) {
          fields.dateOfBirth = parsed;
          break;
        }
      }
    }
  }
  if (fields.dateOfBirth) {
    const age = computeAgeFromIsoDob(fields.dateOfBirth);
    if (age !== '') fields.age = age;
  }

  // 3. Place of Birth (handles OCR typos PLAGE/PLAOE; grabs right column lines below header)
  const pobIdx = lines.findIndex(l => /PLAC?E\s+OF\s+BIRTH|PLAGE\s+OF\s+BIRTH|जन्म\s*स्थान/i.test(l));
  if (pobIdx >= 0) {
    const parts: string[] = [];
    for (let i = pobIdx + 1; i < Math.min(lines.length, pobIdx + 5); i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      if (isStopLine(line)) break;
      const cols = splitRowColumns(lines[i]);
      // On two-column rows the right column holds Place of Birth; skip pure date/spelled-date left cells.
      const candidate = cols.length >= 2 ? cols[cols.length - 1] : cols[0];
      if (!candidate) continue;
      if (/^(?:\d{1,2}[\s-]\d{1,2}[-/.]\d{4}|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth|thirty).*(?:two\s+thousand|nineteen))/i.test(candidate)) {
        continue;
      }
      parts.push(candidate.replace(/[.,;]+$/, ''));
    }
    if (parts.length > 0) {
      fields.birthPlace = parts.join(', ').replace(/\s*,\s*/g, ', ').replace(/,\s*$/, '');
    }
  }

  // 4. Mother & Father Names (handles two-column header row + OCR typo EATHER)
  const parentHdrIdx = lines.findIndex(l =>
    /NAME\s+OF\s+MOTHER|माता\s+का\s+नाम/i.test(l) || /NAME\s+OF\s+[FE]ATHER|पिता\s+का\s+नाम/i.test(l),
  );
  if (parentHdrIdx >= 0) {
    const hdr = lines[parentHdrIdx];
    const hasBoth = /MOTHER/i.test(hdr) && /[FE]ATHER/i.test(hdr);
    if (hasBoth) {
      const valLine = lines.slice(parentHdrIdx + 1, parentHdrIdx + 4).find(l => l.trim().length > 0 && !isStopLine(l));
      if (valLine) {
        const cols = splitRowColumns(valLine);
        if (cols[0]) fields.motherDetails = cols[0].replace(/[.,;:]+$/, '');
        if (cols[1]) fields.fatherDetails = cols[1].replace(/[.,;:]+$/, '');
      }
    } else {
      for (let i = parentHdrIdx; i < Math.min(lines.length, parentHdrIdx + 8); i += 1) {
        if (!fields.motherDetails && /NAME\s+OF\s+MOTHER/i.test(lines[i])) {
          const inline = splitRowColumns(lines[i].split(/NAME\s+OF\s+MOTHER\s*[:;,]?/i)[1] || '')[0];
          const next = lines[i + 1]?.trim();
          const val = inline && !/[FE]ATHER/i.test(inline) ? inline : next && !isStopLine(next) ? splitRowColumns(next)[0] : '';
          if (val) fields.motherDetails = val.replace(/[.,;:]+$/, '');
        }
        if (!fields.fatherDetails && /NAME\s+OF\s+[FE]ATHER/i.test(lines[i])) {
          const inline = splitRowColumns(lines[i].split(/NAME\s+OF\s+[FE]ATHER\s*[:;,]?/i)[1] || '')[0];
          const next = lines[i + 1]?.trim();
          const val = inline ? inline : next && !isStopLine(next) ? splitRowColumns(next)[0] : '';
          if (val) fields.fatherDetails = val.replace(/[.,;:]+$/, '');
        }
      }
    }
  }

  // 5. Permanent / Parents' Address (strictly lines BELOW the address header, never the header itself!)
  const addrHdrIdx = lines.findIndex(l => /ADDRESS\s+OF\s+PARENTS|PERMANENT\s+ADDRESS\s+OF\s+PARENTS/i.test(l));
  if (addrHdrIdx >= 0) {
    const leftParts: string[] = [];
    const rightParts: string[] = [];
    for (let i = addrHdrIdx + 1; i < Math.min(lines.length, addrHdrIdx + 8); i += 1) {
      const rawLine = lines[i];
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (/REGISTRATION\s+NUMBER|DATE\s+OF\s+REGISTRATION|पंजीकरण/i.test(trimmed)) break;
      if (/TIME\s+OF\s+BIRTH/i.test(trimmed)) {
        const afterColon = trimmed.split(/TIME\s+OF\s+BIRTH[^:]*:/i)[1] || '';
        const rightCandidate = splitRowColumns(afterColon)[0];
        if (rightCandidate) rightParts.push(rightCandidate);
        continue;
      }
      const cols = splitRowColumns(rawLine);
      if (cols[0]) leftParts.push(cols[0].replace(/[.,;]+$/, ''));
      if (cols[1]) rightParts.push(cols[1].replace(/[.,;]+$/, ''));
    }
    const chosen = leftParts.length >= rightParts.length ? leftParts : rightParts;
    if (chosen.length > 0) {
      const addr = chosen.join(', ').replace(/\s*,\s*/g, ', ').replace(/,\s*$/, '').trim();
      if (addr.length >= 6 && !/^(?:of\s+parents|permanent\s+address)/i.test(addr)) {
        fields.permanentAddress = addr;
      }
    }
  }

  return fields;
}

/**
 * Synthetic Tier 1 Aadhaar XML QR sample (100% fictional, safe for policy-gated testing).
 */
export function sampleSyntheticQrPayload(): string {
  return '<PrintLetterBarcodeData uid="999900001234" name="Sita Devi (Sample)" gender="F" dob="08-02-1992" co="W/O Ramua Sample" house="14-B" street="Block Road" vtc="Sitapur" dist="Sitapur" state="Uttar Pradesh" pc="261001" />';
}
