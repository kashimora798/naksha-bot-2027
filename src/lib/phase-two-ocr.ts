import {
  detectCodesFromCanvas,
  detectCodesFromImageFile,
  detectCornerCodesFromBitmap,
  mergeBarcodesIntoParsedResult,
  parseDocumentTier1First,
  type DetectedCode,
  type ParsedDocumentResult,
} from './phase-two-doc-parser';

export interface OcrProgress {
  status: string;
  progress: number;
}

export interface OcrLanguageOption {
  code: string;
  label: string;
  nativeLabel: string;
}

/**
 * Multi-language offline OCR packs supported by Tesseract.js traineddata.
 * Users typically combine English (`eng`) with one regional Census language.
 */
export const OCR_LANGUAGE_OPTIONS: OcrLanguageOption[] = [
  { code: 'eng+hin', label: 'English + Hindi', nativeLabel: 'English + हिन्दी' },
  { code: 'eng', label: 'English only', nativeLabel: 'English' },
  { code: 'eng+ben', label: 'English + Bengali', nativeLabel: 'English + বাংলা' },
  { code: 'eng+mar', label: 'English + Marathi', nativeLabel: 'English + मराठी' },
  { code: 'eng+tel', label: 'English + Telugu', nativeLabel: 'English + తెలుగు' },
  { code: 'eng+tam', label: 'English + Tamil', nativeLabel: 'English + தமிழ்' },
  { code: 'eng+guj', label: 'English + Gujarati', nativeLabel: 'English + ગુજરાતી' },
  { code: 'eng+kan', label: 'English + Kannada', nativeLabel: 'English + ಕನ್ನಡ' },
  { code: 'eng+mal', label: 'English + Malayalam', nativeLabel: 'English + മലയാളം' },
  { code: 'eng+pan', label: 'English + Punjabi', nativeLabel: 'English + ਪੰਜਾਬੀ' },
  { code: 'eng+ori', label: 'English + Odia', nativeLabel: 'English + ଓଡ଼ିଆ' },
  { code: 'eng+urd', label: 'English + Urdu', nativeLabel: 'English + اردو' },
];

export const DEFAULT_OCR_LANGUAGE = 'eng+hin';

/** Maps Tesseract OSD detected script names to the best on-device OCR language pack. */
export const SCRIPT_TO_TESSERACT_LANG: Record<string, string> = {
  Devanagari: 'eng+hin',
  Bengali: 'eng+ben',
  Tamil: 'eng+tam',
  Telugu: 'eng+tel',
  Gujarati: 'eng+guj',
  Kannada: 'eng+kan',
  Malayalam: 'eng+mal',
  Gurmukhi: 'eng+pan',
  Oriya: 'eng+ori',
  Arabic: 'eng+urd',
  Cyrillic: 'eng+rus',
  Han: 'eng+chi_sim',
  Hiragana: 'eng+jpn',
  Katakana: 'eng+jpn',
  Hangul: 'eng+kor',
  Thai: 'eng+tha',
  Latin: 'eng',
};

export function languageForDetectedScript(script?: string | null, confidence?: number): string {
  if (!script) return DEFAULT_OCR_LANGUAGE;
  const trimmed = script.trim();
  const mapped = SCRIPT_TO_TESSERACT_LANG[trimmed];
  if (!mapped) return DEFAULT_OCR_LANGUAGE;
  // On Indian ID cards, noisy OSD sometimes guesses Latin with low confidence — keep Hindi+English fallback.
  if (trimmed === 'Latin' && (confidence ?? 0) < 2) return DEFAULT_OCR_LANGUAGE;
  return mapped;
}

/**
 * Automatically detects the dominant script on a document image using Tesseract OSD
 * so users never have to manually choose a language pack. Falls back cleanly to eng+hin.
 */
