/**
 * Rules added after a trial with real phone photos: old cards, worn print, folded paper,
 * tables that lean, and cuts through the middle of a card. All people here are invented.
 */
import { describe, expect, it } from 'vitest';
import { addressWorth, extractFromText, joinReads, lacksNumber, rowsFromTable } from '../scan/extract';
import { cutsThroughPrint, findCards, rotateGray, textDirection, type Gray, type Rgba } from '../scan/image-core';
import { pageFromText } from '../scan/layout';
import { linkPages } from '../scan/link';
import { compareNames, confirmByHindi, DIFFERENT_NAME, isPartOfName, sameName, shortName } from '../scan/names';
import { readCard } from '../scan/read-card';
import { mergePages } from '../scan/second-look';
import type { TableColumn } from '../scan/member-table';
import type { ExtractedDoc, OcrWord } from '../scan/types';
import { readEpic, readOldEpic, withAadhaarCheckDigit } from '../scan/validators';

const meta = (id: string, order = 1) => ({ id, pageId: `page-${id}`, fileName: `${id}.jpg`, order });
const read = (id: string, text: string, order = 1): Promise<ExtractedDoc> => extractFromText(text, meta(id, order));
const uid = (first11: string) => withAadhaarCheckDigit(first11).replace(/(\d{4})(?=\d)/g, '$1 ');

describe('Names in worn print', () => {
  it('uses the Hindi line to settle a letter the reader mixed up', () => {
    expect(confirmByHindi('Nascema Begum', 'नसीमा बेगम')?.name).toBe('Naseema Begum');
    expect(confirmByHindi('Naseema Begum', 'नसीमा बेगम')?.name).toBe('Naseema Begum');
  });

  it('does not bend a name towards Hindi that says something else', () => {
    expect(confirmByHindi('Suresh Kumar', 'नसीमा बेगम')).toBeNull();
    expect(confirmByHindi('Suresh Kumar', undefined)).toBeNull();
  });

  it('never changes a name that was read correctly', () => {
    const pairs = 'Verma वर्मा|Begum बेगम|Singh सिंह|Parveen परवीन|Ahmad अहमद|Ahmed अहमद|Chaudhary चौधरी|Rajendra राजेन्द्र|Maurya मौर्य|Chandra चन्द्र|Rekha रेखा|Mahesh महेश|'
      + 'Khatoon खातून|Siddiqui सिद्दीकी|Laxmi लक्ष्मी|Lakshmi लक्ष्मी|Krishna कृष्णा|Srivastava श्रीवास्तव|Nazia नाजिया|Farhat फरहत|Priyanka प्रियंका|Sanjay संजय|Pankaj पंकज|Kaur कौर|Mishra मिश्रा|Joseph जोसेफ|Agarwal अग्रवाल';
    for (const [latin, hindi] of pairs.split('|').map(p => p.split(' '))) {
      expect(confirmByHindi(latin, hindi)?.name ?? latin).toBe(latin);
      expect(compareNames(latin, hindi), latin).toBeGreaterThanOrEqual(0.88);
    }
  });

  it('corrects "e" read as "c" without choosing another spelling', () => {
    expect(confirmByHindi('Sita Vcrma', 'सीता वर्मा')?.name).toBe('Sita Verma');
    expect(confirmByHindi('Rakcsh', 'राकेश')?.name).toBe('Rakesh');
  });

  it('knows "Nafces" and "Nafees" are one name, and still keeps different people apart', () => {
    expect(sameName('Mohd Nafces', 'Mohd Nafees')).toBe(true);
    expect(compareNames('Rahul Sharma', 'Rohit Sharma')).toBeLessThan(DIFFERENT_NAME);
  });

  it('labels people so that two called Mohd can be told apart', () => {
    const all = ['Mohd Imran', 'Mohammed Aslam', 'Sita Devi', 'Rahul Kumar', 'Rahul Singh', 'Lata'];
    expect(all.map(n => shortName(n, all))).toEqual(['Mohd Imran', 'Mohammed Aslam', 'Sita', 'Rahul Kumar', 'Rahul Singh', 'Lata']);
  });

  it('finds a partly read name inside the whole one', () => {
    expect(isPartOfName('PARVEEN', 'Rukhsana Parveen')).toBe(true);
    expect(isPartOfName('KUMAR', 'Rukhsana Parveen')).toBe(false);
    expect(isPartOfName('', 'Rukhsana Parveen')).toBe(false);
  });
});

describe('Numbers', () => {
  it('reads the long number of voter cards from before 2000', () => {
    expect(readOldEpic('UP/12/345/678901')).toEqual({ value: 'UP/12/345/678901', whole: true });
    expect(readOldEpic('no number here')).toBeNull();
  });

  it('does not take a payment number for a voter number', () => {
    expect(readEpic('UPI/1234567')).toBeNull();
  });

  it('knows when a card is missing the number it always carries', async () => {
    expect(lacksNumber(await read('a', 'INCOME TAX DEPARTMENT GOVT. OF INDIA\nPermanent Account Number Card\nRAVI KUMAR'))).toBe(true);
    expect(lacksNumber(await read('b', 'INCOME TAX DEPARTMENT GOVT. OF INDIA\nPermanent Account Number Card\nABCPE1234F\nRAVI KUMAR'))).toBe(false);
  });
});

