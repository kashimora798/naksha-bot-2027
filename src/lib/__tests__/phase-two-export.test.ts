import { describe, expect, it } from 'vitest';
import {
  createConsentRecord,
  createFamily,
  createMember,
  emptyPhaseTwoState,
  type ConsentAcknowledgements,
  type FamilyRecord,
  type PhaseTwoState,
} from '../phase-two';
import {
  createEncryptedVault,
} from '../phase-two-vault';
import {
  buildEncryptedHlbZipBackup,
  buildFamilyRegisterGrid,
  buildFamilyRegisterPdf,
  buildHlbRegisterGrid,
  buildHlbRegisterPdf,
  buildMemberDetailRows,
  buildPiiFreeDeleteSummary,
  prepareHlbRegisterExportData,
  computeCrc32,
  createZipArchive,
  prepareFamilyRegisterExportData,
  readZipArchive,
  removeMemberSafely,
  restoreEncryptedHlbBackupBytes,
  toPdfSafeText,
  wipeHlbFromState,
} from '../phase-two-export';

const FULL_ACKS: ConsentAcknowledgements = {
  purposeArrangementNotVerification: true,
  onDeviceOcrAndVaultEncryption: true,
  sensitiveIdsRedactedByDefault: true,
  revocableAndRetentionBound: true,
};

function makeSampleHousehold(hlb = '0042'): FamilyRecord {
  const fam = createFamily(hlb);
  fam.name = 'Verma family';
  const head = fam.members[0];
  head.isHead = true;
  head.fields.name = 'Ramesh Verma';
  head.fields.relationToHead = 'Head / मुखिया';
  head.fields.gender = 'Male';
  head.fields.age = '42';
  head.fields.maritalStatus = 'Currently married';
  head.fields.mobileNumber = '9810011223';
  head.fields.aadhaarNumber = '2345 6789 0123';
  head.fields.voterIdNumber = 'ABC1234567';

  const spouse = createMember(false);
  spouse.fields.name = 'सीता देवी';
  spouse.fields.relationToHead = 'Wife / Husband (Spouse) / पति या पत्नी';
  spouse.fields.gender = 'Female';
  spouse.fields.age = '38';
  spouse.fields.maritalStatus = 'Currently married';

  const infant = createMember(false);
  infant.fields.name = 'Aarav Verma';
  infant.fields.relationToHead = 'Son / बेटा';
  infant.fields.gender = 'Male';
  infant.fields.age = '0';
  infant.fields.maritalStatus = 'Unmarried';

  fam.members = [head, spouse, infant];
  fam.headMemberId = head.id;
  fam.documents = [
    {
      id: 'doc_head',
      hlb,
      familyId: fam.id,
      memberId: head.id,
      documentNumber: 'XXXX XXXX 0123',
      fileName: 'head-card.jpg',
      extractedText: 'Sample text',
      createdAt: new Date().toISOString(),
    },
    {
      id: 'doc_spouse',
      hlb,
      familyId: fam.id,
      memberId: spouse.id,
      documentNumber: 'Not recorded',
      fileName: 'spouse-card.jpg',
      extractedText: 'Sample text',
      createdAt: new Date().toISOString(),
    },
  ];
  return fam;
}

describe('Step 8: Standard PKZIP writer/reader & CRC-32 integrity', () => {
  it('round-trips UTF-8 text and binary files and rejects CRC-32 corruption', () => {
    const zipBytes = createZipArchive([
      { name: 'manifest.json', data: JSON.stringify({ hlb: '0042', ok: true }) },
      { name: 'notes-हिंदी.txt', data: 'नमस्ते भारत 2027' },
    ]);

    // Standard PKZIP magic header PK\x03\x04
    expect(zipBytes[0]).toBe(0x50);
    expect(zipBytes[1]).toBe(0x4b);
    expect(zipBytes[2]).toBe(0x03);
    expect(zipBytes[3]).toBe(0x04);

    const parsed = readZipArchive(zipBytes);
    expect(parsed.size).toBe(2);
    expect(new TextDecoder().decode(parsed.get('notes-हिंदी.txt'))).toBe('नमस्ते भारत 2027');
    expect(computeCrc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);

    // Flip a byte inside the stored payload and ensure CRC-32 catches tampering
    const corrupted = new Uint8Array(zipBytes);
    corrupted[45] ^= 0xff;
    expect(() => readZipArchive(corrupted)).toThrow(/CRC-32|Corrupted/i);
  });
});

