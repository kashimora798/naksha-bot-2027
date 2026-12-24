import { describe, expect, it } from 'vitest';
import { detectDocumentType } from '../scan/doc-types';
import { addCodesToDoc, extractFromCodes, extractFromText } from '../scan/extract';
import { linkPages, type LinkInput } from '../scan/link';
import { compareNames, DIFFERENT_NAME, sameName } from '../scan/names';
import { sampleHouseholdDocuments, splitBulkDocumentText } from '../scan/samples';
import { isValidAadhaar, readDrivingLicence, readEpic, readPan, withAadhaarCheckDigit } from '../scan/validators';
import { sampleSyntheticQrPayload } from '../phase-two-doc-parser';
import type { ExtractedDoc } from '../scan/types';

const meta = (id: string, order = 1) => ({ id, pageId: `page-${id}`, fileName: `${id}.jpg`, order });
const read = (id: string, text: string, order = 1) => extractFromText(text, meta(id, order));
const link = (docs: ExtractedDoc[], more: Partial<LinkInput> = {}) => linkPages({ hlb: '0042', docs, maxMembers: 10, ...more });
const uid = (first11: string) => withAadhaarCheckDigit(first11).replace(/(\d{4})(?=\d)/g, '$1 ');

const aadhaarFront = (name: string, gender: string, dob: string, first11: string) =>
  `Government of India\nभारत सरकार\n${name}\nDOB: ${dob}\n${gender}\n${uid(first11)}\nमेरा आधार, मेरी पहचान`;
const aadhaarBack = (parent: string, address: string, first11: string) =>
  `Unique Identification Authority of India\nAddress:\n${parent}, ${address}\n${uid(first11)}`;

describe('ID numbers', () => {
  it('checks the Aadhaar check digit, so one wrong digit is caught', () => {
    const good = withAadhaarCheckDigit('43218765210');
    expect(isValidAadhaar(good)).toBe(true);
    for (let i = 0; i < 12; i += 1) {
      const wrong = good.slice(0, i) + String((Number(good[i]) + 1) % 10) + good.slice(i + 1);
      expect(isValidAadhaar(wrong)).toBe(false);
    }
  });

  it('repairs look-alike characters only where the format says what they must be', () => {
    expect(readPan('BQZPP482IK')).toBe('BQZPP4821K');
    expect(readEpic('XYZ76S4321')).toBe('XYZ7654321');
    expect(readDrivingLicence('UP78 20110047312')).toBeTruthy();
    expect(readPan('HELLOWORLD')).toBeNull();
  });
});

describe('Names', () => {
  it('keeps people with the same surname apart', () => {
    expect(compareNames('Rahul Sharma', 'Rohit Sharma')).toBeLessThan(DIFFERENT_NAME);
    expect(compareNames('Ram Lal', 'Arnav')).toBeLessThan(DIFFERENT_NAME);
  });

  it('knows the same name in capitals, with a reading mistake, or in Hindi', () => {
    expect(sameName('MOHD ASLAM', 'Mohd Aslam')).toBe(true);
    expect(sameName('S1ta Devi', 'Sita Devi')).toBe(true);
    expect(sameName('रुखसाना परवीन', 'Rukhsana Parveen')).toBe(true);
  });
});

describe('Document types', () => {
  it.each([
    ['Unique Identification Authority of India\nमेरा आधार मेरी पहचान', 'aadhaar'],
    ['Election Commission of India\nEPIC No: XYZ7654321', 'voter_id'],
    ['Food and Civil Supplies Department\nराशन कार्ड संख्या: RC-9901', 'ration_card'],
    ['Certificate of Birth\nजन्म प्रमाण पत्र', 'birth_certificate'],
    ['Transport Department\nDriving Licence No: UP32 20200012345', 'driving_licence'],
    ['Republic of India Passport\nP<INDTEST<<USER', 'passport'],
    ['INCOME TAX DEPARTMENT GOVT. OF INDIA\nPermanent Account Number Card\nABCPE1234F', 'pan_card'],
    ['Central Board of Secondary Education\nMarks Statement - Intermediate', 'marksheet'],
    ['Electricity Bill\nConsumer No: 55001122', 'utility_bill'],
    ['Handwritten household note', 'other'],
  ])('%s → %s', (text, type) => {
    expect(detectDocumentType(text).type).toBe(type);
  });
});

