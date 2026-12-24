/**
 * Rules added after a second trial: photos that a messenger app had made small, Hindi birth
 * certificates, and two families in one scan. All people here are invented.
 */
import { describe, expect, it } from 'vitest';
import { extractFromOcr, extractFromText, type Spot } from '../scan/extract';
import { levelness, measureTilt, type Gray } from '../scan/image-core';
import { pageFromText } from '../scan/layout';
import { linkPages, SURE_ENOUGH } from '../scan/link';
import { compareNames, isOtherName, readHonorific, SAME_NAME } from '../scan/names';
import { lookAgain } from '../scan/second-look';
import type { ExtractedDoc } from '../scan/types';
import { withAadhaarCheckDigit } from '../scan/validators';

const meta = (id: string, order = 1) => ({ id, pageId: `page-${id}`, fileName: `${id}.jpg`, order });
const read = (id: string, text: string, order = 1): Promise<ExtractedDoc> => extractFromText(text, meta(id, order));
const photo = (id: string, text: string, conf: number, order = 1): ExtractedDoc => extractFromOcr(pageFromText(text, conf), meta(id, order));
const link = (docs: ExtractedDoc[]) => linkPages({ hlb: '0042', docs, maxMembers: 12 });
const uid = (first11: string) => withAadhaarCheckDigit(first11).replace(/(\d{4})(?=\d)/g, '$1 ');

const front = (name: string, born: string, gender: string, number: string, extra = '') =>
  `Government of India\n${name}\nDOB: ${born}\n${gender}\n${uid(number)}\n${extra}`;
const back = (who: string, address: string, number: string) =>
  `Unique Identification Authority of India\nAddress:\n${who}, ${address}\n${uid(number)}`;
const birth = (name: string, born: string, sex: string, mother: string, father: string, address = '') =>
  `Certificate of Birth\nName: ${name}\nDate of Birth: ${born}\nSex: ${sex}\nName of Mother: ${mother}\nName of Father: ${father}\n${address && `Permanent address of parents: ${address}`}`;

describe('Aadhaar backs', () => {
  it('is not mistaken for the front, or its VID for the Aadhaar number', async () => {
    const doc = await read('back', `${back('S/O: Saleem Parvez', '14/7, Nai Basti, Kanpur, Uttar Pradesh - 208006', '31112222333')}\nVID : 9111 2222 3333 4444`);
    expect(doc.side).toBe('back');
    expect(doc.documentNumber).toContain(uid('31112222333').slice(-4));
    expect(doc.documentNumber).not.toContain('4444');
  });

  it('puts an address together again where its lines were wrapped', async () => {
    const doc = await read('back', `Unique Identification Authority of India\nAddress:\nS/O: Saleem Parvez, 14/7, Nai Basti\nPurana Bazar, Govind Nagar, Kanpur\nNagar, Uttar Pradesh - 208006\n${uid('31112222333')}`);
    const address = doc.person.facts.permanentAddress?.value ?? '';
    expect(address).toContain('Nai Basti Purana Bazar, Govind Nagar');
    expect(address).toContain('Kanpur Nagar');
  });
});

describe('Hindi names', () => {
  it('reads "भो." as the short form of Mohammad, and leaves other words alone', () => {
    expect(readHonorific('भो.')).toBe('मो.');
    expect(readHonorific('भोला')).toBe('भोला');
  });

  it('knows the short forms of Mohammad', () => {
    expect(compareNames('मौ अनवर', 'Mohd Anwar')).toBeGreaterThanOrEqual(SAME_NAME);
    expect(compareNames('मो. अनवर', 'Mohammad Anwar')).toBeGreaterThanOrEqual(SAME_NAME);
  });
});

