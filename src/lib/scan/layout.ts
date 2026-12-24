/**
 * Turns OCR words (with positions) into rows and cells.
 *
 * Tesseract often reads a card in columns, which puts every label first and every
 * value later. Rebuilding rows from positions keeps "Name:" next to its value.
 */
import type { Box, OcrLine, OcrPage, OcrWord } from './types';

export interface Cell extends Box {
  text: string;
  conf: number;
  words: OcrWord[];
}

export interface Row extends Box {
  cells: Cell[];
  text: string;
}

const height = (b: Box) => b.y1 - b.y0;

function makeCell(words: OcrWord[]): Cell {
  return {
    text: words.map(w => w.text).join(' '),
    conf: Math.min(...words.map(w => w.conf)),
    words,
    x0: Math.min(...words.map(w => w.x0)),
    y0: Math.min(...words.map(w => w.y0)),
    x1: Math.max(...words.map(w => w.x1)),
    y1: Math.max(...words.map(w => w.y1)),
  };
}

export function buildRows(page: OcrPage): Row[] {
  const lines = page.lines
    .map(l => ({ ...l, words: l.words.filter(w => w.text.trim()) }))
    .filter(l => l.words.length > 0)
    .sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1));

  const groups: OcrLine[][] = [];
  for (const line of lines) {
    const mid = (line.y0 + line.y1) / 2;
    const row = groups.find(g => g.every(o => {
      const overlap = Math.min(o.y1, line.y1) - Math.max(o.y0, line.y0);
      const apart = line.x0 >= o.x1 - height(line) || line.x1 <= o.x0 + height(line);
      return apart && overlap > 0.5 * Math.min(height(o), height(line)) && mid > o.y0 && mid < o.y1;
    }));
    if (row) row.push(line);
    else groups.push([line]);
  }

  return groups.map(group => {
    const words = group.flatMap(l => l.words).sort((a, b) => a.x0 - b.x0);
    const heights = words.map(height).sort((a, b) => a - b);
    const em = heights[Math.floor(heights.length / 2)] || 1;
    const cells: Cell[] = [];
    let current: OcrWord[] = [];
    for (const word of words) {
      const last = current[current.length - 1];
      if (last && word.x0 - last.x1 > em * 1.6) {
        cells.push(makeCell(current));
        current = [];
      }
      current.push(word);
    }
    if (current.length) cells.push(makeCell(current));
    const box = makeCell(words);
    return { cells, text: cells.map(c => c.text).join('   '), x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 };
  }).sort((a, b) => a.y0 - b.y0);
}

/** Gives typed or pasted text the same shape as an OCR page, one character per position. */
export function pageFromText(text: string, conf = 96): OcrPage {
  const lines: OcrLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const words: OcrWord[] = [];
    for (const m of raw.matchAll(/[^\s|]+/g)) {
      const x0 = (m.index ?? 0) * 10;
      words.push({ text: m[0], conf, x0, x1: x0 + m[0].length * 10, y0: i * 24, y1: i * 24 + 16 });
    }
    if (words.length === 0) return;
    lines.push({ text: raw.trim(), conf, words, x0: words[0].x0, x1: words[words.length - 1].x1, y0: i * 24, y1: i * 24 + 16 });
  });
  return { lines, text, conf, width: 1000, height: lines.length * 24, langs: 'text' };
}
