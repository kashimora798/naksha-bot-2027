/**
 * Steps 4 and 5 for one card: read the text, then pull out the facts.
 *
 *  1. The fast English model reads the card: names, dates and numbers are printed in English
 *     on nearly every ID.
 *  2. Values read with doubt, or missing beside their label, are enlarged and read again.
 *  3. The big number at the foot of an Aadhaar card is often skipped as if it were a drawing;
 *     looking for scattered words in the lower half finds it.
 *  4. Only when something this document should hold is still missing does the slower
 *     Hindi + English model read the parts that English could not. Birth certificates get
 *     that at once, but only for the part with the values, enlarged.
 */
import { extractFromOcr, joinReads, lacksNumber, readScore, rowsFromTable, secondPass, type DocMeta, type Spot } from './extract';
import { rotateGray, type Gray } from './image-core';
import { readMemberTable } from './member-table';
import { askHindiLine, doubtful, hideGoodWords, lookAgain, mergePages, readPart, readValues, type ReadText } from './second-look';
import type { ExtractedDoc, OcrPage } from './types';

export type { ReadMode, ReadText } from './second-look';

export interface CardRead {
  doc: ExtractedDoc;
  /** Half-turn needed to make the picture upright. */
  upsideDown: boolean;
  /** Number of readable words. */
  words: number;
  conf: number;
  reads: number;
  /** Words run into the edge of the picture: the card was probably cut in the wrong place. */
  cutOff: boolean;
}

const SURE = 68;
const FAST = 'eng';
/** Where the number of an Aadhaar card stands. */
const LOWER_PART = 0.55;
const NAMES = ['name', 'motherDetails', 'fatherDetails'] as const;
const clearness = (doc: ExtractedDoc) => NAMES.reduce((sum, k) => sum + (doc.person.facts[k]?.conf ?? 0), 0);

function touchesEdge(page: OcrPage): boolean {
  const words = page.lines.flatMap(l => l.words).filter(w => w.conf >= 60 && /[A-Za-z0-9\u0900-\u097f]{2}/.test(w.text));
  const at = (test: (w: (typeof words)[number]) => boolean) => words.filter(test).length >= 2;
  return at(w => w.x1 >= page.width - 3) || at(w => w.x0 <= 2) || at(w => w.y0 <= 1) || at(w => w.y1 >= page.height - 2);
}

const countWords = (page: OcrPage) => page.text.match(/[A-Za-z]{3,}|[\u0900-\u097f]{3,}/g)?.length ?? 0;

export async function readCard(image: Gray, meta: DocMeta, read: ReadText, fullLangs = 'eng+hin'): Promise<CardRead> {
  let upright = image;
  let reads = 1;
  let spots: Spot[] = [];
  let page = await read(image, FAST, 'page');
  let doc = extractFromOcr(page, meta, 'ocr', spots);
  let upsideDown = false;
  const cutOff = touchesEdge(page);

  // Nothing to find on an empty page or a cover.
  if (countWords(page) === 0 && page.conf === 0) return { doc, upsideDown, words: 0, conf: 0, reads, cutOff: false };

  // A birth date read clearly means the letters stand upright.
  const standsUp = (doc.person.facts.dateOfBirth?.conf ?? 0) >= 0.85;
  if (!standsUp && (page.conf < SURE && doc.typeConfidence !== 'high' || doc.typeConfidence === 'low')) {
    const turned = rotateGray(image, 2);
    const other = await read(turned, FAST, 'page');
    reads += 1;
    const otherSpots: Spot[] = [];
    const otherDoc = extractFromOcr(other, meta, 'ocr', otherSpots);
    if (other.conf + readScore(otherDoc) * 4 > page.conf + readScore(doc) * 4) {
      upright = turned; page = other; doc = otherDoc; spots = otherSpots; upsideDown = true;
    }
  }

  const look = async () => {
    const places = doc.typeConfidence === 'low' ? [] : doubtful(spots);
    if (places.length === 0) return;
    const closer = await lookAgain(upright, page, places, read, fullLangs);
    reads += closer.reads;
    if (!closer.changed) return;
    page = closer.page;
    spots = [];
    doc = joinReads(extractFromOcr(page, meta, 'ocr', spots), doc);
  };

  const { facts } = doc.person;
  if (doc.type === 'aadhaar' && lacksNumber(doc)) {
    // Without a name the whole card was read badly; otherwise only the number is missing.
    const from = facts.name || facts.permanentAddress ? LOWER_PART : 0;
    const part = await readPart(upright, { x0: 0, x1: upright.width, y0: upright.height * from, y1: upright.height }, read, FAST, 'sparse');
    reads += 1;
    page = mergePages(page, part);
    spots = [];
    doc = joinReads(extractFromOcr(page, meta, 'ocr', spots), doc);
  }
  if (doc.type === 'birth_certificate') {
    const closer = await readValues(upright, page, read, fullLangs);
    if (closer) {
      reads += 1;
      const closerSpots: Spot[] = [];
      const closerDoc = extractFromOcr(closer, meta, 'ocr', closerSpots);
      if (closerDoc.type === doc.type && clearness(closerDoc) >= clearness(doc)) { page = closer; spots = closerSpots; }
      doc = joinReads(closerDoc, doc);
    }
  }
  await look();

  // The member table of a ration card is read column by column.
  if (doc.type === 'ration_card' && doc.rows.length < 2) {
    let table = await readMemberTable(upright, page, read, fullLangs);
    if (!table) {
      page = mergePages(page, await read(hideGoodWords(upright, page), FAST, 'sparse'));
      reads += 1;
      table = await readMemberTable(upright, page, read, fullLangs);
    }
    if (table) {
      reads += table.reads;
      doc = { ...joinReads(extractFromOcr(page, meta), doc), rows: rowsFromTable(table.columns) };
      return { doc, upsideDown, words: countWords(page), conf: page.conf, reads, cutOff };
    }
  }

  const langs = secondPass(doc, fullLangs);
  if (langs) {
    const rest = await read(hideGoodWords(upright, page), langs, 'sparse');
    reads += 1;
    const both = mergePages(page, rest);
    const before = page;
    page = both;
    spots = [];
    const bothDoc = extractFromOcr(both, meta, 'ocr', spots);
    doc = joinReads(bothDoc, doc);
    if (doc.type !== bothDoc.type) page = before;
    else await look();
  }
  reads += await askHindiLine(upright, doc, spots, read, fullLangs);
  return { doc, upsideDown, words: countWords(page), conf: page.conf, reads, cutOff };
}