describe('Nothing doubtful is saved without a word', () => {
  const passbook = 'State Bank of India\nSavings Bank Passbook\nAccount No: 30012345678\nCustomer Name: Faizan Parvez';

  it('asks to compare an account number that was not read clearly', () => {
    const [person] = link([photo('p', passbook, 65)]).people;
    expect(person.checks).toContainEqual({ field: 'account', reason: 'Bank account ending 5678: not read clearly' });
    expect(link([photo('p', passbook, 92)]).people[0].checks.some(c => c.field === 'account')).toBe(false);
  });

  it('is satisfied when a second photo shows the same number clearly', () => {
    const { people } = link([photo('a', passbook, 65), photo('b', passbook, 92, 2)]);
    expect(people).toHaveLength(1);
    expect(people[0].checks.some(c => c.field === 'account')).toBe(false);
  });

  it('notices a house number one digit off from the rest of the family', async () => {
    const at = (house: string) => `${house}, Nai Basti, Kanpur, Uttar Pradesh - 208006`;
    const { people } = link([
      await read('f1', front('Faizan Parvez', '02/05/1990', 'Male', '31112222333'), 1),
      await read('b1', back('S/O: Saleem Parvez', at('14/27'), '31112222333'), 2),
      await read('f2', front('Nazia Ahmed', '11/03/1993', 'Female', '52223333444'), 3),
      await read('b2', back('W/O: Faizan Parvez', at('14/27'), '52223333444'), 4),
      await read('c', birth('Zoya Parvez', '14-06-2019', 'Female', 'Nazia Ahmed', 'Faizan Parvez', '74/27, Nai Basti, Kanpur, Uttar Pradesh'), 5),
    ]);
    const zoya = people.find(p => p.member.fields.name === 'Zoya Parvez')!;
    expect(zoya.checks).toContainEqual({ field: 'permanentAddress', reason: 'Address: other papers say house 14/27' });
    expect(people.filter(p => p !== zoya).flatMap(p => p.checks.filter(c => c.field === 'permanentAddress'))).toEqual([]);
  });

  it('does not work out an impossible age from an old voter card', () => {
    const card = (age: string) => photo('v', `Election Commission of India\nElector Photo Identity Card\nUP/12/345/678901\nElector's Name: Saleem Parvez\nAge as on 1.1.1995   ${age}`, 90);
    expect(Number(card('92').person.facts.age?.value ?? 0)).toBeLessThanOrEqual(105);
  });
});

describe('Same person or not', () => {
  it('asks when a badly read name has the same birth date, and never splits in silence', () => {
    const { people, review } = link([
      photo('a', front('Hiba Khan', '30/10/2018', 'Female', '31112222333'), 92, 1),
      photo('b', birth('RIBA KHAN', '30-10-2018', 'Female', 'Nazia Ahmed', 'Faizan Parvez'), 60, 2),
    ]);
    expect(people.length === 1 || review.some(r => r.kind === 'same-person')).toBe(true);
  });

  it.each([['Hasan Parvez', 'Husain Parvez'], ['Arham Parvez', 'Arhan Parvez'], ['Rohan Parvez', 'Rehan Parvez']])('keeps the twins %s and %s apart, and asks', (one, two) => {
    const twin = (id: string, name: string, order: number) => photo(id, birth(name, '14-06-2019', 'Male', 'Nazia Ahmed', 'Faizan Parvez'), 95, order);
    const { people, review } = link([twin('a', one, 1), twin('b', two, 2)]);
    expect(people.map(p => p.member.fields.name).sort()).toEqual([one, two].sort());
    expect(review.some(r => r.kind === 'same-person')).toBe(true);
  });

  it('still joins the papers of one person who is spelled in two ways', () => {
    const paper = (id: string, name: string, order: number) => photo(id, birth(name, '14-06-2019', 'Male', 'Nazia Ahmed', 'Faizan Parvez'), 95, order);
    for (const [one, two] of [['Iskandar Khan', 'Iskander Khan'], ['Nasir Khan', 'Naser Khan'], ['Usman Khan', 'Osman Khan'], ['Rashid Khan', 'Rasheed Khan']]) {
      expect(isOtherName(one, two)).toBe(false);
      expect(link([paper('a', one, 1), paper('b', two, 2)]).people).toHaveLength(1);
    }
  });

  it('takes the corrected birth date from the newer card, and says so', async () => {
    const { people } = link([
      await read('old', front('Faizan Parvez', '01/01/1990', 'Male', '31112222333'), 1),
      await read('new', front('Faizan Parvez', '02/05/1990', 'Male', '31112222333', 'Aadhaar is proof of identity, not of citizenship or date of birth'), 2),
    ]);
    expect(people).toHaveLength(1);
    expect(people[0].member.fields.dateOfBirth).toBe('1990-05-02');
    expect(people[0].checks.find(c => c.field === 'dateOfBirth')?.reason).toBe('Birth date: an older card says "1990-01-01"');
  });

  it('knows the mother by her first name and her husband, though her second name was misread', async () => {
    const { people } = link([
      await read('f', front('Faizan Parvez', '02/05/1990', 'Male', '31112222333'), 1),
      await read('m', front('Nazia Iqbal', '11/03/1993', 'Female', '52223333444'), 2),
      await read('mb', back('W/O: Faizan Parvez', '14/27, Nai Basti, Kanpur, Uttar Pradesh - 208006', '52223333444'), 3),
      await read('c', birth('Zoya Parvez', '14-06-2019', 'Female', 'Nazia Ikrawal', 'Faizan Parvez'), 4),
    ]);
    expect(people).toHaveLength(3);
    expect(people.find(p => p.member.fields.name === 'Zoya Parvez')?.member.fields.motherDetails).toBe('Nazia Iqbal');
  });
});

