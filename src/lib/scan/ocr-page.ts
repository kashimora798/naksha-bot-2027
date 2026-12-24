/** Turns Tesseract's nested result into the flat page the extractor reads. */
import type { OcrLine, OcrPage, OcrWord } from './types';

interface RawBox { x0: number; y0: number; x1: number; y1: number }
interface RawWord { text: string; confidence: number; bbox: RawBox }
interface RawLine { text: string; confidence: number; bbox: RawBox; words: RawWord[] }
export interface RawOcr {
  text: string;
  confidence: number;
  blocks: Array<{ paragraphs: Array<{ lines: RawLine[] }> }> | null;
}

export function pageFromOcr(raw: RawOcr, width: number, height: number, langs: string): OcrPage {
  const lines: OcrLine[] = [];
  for (const block of raw.blocks ?? []) {
    for (const paragraph of block.paragraphs) {
      for (const line of paragraph.lines) {
        const words: OcrWord[] = line.words
          .filter(w => w.text.trim())
          .map(w => ({ text: w.text.trim(), conf: w.confidence, ...w.bbox }));
        if (words.length) lines.push({ text: words.map(w => w.text).join(' '), conf: line.confidence, words, ...line.bbox });
      }
    }
  }
  const letters = lines.flatMap(l => l.words).filter(w => /[\p{L}\p{N}]/u.test(w.text));
  // Weighted by length, so specks read as single letters do not hide a good read.
  const total = letters.reduce((sum, w) => sum + w.text.length, 0);
  const conf = total ? letters.reduce((sum, w) => sum + w.conf * w.text.length, 0) / total : 0;
  return { lines, text: lines.map(l => l.text).join('\n') || raw.text, conf, width, height, langs };
}
