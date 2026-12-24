/**
 * Reads text on the phone with Tesseract. Nothing is sent anywhere.
 *
 * Up to two workers share a queue, so one card can get its Hindi pass while the next card is
 * already being read. All files come from this site and stay cached on the phone.
 */
import workerUrl from 'tesseract.js/dist/worker.min.js?url';
import coreSimdUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import coreUrl from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import type { Worker as TesseractWorker } from 'tesseract.js';
import type { Gray } from './image-core';
import { pageFromOcr, type RawOcr } from './ocr-page';
import type { ReadMode } from './second-look';
import type { OcrPage } from './types';

const MODEL_FOLDER = '/ocr/v1';
/** Languages whose fast models are served from this site. */
const OWN_MODELS = new Set(['eng', 'hin']);

export interface ScanLanguage {
  code: string;
  label: string;
}

/** Second language printed on cards. English is always read. */
export const SCAN_LANGUAGES: ScanLanguage[] = [
  { code: 'hin', label: 'Hindi · हिन्दी' },
  { code: 'mar', label: 'Marathi · मराठी' },
  { code: 'ben', label: 'Bengali · বাংলা' },
  { code: 'guj', label: 'Gujarati · ગુજરાતી' },
  { code: 'pan', label: 'Punjabi · ਪੰਜਾਬੀ' },
  { code: 'ori', label: 'Odia · ଓଡ଼ିଆ' },
  { code: 'tam', label: 'Tamil · தமிழ்' },
  { code: 'tel', label: 'Telugu · తెలుగు' },
  { code: 'kan', label: 'Kannada · ಕನ್ನಡ' },
  { code: 'mal', label: 'Malayalam · മലയാളം' },
  { code: 'urd', label: 'Urdu · اردو' },
  { code: '', label: 'English only' },
];
export const DEFAULT_SCAN_LANGUAGE = 'hin';

/** Smallest WebAssembly module that uses SIMD; valid only where SIMD is supported. */
const SIMD_TEST = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

function hasSimd(): boolean {
  try { return WebAssembly.validate(SIMD_TEST); } catch { return false; }
}

/** One worker on small phones: each needs roughly 100 MB of memory. */
export function workerCount(cores = navigator.hardwareConcurrency || 2, memoryGb = (navigator as { deviceMemory?: number }).deviceMemory ?? 4): number {
  return cores >= 4 && memoryGb >= 3 ? 2 : 1;
}

/** Plain greyscale file: instant to make and loses nothing, unlike JPEG. */
export function toPgm(image: Gray): Blob {
  return new Blob([`P5\n${image.width} ${image.height}\n255\n`, image.data], { type: 'image/x-portable-graymap' });
}

interface Job { image: Gray; langs: string; mode: ReadMode; resolve: (page: OcrPage) => void; reject: (err: Error) => void }
interface Slot { worker: Promise<TesseractWorker>; langs: string; mode: ReadMode; busy: boolean }

export interface OcrEngine {
  read(image: Gray, langs: string, mode?: ReadMode): Promise<OcrPage>;
  warmUp(): Promise<void>;
  readonly size: number;
  stop(): void;
}

const READ_LIMIT_MS = 60_000;