describe('Step 8: Encrypted HLB .zip backup & verified restore', () => {
  it('produces a PII-free manifest, round-trips encrypted records, and rejects wrong passphrases', async () => {
    const userId = 'user-step8-test';
    const passphrase = 'correct-horse-battery-staple-27';
    const family = makeSampleHousehold('0042');
    const state: PhaseTwoState = {
      ...emptyPhaseTwoState(),
      families: [family],
      consents: {
        '0042': createConsentRecord('0042', 30, FULL_ACKS, true),
      },
    };

    const { session, state: savedState } = await createEncryptedVault(userId, passphrase, state, 30, false);

    const zipResult = await buildEncryptedHlbZipBackup(session, savedState, '0042', false);
    expect(zipResult.fileName).toMatch(/^nakshabot-backup-folder-0042-\d{4}-\d{2}-\d{2}\.zip$/);

    // Inspect manifest.json directly to ensure ZERO PII leaked outside ciphertext
    const rawEntries = readZipArchive(zipResult.zipBytes);
    const manifestText = new TextDecoder().decode(rawEntries.get('manifest.json')!);
    expect(manifestText).not.toContain('Ramesh Verma');
    expect(manifestText).not.toContain('सीता देवी');
    expect(manifestText).not.toContain('2345');
    expect(manifestText).not.toContain('9810011223');
    expect(zipResult.manifest.sensitiveIdsRedacted).toBe(true);
    expect(zipResult.manifest.householdCount).toBe(1);
    expect(zipResult.manifest.memberCount).toBe(3);

    // Valid restore succeeds and preserves masked IDs
    const restored = await restoreEncryptedHlbBackupBytes(zipResult.zipBytes, passphrase, userId, false);
    expect(restored.sourceFormat).toBe('zip');
    expect(restored.hlb).toBe('0042');
    expect(restored.records).toHaveLength(1);
    expect(restored.records[0].members).toHaveLength(3);
    expect(restored.records[0].members[0].fields.aadhaarNumber).not.toContain('234567890123');

    // Wrong passphrase is rejected
    await expect(
      restoreEncryptedHlbBackupBytes(zipResult.zipBytes, 'wrong-passphrase-1234', userId, false),
    ).rejects.toThrow();
  }, 30_000);
});

describe('Step 8: Unicode Bilingual Family Register PDF Export (Privacy-Sanitized)', () => {
  it('generates a valid %PDF- register, orders Head -> age-wise, and masks sensitive IDs by default', () => {
    const family = makeSampleHousehold('0042');
    const payload = prepareFamilyRegisterExportData(family, false);

    expect(payload.sensitiveIdsRedacted).toBe(true);
    expect(payload.members[0].isHead).toBe(true);
    expect(payload.members[0].displayName).toBe('Ramesh Verma');
    // Infant label is owned by formatMemberAge (family-tree.ts): "0 yr (Infant)"
    expect(payload.members[2].ageLabel).toBe('0 yr (Infant)');

    // Confirm raw 12-digit Aadhaar and full Voter ID are NOT present in sanitized rows
    const serializedRows = JSON.stringify(payload.members);
    expect(serializedRows).not.toContain('234567890123');
    expect(serializedRows).not.toContain('2345 6789 0123');
    expect(serializedRows).not.toContain('ABC1234567');

    // Confirm PDF output begins with %PDF-
    const { pdfBytes, fileName } = buildFamilyRegisterPdf(family, false);
    const header = new TextDecoder().decode(pdfBytes.subarray(0, 5));
    expect(header).toBe('%PDF-');
    expect(pdfBytes.byteLength).toBeGreaterThan(1000);
    expect(fileName).toMatch(/^nakshabot-folder-0042-.*\.pdf$/);

    // Devanagari transliteration helper avoids empty/garbled output
    expect(toPdfSafeText('सीता देवी')).toBe('seeta devee');
    expect(toPdfSafeText('Head / मुखिया')).toBe('Head');
  });
});

/** jsPDF writes uncompressed content streams; latin1 view lets us grep the drawn text. */
function pdfText(pdfBytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(pdfBytes);
}

