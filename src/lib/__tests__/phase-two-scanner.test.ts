import { describe, expect, it } from 'vitest';
import {
  bigIntDecimalToBytes,
  bytesToBigIntDecimal,
  parseAadhaarSecureQr,
  parseAadhaarXmlQr,
  parsePassportMrz,
  parseStructuredQrPayload,
  sampleSyntheticQrPayload,
} from '../phase-two-doc-parser';

async function buildSyntheticAadhaarSecureQrPayload(fields: string[]): Promise<string> {
  const encodedParts: number[] = [];
  for (let i = 0; i < fields.length; i += 1) {
    for (let c = 0; c < fields[i].length; c += 1) {
      encodedParts.push(fields[i].charCodeAt(c) & 0xff);
    }
    if (i < fields.length - 1) encodedParts.push(0xff);
  }
  const raw = new Uint8Array(encodedParts);
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(raw).then(() => writer.close());
  const reader = cs.readable.getReader();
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
  const compressed = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    compressed.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytesToBigIntDecimal(compressed);
}

describe('Step 5 Tier 1 QR and passport parsers', () => {
  it('round-trips BigInt decimal bytes cleanly', () => {
    const original = new Uint8Array([0x78, 0x9c, 0x01, 0x00, 0xff, 0x42]);
    const decimal = bytesToBigIntDecimal(original);
    expect(bigIntDecimalToBytes(decimal)).toEqual(original);
  });

  it('decodes UIDAI Aadhaar Secure QR v2 (BigInt + deflate + 0xFF ISO-8859-1) and masks last-4 ID', async () => {
    const payload = await buildSyntheticAadhaarSecureQrPayload([
      'V2',
      '0',
      '432120260101123456', // Reference ID starting with last 4 Aadhaar digits
      'Asha Kumari Sample',
      '14-05-1990',
      'F',
      'W/O Rajesh Sample',
      'Sitapur',
      'Near Primary School',
      '22-A',
      'Main Bazar',
      '261001',
      'Sitapur',
      'Uttar Pradesh',
      'Station Road',
      'Sitapur Sadar',
      'Sitapur',
    ]);

    const parsed = await parseAadhaarSecureQr(payload, false);
    expect(parsed).not.toBeNull();
    expect(parsed!.documentType).toBe('aadhaar');
    expect(parsed!.tier).toBe('tier1_qr');
    expect(parsed!.fields.name).toBe('Asha Kumari Sample');
    expect(parsed!.fields.dateOfBirth).toBe('1990-05-14');
    expect(parsed!.fields.gender).toBe('Female');
    expect(parsed!.fields.spouseName).toBe('Rajesh Sample');
    expect(parsed!.fields.maritalStatus).toBe('Currently married');
    expect(parsed!.fields.aadhaarNumber).toBe('XXXX XXXX 4321');
    expect(parsed!.fields.permanentAddress).toContain('Uttar Pradesh');
    expect(parsed!.fields.permanentAddress).toContain('261001');
    // Aadhaar is given to residents; it does not prove nationality.
    expect(parsed!.fields.nationality).toBeUndefined();
    expect(parsed!.extractedText).not.toContain('432120260101123456');
  });

  it('decodes legacy Aadhaar XML QR and masks full 12-digit UID by default', () => {
    const xml = sampleSyntheticQrPayload();
    const masked = parseAadhaarXmlQr(xml, false);
    expect(masked).not.toBeNull();
    expect(masked!.tier).toBe('tier1_qr');
    expect(masked!.documentType).toBe('aadhaar');
    expect(masked!.fields.name).toBe('Sita Devi (Sample)');
    expect(masked!.fields.dateOfBirth).toBe('1992-02-08');
    expect(masked!.fields.gender).toBe('Female');
    expect(masked!.fields.spouseName).toBe('Ramua Sample');
    expect(masked!.fields.aadhaarNumber).toBe('XXXX XXXX 1234');
    expect(masked!.documentNumber).toBe('XXXX XXXX 1234');
    expect(masked!.extractedText).not.toContain('999900001234');

    // Authorized retention explicitly preserves value when allowed by policy
    const retained = parseAadhaarXmlQr(xml, true);
    expect(retained!.fields.aadhaarNumber).toBe('999900001234');
  });

  it('decodes ICAO 9303 TD3 Passport MRZ and masks passport number by default', () => {
    const mrz = [
      'P<INDSHARMA<<ROHIT<<<<<<<<<<<<<<<<<<<<<<<<<<',
      'Z1234567<8IND8507194M3007182<<<<<<<<<<<<<<<4',
    ].join('\n');

    const parsed = parsePassportMrz(mrz, false);
    expect(parsed).not.toBeNull();
    expect(parsed!.documentType).toBe('passport');
    expect(parsed!.tier).toBe('tier1_structured');
    expect(parsed!.fields.name).toBe('ROHIT SHARMA');
    expect(parsed!.fields.dateOfBirth).toBe('1985-07-19');
    expect(parsed!.fields.gender).toBe('Male');
    expect(parsed!.fields.nationality).toBe('Indian');
    expect(parsed!.fields.passportNumber).toBe('••••4567');
    expect(parsed!.extractedText).not.toContain('Z1234567');
  });

  it('decodes structured JSON QR payloads (e-EPIC Voter ID) and masks EPIC by default', () => {
    const jsonQr = JSON.stringify({
      elector_name: 'Meera Devi Sample',
      epic_no: 'ABC1234567',
      gender: 'F',
      dob: '12-03-1984',
      father_name: 'Mohan Lal',
      address: 'Ward 5, Rampur, UP',
    });

    const parsed = parseStructuredQrPayload(jsonQr, false);
    expect(parsed).not.toBeNull();
    expect(parsed!.documentType).toBe('voter_id');
    expect(parsed!.tier).toBe('tier1_qr');
    expect(parsed!.fields.name).toBe('Meera Devi Sample');
    expect(parsed!.fields.voterIdNumber).toBe('••••4567');
    expect(parsed!.documentNumber).toBe('••••4567');
  });

  it('parses vCard QR payloads', async () => {
    const vcard = [
      'BEGIN:VCARD',
      'FN:Kiran Patel Sample',
      'TEL:+919876543210',
      'BDAY:1994-07-12',
      'ADR:;;12 MG Road;Surat;Gujarat;395003;India',
      'END:VCARD',
    ].join('\n');
    const parsed = parseStructuredQrPayload(vcard, false);
    expect(parsed).not.toBeNull();
    expect(parsed!.fields.name).toBe('Kiran Patel Sample');
    expect(parsed!.fields.dateOfBirth).toBe('1994-07-12');
    expect(parsed!.fields.permanentAddress).toContain('Gujarat');
  });
});
