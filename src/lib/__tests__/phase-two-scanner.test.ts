import { describe, expect, it, vi } from 'vitest';
import {
  bigIntDecimalToBytes,
  bytesToBigIntDecimal,
  classifyDocument,
  mergeBarcodesIntoParsedResult,
  mergeParsedDocuments,
  parseAadhaarSecureQr,
  parseAadhaarXmlQr,
  parseDocumentTier1First,
  parsePassportMrz,
  parseStructuredQrPayload,
  sampleSyntheticQrPayload,
} from '../phase-two-doc-parser';
import {
  DEFAULT_OCR_LANGUAGE,
  languageForDetectedScript,
  OCR_LANGUAGE_OPTIONS,
  resolveOcrAssetConfig,
  runBatchDocumentScan,
  scanDocumentItem,
} from '../phase-two-ocr';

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

describe('Step 5 Tier 1 non-OCR-first document parsers & classifier', () => {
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
    expect(parsed!.fields.nationality).toBe('Indian');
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

  it('auto-classifies common Indian household documents across English and Hindi cues', () => {
    expect(classifyDocument('Unique Identification Authority of India\nमेरा आधार मेरी पहचान').type).toBe('aadhaar');
    expect(classifyDocument('Election Commission of India\nEPIC No: XYZ7654321').type).toBe('voter_id');
    expect(classifyDocument('Food and Civil Supplies Department\nराशन कार्ड संख्या: RC-9901').type).toBe('ration_card');
    expect(classifyDocument('Certificate of Birth\nजन्म प्रमाण पत्र').type).toBe('birth_certificate');
    expect(classifyDocument('Transport Department\nDriving Licence No: UP32 20200012345').type).toBe('driving_licence');
    expect(classifyDocument('Republic of India Passport\nP<INDTEST<<USER').type).toBe('passport');
    expect(classifyDocument('Central Board of Secondary Education\nMarks Statement - Intermediate').type).toBe('marksheet');
    expect(classifyDocument('Electricity Bill\nConsumer No: 55001122').type).toBe('utility_bill');
    expect(classifyDocument('Handwritten household note').type).toBe('other');
  });

  it('merges multi-document batch drafts with Tier 1 QR priority over Tier 2 OCR', async () => {
    const qrResult = await parseDocumentTier1First(sampleSyntheticQrPayload(), {
      allowSensitiveIdRetention: false,
      sourceTier: 'tier1_qr',
    });
    const ocrResult = await parseDocumentTier1First(
      'Name: S1ta Dev1\nOccupation: Homemaker\nVoter ID: ABC9988776\nMobile: 9876543210',
      { allowSensitiveIdRetention: false, sourceTier: 'tier2_ocr' },
    );

    const merged = mergeParsedDocuments([ocrResult, qrResult], false);
    // Tier 1 QR name wins over noisy OCR name
    expect(merged.fields.name).toBe('Sita Devi (Sample)');
    // Non-overlapping fields from Tier 2 OCR are retained and masked
    expect(merged.fields.occupation).toBe('Homemaker');
    expect(merged.fields.voterIdNumber).toBe('••••8776');
    expect(merged.fields.aadhaarNumber).toBe('XXXX XXXX 1234');
    expect(merged.extractedText).not.toContain('999900001234');
  });
});