describe('Reading one page', () => {
  it('takes name, birth date and gender from an Aadhaar and never keeps the full number', async () => {
    const doc = await read('a', aadhaarFront('Ananya Sen', 'FEMALE', '20/11/1995', '45128899334'));
    expect(doc.type).toBe('aadhaar');
    expect(doc.person.facts.name?.value).toBe('Ananya Sen');
    expect(doc.person.facts.dateOfBirth?.value).toBe('1995-11-20');
    expect(doc.person.facts.gender?.value).toBe('Female');
    expect(doc.documentNumber).toMatch(/^XXXX XXXX \d{4}$/);
    expect(JSON.stringify(doc)).not.toMatch(/4512\s?8899/);
  });

  it('believes a QR code over the printed text', async () => {
    const qr = await extractFromCodes([{ format: 'QRCode', rawValue: sampleSyntheticQrPayload() }], meta('q'));
    const text = await read('t', 'Name: S1ta Dev1\nDOB: 08-02-1992\nGender: Female\nOccupation: Homemaker', 2);
    const { people } = link([qr!, text]);
    expect(people).toHaveLength(1);
    expect(people[0].member.fields.name).toContain('Sita Devi');
    expect(people[0].member.fields.occupation).toBe('Homemaker');
    expect(people[0].member.fields.aadhaarNumber).toBe('XXXX XXXX 1234');
  });

  it('masks numbers that come from barcodes', async () => {
    const doc = addCodesToDoc(await read('r', 'Ration Card\nराशन कार्ड\nName: Meena Devi'), [{ format: 'Code128', rawValue: '999900004321' }]);
    expect(JSON.stringify(doc)).not.toContain('999900004321');
  });

  it('reads a two-column birth certificate without mixing the columns', async () => {
    const doc = await read('b', [
      'GOVERNMENT OF UTTAR PRADESH', 'जन्म प्रमाण-पत्र', 'BIRTH CERTIFICATE',
      'नाम / NAME: AYAAN KHAN                           लिंग / SEX: MALE',
      'जन्म तिथि / DATE OF BIRTH:                       जन्म स्थान / PLACE OF BIRTH:',
      '14-03-2021                                       DISTRICT HOSPITAL KANPUR NAGAR, UTTAR PRADESH',
      'FOURTEENTH MARCH TWO THOUSAND TWENTY ONE',
      'माता का नाम / NAME OF MOTHER:                    पिता का नाम / NAME OF FATHER:',
      'SANA KHAN                                        IMRAN KHAN',
      'पंजीकरण संख्या / REGISTRATION NUMBER:            पंजीकरण तिथि / DATE OF REGISTRATION:',
      'B202100000000001234                              24-03-2021',
    ].join('\n'));
    const f = doc.person.facts;
    expect(doc.type).toBe('birth_certificate');
    expect(f.name?.value).toBe('AYAAN KHAN');
    expect(f.gender?.value).toBe('Male');
    expect(f.dateOfBirth?.value).toBe('2021-03-14');
    expect(f.motherDetails?.value).toBe('SANA KHAN');
    expect(f.fatherDetails?.value).toBe('IMRAN KHAN');
    expect(f.birthPlace?.value).toContain('DISTRICT HOSPITAL');
    expect(doc.person.ids.aadhaar).toBeUndefined();
  });
});