describe('Looking again', () => {
  it('stays in doubt when two unsure readings agree on a wrong letter', async () => {
    const picture: Gray = { width: 1000, height: 200, data: new Uint8ClampedArray(200_000).fill(240) };
    const page = pageFromText('RIBA KHAN', 30);
    const [word] = page.lines[0].words;
    const spot: Spot = { key: 'name', kind: 'name', box: { x0: word.x0, x1: word.x1 * 2.2, y0: word.y0, y1: word.y1 }, conf: 0.3, count: 2 };
    const again = await lookAgain(picture, page, [spot], async () => pageFromText('RIBA KHAN', 53));
    const confs = again.page.lines.flatMap(l => l.words).filter(w => w.text === 'RIBA').map(w => w.conf);
    expect(confs.length).toBeGreaterThan(0);
    expect(Math.max(...confs) / 100).toBeLessThan(SURE_ENOUGH);
  });
});

describe('Straight lines', () => {
  /** Printed lines that fall by `top` degrees in the upper half and by `bottom` in the lower one. */
  const page = (top: number, bottom: number): Gray => {
    const g: Gray = { width: 520, height: 360, data: new Uint8ClampedArray(520 * 360).fill(235) };
    for (let line = 0; line < 14; line += 1) {
      const y0 = 24 + line * 23; const slope = Math.tan(((y0 < 180 ? top : bottom) * Math.PI) / 180);
      for (let x = 30; x < 490; x += 1) if (Math.floor(x / 5) % 9 !== 8 && x % 5 < 3) for (let j = 0; j < 7; j += 1) {
        const y = Math.round(y0 + j + (x - 260) * slope);
        if (y >= 0 && y < 360) g.data[y * 520 + x] = 40;
      }
    }
    return g;
  };

  it('measures how much the lines fall', () => {
    expect(Math.abs(measureTilt(page(0, 0)))).toBeLessThanOrEqual(0.25);
    expect(Math.abs(measureTilt(page(3, 3)) - 3)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(measureTilt(page(-4, -4)) + 4)).toBeLessThanOrEqual(0.5);
  });

  it('sees that a page is straighter when both halves are', () => {
    const straight = levelness(page(0, 0));
    expect(straight).toBeGreaterThan(levelness(page(3, 3)) * 1.08);
    expect(straight).toBeGreaterThan(levelness(page(0, 4)) * 1.08);
  });
});