export async function detectScriptLanguage(
  image: Blob,
  signal?: AbortSignal,
): Promise<{ language: string; detectedScript: string }> {
  throwIfAborted(signal);
  let worker: TesseractWorkerInstance | null = null;
  try {
    const { createWorker } = await import('tesseract.js');
    const assetConfig = resolveOcrAssetConfig();
    const preprocessed = await preprocessImageForOcr(image, { maxDimension: 960, enhanceContrast: true });
    throwIfAborted(signal);
    worker = await createWorker('osd', 0, { ...assetConfig });
    const result = await worker.detect(preprocessed);
    throwIfAborted(signal);
    const script = result?.data?.script || null;
    const confidence = typeof result?.data?.script_confidence === 'number' ? result.data.script_confidence : 0;
    return {
      language: languageForDetectedScript(script, confidence),
      detectedScript: script || 'Auto',
    };
  } catch (err) {
    if (signal?.aborted) throw new ScanCancelledError();
    return { language: DEFAULT_OCR_LANGUAGE, detectedScript: 'Auto' };
  } finally {
    if (worker) {
      try { await worker.terminate(); } catch { /* ignore */ }
    }
  }
}

export interface OcrAssetConfig {
  workerPath?: string;
  corePath?: string;
  langPath?: string;
  cacheMethod?: 'write' | 'readOnly' | 'refresh' | 'none';
}

/**
 * Resolves optional self-hosted Tesseract worker/core/traineddata paths from Vite env vars.
 * When self-hosted assets are deployed under `/tesseract/...`, set:
 *   VITE_TESSERACT_WORKER_PATH=/tesseract/worker.min.js
 *   VITE_TESSERACT_CORE_PATH=/tesseract/tesseract-core.wasm.js
 *   VITE_TESSERACT_LANG_PATH=/tesseract/lang-data
 * Otherwise Tesseract.js uses its default local/cached asset resolution and caches in IndexedDB.
 */
export function resolveOcrAssetConfig(): OcrAssetConfig {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env || {};
  const config: OcrAssetConfig = { cacheMethod: 'write' };
  if (env.VITE_TESSERACT_WORKER_PATH?.trim()) config.workerPath = env.VITE_TESSERACT_WORKER_PATH.trim();
  if (env.VITE_TESSERACT_CORE_PATH?.trim()) config.corePath = env.VITE_TESSERACT_CORE_PATH.trim();
  if (env.VITE_TESSERACT_LANG_PATH?.trim()) config.langPath = env.VITE_TESSERACT_LANG_PATH.trim();
  return config;
}

export interface PreprocessOptions {
  /** Maximum width or height in pixels to prevent mobile OOM crashes on 12MP–48MP phone photos. */
  maxDimension?: number;
  /** Apply grayscale + contrast stretch for crisper printed text recognition. */
  enhanceContrast?: boolean;
}

interface PreparedCanvas {
  bitmap: ImageBitmap;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  cleanup: () => void;
}

async function decodeImageBitmapOriented(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return await createImageBitmap(file);
  }
}

/**
 * Decodes an image file once onto a single downscaled canvas (EXIF-oriented).
 * Uses 1600px max for tall portrait A4 sheets (so fine text like Birth Certificates stays crisp)
 * and 1280px for landscape ID cards (fast). Caller must call `cleanup()` to free bitmap & canvas.
 */
export async function prepareCanvasFromBlob(
  file: Blob,
  maxDimension?: number,
): Promise<PreparedCanvas | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  let canvas: HTMLCanvasElement | null = null;
  try {
    bitmap = await decodeImageBitmapOriented(file);
    const isTallPortraitDoc = bitmap.height > bitmap.width * 1.25;
    const cap = maxDimension ?? (isTallPortraitDoc ? 1600 : 1280);
    const scale = Math.min(1, cap / Math.max(bitmap.width, bitmap.height, 1));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      if (typeof bitmap.close === 'function') bitmap.close();
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const refCanvas = canvas;
    const refBitmap = bitmap;
    return {
      bitmap: refBitmap,
      canvas: refCanvas,
      ctx,
      width,
      height,
      cleanup: () => {
        if (typeof refBitmap.close === 'function') refBitmap.close();
        refCanvas.width = 0;
        refCanvas.height = 0;
      },
    };
  } catch {
    if (bitmap && typeof bitmap.close === 'function') bitmap.close();
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    return null;
  }
}