describe('Addresses and holders', () => {
  it.each(['W/O', 'S/O', 'D/O', 'C/O'])('keeps the house number that stands behind "%s:"', async mark => {
    const doc = await read('back', `Unique Identification Authority of India\nAddress:\n${mark}: Saleem Parvez, 14/7, Nai Basti,\nGovind Nagar, Kanpur, Uttar Pradesh - 208006\n${uid('31112222333')}`);
    expect(doc.person.facts.permanentAddress?.value).toContain('14/7');
    expect(doc.person.facts.permanentAddress?.value).toContain('208006');
    expect(doc.person.facts.permanentAddress?.value).not.toContain('Saleem');
  });

  it('prefers the address with house number and PIN when two reads differ', async () => {
    const fact = (value: string, conf: number) => ({ value, conf, source: 'ocr' as const });
    expect(addressWorth(fact('14/7, Nai Basti, Govind Nagar, Kanpur 208006', 0.8))).toBeGreaterThan(addressWorth(fact('Govind Nagar, Kanpur 208006', 0.95)));
    const doc = (address: string) => read('x', `Unique Identification Authority of India\nAddress:\n${address}\n${uid('31112222333')}`);
    const joined = joinReads(await doc('Govind Nagar, Kanpur - 208006'), await doc('14/7, Nai Basti, Govind Nagar, Kanpur - 208006'));
    expect(joined.person.facts.permanentAddress?.value).toContain('14/7');
  });

  it('never takes another "Name" on a gas bill for the consumer', async () => {
    const bill = 'Indane Gas Service\nLPG Cash Memo\nConsumer No: 7001234567\n';
    expect((await read('a', `${bill}Consumer Name: RUKHSANA PARVEEN\nName Adjusted Against Claim`)).person.facts.name?.value).toMatch(/rukhsana parveen/i);
    expect((await read('b', `${bill}Consumer Name:\nName Adjusted Against Claim`)).person.facts.name?.value ?? '').not.toMatch(/adjusted/i);
  });
});

describe('Member tables', () => {
  const words = (text: string, conf = 90): OcrWord[] => text.split(' ').map((t, i) => ({ text: t, conf, x0: i * 50, x1: i * 50 + 40, y0: 0, y1: 20 }));
  const column = (...cells: string[]): TableColumn => ({ x0: 0, x1: 100, cells: cells.map(c => [words(c)]) });

  it('puts the columns together row by row', () => {
    const rows = rowsFromTable([
      column('RUKHSANA PARVEEN', 'FAIZAN PARVEZ'), column('17-08-1979', '02-05-1990'), column('IQBAL HUSAIN', 'SALEEM PARVEZ'),
    ]);
    expect(rows.map(r => [r.facts.name?.value.toLowerCase(), r.facts.dateOfBirth?.value, r.relative?.value.toLowerCase()])).toEqual([
      ['rukhsana parveen', '1979-08-17', 'iqbal husain'], ['faizan parvez', '1990-05-02', 'saleem parvez'],
    ]);
  });
});

describe('One person on several papers', () => {
  const link = (docs: ExtractedDoc[]) => linkPages({ hlb: '0042', docs, maxMembers: 10 });

  it('does not put a sister\'s passbook under her brother', async () => {
    const pan = 'INCOME TAX DEPARTMENT GOVT. OF INDIA\nPermanent Account Number Card\nABCPK1234F\nName\nRAJ KUMAR\nFather\'s Name\nMOHAN LAL\nDate of Birth\n10/01/1985';
    const passbook = (name: string) => `State Bank of India\nSavings Bank Passbook\nAccount No: 30012345678\nCustomer Name: ${name}\nS/D/W/H/O: Mohan Lal`;
    expect(link([await read('pan', pan), await read('sister', passbook('RAJ KUMARI'), 2)]).people).toHaveLength(2);
    expect(link([await read('pan', pan), await read('own', passbook('RAJ KUMAR'), 2)]).people).toHaveLength(1);
  });

  it('takes the gender from the role and the spelling from the person\'s own card', async () => {
    const child = await read('child', 'Certificate of Birth\nName: Zoya Khan\nDate of Birth: 14-06-2012\nSex: Female\nName of Mother: Nazia Khan\nName of Father: Imran Khan', 1);
    const father = await read('father', 'INCOME TAX DEPARTMENT GOVT. OF INDIA\nPermanent Account Number Card\nABCPK1234F\nName\nImran Khan\nFather\'s Name\nAslam Khan\nDate of Birth\n10/01/1985', 2);
    const { people } = link([child, father]);
    expect(people).toHaveLength(2);
    expect(people.find(p => p.member.fields.name === 'Imran Khan')?.member.fields.gender).toBe('Male');
  });
});

