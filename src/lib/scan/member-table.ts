/**
 * Reads the member table of a ration card or a family list, one column at a time.
 *
 * Paper that is folded or curved pushes the right half of a row lower than the left half, so
 * joining words by height pairs a birth date with the wrong person. Inside one column the order
 * is always right. This finds the columns between the printed lines, reads the lines of each
 * column by themselves, and joins the first with the first, the second with the second. A column
 * with a different number of lines is left out: a missing value is better than a wrong one.
 */
import { cutStrip, type Gray } from './image-core';
import { foldDigits, readDates } from './validators';
import type { ReadText } from './second-look';
import type { Box, OcrPage, OcrWord } from './types';

const DARK = 165;
const PAPER = 245;

/** One column of the table. Each cell holds one or more readings of the same line, top to bottom. */
export interface TableColumn { x0: number; x1: number; cells: OcrWord[][][] }

/** Birth dates standing under each other show where the table is. */
export function findDateStack(page: OcrPage): { words: OcrWord[]; pitch: number } | null {
  const dates = page.lines.flatMap(l => l.words).filter(w => /\d{1,2}[-/.]\d{1,2}[-/.]\d{4}/.test(foldDigits(w.text)));
  let best: OcrWord[] = [];
  for (const d of dates) {
    const h = d.y1 - d.y0;
    const group = dates.filter(o => Math.abs(o.x1 - d.x1) < h * 2 && (o === d || Math.abs(o.y0 - d.y0) > h * 0.8)).sort((a, b) => a.y0 - b.y0);
    if (group.length > best.length) best = group;
  }
  if (best.length < 2) return null;
  const steps = best.slice(1).map((w, i) => w.y0 - best[i].y0).sort((a, b) => a - b);
  const pitch = steps[0];
  const h = best[0].y1 - best[0].y0;
  return pitch > h * 1.05 && pitch < h * 5 && steps[steps.length - 1] < pitch * 4.5 ? { words: best, pitch } : null;
}

/** Wipes long horizontal and vertical lines and reports where the vertical ones stand. */
function wipeRules(image: Gray, top: number, bottom: number, pitch: number, firstRow = top, lastRow = bottom): { image: Gray; walls: number[] } {
  const { width: w } = image; const h = bottom - top;
  const at = (x: number, y: number) => image.data[(y + top) * w + x] < DARK;
  const data = new Uint8ClampedArray(image.data);
  const wipe = (x: number, y: number) => { if (x >= 0 && x < w && y >= 0 && y < h) data[(y + top) * w + x] = PAPER; };
  // Vertical: a run far taller than a letter, allowed to lean a little.
  const tall = new Uint8Array(w * h);
  for (let x = 1; x < w - 1; x += 1) {
    let start = -1;
    for (let y = 0; y <= h; y += 1) {
      const on = y < h && (at(x, y) || at(x - 1, y) || at(x + 1, y));
      if (on && start < 0) start = y;
      if (!on && start >= 0) {
        if (y - start >= pitch * 0.85) for (let k = start; k < y; k += 1) tall[k * w + x] = 1;
        start = -1;
      }
    }
  }
  const cover = new Float32Array(w);
  const reach = Math.max(3, Math.round(pitch * 0.25));
  for (let x = 0; x < w; x += 1) {
    let n = 0;
    for (let y = firstRow - top; y < lastRow - top; y += 1) {
      for (let k = Math.max(0, x - reach); k <= Math.min(w - 1, x + reach); k += 1) if (tall[y * w + k]) { n += 1; break; }
    }
    cover[x] = n / (lastRow - firstRow);
  }
  const walls: number[] = [];
  for (let x = 0; x < w; x += 1) {
    if (cover[x] < 0.55) continue;
    let end = x; while (end + 1 < w && cover[end + 1] >= 0.55) end += 1;
    walls.push((x + end) / 2); x = end;
  }
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (tall[y * w + x]) { wipe(x - 1, y); wipe(x, y); wipe(x + 1, y); }
  // Horizontal: longer than any word's top line, or most of a narrow column.
  const edges = [0, ...walls, w];
  for (let c = 0; c + 1 < edges.length; c += 1) {
    const from = Math.ceil(edges[c]); const to = Math.floor(edges[c + 1]);
    const long = Math.min(pitch * 3.2, (to - from) * 0.45);
    for (let y = 1; y < h - 1; y += 1) {
      let start = -1;
      for (let x = from; x <= to; x += 1) {
        const on = x < to && (at(x, y) || at(x, y - 1) || at(x, y + 1));
        if (on && start < 0) start = x;
        if (!on && start >= 0) {
          if (x - start >= long) for (let k = start; k < x; k += 1) if (at(k, y)) wipe(k, y);
          start = -1;
        }
      }
    }
  }
  return { image: { ...image, data }, walls };
}

/** Lines of text inside one column. */
function findBands(image: Gray, x0: number, x1: number, top: number, bottom: number, pitch: number): Box[] {
  const ink: number[] = [];
  for (let y = top; y < bottom; y += 1) {
    let n = 0;
    for (let x = x0; x < x1; x += 1) if (image.data[y * image.width + x] < DARK) n += 1;
    ink.push(n);
  }
  const smooth = ink.map((_, i) => (ink[i - 1] ?? 0) + ink[i] + (ink[i + 1] ?? 0));
  const strong = [...smooth].sort((a, b) => b - a)[Math.floor(smooth.length * 0.15)] || 0;
  const least = Math.max(3, strong * 0.22);
  const bands: Box[] = [];
  let start = -1;
  for (let i = 0; i <= smooth.length; i += 1) {
    const on = i < smooth.length && smooth[i] >= least;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      if (i - start >= pitch * 0.22) bands.push({ x0, x1, y0: top + start, y1: top + i });
      start = -1;
    }
  }
  return bands;
}

