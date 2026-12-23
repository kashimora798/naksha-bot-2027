import { describe, expect, it, vi } from 'vitest';
import {
  accountTrialRemaining,
  accountTrialUsed,
  allocateHouseholdForAccount,
  canStartHouseholdForAccount,
  emptyPhaseTwoState,
  getEntitlement,
  hlbAccountTrialRemaining,
  PHASE_TWO_PLAN,
} from '../phase-two';
import {
  parseDocumentTier1First,
  sampleSyntheticQrPayload,
  type ParsedDocumentResult,
} from '../phase-two-doc-parser';
import {
  comparePersonNames,
  HouseholdScanAccumulator,
  sampleHouseholdDocuments,
  sortHouseholdDocuments,
  splitBulkDocumentText,
} from '../phase-two-household-sorter';
import { runBatchDocumentScan } from '../phase-two-ocr';

async function parseDoc(text: string, sourceTier: ParsedDocumentResult['tier'] = 'tier2_ocr') {
  return parseDocumentTier1First(text, { allowSensitiveIdRetention: false, sourceTier });
}

describe('Account-wide 10 free household credits across all 3 HLBs', () => {
  it('shares ONE pool of 10 free households across HLB 0001, 0002, and 0003', () => {
    let state = emptyPhaseTwoState();

    // Spend 4 free households on HLB 0001
    for (let i = 0; i < 4; i += 1) {
      const alloc = allocateHouseholdForAccount(state, '0001', PHASE_TWO_PLAN);
      expect(alloc?.method).toBe('trial');
      state = {
        ...state,
        entitlements: { ...state.entitlements, '0001': alloc!.entitlement },
      };
    }
    expect(accountTrialUsed(state)).toBe(4);
    expect(accountTrialRemaining(state, PHASE_TWO_PLAN)).toBe(6);

    // Spend 4 free households on HLB 0002
    for (let i = 0; i < 4; i += 1) {
      const alloc = allocateHouseholdForAccount(state, '0002', PHASE_TWO_PLAN);
      expect(alloc?.method).toBe('trial');
      state = {
        ...state,
        entitlements: { ...state.entitlements, '0002': alloc!.entitlement },
      };
    }
    expect(accountTrialUsed(state)).toBe(8);
    expect(accountTrialRemaining(state, PHASE_TWO_PLAN)).toBe(2);

    // Spend last 2 free households on HLB 0003
    for (let i = 0; i < 2; i += 1) {
      const alloc = allocateHouseholdForAccount(state, '0003', PHASE_TWO_PLAN);
      expect(alloc?.method).toBe('trial');
      state = {
        ...state,
        entitlements: { ...state.entitlements, '0003': alloc!.entitlement },
      };
    }
    expect(accountTrialUsed(state)).toBe(10);
    expect(accountTrialRemaining(state, PHASE_TWO_PLAN)).toBe(0);

    // ALL 3 HLBs must now be blocked until purchased
    expect(canStartHouseholdForAccount(state, '0001', PHASE_TWO_PLAN)).toBe(false);
    expect(canStartHouseholdForAccount(state, '0002', PHASE_TWO_PLAN)).toBe(false);
    expect(canStartHouseholdForAccount(state, '0003', PHASE_TWO_PLAN)).toBe(false);
    expect(allocateHouseholdForAccount(state, '0001', PHASE_TWO_PLAN)).toBeNull();
    expect(allocateHouseholdForAccount(state, '0003', PHASE_TWO_PLAN)).toBeNull();

    // Buying a paid pack on HLB 0003 unlocks HLB 0003 only
    const paidHlb3 = {
      ...getEntitlement(state, '0003', PHASE_TWO_PLAN),
      paid: true,
      paidCredits: 100,
      packsPurchased: 1,
    };
    state = { ...state, entitlements: { ...state.entitlements, '0003': paidHlb3 } };
    expect(canStartHouseholdForAccount(state, '0003', PHASE_TWO_PLAN)).toBe(true);
    expect(canStartHouseholdForAccount(state, '0001', PHASE_TWO_PLAN)).toBe(false);
    const paidAlloc = allocateHouseholdForAccount(state, '0003', PHASE_TWO_PLAN);
    expect(paidAlloc?.method).toBe('paid');
    expect(paidAlloc?.entitlement.paidCredits).toBe(99);
    expect(paidAlloc?.entitlement.paidCreditsUsed).toBe(1);
  });

  it('blocks free credits on any HLB whose trialLimit is 0 (4th+ HLB cap)', () => {
    const state = {
      ...emptyPhaseTwoState(),
      entitlements: {
        '0004': {
          trialUsed: 0,
          trialLimit: 0,
          paidCredits: 0,
          paid: false,
          updatedAt: new Date().toISOString(),
        },
      },
    };
    expect(hlbAccountTrialRemaining(state, '0004', PHASE_TWO_PLAN)).toBe(0);
    expect(canStartHouseholdForAccount(state, '0004', PHASE_TWO_PLAN)).toBe(false);
    expect(allocateHouseholdForAccount(state, '0004', PHASE_TWO_PLAN)).toBeNull();
  });
});

