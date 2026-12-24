/**
 * Steps 2 and 3 for one photo: find the card(s), make each one flat, upright and evenly
 * lit, and read any QR code or barcode from the large picture.
 *
 * Runs in image-worker.ts, or on the page itself in browsers without worker canvases.
 */
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';
import {
  findCards, flattenLight, levelness, measureTilt, quadSize, rotateGray, scaleQuad, sharpness, textDirection, warpCard,
  type Gray, type Point, type Quad, type Rgba,
} from './image-core';
import type { DetectedCode } from './types';

/** Long side of the picture everything is measured on. Enough for small print, small enough for a cheap phone. */
const LARGE = 2400;
const SMALL = 400;
const CARD_LONG_SIDE = 1400;
const PAGE_LONG_SIDE = 2100;

export interface PreparedCard {
  /** Clean black-on-white picture for reading. */
  gray: Gray;
  /** Colour picture of the card, for the user to compare with. */
  view: Blob;
  /** Share of the photo this covers. */
  area: number;
  sharpness: number;
}

export interface PreparedPhoto {
  cards: PreparedCard[];
  codes: Array<DetectedCode & { card: number }>;
  /** The whole photo, prepared the same way, when a card was cut out of it. */
  timing: { open: number; find: number; codes: number; flatten: number };
}

export interface PrepareOptions {
  /** Ignore card detection and use the whole photo. */
  whole?: boolean;
  wasmUrl: string;
}

export class CannotOpenError extends Error {
  constructor() {
    super('This file could not be opened as a photo. Save it as JPG or PNG and add it again.');
    this.name = 'CannotOpenError';
  }
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement;

function makeCanvas(width: number, height: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  return canvas;
}

function paint(source: CanvasImageSource, width: number, height: number): { canvas: AnyCanvas; image: ImageData } {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (!ctx) throw new Error('This browser cannot process photos.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  return { canvas, image: ctx.getImageData(0, 0, width, height) };
}

async function toJpeg(picture: Rgba & { data: Uint8ClampedArray<ArrayBuffer> }): Promise<Blob> {
  const canvas = makeCanvas(picture.width, picture.height);
  const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
  ctx.putImageData(new ImageData(picture.data, picture.width, picture.height), 0, 0);
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
  return new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not save the picture.'))), 'image/jpeg', 0.82));
}

/** Corners listed so the picture comes out turned a quarter to the right. */
const quarterTurn = ([a, b, c, d]: Quad): Quad => [d, a, b, c];

/** How much straighter the lines must become before another outline is used. */
const STRAIGHTER = 1.08;

/** Outlines that would make the lines of text level. */
function straighter(gray: Gray, quad: Quad, isWhole: boolean): Quad[] {
  const out: Quad[] = [];
  const tilt = measureTilt(gray);
  // A card is cut along its own edges, so a large tilt there is a misreading; a small one is an edge found a little off.
  if (isWhole ? Math.abs(tilt) >= 0.75 : Math.abs(tilt) >= 1 && Math.abs(tilt) <= 5) {
    const cx = quad.reduce((s, p) => s + p.x, 0) / 4; const cy = quad.reduce((s, p) => s + p.y, 0) / 4;
    const t = (tilt * Math.PI) / 180;
    // Turning a card inside its own outline would clip the corners.
    const grow = isWhole ? 1 : 1.03;
    const [cos, sin] = [Math.cos(t) * grow, Math.sin(t) * grow];
    out.push(quad.map(p => ({ x: cx + (p.x - cx) * cos - (p.y - cy) * sin, y: cy + (p.x - cx) * sin + (p.y - cy) * cos })) as Quad);
  }
  if (isWhole) return out;
  // Held at an angle, the lines run together towards one side: the top slopes one way and the bottom the other.
  const half = gray.height >> 1;
  const upper = measureTilt({ width: gray.width, height: half, data: gray.data.subarray(0, half * gray.width) });
  const lower = measureTilt({ width: gray.width, height: half, data: gray.data.subarray(half * gray.width, half * 2 * gray.width) });
  if (Math.abs(upper - lower) < 1.5 || Math.max(Math.abs(upper), Math.abs(lower)) > 9) return out;
  const [a, b, c, d] = quad;
  const shift = (from: Point, to: Point, by: number): Point => {
    const long = Math.max(1, Math.hypot(to.x - from.x, to.y - from.y));
    return { x: ((to.x - from.x) / long) * by, y: ((to.y - from.y) / long) * by };
  };
  const drop = (degrees: number, p: Point, q: Point) => (Math.tan((degrees * Math.PI) / 180) * Math.hypot(q.x - p.x, q.y - p.y)) / 2;
  const top = drop(1.5 * upper - 0.5 * lower, a, b); const bottom = drop(1.5 * lower - 0.5 * upper, d, c);
  const add = (p: Point, m: Point): Point => ({ x: p.x + m.x, y: p.y + m.y });
  out.push([add(a, shift(a, d, -top)), add(b, shift(b, c, top)), add(c, shift(b, c, bottom)), add(d, shift(a, d, -bottom))]);
  return out;
}

function flatten(photo: Rgba, quad: Quad, isWhole: boolean): { gray: Gray; colour: Rgba & { data: Uint8ClampedArray<ArrayBuffer> } } {
  const cut = (q: Quad) => {
    const size = quadSize(q);
    const long = Math.max(size.width, size.height);
    const isCard = !isWhole && long / Math.max(1, Math.min(size.width, size.height)) > 1.5;
    // Never blow a small picture up much: it adds time, not detail.
    const target = Math.min(isCard ? CARD_LONG_SIDE : PAGE_LONG_SIDE, long * 1.6);
    const k = target / long;
    return warpCard(photo, q, Math.max(32, Math.round(size.width * k)), Math.max(32, Math.round(size.height * k)));
  };
  let use = quad;
  let colour = cut(use);
  let gray = flattenLight(colour);
  if (textDirection(gray) === 'down') {
    use = quarterTurn(use);
    colour = cut(use);
    gray = rotateGray(gray, 1);
  }
  // Try the outline a little turned, or with top and bottom turned differently, and keep it
  // only when the lines of text really come out straighter.
  let best = levelness(gray);
  for (const next of straighter(gray, use, isWhole)) {
    const nextColour = cut(next); const nextGray = flattenLight(nextColour);
    const level = levelness(nextGray);
    if (level < best * STRAIGHTER) continue;
    best = level; colour = nextColour; gray = nextGray;
  }
  return { gray, colour };
}

let zxingReady: string | null = null;

const CODE_OPTIONS: ReaderOptions = {
  formats: ['QRCode', 'Code128', 'PDF417', 'Code39'],
  tryHarder: true, tryRotate: true, tryInvert: false, tryDownscale: true, maxNumberOfSymbols: 4,
};

export async function readCodes(image: ImageData, wasmUrl: string): Promise<Array<DetectedCode & { x: number; y: number }>> {
  if (zxingReady !== wasmUrl) {
    prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) } });
    zxingReady = wasmUrl;
  }
  const found = await readBarcodes(image, CODE_OPTIONS);
  return found.filter(r => r.isValid && r.text).map(r => {
    const p = [r.position.topLeft, r.position.topRight, r.position.bottomRight, r.position.bottomLeft];
    return { format: String(r.format), rawValue: r.text, x: p.reduce((s, q) => s + q.x, 0) / 4, y: p.reduce((s, q) => s + q.y, 0) / 4 };
  });
}