describe('Reading twice', () => {
  it('keeps the better of two readings of the same place, and what only one of them saw', () => {
    const a = pageFromText('Name\nRAV1 KUM4R', 40); const b = pageFromText('Name\nRAVI KUMAR\nDOB 10/01/1985', 90);
    const both = mergePages(a, b).text;
    expect(both).toContain('RAVI KUMAR');
    expect(both).toContain('10/01/1985');
    expect(both).not.toContain('KUM4R');
  });

  it('says when words run into the edge of the picture', async () => {
    const picture: Gray = { width: 1000, height: 200, data: new Uint8ClampedArray(200_000).fill(240) };
    const card = `INCOME TAX DEPARTMENT GOVT. OF INDIA\nPermanent Account Number Card\nABCPE1234F\nName\nRAVI KUMAR\nFather's Name\nMOHAN KUMAR\nDate of Birth\n14/06/1992`;
    const page = pageFromText(card, 95);
    const whole = { ...page, width: 1000, height: 400, lines: page.lines.map(l => ({ ...l, words: l.words.map(w => ({ ...w, x0: w.x0 + 100, x1: w.x1 + 100, y0: w.y0 + 40, y1: w.y1 + 40 })) })) };
    expect((await readCard(picture, meta('w'), async () => whole)).cutOff).toBe(false);
    expect((await readCard(picture, meta('c'), async () => page)).cutOff).toBe(true);
  });
});

/** Rows of small dark blocks, spaced like printed words. */
function printOn(set: (x: number, y: number) => void, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = y0; y + 5 < y1; y += 11) for (let x = x0; x + 4 < x1; x += (Math.floor((x - x0) / 6) % 6 === 5 ? 12 : 6)) {
    for (let j = 0; j < 5; j += 1) for (let i = 0; i < 4; i += 1) if (i === 0 || j === 0 || j === 4) set(x + i, y + j);
  }
}

describe('Finding the card', () => {
  const W = 400; const H = 300; const CARD = { x0: 60, y0: 50, x1: 340, y1: 226 };
  const photo = (): Rgba => {
    const data = new Uint8ClampedArray(W * H * 4);
    const set = (x: number, y: number, v: number) => { data.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3); data[(y * W + x) * 4 + 3] = 255; };
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) set(x, y, x >= CARD.x0 && x < CARD.x1 && y >= CARD.y0 && y < CARD.y1 ? 225 : 45);
    printOn((x, y) => set(x, y, 40), CARD.x0 + 14, CARD.y0 + 12, CARD.x1 - 14, CARD.y1 - 12);
    // A printed box inside the card: straight, strong edges that are not the edges of the card.
    for (let x = 110; x < 290; x += 1) for (const y of [100, 101, 180, 181]) set(x, y, 40);
    for (let y = 100; y < 182; y += 1) for (const x of [110, 111, 288, 289]) set(x, y, 40);
    return { width: W, height: H, data };
  };

  it('takes the whole card, not a box printed on it', () => {
    const [card] = findCards(photo());
    expect(card).toBeDefined();
    const share = ((CARD.x1 - CARD.x0) * (CARD.y1 - CARD.y0)) / (W * H);
    expect(card.area).toBeGreaterThan(share * 0.9);
    expect(card.area).toBeLessThan(share * 1.1);
  });

  it('tells a cut through the print from a cut along the edge', () => {
    const { data } = photo(); const n = W * H;
    const lum = new Float32Array(n).map((_, i) => data[i * 4]); const pale = new Float32Array(n);
    const soft = new Float32Array(n).map((_, i) => {
      let sum = 0; let count = 0;
      for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) {
        const x = (i % W) + dx; const y = Math.floor(i / W) + dy;
        if (x >= 0 && y >= 0 && x < W && y < H) { sum += lum[y * W + x]; count += 1; }
      }
      return sum / count;
    });
    const cuts = (x0: number, y0: number, x1: number, y1: number) => cutsThroughPrint(lum, pale, soft, W, H, [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
    expect(cuts(CARD.x0, CARD.y0, CARD.x1, CARD.y1)).toBe(false);
    expect(cuts(CARD.x0, CARD.y0, CARD.x1, CARD.y0 + 95)).toBe(true);
  });
});

describe('Which way the text runs', () => {
  it('sees text that stands on its side', () => {
    const g: Gray = { width: 700, height: 460, data: new Uint8ClampedArray(700 * 460).fill(235) };
    printOn((x, y) => { for (let j = 0; j < 2; j += 1) for (let i = 0; i < 2; i += 1) g.data[(y * 2 + j) * 700 + x * 2 + i] = 30; }, 20, 20, 320, 205);
    expect(textDirection(g)).toBe('across');
    expect(textDirection(rotateGray(g, 1))).toBe('down');
  });
});