describe('100% local household document sorter & family tree builder', () => {
  it('distinguishes people who share the same surname & address (surname-safe)', () => {
    expect(comparePersonNames('Rahul Sharma', 'Rohit Sharma')).toBeLessThan(0.72);
    expect(comparePersonNames('Ram Lal Sample', 'Arnav Sample')).toBeLessThan(0.72);
    expect(comparePersonNames('S1ta Devi', 'Sita Devi')).toBe(1);
    expect(comparePersonNames('रामुआ / Ramua', 'Ramua')).toBe(1);
  });

  it('merges multiple documents for the same person with unique fields only and builds a family tree', async () => {
    const samples = sampleHouseholdDocuments();
    const entries = await Promise.all(
      samples.map(async (s, idx) => ({
        id: `doc-${idx}`,
        fileName: s.fileName,
        parsed: await parseDoc(s.payload, s.fileName.endsWith('.xml') ? 'tier1_qr' : 'tier2_ocr'),
      })),
    );

    const sorted = sortHouseholdDocuments(entries, {
      hlb: '0042',
      maxMembers: 10,
      allowSensitiveIdRetention: false,
    });

    // 4 documents -> 3 distinct people (Ramua's Aadhaar + Voter ID merged into 1!)
    expect(sorted.totalPeople).toBe(3);
    expect(sorted.limitReached).toBe(false);
    expect(sorted.documents).toHaveLength(4);

    const ramua = sorted.members.find(m => m.fields.name.includes('Ramua'));
    const sita = sorted.members.find(m => m.fields.name.includes('Sita'));
    const arnav = sorted.members.find(m => m.fields.name.includes('Arnav'));

    expect(ramua).toBeDefined();
    expect(sita).toBeDefined();
    expect(arnav).toBeDefined();

    // Unique fields merged from BOTH Ramua's Aadhaar AND Voter ID (masked safely)
    expect(ramua!.fields.aadhaarNumber).toBe('XXXX XXXX 1111');
    expect(ramua!.fields.voterIdNumber).toBe('••••4567');
    expect(ramua!.fields.occupation).toBe('Factory worker');
    expect(ramua!.fields.mobileNumber).toBe('9876543210');

    // Missing fields left strictly BLANK — nothing invented!
    expect(ramua!.fields.religion).toBe('');
    expect(ramua!.fields.passportNumber).toBe('');
    expect(arnav!.fields.aadhaarNumber).toBe('');

    // Family tree auto-inferred: Ramua Head -> Sita Spouse -> Arnav Son
    expect(sorted.members[0].id).toBe(ramua!.id);
    expect(ramua!.isHead).toBe(true);
    expect(sita!.fields.relationToHead).toContain('Spouse');
    expect(arnav!.fields.relationToHead).toContain('Son');
  });

  it('gives Tier 1 QR priority over noisier Tier 2 OCR for the same person', async () => {
    const ocrDoc = await parseDoc(
      'Name: S1ta Dev1\nDOB: 08-02-1992\nGender: Female\nOccupation: Homemaker',
      'tier2_ocr',
    );
    const qrDoc = await parseDoc(sampleSyntheticQrPayload(), 'tier1_qr');

    const sorted = sortHouseholdDocuments(
      [
        { id: 'd1', fileName: 'front-ocr.jpg', parsed: ocrDoc },
        { id: 'd2', fileName: 'back-qr.jpg', parsed: qrDoc },
      ],
      { hlb: '0042', maxMembers: 10 },
    );

    expect(sorted.totalPeople).toBe(1);
    expect(sorted.members[0].fields.name).toBe('Sita Devi (Sample)');
    expect(sorted.members[0].fields.occupation).toBe('Homemaker');
    expect(sorted.members[0].fields.aadhaarNumber).toBe('XXXX XXXX 1234');
  });

  it('attaches nameless Aadhaar back side to the previous person without creating a blank slot', async () => {
    const front = await parseDoc(
      'Unique Identification Authority of India\nName: Mohan Verma\nGender: Male\nDOB: 10-01-1985\nAadhaar: 1111 2222 3333',
      'tier2_ocr',
    );
    const back = await parseDoc(
      'Unique Identification Authority of India\nS/O: Hari Verma\nAddress: Ward 2, Lucknow, Uttar Pradesh',
      'tier2_ocr',
    );

    const sorted = sortHouseholdDocuments(
      [
        { id: 'front', fileName: 'aadhaar-front.jpg', parsed: front },
        { id: 'back', fileName: 'aadhaar-back.jpg', parsed: back },
      ],
      { hlb: '0042', maxMembers: 10 },
    );

    expect(sorted.totalPeople).toBe(1);
    expect(sorted.unassignedDocs).toHaveLength(0);
    expect(sorted.members[0].fields.name).toBe('Mohan Verma');
    expect(sorted.members[0].fields.fatherDetails).toBe('Hari Verma');
    expect(sorted.members[0].fields.permanentAddress).toContain('Lucknow');
  });

  it('separates brothers with the same surname and address into 2 people', async () => {
    const rahul = await parseDoc(
      'Unique Identification Authority of India\nName: Rahul Sharma\nGender: Male\nDOB: 05-05-1995\nAddress: House 10, Kanpur\nAadhaar: 1000 2000 3001',
    );
    const rohit = await parseDoc(
      'Unique Identification Authority of India\nName: Rohit Sharma\nGender: Male\nDOB: 09-09-1998\nAddress: House 10, Kanpur\nAadhaar: 1000 2000 3002',
    );

    const sorted = sortHouseholdDocuments(
      [
        { id: 'd1', fileName: 'rahul.jpg', parsed: rahul },
        { id: 'd2', fileName: 'rohit.jpg', parsed: rohit },
      ],
      { hlb: '0042', maxMembers: 10 },
    );

    expect(sorted.totalPeople).toBe(2);
    // Neither has a link to the other, so non-head relation stays blank (no guessing!)
    const nonHead = sorted.members.find(m => !m.isHead)!;
    expect(nonHead.fields.relationToHead).toBe('');
  });

  it('allows merging extra docs at 10/10 people, then auto-stops on the 11th distinct person', async () => {
    const acc = new HouseholdScanAccumulator({ hlb: '0042', maxMembers: 10 });
    const names = [
      'Aarav', 'Bhavna', 'Chetan', 'Deepak', 'Esha',
      'Farhan', 'Gauri', 'Harsh', 'Isha', 'Jatin',
    ];
    for (let i = 0; i < names.length; i += 1) {
      const parsed = await parseDoc(
        `Name: ${names[i]} Verma\nGender: ${i % 2 === 0 ? 'Male' : 'Female'}\nDOB: 01-01-${1980 + i}\nAadhaar: 4000 5000 ${String(1000 + i)}`,
      );
      const res = acc.processDocument({ id: `p-${i}`, fileName: `${names[i]}.jpg`, parsed });
      expect(res.outcome).toBe('created_person');
    }
    expect(acc.totalPeople).toBe(10);

    // Voter ID for person #3 (Chetan) MUST still merge cleanly at 10/10!
    const chetanVoter = await parseDoc(
      'Election Commission of India\nName: Chetan Verma\nGender: Male\nDOB: 01-01-1982\nVoter ID: XYZ7654321',
    );
    const mergeRes = acc.processDocument({ id: 'p-2-voter', fileName: 'chetan-voter.jpg', parsed: chetanVoter });
    expect(mergeRes.outcome).toBe('merged_person');
    expect(mergeRes.limitReached).toBe(false);
    expect(acc.totalPeople).toBe(10);

    // 11th distinct person (Kiran) triggers automatic stop!
    const kiran = await parseDoc(
      'Name: Kiran Verma\nGender: Female\nDOB: 01-01-1999\nAadhaar: 4000 5000 9999',
    );
    const stopRes = acc.processDocument({ id: 'p-11', fileName: 'kiran.jpg', parsed: kiran });
    expect(stopRes.outcome).toBe('limit_reached');
    expect(stopRes.limitReached).toBe(true);

    const final = acc.buildResult();
    expect(final.totalPeople).toBe(10);
    expect(final.limitReached).toBe(true);
    expect(final.overflowDocs.map(d => d.id)).toEqual(['p-11']);
  });

  it('halts runBatchDocumentScan OCR immediately after shouldStop triggers', async () => {
    const acc = new HouseholdScanAccumulator({ hlb: '0042', maxMembers: 2 });
    const docs = [
      'Name: One Test\nGender: Male\nDOB: 01-01-1980',
      'Name: Two Test\nGender: Female\nDOB: 01-01-1985',
      'Name: Three Test\nGender: Male\nDOB: 01-01-2005',
      'Name: Four Test\nGender: Female\nDOB: 01-01-2008',
    ];
    const ocrRunner = vi.fn(async (blob: Blob) => blob.text());
    const qrDetector = vi.fn(async () => null);
    const files = docs.map((txt, idx) => ({
      id: `b-${idx}`,
      fileName: `doc-${idx}.jpg`,
      file: new File([txt], `doc-${idx}.jpg`, { type: 'image/jpeg' }),
    }));

    const results = await runBatchDocumentScan(files, {
      ocrRunner,
      qrDetector,
      onItemUpdate: u => {
        if (u.status === 'done' && u.result) {
          acc.processDocument({ id: u.id, fileName: u.fileName, parsed: u.result });
        }
      },
      shouldStop: () => acc.buildResult().limitReached,
    });

    // OCR ran for doc 0 (person 1), doc 1 (person 2), doc 2 (person 3 -> auto-stop),
    // and NEVER ran for doc 3!
    expect(ocrRunner).toHaveBeenCalledTimes(3);
    expect(results[3].status).toBe('cancelled');
    expect(acc.totalPeople).toBe(2);
  });

  it('splits pasted multi-document text on --- separators', () => {
    const chunks = splitBulkDocumentText('Name: A\n---\nName: B\n===\nName: C');
    expect(chunks).toHaveLength(3);
  });
});