describe('Step 5 non-OCR-first batch scan queue, offline multi-language config & cancellation', () => {
  it('exposes multi-language Indian OCR options and resolves default asset config', () => {
    expect(DEFAULT_OCR_LANGUAGE).toBe('eng+hin');
    const codes = OCR_LANGUAGE_OPTIONS.map(o => o.code);
    expect(codes).toEqual(expect.arrayContaining(['eng+hin', 'eng+ben', 'eng+mar', 'eng+tam', 'eng+tel', 'eng+guj']));
    expect(resolveOcrAssetConfig().cacheMethod).toBe('write');
  });

  it('auto-maps detected scripts to OCR packs with safe Indian fallback', () => {
    expect(languageForDetectedScript('Devanagari', 8)).toBe('eng+hin');
    expect(languageForDetectedScript('Tamil', 6)).toBe('eng+tam');
    expect(languageForDetectedScript('Arabic', 5)).toBe('eng+urd');
    expect(languageForDetectedScript('Han', 9)).toBe('eng+chi_sim');
    expect(languageForDetectedScript('Latin', 1.2)).toBe('eng+hin');
    expect(languageForDetectedScript('Latin', 6.5)).toBe('eng');
    expect(languageForDetectedScript('UnknownScript', 10)).toBe('eng+hin');
    expect(languageForDetectedScript(null, 0)).toBe('eng+hin');
  });

  it('skips Tier 2 OCR completely when Tier 1 QR detection succeeds on an image', async () => {
    const ocrRunner = vi.fn(async () => 'should not be called');
    const qrDetector = vi.fn(async () => sampleSyntheticQrPayload());
    const fakeFile = new File(['synthetic-image'], 'aadhaar-qr.png', { type: 'image/png' });

    const result = await scanDocumentItem(
      { id: 'doc-1', fileName: 'aadhaar-qr.png', file: fakeFile },
      { allowSensitiveIdRetention: false, ocrRunner, qrDetector },
    );

    expect(qrDetector).toHaveBeenCalledTimes(1);
    expect(ocrRunner).not.toHaveBeenCalled();
    expect(result.tier).toBe('tier1_qr');
    expect(result.documentType).toBe('aadhaar');
    expect(result.fields.aadhaarNumber).toBe('XXXX XXXX 1234');
  });

  it('falls back to Tier 2 offline OCR with chosen language and redacts raw Aadhaar/PAN numbers', async () => {
    const ocrRunner = vi.fn(async (_blob: Blob, lang: string) => {
      expect(lang).toBe('eng+ben');
      return [
        'Unique Identification Authority of India',
        'Name: Ananya Sen Sample',
        'DOB: 1995-11-20',
        'Gender: Female',
        'Aadhaar: 4512 8899 3344',
        'PAN: ABCDE1234F',
      ].join('\n');
    });
    const qrDetector = vi.fn(async () => null);
    const fakeFile = new File(['synthetic-image'], 'card.jpg', { type: 'image/jpeg' });

    const result = await scanDocumentItem(
      { id: 'doc-2', fileName: 'card.jpg', file: fakeFile },
      { language: 'eng+ben', allowSensitiveIdRetention: false, ocrRunner, qrDetector },
    );

    expect(ocrRunner).toHaveBeenCalledTimes(1);
    expect(result.tier).toBe('tier2_ocr');
    expect(result.documentType).toBe('aadhaar');
    expect(result.fields.name).toBe('Ananya Sen Sample');
    expect(result.fields.aadhaarNumber).toBe('XXXX XXXX 3344');
    expect(result.extractedText).not.toContain('4512 8899 3344');
    expect(result.extractedText).not.toContain('ABCDE1234F');
  });

  it('cancels remaining batch items cleanly via AbortController without running OCR on them', async () => {
    const controller = new AbortController();
    const ocrRunner = vi.fn(async (_blob: Blob) => {
      // Abort right after first item finishes so items 2 and 3 must be cancelled
      controller.abort();
      return 'Name: First Member\nOccupation: Farmer';
    });
    const qrDetector = vi.fn(async () => null);

    const files = ['one.jpg', 'two.jpg', 'three.jpg'].map((name, idx) => ({
      id: `batch-${idx}`,
      fileName: name,
      file: new File(['img'], name, { type: 'image/jpeg' }),
    }));

    const updates: string[] = [];
    const results = await runBatchDocumentScan(files, {
      language: 'eng+hin',
      signal: controller.signal,
      ocrRunner,
      qrDetector,
      onItemUpdate: u => updates.push(`${u.id}:${u.status}`),
    });

    // Item 0 was aborted right at throwIfAborted after ocrRunner returned, and items 1 & 2 never invoked OCR
    expect(ocrRunner).toHaveBeenCalledTimes(1);
    expect(results[0].status).toBe('cancelled');
    expect(results[1].status).toBe('cancelled');
    expect(results[2].status).toBe('cancelled');
    expect(updates.some(u => u.endsWith(':cancelled'))).toBe(true);
  });

  it('decodes 1D barcodes alongside OCR text and masks sensitive ID barcodes safely', async () => {
    const codeDetector = vi.fn(async () => [
      { format: 'code_128', rawValue: '999900004321' },
      { format: 'code_39', rawValue: 'RC-778899' },
    ]);
    const ocrRunner = vi.fn(async () => 'Ration Card\nName: Meena Devi Sample\nDOB: 1989-03-10');
    const fakeFile = new File(['img'], 'ration.jpg', { type: 'image/jpeg' });

    const result = await scanDocumentItem(
      { id: 'bc-1', fileName: 'ration.jpg', file: fakeFile },
      { allowSensitiveIdRetention: false, codeDetector, ocrRunner },
    );

    expect(codeDetector).toHaveBeenCalledTimes(1);
    expect(ocrRunner).toHaveBeenCalledTimes(1);
    expect(result.fields.name).toBe('Meena Devi Sample');
    expect(result.fields.aadhaarNumber).toBe('XXXX XXXX 4321');
    expect(result.detectedCodes?.length).toBe(2);
    expect(result.detectedCodes?.[0].rawValue).toBe('XXXX XXXX 4321');
    expect(result.extractedText).not.toContain('999900004321');
    expect(result.extractedText).toContain('RC-778899');
  });

  it('handles barcode-only images cleanly even when OCR returns blank text', async () => {
    const codeDetector = vi.fn(async () => [{ format: 'code_128', rawValue: 'ABC1234567' }]);
    const ocrRunner = vi.fn(async () => '   ');
    const fakeFile = new File(['img'], 'barcode-only.png', { type: 'image/png' });

    const result = await scanDocumentItem(
      { id: 'bc-2', fileName: 'barcode-only.png', file: fakeFile },
      { allowSensitiveIdRetention: false, codeDetector, ocrRunner },
    );

    expect(result.fields.voterIdNumber).toBe('••••4567');
    expect(result.documentNumber).toBe('••••4567');
    expect(result.detectedCodes?.[0].format).toBe('code_128');
  });

  it('parses vCard QR payloads and merges barcode helpers idempotently', async () => {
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

    const merged = mergeBarcodesIntoParsedResult(parsed!, [{ format: 'code_128', rawValue: '987654321012' }], false);
    expect(merged.fields.aadhaarNumber).toBe('XXXX XXXX 1012');
    expect(merged.extractedText).not.toContain('987654321012');
  });

  it('parses real two-column UP Birth Certificate OCR without misclassifying as Aadhaar or bleeding columns', async () => {
    const rawOcr = [
      'GOVERNMENT OF UTTAR PRADESH',
      'जन्म प्रमाण-पत्र',
      'BIRTH CERTIFICATE',
      '(ISSUED UNDER SECTION 12/17 OF THE REGISTRATION OF BIKTHS',
      'AND DEATHS ACT, 1960',
      'नाव NAME: MOHAMMED yusur                         Ron sm: MALE',
      'sv PR) DATE OF BIRTH:                    em PLAGE OF BIRTH,',
      '16 06-2026                                                        DISTRICT MAHTLA HOSPITAL KANPUR, KANPUR, KANPUR, KANPUR',
      'TENTH JUNE TWO THOUSAND TWENTY Six                  NAGAR, UTTAR PRADESH',
      '9 / NAME OF MOTHER,                  िता का नाम NAME OF EATHER,',
      'BABY NAxZ                                        MOHD SAMEER',
      '91 आवार गंबर / AADHAAR NUMBER OF MOTHER:         ot 1300 $< / AADHAAR NUMBER OF EATHER:',
      'OX RORT976.',
      'है oot Ta TT कर Wr / ADDRESS OF PARENTS AT THE int का wer 1 | PERMANENT ADDRESS OF PARENTS.',
      'TIME OF BIRTH OF THE CHILD:                  221264 DURAG ROAD, JAMAL 1. * 10)',
      '362/364 DURAG ROAD, JATMAU, KANPUR, KANPUR , KANPUR.             NAGAR, UTTAR PRADESH,',
      'NAGAR, UTTAR PRADESH.',
      'Tn don / REGISTRATION NUMBER;              ie Ris / DATE OF REGISTRATION:',
      'B202609912440004141                                                24062026',
      'हिचनी (at कोई हो) / REMARKS (IF ANY):                               ‘ort करने की लिथि / DATE OF ISSUE:',
      '07072026.',
    ].join('\n');

    const result = await parseDocumentTier1First(rawOcr, {
      allowSensitiveIdRetention: false,
      sourceTier: 'tier2_ocr',
    });

    expect(result.documentType).toBe('birth_certificate');
    expect(result.fields.name).toBe('MOHAMMED yusur');
    expect(result.fields.name).not.toContain('MALE');
    expect(result.fields.gender).toBe('Male');
    expect(result.fields.dateOfBirth).toBe('2026-06-10');
    expect(result.fields.age).toBe('0');
    expect(result.fields.motherDetails).toBe('BABY NAxZ');
    expect(result.fields.fatherDetails).toBe('MOHD SAMEER');
    expect(result.fields.birthPlace).toContain('DISTRICT MAHTLA HOSPITAL KANPUR');
    expect(result.fields.birthPlace).toContain('UTTAR PRADESH');
    expect(result.fields.permanentAddress).toContain('DURAG ROAD');
    expect(result.fields.permanentAddress).not.toMatch(/OF PARENTS/i);
    expect(result.fields.aadhaarNumber).toBeUndefined();
    expect(result.documentNumber).toBe('B202609912440004141');
  });
});