function holds(quad: Quad, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i, i += 1) {
    const a = quad[i]; const b = quad[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export async function prepareWith(photo: Blob, options: PrepareOptions): Promise<PreparedPhoto> {
  const t0 = performance.now();
  let bitmap: ImageBitmap;
  try {
    // Also applies the phone's rotation flag.
    bitmap = await createImageBitmap(photo, { imageOrientation: 'from-image' });
  } catch {
    throw new CannotOpenError();
  }
  const scale = Math.min(1, LARGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale)); const height = Math.max(1, Math.round(bitmap.height * scale));
  const large = paint(bitmap, width, height);
  bitmap.close();
  const t1 = performance.now();

  const k = SMALL / Math.max(width, height);
  const quads: Quad[] = [];
  if (!options.whole && Math.max(width, height) >= SMALL) {
    const small = paint(large.canvas, Math.round(width * k), Math.round(height * k)).image;
    for (const card of findCards(small)) quads.push(scaleQuad(card.quad, width / small.width, height / small.height));
  }
  const isWhole = quads.length === 0;
  if (isWhole) quads.push([{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }]);
  const t2 = performance.now();

  let codes: Awaited<ReturnType<typeof readCodes>> = [];
  if (!options.whole) {
    try { codes = await readCodes(large.image, options.wasmUrl); } catch (err) { console.warn('QR reader could not run', err); }
  }
  const t3 = performance.now();

  const cards: PreparedCard[] = [];
  for (const quad of quads) {
    const { gray, colour } = flatten(large.image, quad, isWhole);
    const size = quadSize(quad);
    cards.push({ gray, view: await toJpeg(colour), area: Math.min(1, (size.width * size.height) / (width * height)), sharpness: sharpness(gray) });
  }
  return {
    cards,
    codes: codes.map(({ format, rawValue, x, y }) => ({ format, rawValue, card: Math.max(isWhole ? 0 : -1, quads.findIndex(q => holds(q, x, y))) })),
    timing: { open: t1 - t0, find: t2 - t1, codes: t3 - t2, flatten: performance.now() - t3 },
  };
}
