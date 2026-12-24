/**
 * Decides when the live camera should take a picture by itself: a card is in view, held
 * still, and is not the one that was just taken.
 */
import { flattenLight, quadSize, warpCard, type FoundCard, type Quad, type Rgba } from './image-core';

export type LiveState = 'search' | 'closer' | 'hold' | 'shoot' | 'taken';

const HOLD_MS = 450;
/** A card must fill at least this share of the picture for small print to be readable. */
const NEAR_ENOUGH = 0.2;

/** A tiny picture of the card's print, enough to tell two cards apart. */
export function cardMark(frame: Rgba, quad: Quad): Float32Array {
  const flat = flattenLight(warpCard(frame, quad, 96, 60));
  const cols = 12; const rows = 8; const out = new Float32Array(cols * rows);
  for (let y = 0; y < 60; y += 1) for (let x = 0; x < 96; x += 1) out[Math.floor((y * rows) / 60) * cols + Math.floor((x * cols) / 96)] += flat.data[y * 96 + x];
  const mean = out.reduce((s, v) => s + v, 0) / out.length;
  const size = Math.sqrt(out.reduce((s, v) => s + (v - mean) ** 2, 0)) || 1;
  return out.map(v => (v - mean) / size);
}

/** 1 = the same print, around 0 = different cards. */
export const sameMark = (a: Float32Array, b: Float32Array) => a.reduce((s, v, i) => s + v * b[i], 0);

export class AutoShutter {
  private last: Quad | null = null;
  private since = 0;
  private taken: Float32Array | null = null;
  private away = 0;

  /** Call for every looked-at frame. */
  next(frame: Rgba, card: FoundCard | undefined, now: number): LiveState {
    if (!card) {
      this.last = null;
      this.away += 1;
      // The card left the picture: the next one may even be the same card's other side.
      if (this.away >= 3) this.taken = null;
      return this.taken ? 'taken' : 'search';
    }
    this.away = 0;
    const size = quadSize(card.quad);
    const steady = this.last !== null && card.quad.every((p, i) => Math.hypot(p.x - this.last![i].x, p.y - this.last![i].y) < Math.max(size.width, size.height) * 0.035);
    if (!steady) this.since = now;
    this.last = card.quad;
    const mark = cardMark(frame, card.quad);
    if (this.taken && sameMark(this.taken, mark) > 0.6) return 'taken';
    if (card.area < NEAR_ENOUGH) return 'closer';
    if (!steady || now - this.since < HOLD_MS) return 'hold';
    this.taken = mark;
    return 'shoot';
  }

  /** The user pressed the button: do not take the same card again automatically. */
  pressed(frame: Rgba, card: FoundCard | undefined): void {
    if (card) this.taken = cardMark(frame, card.quad);
  }
}