export function createOcrEngine(language = DEFAULT_SCAN_LANGUAGE, size = workerCount()): OcrEngine {
  const slots: Slot[] = [];
  const queue: Job[] = [];
  let stopped = false;

  const open = async (): Promise<TesseractWorker> => {
    const { createWorker, OEM } = await import('tesseract.js');
    const absolute = (url: string) => new URL(url, window.location.href).href;
    const own = !language || OWN_MODELS.has(language);
    const worker = await createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: absolute(workerUrl),
      corePath: absolute(hasSimd() ? coreSimdUrl : coreUrl),
      // Other languages use Tesseract's public model store, as before.
      ...(own ? { langPath: absolute(MODEL_FOLDER), cachePath: 'nb-fast-v1' } : {}),
      errorHandler: () => undefined,
    });
    await tune(worker, 'page');
    return worker;
  };

  const tune = async (worker: TesseractWorker, mode: ReadMode) => {
    const { PSM } = await import('tesseract.js');
    await worker.setParameters({
      // One column of lines keeps labels and values of a card together better than full layout analysis.
      tessedit_pageseg_mode: { page: PSM.SINGLE_COLUMN, sparse: PSM.SPARSE_TEXT, line: PSM.SINGLE_LINE }[mode],
      preserve_interword_spaces: '1',
      // Trying every doubtful line again as white-on-black costs a third of the time and finds nothing on papers.
      tessedit_do_invert: '0', invert_threshold: '0',
    } as Parameters<TesseractWorker['setParameters']>[0]);
  };

  const addSlot = (): Slot => {
    const slot: Slot = { worker: open(), langs: 'eng', mode: 'page', busy: false };
    slot.worker.catch(() => { const i = slots.indexOf(slot); if (i >= 0) slots.splice(i, 1); });
    slots.push(slot);
    return slot;
  };

  const run = async (slot: Slot, job: Job) => {
    slot.busy = true;
    let timer = 0;
    try {
      const work = (async () => {
        const worker = await slot.worker;
        if (slot.langs !== job.langs) {
          await worker.reinitialize(job.langs);
          await tune(worker, job.mode);
          slot.langs = job.langs;
          slot.mode = job.mode;
        } else if (slot.mode !== job.mode) {
          await tune(worker, job.mode);
          slot.mode = job.mode;
        }
        const { data } = await worker.recognize(toPgm(job.image), {}, { text: true, blocks: true });
        return pageFromOcr(data as unknown as RawOcr, job.image.width, job.image.height, job.langs);
      })();
      const limit = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error('Reading took too long.')), READ_LIMIT_MS); });
      job.resolve(await Promise.race([work, limit]));
      slot.busy = false;
    } catch (err) {
      // A failed worker may be stuck or out of memory: replace it.
      const i = slots.indexOf(slot);
      if (i >= 0) slots.splice(i, 1);
      void slot.worker.then(w => w.terminate()).catch(() => undefined);
      job.reject(err instanceof Error ? err : new Error(typeof err === 'string' ? err : 'Could not read this card.'));
    } finally {
      window.clearTimeout(timer);
      pump();
    }
  };

  const pump = () => {
    while (!stopped && queue.length > 0) {
      const idle = slots.filter(s => !s.busy);
      let slot = idle.find(s => s.langs === queue[0].langs);
      let at = 0;
      if (!slot && idle.length > 0) {
        // Prefer work that needs no language change.
        const fit = queue.findIndex(j => idle.some(s => s.langs === j.langs));
        if (fit > 0 && fit < 3) { at = fit; slot = idle.find(s => s.langs === queue[fit].langs); }
        else slot = idle[0];
      }
      if (!slot && slots.length < size) slot = addSlot();
      if (!slot) return;
      const [job] = queue.splice(at, 1);
      void run(slot, job);
    }
  };

  return {
    size,
    read: (image, langs, mode = 'page') => new Promise((resolve, reject) => {
      if (stopped) { reject(new Error('Stopped')); return; }
      const job: Job = { image, langs, mode, resolve, reject };
      // Single lines take a few hundredths of a second and finish a card that is already half read.
      if (mode === 'line') queue.unshift(job);
      else queue.push(job);
      pump();
    }),
    async warmUp() {
      if (stopped) return;
      while (slots.length < size) addSlot();
      await Promise.all(slots.map(s => s.worker));
    },
    stop() {
      stopped = true;
      for (const job of queue.splice(0)) job.reject(new Error('Stopped'));
      for (const slot of slots.splice(0)) void slot.worker.then(w => w.terminate()).catch(() => undefined);
    },
  };
}