const RAW_SENSITIVE = ['2345 6789 0123', '234567890123', 'ABC1234567'];

describe('Register PDF formats: plain words vs census answer codes', () => {
  function householdWithExtras(): FamilyRecord {
    const fam = makeSampleHousehold('0042');
    fam.members[0].fields.disability = 'Not stated'; // closed select without a code chip -> "—"
    fam.members[0].fields.religion = 'Sarna'; // written answer without a chip -> stays text
    return fam;
  }

  it('words format shows plain readable answers and never codes', () => {
    const { payload, fileName, pdfBytes, format } = buildFamilyRegisterPdf(householdWithExtras(), false, { format: 'words' });
    expect(format).toBe('words');
    expect(payload.format).toBe('words');
    expect(fileName).toMatch(/^nakshabot-folder-0042-.*-words-\d{4}-\d{2}-\d{2}\.pdf$/);
    expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe('%PDF-');

    const grid = buildFamilyRegisterGrid(payload, 'words');
    expect(grid.headers).toEqual(['#', 'Name', 'Relation', 'Sex', 'Age', 'Marital status', 'Work']);
    const [head, spouse, son] = grid.rows;
    expect(head.slice(1, 6)).toEqual(['Ramesh Verma', 'Head', 'Male', '42 yrs', 'Currently married']);
    expect(spouse[2]).toBe('Spouse'); // "Wife / Husband (Spouse) / पति या पत्नी"
    expect(son.slice(1, 6)).toEqual(['Aarav Verma', 'Son', 'Male', '0 (Infant)', 'Unmarried']); // "Son / बेटा"

    // Relation / sex / marital cells are words, never digits
    for (const row of grid.rows) {
      for (const cell of [row[2], row[3], row[5]]) expect(cell).not.toMatch(/^\d+$/);
    }
    const sonSection = payload.members[2];
    expect(sonSection.relationPlain).toBe('Son');
    expect(sonSection.genderPlain).toBe('Male');
    const headDetail = buildMemberDetailRows(payload.members[0], 'words');
    expect(headDetail.find(r => r[0] === 'Q2')?.[2]).toBe('Head');
    expect(headDetail.find(r => r[0] === 'Q5')?.[2]).toBe('Currently married');
    expect(headDetail.find(r => r[0] === 'Q9')?.[2]).toBe('Sarna');

    const text = pdfText(pdfBytes);
    expect(text).toContain('Ramesh Verma'); // positive control: drawn text is greppable
    expect(text).toContain('Currently married');
    for (const raw of RAW_SENSITIVE) {
      expect(text).not.toContain(raw);
      expect(JSON.stringify(payload)).not.toContain(raw);
    }
  });

  it('codes format prints census answer codes with question-numbered headers', () => {
    const { payload, fileName, pdfBytes } = buildFamilyRegisterPdf(householdWithExtras(), false, { format: 'codes' });
    expect(payload.format).toBe('codes');
    expect(fileName).toMatch(/^nakshabot-folder-0042-.*-codes-\d{4}-\d{2}-\d{2}\.pdf$/);
    expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe('%PDF-');

    const grid = buildFamilyRegisterGrid(payload, 'codes');
    expect(grid.headers).toEqual(['#', 'Q1 Name', 'Q2 Relation', 'Q3 Sex', 'Q4b Age', 'Q5 Marital status', 'Q20 Work']);
    const [head, spouse, son] = grid.rows;
    expect(head.slice(1, 6)).toEqual(['Ramesh Verma', '1', '1', '42', '2']); // Head=1, Male=1, Currently married=2
    expect(spouse.slice(2, 4)).toEqual(['2', '2']); // Spouse=2, Female=2
    expect(son.slice(1, 6)).toEqual(['Aarav Verma', '3', '1', '0', '1']); // Son=3, Male=1, infant age 0, Unmarried=1

    const sonSection = payload.members[2];
    expect(sonSection.relationCode).toBe('3');
    expect(sonSection.genderCode).toBe('1');
    const headRows = payload.members[0].rows;
    const rowOf = (key: string) => headRows.find(r => r.key === key)!;
    expect(rowOf('disability').codedValue).toBe('—'); // unmatched coded answer
    expect(rowOf('religion').codedValue).toBe('Sarna'); // written answer stays text
    expect(rowOf('name').codedValue).toBe('Ramesh Verma'); // non-coded stays text
    expect(rowOf('ageAtMarriage').codedValue).toBe('—'); // blank
    // Skipped fertility question for a man
    expect(rowOf('everBornChildren').codedValue).toBe('N/A');

    const text = pdfText(pdfBytes);
    expect(text).toContain('Q2 Relation');
    for (const raw of RAW_SENSITIVE) {
      expect(text).not.toContain(raw);
      expect(JSON.stringify(payload)).not.toContain(raw);
    }
  });

  it('defaults to words and keeps the legacy two-argument call working', () => {
    const { payload, fileName } = buildFamilyRegisterPdf(makeSampleHousehold('0042'), false);
    expect(payload.format).toBe('words');
    expect(fileName).toMatch(/^nakshabot-folder-0042-.*\.pdf$/);
    expect(prepareFamilyRegisterExportData(makeSampleHousehold('0042')).format).toBe('words');
  });

  it('only reveals full IDs when sensitive-ID retention is authorized', () => {
    const fam = makeSampleHousehold('0042');
    fam.members[0].fields.drivingLicence = 'Available';
    const authorized = buildFamilyRegisterPdf(fam, true, { format: 'codes' });
    const rowOf = (key: string) => authorized.payload.members[0].rows.find(r => r.key === key)!;
    expect(rowOf('aadhaarNumber').codedValue).toBe('2345 6789 0123');
    expect(rowOf('drivingLicence').codedValue).toBe('1');

    const masked = buildFamilyRegisterPdf(fam, false, { format: 'codes' });
    const maskedAadhaar = masked.payload.members[0].rows.find(r => r.key === 'aadhaarNumber')!;
    expect(maskedAadhaar.codedValue).toBe('XXXX XXXX 0123');
  });
});