function applyContrastGrayscaleInPlace(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  let minLum = 255;
  let maxLum = 0;

  for (let i = 0; i < data.length; i += 4) {
    // Fast integer luminance approximation (matches 0.299R + 0.587G + 0.114B)
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    data[i] = lum;
    data[i + 1] = lum;
    data[i + 2] = lum;
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  const span = maxLum - minLum;
  if (span > 16) {
    const invSpan = 255 / span;
    for (let i = 0; i < data.length; i += 4) {
      const stretched = Math.max(0, Math.min(255, Math.round((data[i] - minLum) * invSpan)));
      // Gentle boost keeps thin serifs (e.g. F/Z/0 on A4 certificates) intact.
      const boosted = stretched < 100
        ? Math.round(stretched * 0.92)
        : stretched > 175
          ? Math.min(255, Math.round(175 + (stretched - 175) * 1.15))
          : stretched;
      data[i] = boosted;
      data[i + 1] = boosted;
      data[i + 2] = boosted;
    }
  }
  ctx.putImageData(imageData, 0, 0);
}

async function canvasToFastJpegBlob(canvas: HTMLCanvasElement, fallback: Blob): Promise<Blob> {
  return new Promise<Blob>(resolve => {
    canvas.toBlob(blob => resolve(blob || fallback), 'image/jpeg', 0.9);
  });
}

/**
 * Preprocesses a document photo on an offscreen HTMLCanvasElement:
 * - Decodes with EXIF orientation & downscales to <= maxDimension (default 1280px)
 * - Applies fast grayscale + contrast stretch for crisper printed text recognition
 * - Encodes as high-quality JPEG (5–10x faster than PNG on mobile CPUs)
 * - Frees canvas memory immediately after encoding
 */
export async function preprocessImageForOcr(
  file: Blob,
  options: PreprocessOptions = {},
): Promise<Blob> {
  const prepared = await prepareCanvasFromBlob(file, options.maxDimension ?? 1280);
  if (!prepared) return file;
  try {
    if (options.enhanceContrast ?? true) {
      applyContrastGrayscaleInPlace(prepared.ctx, prepared.width, prepared.height);
    }
    return await canvasToFastJpegBlob(prepared.canvas, file);
  } catch {
    return file;
  } finally {
    prepared.cleanup();
  }
}

export class ScanCancelledError extends Error {
  constructor(message = 'Document scan was cancelled.') {
    super(message);
    this.name = 'ScanCancelledError';
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ScanCancelledError();
  }
}

type TesseractWorkerInstance = Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>>;

const FAST_OCR_OUTPUT_FORMATS = {
  text: true,
  blocks: false,
  layoutBlocks: false,
  hocr: false,
  tsv: false,
  box: false,
  unlv: false,
  osd: false,
  pdf: false,
};

/**
 * Single-worker serialized pool for on-device Tesseract.js recognition.
 * Keeps one warm LSTM-only WASM worker alive across sequential photos/batches
 * and only runs legacy OSD script detection once if confidence is very low.
 */
export class OcrWorkerPool {
  private worker: TesseractWorkerInstance | null = null;
  private activeLanguage = '';
  private preferredLanguage = DEFAULT_OCR_LANGUAGE;
  private scriptCheckAttempted = false;
  private progressHandler: ((progress: OcrProgress) => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  get stickyLanguage(): string {
    return this.preferredLanguage;
  }

  private async ensureWorker(language: string, onProgress?: (progress: OcrProgress) => void, signal?: AbortSignal): Promise<TesseractWorkerInstance> {
    throwIfAborted(signal);
    if (this.worker && this.activeLanguage === language) {
      return this.worker;
    }
    if (this.worker) {
      try {
        onProgress?.({ status: `Switching OCR (${language})`, progress: 0.08 });
        await this.worker.reinitialize(language, 1);
        this.activeLanguage = language;
        return this.worker;
      } catch {
        await this.terminate(false);
      }
    }
    throwIfAborted(signal);
    onProgress?.({ status: `Loading offline OCR (${language})`, progress: 0.05 });
    const { createWorker, PSM } = await import('tesseract.js');
    const assetConfig = resolveOcrAssetConfig();
    const worker = await createWorker(language, 1, {
      ...assetConfig,
      logger: (message: { status?: string; progress?: number }) => {
        this.progressHandler?.({
          status: message.status || 'Reading document',
          progress: typeof message.progress === 'number' ? message.progress : 0,
        });
      },
    });
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      preserve_interword_spaces: '1',
    });
    this.worker = worker;
    this.activeLanguage = language;
    return worker;
  }

  /** Pre-warms the single LSTM-only worker in the background while the user aims the camera. */
  async warmUp(language = DEFAULT_OCR_LANGUAGE): Promise<void> {
    const run = async (): Promise<void> => {
      try {
        await this.ensureWorker(language === 'auto' ? this.preferredLanguage : language);
      } catch {
        // Ignore offline/warm-up errors; next scan will surface actionable feedback.
      }
    };
    const task = this.queue.then(run, run);
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  async recognizeWithMeta(
    image: Blob,
    language = DEFAULT_OCR_LANGUAGE,
    onProgress?: (progress: OcrProgress) => void,
    signal?: AbortSignal,
    options?: { alreadyPreprocessed?: boolean; autoDetectOnLowConfidence?: boolean },
  ): Promise<{ text: string; confidence: number; language: string }> {
    throwIfAborted(signal);

    const run = async (): Promise<{ text: string; confidence: number; language: string }> => {
      throwIfAborted(signal);
      const onAbort = () => {
        void this.terminate();
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        this.progressHandler = onProgress || null;
        const targetLang = language === 'auto' ? this.preferredLanguage : language;
        const worker = await this.ensureWorker(targetLang, onProgress, signal);
        throwIfAborted(signal);
        const inputBlob = options?.alreadyPreprocessed ? image : await preprocessImageForOcr(image);
        throwIfAborted(signal);

        let result = await worker.recognize(inputBlob, {}, FAST_OCR_OUTPUT_FORMATS);
        throwIfAborted(signal);
        let text = result.data.text || '';
        let confidence = typeof result.data.confidence === 'number' ? result.data.confidence : 0;
        let usedLang = targetLang;

        // Only pay the OSD cost ONCE per session if the first pass clearly couldn't read the script.
        const looksUnreadable = text.trim().length < 12 || confidence < 45;
        if (
          options?.autoDetectOnLowConfidence
          && language === 'auto'
          && looksUnreadable
          && !this.scriptCheckAttempted
        ) {
          this.scriptCheckAttempted = true;
          onProgress?.({ status: 'Checking script…', progress: 0.65 });
          const detected = await detectScriptLanguage(inputBlob, signal);
          if (detected.language && detected.language !== targetLang) {
            this.preferredLanguage = detected.language;
            const switched = await this.ensureWorker(detected.language, onProgress, signal);
            throwIfAborted(signal);
            result = await switched.recognize(inputBlob, {}, FAST_OCR_OUTPUT_FORMATS);
            throwIfAborted(signal);
            const retryText = result.data.text || '';
            const retryConfidence = typeof result.data.confidence === 'number' ? result.data.confidence : 0;
            if (retryConfidence >= confidence || retryText.trim().length > text.trim().length) {
              text = retryText;
              confidence = retryConfidence;
              usedLang = detected.language;
            }
          }
        }

        return { text, confidence, language: usedLang };
      } catch (err) {
        if (signal?.aborted) {
          throw new ScanCancelledError();
        }
        throw err;
      } finally {
        signal?.removeEventListener('abort', onAbort);
        this.progressHandler = null;
      }
    };

    const task = this.queue.then(run, run);
    this.queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async recognize(
    image: Blob,
    language = DEFAULT_OCR_LANGUAGE,
    onProgress?: (progress: OcrProgress) => void,
    signal?: AbortSignal,
  ): Promise<string> {
    const out = await this.recognizeWithMeta(image, language, onProgress, signal, {
      autoDetectOnLowConfidence: language === 'auto',
    });
    return out.text;
  }

  async terminate(resetPreferences = true): Promise<void> {
    const current = this.worker;
    this.worker = null;
    this.activeLanguage = '';
    this.progressHandler = null;
    if (resetPreferences) {
      this.preferredLanguage = DEFAULT_OCR_LANGUAGE;
      this.scriptCheckAttempted = false;
    }
    if (current) {
      try {
        await current.terminate();
      } catch {
        // Ignore termination race if worker already closed
      }
    }
  }
}

let sharedPool: OcrWorkerPool | null = null;

export function getOcrWorkerPool(): OcrWorkerPool {
  if (!sharedPool) {
    sharedPool = new OcrWorkerPool();
  }
  return sharedPool;
}

export async function terminateOcrWorkerPool(): Promise<void> {
  if (sharedPool) {
    await sharedPool.terminate();
  }
}

/**
 * Run Tesseract in the browser on a single File (backwards-compatible helper).
 * Image never leaves the device; uses the shared OcrWorkerPool and terminates if requested.
 */
export async function recogniseDocument(
  file: File,
  onProgress?: (progress: OcrProgress) => void,
  options?: { language?: string; signal?: AbortSignal; keepAlive?: boolean },
): Promise<string> {
  const pool = getOcrWorkerPool();
  try {
    return await pool.recognize(
      file,
      options?.language || DEFAULT_OCR_LANGUAGE,
      onProgress,
      options?.signal,
    );
  } finally {
    if (!options?.keepAlive) {
      await pool.terminate();
    }
  }
}

export function documentNumberFromText(text: string): string {
  const match = text.match(
    /(?:document\s*(?:number|no\.?)|document\s*number|दस्तावेज़\s*संख्या|epic\s*(?:no\.?|number)|ration\s*card\s*(?:no\.?|number))\s*[:\-#]?\s*([A-Z0-9][A-Z0-9/_-]{2,})/i,
  );
  return match?.[1]?.trim() || '';
}

export type BatchScanStatus = 'queued' | 'scanning' | 'done' | 'error' | 'cancelled';

export interface BatchScanInput {
  id: string;
  fileName: string;
  file?: File;
  qrPayload?: string;
  rawText?: string;
}

export interface BatchScanItemState {
  id: string;
  fileName: string;
  status: BatchScanStatus;
  progress: OcrProgress | null;
  result?: ParsedDocumentResult;
  error?: string;
}

export interface BatchScanOptions {
  language?: string;
  allowSensitiveIdRetention?: boolean;
  /** Keep the warm WASM OCR worker alive after this batch finishes (fast sequential Camera → Next shots). */
  keepWorkerAlive?: boolean;
  signal?: AbortSignal;
  onItemUpdate?: (item: BatchScanItemState) => void;
  /** Return true after an item completes to auto-stop scanning remaining items (e.g. 10-person limit hit). */
  shouldStop?: (completedItem: BatchScanItemState) => boolean;
  /** Optional custom OCR recognizer (useful for deterministic unit tests). */
  ocrRunner?: (file: Blob, language: string, onProgress?: (p: OcrProgress) => void, signal?: AbortSignal) => Promise<string>;
  /** Optional custom QR detector (backward-compatible test hook). */
  qrDetector?: (file: Blob) => Promise<string | null>;
  /** Optional custom QR + 1D/2D barcode detector (useful for deterministic unit tests). */
  codeDetector?: (file: Blob) => Promise<DetectedCode[]>;
}

/**
 * Executes Tier 1 (universal on-device QR + 1D/2D barcode decode) BEFORE Tier 2
 * (single warm LSTM-only OCR worker on one shared downscaled canvas).
 * - Rich QR/PDF417/MRZ payloads skip OCR completely (< 50–150 ms).
 * - 1D barcodes / reference codes are merged safely (masked) with OCR text.
 * - Image decoding happens only once per photo.
 */
export async function scanDocumentItem(
  input: BatchScanInput,
  options: BatchScanOptions = {},
): Promise<ParsedDocumentResult> {
  const {
    language = DEFAULT_OCR_LANGUAGE,
    allowSensitiveIdRetention = false,
    signal,
    onItemUpdate,
    ocrRunner,
    qrDetector,
    codeDetector,
  } = options;

  const emit = (status: BatchScanStatus, progress: OcrProgress | null, extra?: Partial<BatchScanItemState>) => {
    onItemUpdate?.({
      id: input.id,
      fileName: input.fileName,
      status,
      progress,
      ...extra,
    });
  };

  throwIfAborted(signal);
  emit('scanning', { status: 'Scanning QR / barcode…', progress: 0.1 });

  // 1. Explicit QR payload or raw structured text supplied directly
  if (input.qrPayload?.trim()) {
    const parsed = await parseDocumentTier1First(input.qrPayload, {
      allowSensitiveIdRetention,
      sourceTier: 'tier1_qr',
    });
    throwIfAborted(signal);
    emit('done', { status: 'Decoded via QR', progress: 1 }, { result: parsed });
    return parsed;
  }

  if (input.rawText?.trim() && !input.file) {
    const parsed = await parseDocumentTier1First(input.rawText, {
      allowSensitiveIdRetention,
      sourceTier: 'manual',
    });
    throwIfAborted(signal);
    emit('done', { status: 'Parsed structured details', progress: 1 }, { result: parsed });
    return parsed;
  }

  if (!input.file) {
    throw new Error('No document image, QR payload, or text provided.');
  }

  // 2. Decode image ONCE onto a shared canvas (1600px for tall portrait A4 sheets, 1280px for ID cards).
  const usingDefaultDetector = !codeDetector && !qrDetector;
  const prepared = usingDefaultDetector ? await prepareCanvasFromBlob(input.file) : null;
  let detectedCodes: DetectedCode[] = [];
  let ocrBlob: Blob = input.file;
  let alreadyPreprocessed = false;

  try {
    if (codeDetector) {
      detectedCodes = await codeDetector(input.file);
    } else if (qrDetector) {
      const qr = await qrDetector(input.file);
      if (qr) detectedCodes = [{ format: 'qr_code', rawValue: qr }];
    } else if (prepared) {
      detectedCodes = await detectCodesFromCanvas(prepared.canvas);
      // Small authenticity QRs (e.g. bottom-left on A4 Birth Certificates) often shrink too much on full-page resize.
      if (detectedCodes.length === 0) {
        detectedCodes = await detectCornerCodesFromBitmap(prepared.bitmap);
      }
    } else {
      detectedCodes = await detectCodesFromImageFile(input.file);
    }
    throwIfAborted(signal);

    // Check every decoded QR / PDF417 / Aztec / DataMatrix / barcode against Tier 1 structured parsers.
    for (const code of detectedCodes) {
      const tier1 = await parseDocumentTier1First(code.rawValue, {
        allowSensitiveIdRetention,
        sourceTier: 'tier1_qr',
      });
      const richTier1 =
        (tier1.tier === 'tier1_qr' || tier1.tier === 'tier1_structured')
        && Object.keys(tier1.fields).length >= 2;
      if (richTier1) {
        const merged = mergeBarcodesIntoParsedResult(tier1, detectedCodes, allowSensitiveIdRetention);
        throwIfAborted(signal);
        emit('done', { status: 'Decoded via QR / barcode (instant)', progress: 1 }, { result: merged });
        return merged;
      }
    }

    // 3. Tier 2: Fast single-pass on-device OCR (reuses the already-decoded canvas!)
    if (prepared) {
      applyContrastGrayscaleInPlace(prepared.ctx, prepared.width, prepared.height);
      ocrBlob = await canvasToFastJpegBlob(prepared.canvas, input.file);
      alreadyPreprocessed = true;
    }
  } finally {
    prepared?.cleanup();
  }

  emit('scanning', { status: 'Reading text…', progress: 0.25 });
  let recognised = '';
  try {
    if (ocrRunner) {
      const activeLang = language === 'auto' ? DEFAULT_OCR_LANGUAGE : language;
      recognised = await ocrRunner(
        ocrBlob,
        activeLang,
        p => emit('scanning', { status: 'Reading text…', progress: 0.25 + p.progress * 0.7 }),
        signal,
      );
    } else {
      const out = await getOcrWorkerPool().recognizeWithMeta(
        ocrBlob,
        language,
        p => emit('scanning', { status: 'Reading text…', progress: 0.25 + p.progress * 0.7 }),
        signal,
        { alreadyPreprocessed, autoDetectOnLowConfidence: language === 'auto' },
      );
      recognised = out.text;
    }
  } catch (ocrErr) {
    if (ocrErr instanceof ScanCancelledError || signal?.aborted) throw ocrErr;
    // If OCR failed or image is barcode-only, still return decoded barcode metadata!
    if (detectedCodes.length > 0) {
      const barcodeOnly = await parseDocumentTier1First(detectedCodes.map(c => c.rawValue).join('\n'), {
        allowSensitiveIdRetention,
        sourceTier: 'tier1_structured',
      });
      const merged = mergeBarcodesIntoParsedResult(barcodeOnly, detectedCodes, allowSensitiveIdRetention);
      emit('done', { status: 'Extracted barcode', progress: 1 }, { result: merged });
      return merged;
    }
    throw ocrErr;
  }
  throwIfAborted(signal);

  if (!recognised.trim()) {
    if (detectedCodes.length > 0) {
      const barcodeOnly = await parseDocumentTier1First(detectedCodes.map(c => c.rawValue).join('\n'), {
        allowSensitiveIdRetention,
        sourceTier: 'tier1_structured',
      });
      const merged = mergeBarcodesIntoParsedResult(barcodeOnly, detectedCodes, allowSensitiveIdRetention);
      emit('done', { status: 'Extracted barcode', progress: 1 }, { result: merged });
      return merged;
    }
    throw new Error('No readable text or barcode found. Try a sharper, well-lit photo or paste text.');
  }

  const parsed = await parseDocumentTier1First(recognised, {
    allowSensitiveIdRetention,
    sourceTier: 'tier2_ocr',
  });
  const merged = detectedCodes.length > 0
    ? mergeBarcodesIntoParsedResult(parsed, detectedCodes, allowSensitiveIdRetention)
    : parsed;
  throwIfAborted(signal);
  emit('done', { status: detectedCodes.length > 0 ? 'Extracted OCR + barcode' : 'Extracted via offline OCR', progress: 1 }, { result: merged });
  return merged;
}

/**
 * Memory-safe sequential batch document scanner.
 * Processes each document Tier-1-first (QR + barcode) with a warm LSTM-only OCR worker,
 * respects AbortController cancellation and 10-person auto-stop cleanly, and keeps the
 * worker alive when `keepWorkerAlive: true` for instant sequential Camera → Next shots.
 */
export async function runBatchDocumentScan(
  inputs: BatchScanInput[],
  options: BatchScanOptions = {},
): Promise<BatchScanItemState[]> {
  const states: BatchScanItemState[] = inputs.map(item => ({
    id: item.id,
    fileName: item.fileName,
    status: 'queued',
    progress: null,
  }));

  const updateAt = (index: number, next: BatchScanItemState) => {
    states[index] = next;
    options.onItemUpdate?.(next);
  };

  try {
    let autoStopped = false;
    for (let i = 0; i < inputs.length; i += 1) {
      const input = inputs[i];
      if (options.signal?.aborted || autoStopped) {
        updateAt(i, {
          id: input.id,
          fileName: input.fileName,
          status: 'cancelled',
          progress: null,
          error: autoStopped ? 'Skipped — household limit of 10 people reached' : undefined,
        });
        continue;
      }

      try {
        const result = await scanDocumentItem(input, {
          ...options,
          onItemUpdate: itemState => updateAt(i, itemState),
        });
        const doneState: BatchScanItemState = {
          id: input.id,
          fileName: input.fileName,
          status: 'done',
          progress: { status: 'Complete', progress: 1 },
          result,
        };
        updateAt(i, doneState);
        if (options.shouldStop?.(doneState)) {
          autoStopped = true;
        }
      } catch (caught) {
        if (caught instanceof ScanCancelledError || options.signal?.aborted) {
          updateAt(i, {
            id: input.id,
            fileName: input.fileName,
            status: 'cancelled',
            progress: null,
          });
        } else {
          updateAt(i, {
            id: input.id,
            fileName: input.fileName,
            status: 'error',
            progress: null,
            error: caught instanceof Error ? caught.message : 'Could not extract details from this document.',
          });
        }
      }
    }
    return states;
  } finally {
    if (!options.ocrRunner && !options.keepWorkerAlive) {
      await terminateOcrWorkerPool();
    }
  }
}