describe('Person table, linking and family tree', () => {
  it('builds the sample family: 4 papers, 3 people, relations from the papers', async () => {
    const docs = await Promise.all(sampleHouseholdDocuments().map((s, i) => read(`s${i}`, s.payload, i)));
    const { people, documents, headMemberId } = link(docs);
    expect(people).toHaveLength(3);
    expect(documents).toHaveLength(4);
    const by = (n: string) => people.find(p => p.member.fields.name.includes(n))!.member;
    expect(headMemberId).toBe(by('Ramua').id);
    expect(by('Ramua').fields.aadhaarNumber).toBe('XXXX XXXX 1111');
    expect(by('Ramua').fields.voterIdNumber).toBe('••••4567');
    expect(by('Sita').fields.relationToHead).toContain('Spouse');
    expect(by('Arnav').fields.relationToHead).toContain('Son');
    // Nothing is invented.
    expect(by('Ramua').fields.religion).toBe('');
    expect(by('Arnav').fields.aadhaarNumber).toBe('');
  });

  it('joins the two sides of an Aadhaar by number, in any order', async () => {
    const front = await read('front', aadhaarFront('Mohan Verma', 'MALE', '10/01/1985', '31112222333'), 5);
    const back = await read('back', aadhaarBack('S/O: Hari Verma', 'Ward 2, Lucknow, Uttar Pradesh - 226001', '31112222333'), 1);
    const other = await read('other', aadhaarFront('Kiran Verma', 'FEMALE', '01/02/1990', '41112222555'), 2);
    for (const docs of [[front, back, other], [other, back, front]]) {
      const { people, review } = link(docs);
      const mohan = people.find(p => p.member.fields.name === 'Mohan Verma')!;
      expect(people).toHaveLength(2);
      expect(mohan.docIds.sort()).toEqual(['back', 'front']);
      expect(mohan.member.fields.fatherDetails).toContain('Hari Verma');
      expect(mohan.member.fields.permanentAddress).toContain('Lucknow');
      expect(review).toHaveLength(0);
    }
  });

  it('asks instead of guessing when a page has no name and its number matches nobody', async () => {
    const ram = await read('ram', aadhaarFront('Ram Verma', 'MALE', '10/01/1985', '31112222333'), 1);
    const back = await read('back', aadhaarBack('S/O: Hari Lal', 'Ward 2, Lucknow - 226001', '51112222777'), 2);
    const first = link([ram, back]);
    expect(first.people).toHaveLength(1);
    expect(first.people[0].docIds).toEqual(['ram']);
    expect(first.review.map(r => [r.kind, r.docId])).toEqual([['whose', 'back']]);

    const answered = link([ram, back], { decisions: { [first.review[0].key]: { kind: 'person', ref: first.people[0].ref } } });
    expect(answered.review).toHaveLength(0);
    expect(answered.people[0].docIds.sort()).toEqual(['back', 'ram']);
  });

  it('keeps brothers apart and does not guess how they are related', async () => {
    const a = await read('a', aadhaarFront('Rahul Sharma', 'MALE', '05/05/1995', '61000200030'), 1);
    const b = await read('b', aadhaarFront('Rohit Sharma', 'MALE', '09/09/1998', '61000200031'), 2);
    const { people } = link([a, b]);
    expect(people).toHaveLength(2);
    expect(people.find(p => !p.member.isHead)!.member.fields.relationToHead).toBe('');
  });

  it('adds a new paper to a saved person without changing what was saved', async () => {
    const first = link([await read('a', aadhaarFront('Mohan Verma', 'MALE', '10/01/1985', '31112222333'))]);
    const saved = first.people[0].member;
    saved.fields.name = 'Mohan Lal Verma';
    const voter = await read('v', 'Election Commission of India\nName: Mohan Lal Verma\nFather\'s Name: Hari Verma\nGender: Male\nDOB: 10-01-1985\nEPIC No: XYZ7654321');
    const next = link([voter], { existingMembers: [saved], existingHeadId: saved.id });
    expect(next.people).toHaveLength(1);
    expect(next.people[0].member.id).toBe(saved.id);
    expect(next.people[0].member.fields.name).toBe('Mohan Lal Verma');
    expect(next.people[0].member.fields.voterIdNumber).toBe('••••4321');
  });

  it('keeps an 11th person for the user to see instead of dropping the paper', async () => {
    const names = ['Aarav', 'Bhavna', 'Chetan', 'Deepak', 'Esha', 'Farhan', 'Gauri', 'Harsh', 'Isha', 'Jatin', 'Kiran'];
    const docs = await Promise.all(names.map((n, i) => read(n, aadhaarFront(`${n} Verma`, i % 2 ? 'FEMALE' : 'MALE', `01/01/${1970 + i}`, `7000500010${i}`.slice(0, 11).padEnd(11, '1')), i)));
    const voter = await read('voter', 'Election Commission of India\nName: Chetan Verma\nGender: Male\nDOB: 01-01-1972\nEPIC No: XYZ7654321', 20);
    const { people, review } = link([...docs, voter]);
    expect(people).toHaveLength(10);
    expect(people.find(p => p.member.fields.name.startsWith('Chetan'))!.docIds).toContain('voter');
    expect(review.map(r => [r.kind, r.docId])).toEqual([['too-many', 'Kiran']]);
  });

  it('every page is somewhere: with a person, with the family, or in a question', async () => {
    const docs = await Promise.all([
      aadhaarFront('Mohan Verma', 'MALE', '10/01/1985', '31112222333'),
      aadhaarBack('S/O: Hari Lal', 'Lucknow - 226001', '51112222777'),
      'Electricity Bill\nConsumer No: 55001122\nName: Mohan Verma',
      'x7 ~~ ,, 9',
      '',
    ].map((t, i) => read(`d${i}`, t, i)));
    const r = link(docs);
    const placed = new Set([...r.people.flatMap(p => p.docIds), ...r.householdDocIds, ...r.skippedDocIds, ...r.review.map(q => q.docId)]);
    expect([...placed].sort()).toEqual(['d0', 'd1', 'd2', 'd3', 'd4']);
  });

  it('leaves an Aadhaar number out, and says so, when its check digit is wrong', async () => {
    const wrong = uid('31112222333').replace(/^3/, '4');
    const { people } = link([await read('w', `Government of India\nMohan Verma\nDOB: 10/01/1985\nMALE\n${wrong}`)]);
    expect(people[0].member.fields.aadhaarNumber).toBe('');
    expect(people[0].notes).toContain('Aadhaar number was not read clearly');
  });

  it('writes names printed in capitals as normal names', async () => {
    const { people } = link([await read('p', 'INCOME TAX DEPARTMENT\nPermanent Account Number Card\nBQZPP4821K\nName\nFAIZAN PARVEZ\nFather\'s Name\nSALEEM PARVEZ\nDate of Birth\n02/05/1990')]);
    expect(people[0].member.fields.name).toBe('Faizan Parvez');
    expect(people[0].member.fields.fatherDetails).toBe('Saleem Parvez');
  });
});

describe('Pasted text', () => {
  it('splits papers on --- lines', () => {
    expect(splitBulkDocumentText('Name: A\n---\nName: B\n===\nName: C')).toHaveLength(3);
  });
});