describe('HLB-wide register PDF', () => {
  function hlbFamilies(): FamilyRecord[] {
    const first = makeSampleHousehold('0042');
    first.name = 'Verma family';
    first.createdAt = '2026-12-01T08:00:00.000Z';

    const second = makeSampleHousehold('HLB 0042'); // same HLB after normalizeHlb
    second.name = 'Yadav family';
    second.createdAt = '2026-12-02T08:00:00.000Z';
    second.members[0].fields.name = 'Suresh Yadav';

    const sample = { ...makeSampleHousehold('0042'), name: 'Sample family', isSample: true };
    const otherHlb = makeSampleHousehold('0099');
    otherHlb.name = 'Other HLB family';

    // Deliberately unsorted input
    return [second, sample, otherHlb, first];
  }

  it('lists every non-sample household of the HLB in stable order with members in register order', () => {
    const families = hlbFamilies();
    const payload = prepareHlbRegisterExportData(families, '0042', false, { format: 'codes' });
    expect(payload.hlb).toBe('0042');
    expect(payload.householdCount).toBe(2);
    expect(payload.memberCount).toBe(6);
    expect(payload.households.map(h => h.familyName)).toEqual(['Verma family', 'Yadav family']);
    expect(payload.households.map(h => h.serial)).toEqual([1, 2]);
    // Input array untouched
    expect(families.map(f => f.name)).toEqual(['Yadav family', 'Sample family', 'Other HLB family', 'Verma family']);

    const grid = buildHlbRegisterGrid(payload, 'codes');
    expect(grid.headers.slice(0, 7)).toEqual(['HH', '#', 'Q1 Name', 'Q2 Relation', 'Q3 Sex', 'Q4b Age', 'Q5 Marital status']);
    expect(grid.sections[0].title).toBe('Household 1: Verma family - 3 members');
    for (const section of grid.sections) {
      expect(section.rows.map(r => r[3])).toEqual(['1', '2', '3']); // Head, Spouse, Son
    }
    expect(grid.sections[1].rows[0][2]).toBe('Suresh Yadav');

    const words = buildHlbRegisterGrid(prepareHlbRegisterExportData(families, '0042'), 'words');
    expect(words.sections[0].rows.map(r => r[3])).toEqual(['Head', 'Spouse', 'Son']);
  });

  it('builds a valid %PDF- file with the register file name and masked IDs', () => {
    for (const format of ['words', 'codes'] as const) {
      const { pdfBytes, fileName, payload } = buildHlbRegisterPdf(hlbFamilies(), '0042', false, { format });
      expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe('%PDF-');
      expect(pdfBytes.byteLength).toBeGreaterThan(1000);
      expect(fileName).toMatch(new RegExp(`^nakshabot-folder-0042-register-${format}-\\d{4}-\\d{2}-\\d{2}\\.pdf$`));
      expect(payload.sensitiveIdsRedacted).toBe(true);

      const text = pdfText(pdfBytes);
      expect(text).toContain('Suresh Yadav');
      expect(text).not.toContain('Sample family');
      expect(text).not.toContain('Other HLB family');
      for (const raw of RAW_SENSITIVE) {
        expect(text).not.toContain(raw);
        expect(JSON.stringify(payload)).not.toContain(raw);
      }
    }
  });

  it('still produces a valid PDF for an HLB with no households', () => {
    const { pdfBytes, payload } = buildHlbRegisterPdf([], '0042', false, { format: 'words' });
    expect(payload.householdCount).toBe(0);
    expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe('%PDF-');
  });
});