/** Runs of `count` lines that follow each other at the row distance of the table. */
function findRuns(bands: Box[], count: number, pitch: number): Box[][] {
  const lines = bands.filter(b => b.y1 - b.y0 >= pitch * 0.4 && b.y1 - b.y0 <= pitch * 1.25);
  const middle = (b: Box) => (b.y0 + b.y1) / 2;
  const runs: Box[][] = [];
  for (let i = 0; i + count <= lines.length; i += 1) {
    const run = lines.slice(i, i + count);
    if (run.every((b, k) => k === 0 || Math.abs(middle(b) - middle(run[k - 1]) - pitch) < pitch * 0.35)) runs.push(run);
  }
  return runs;
}

/** Where the ink of a line starts and ends. */
function trim(image: Gray, b: Box): Box {
  const filled = (x: number) => { for (let y = b.y0; y < b.y1; y += 1) if (image.data[y * image.width + x] < DARK) return true; return false; };
  let { x0, x1 } = b;
  while (x0 < x1 - 8 && !filled(x0)) x0 += 1;
  while (x1 > x0 + 8 && !filled(x1 - 1)) x1 -= 1;
  return { ...b, x0, x1 };
}

const MOST_ROWS = 14;

export async function readMemberTable(image: Gray, page: OcrPage, read: ReadText, langs: string): Promise<{ columns: TableColumn[]; reads: number } | null> {
  const stack = findDateStack(page);
  if (!stack) return null;
  const { pitch, words } = stack;
  const top = Math.max(0, Math.round(words[0].y0 - pitch * 4)); const bottom = Math.min(image.height, Math.round(words[words.length - 1].y1 + pitch * 4));
  const { image: clean, walls } = wipeRules(image, top, bottom, pitch,
    Math.max(top, Math.round(words[0].y0 - pitch * 0.6)), Math.min(bottom, Math.round(words[words.length - 1].y1 + pitch * 0.6)));
  let reads = 0;
  const line = async (box: Box, model: string, height: number): Promise<OcrWord[]> => {
    const strip = cutStrip(clean, trim(clean, box), height);
    if (!strip) return [];
    reads += 1;
    const seen = await read(strip.image, model, 'line');
    return seen.lines.flatMap(l => l.words).map(w => ({ ...w, x0: strip.x + w.x0 / strip.scale, x1: strip.x + w.x1 / strip.scale, y0: box.y0, y1: box.y1 }));
  };
  const text = (list: OcrWord[]) => list.map(w => w.text).join(' ');
  const edges = [0, ...walls, image.width].filter((x, i, all) => i === 0 || x - all[i - 1] > 2);
  const spans = edges.slice(1).map((x1, i) => ({ x0: Math.round(edges[i]) + 3, x1: Math.round(x1) - 3 })).filter(s => s.x1 - s.x0 > pitch * 1.2);

  // The dates that were read tell which lines are members; ones that were missed stand above or below them.
  const mid = (words[0].x0 + words[0].x1) / 2;
  const dateSpan = spans.find(s => mid > s.x0 && mid < s.x1);
  if (!dateSpan || walls.length < 2) return null;
  const dateCells: OcrWord[][][] = [];
  for (const band of findBands(clean, dateSpan.x0, dateSpan.x1, top, bottom, pitch).filter(b => b.y1 - b.y0 >= pitch * 0.33)) {
    let cell: OcrWord[] = [];
    for (const height of [60, 48, 76]) {
      cell = await line(band, 'eng', height);
      if (readDates(text(cell)).length) break;
    }
    if (readDates(text(cell)).length) dateCells.push([cell]);
    else if (dateCells.length) break;
  }
  const count = dateCells.length;
  if (count < 2 || count > MOST_ROWS) return null;
  const columns: TableColumn[] = [];
  for (const span of spans) {
    if (span === dateSpan) { columns.push({ ...span, cells: dateCells }); continue; }
    const runs = findRuns(findBands(clean, span.x0, span.x1, top, bottom, pitch), count, pitch);
    // Two possible starts and no way to tell them apart: leave the column out.
    if (runs.length !== 1) continue;
    const cells: OcrWord[][][] = [];
    for (const band of runs[0]) {
      const readings = [await line(band, 'eng', 60)];
      const sure = (list: OcrWord[]) => list.length > 0 && list.every(w => w.conf >= 80);
      for (const height of [44, 76]) if (!sure(readings[readings.length - 1])) readings.push(await line(band, 'eng', height));
      const inBand = page.lines.flatMap(l => l.words).filter(w => {
        const x = (w.x0 + w.x1) / 2; const y = (w.y0 + w.y1) / 2;
        return x > span.x0 && x < span.x1 && y > band.y0 && y < band.y1;
      }).sort((p, q) => p.x0 - q.x0);
      if (inBand.length) readings.push(inBand);
      cells.push(readings);
    }
    columns.push({ ...span, cells });
  }
  // Words in the second language, such as the relation, all at once: changing the model costs time.
  if (langs !== 'eng') for (const column of columns) {
    const runs = findRuns(findBands(clean, column.x0, column.x1, top, bottom, pitch), count, pitch);
    for (let i = 0; i < count && runs.length === 1; i += 1) {
      // A long word read well means the English reader could cope with this line.
      if (column.cells[i].some(r => r.some(w => w.conf >= 80 && w.text.replace(/[^A-Za-z0-9]/g, '').length >= 4))) continue;
      column.cells[i].push(await line(runs[0][i], langs, 60), await line(runs[0][i], langs, 76));
    }
  }
  return { columns, reads };
}