describe('Step 8: PII-free individual member delete & full HLB wipe', () => {
  it('builds a strictly PII-free confirmation summary and cleans orphaned documents', () => {
    const family = makeSampleHousehold('0042');
    const spouse = family.members[1];

    const summary = buildPiiFreeDeleteSummary(family, spouse.id)!;
    const summaryJson = JSON.stringify(summary);
    expect(summary.displayName).toBe('सीता देवी');
    expect(summary.attachedDocumentCount).toBe(1);
    expect(summary.willRemoveHousehold).toBe(false);
    expect(summaryJson).not.toContain('2345');
    expect(summaryJson).not.toContain('9810011223');
    expect(summaryJson).not.toContain('ABC1234567');

    const res = removeMemberSafely(family, spouse.id);
    expect(res.deletedHousehold).toBe(false);
    expect(res.removedDocumentsCount).toBe(1);
    expect(res.family?.members).toHaveLength(2);
    expect(res.family?.documents.every(d => d.memberId !== spouse.id)).toBe(true);
  });

  it('auto-promotes Spouse to Head when removing the Head and removes empty household on last member', () => {
    const family = makeSampleHousehold('0042');
    const head = family.members[0];
    const spouse = family.members[1];

    const headSummary = buildPiiFreeDeleteSummary(family, head.id)!;
    expect(headSummary.isHead).toBe(true);
    expect(headSummary.fallbackHeadId).toBe(spouse.id);

    const afterHeadRemoved = removeMemberSafely(family, head.id);
    expect(afterHeadRemoved.deletedHousehold).toBe(false);
    expect(afterHeadRemoved.promotedHeadId).toBe(spouse.id);
    expect(afterHeadRemoved.removedDocumentsCount).toBe(1);
    expect(afterHeadRemoved.family?.headMemberId).toBe(spouse.id);
    expect(afterHeadRemoved.family?.members.find(m => m.id === spouse.id)?.isHead).toBe(true);

    // Deleting remaining members down to the last removes the household cleanly
    const afterChild = removeMemberSafely(afterHeadRemoved.family!, afterHeadRemoved.family!.members[1].id);
    const afterLast = removeMemberSafely(afterChild.family!, afterChild.family!.members[0].id);
    expect(afterLast.deletedHousehold).toBe(true);
    expect(afterLast.family).toBeNull();
  });

  it('wipes all households and consent for the target HLB while preserving other HLBs', () => {
    const famA = makeSampleHousehold('0042');
    const famB = makeSampleHousehold('0099');
    const state: PhaseTwoState = {
      ...emptyPhaseTwoState(),
      families: [famA, famB],
      consents: {
        '0042': createConsentRecord('0042', 30, FULL_ACKS, true),
        '0099': createConsentRecord('0099', 30, FULL_ACKS, true),
      },
    };

    const { nextState, stats } = wipeHlbFromState(state, '0042');
    expect(stats.removedHouseholds).toBe(1);
    expect(stats.removedMembers).toBe(3);
    expect(stats.removedDocuments).toBe(2);
    expect(nextState.families).toHaveLength(1);
    expect(nextState.families[0].hlb).toBe('0099');
    expect(nextState.consents['0042']).toBeUndefined();
    expect(nextState.consents['0099']).toBeDefined();
  });
});
