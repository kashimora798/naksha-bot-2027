/**
 * Step 2 of the pipeline: picture work, in plain TypeScript with no library, so it runs in
 * a worker and starts instantly. Every function takes and returns raw pixels, which also
 * makes it testable without a browser.
 *
 *   findCards     – where the card(s) or paper are in the photo
 *   warpCard      – cut one out and make it flat, even when shot at an angle
 *   flattenLight  – remove shadows and coloured backgrounds: dark ink on white
 *   textDirection – are the lines of text across or up-and-down?
 *   measureTilt   – small leftover slant, in degrees
 *   sharpness     – is the photo too blurred to read?
 */

export interface Point { x: number; y: number }
/** Corners in order: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Point, Point, Point, Point];

export interface Gray { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> }
export interface Rgba { width: number; height: number; data: Uint8ClampedArray }

export interface FoundCard {
  quad: Quad;
  /** Share of the photo it covers, 0–1. */
  area: number;
  /** 0–1. */
  score: number;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array<ArrayBuffer> {
  const tmp = new Float32Array(w * h); const out = new Float32Array(w * h);
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < h; y += 1) {
    const at = y * w;
    let sum = src[at] * (r + 1);
    for (let i = 1; i <= r; i += 1) sum += src[at + Math.min(i, w - 1)];
    for (let x = 0; x < w; x += 1) {
      tmp[at + x] = sum * norm;
      sum += src[at + Math.min(x + r + 1, w - 1)] - src[at + Math.max(x - r, 0)];
    }
  }
  for (let x = 0; x < w; x += 1) {
    let sum = tmp[x] * (r + 1);
    for (let i = 1; i <= r; i += 1) sum += tmp[Math.min(i, h - 1) * w + x];
    for (let y = 0; y < h; y += 1) {
      out[y * w + x] = sum * norm;
      sum += tmp[Math.min(y + r + 1, h - 1) * w + x] - tmp[Math.max(y - r, 0) * w + x];
    }
  }
  return out;
}

function otsu(values: Float32Array, max: number): number {
  const bins = 128; const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.max(0, Math.floor((v / max) * bins)))] += 1;
  let sum = 0;
  for (let i = 0; i < bins; i += 1) sum += i * hist[i];
  let wB = 0; let sumB = 0; let best = 0; let at = 0;
  for (let i = 0; i < bins; i += 1) {
    wB += hist[i];
    const wF = values.length - wB;
    if (wB === 0 || wF === 0) continue;
    sumB += i * hist[i];
    const between = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (between > best) { best = between; at = i; }
  }
  return ((at + 1) / bins) * max;
}

/** Grow (value 1) or shrink (value 0) the white part of a mask by r pixels. */
function spread(mask: Uint8Array, w: number, h: number, r: number, value: 0 | 1): Uint8Array {
  const pass = (src: Uint8Array, step: number, lineStep: number, length: number, lines: number) => {
    const out = new Uint8Array(src.length);
    for (let l = 0; l < lines; l += 1) {
      let last = -1e9;
      const base = l * lineStep;
      for (let i = 0; i < length; i += 1) {
        if (src[base + i * step] === value) last = i;
        out[base + i * step] = i - last <= r ? value : 1 - value;
      }
      last = 1e9;
      for (let i = length - 1; i >= 0; i -= 1) {
        if (src[base + i * step] === value) last = i;
        if (last - i <= r) out[base + i * step] = value;
      }
    }
    return out;
  };
  return pass(pass(mask, 1, w, w, h), w, 1, h, w);
}

interface Blob2D { size: number; hull: Point[] }

function convexHull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const q of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(p), ...half(p.reverse())];
}

/** Connected white areas, largest first, each with the outline around it. */
function blobs(mask: Uint8Array, w: number, h: number, least: number): Blob2D[] {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const out: Blob2D[] = [];
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let top = 0; let size = 0;
    const left = new Map<number, number>(); const right = new Map<number, number>();
    stack[top++] = start; seen[start] = 1;
    while (top > 0) {
      const i = stack[--top];
      const x = i % w; const y = (i - x) / w;
      size += 1;
      if (!(left.get(y)! <= x)) left.set(y, x);
      if (!(right.get(y)! >= x)) right.set(y, x);
      const go = (n: number) => { if (mask[n] && !seen[n]) { seen[n] = 1; stack[top++] = n; } };
      if (x > 0) go(i - 1);
      if (x < w - 1) go(i + 1);
      if (y > 0) go(i - w);
      if (y < h - 1) go(i + w);
    }
    if (size < least) continue;
    const edge: Point[] = [];
    for (const [y, x] of left) edge.push({ x, y });
    for (const [y, x] of right) edge.push({ x, y });
    out.push({ size, hull: convexHull(edge) });
  }
  return out.sort((a, b) => b.size - a.size);
}

const areaOf = (p: Point[]) => Math.abs(p.reduce((sum, a, i) => {
  const b = p[(i + 1) % p.length];
  return sum + a.x * b.y - b.x * a.y;
}, 0)) / 2;

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The four-sided shape closest around an outline: drop the outline's shortest-effect sides
 * one by one, extending the neighbours, until four are left. Copes with rounded corners.
 */
function toQuad(hull: Point[]): Point[] | null {
  let p = hull;
  if (p.length < 4) return null;
  // Merge nearly straight runs first.
  const size = Math.sqrt(areaOf(p));
  p = p.filter((q, i) => dist(q, p[(i + 1) % p.length]) > size * 0.004);
  while (p.length > 4) {
    let best = Infinity; let at = -1; let corner: Point | null = null;
    for (let i = 0; i < p.length; i += 1) {
      const a = p[(i + p.length - 1) % p.length]; const b = p[i]; const c = p[(i + 1) % p.length]; const d = p[(i + 2) % p.length];
      // Removing side b–c: where do a→b and d→c meet?
      const rx = b.x - a.x; const ry = b.y - a.y; const sx = c.x - d.x; const sy = c.y - d.y;
      const den = rx * sy - ry * sx;
      if (Math.abs(den) < 1e-6) continue;
      const t = ((d.x - a.x) * sy - (d.y - a.y) * sx) / den;
      const u = ((d.x - a.x) * ry - (d.y - a.y) * rx) / den;
      if (t < 1 || u < 1) continue;
      const m = { x: a.x + rx * t, y: a.y + ry * t };
      const added = areaOf([b, m, c]);
      if (added < best) { best = added; at = i; corner = m; }
    }
    if (at < 0 || !corner) return null;
    const next = (at + 1) % p.length;
    const out = p.map((q, i) => (i === at ? corner! : q)).filter((_, i) => i !== next);
    p = out;
  }
  return p.length === 4 ? p : null;
}

function orderCorners(p: Point[]): Quad {
  const cx = p.reduce((s, q) => s + q.x, 0) / 4; const cy = p.reduce((s, q) => s + q.y, 0) / 4;
  const round = [...p].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  let start = 0;
  round.forEach((q, i) => { if (q.x + q.y < round[start].x + round[start].y) start = i; });
  return [0, 1, 2, 3].map(i => round[(start + i) % 4]) as Quad;
}

export function quadSize(q: Quad): { width: number; height: number } {
  return { width: (dist(q[0], q[1]) + dist(q[3], q[2])) / 2, height: (dist(q[0], q[3]) + dist(q[1], q[2])) / 2 };
}

/** How card-like four corners are: straight angles, a sensible shape. 0–1. */
function shapeScore(q: Quad, area: number): number {
  let worst = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = q[(i + 3) % 4]; const b = q[i]; const c = q[(i + 1) % 4];
    const cos = ((a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y)) / (dist(a, b) * dist(c, b) || 1);
    worst = Math.max(worst, Math.abs(cos));
  }
  if (worst > 0.55) return 0;
  const { width, height } = quadSize(q);
  const ratio = Math.max(width, height) / Math.max(1, Math.min(width, height));
  // Cards are 1.59, A4 is 1.41. A small squarish shape is the photo or QR printed on a card.
  const shape = ratio < 1.35 ? (area > 0.3 ? 0.7 : 0) : ratio <= 1.8 ? 1 : ratio <= 2.6 ? 0.75 : 0;
  return shape * (1 - worst * 0.6);
}

// ---------------------------------------------------------------------------
// Finding cards
// ---------------------------------------------------------------------------

/** A straight edge: every point p with p·n = rho, where n points to the brighter (or paler) side. */
interface Line { nx: number; ny: number; rho: number; angle: number; votes: number; layer: number }

interface Layer { gx: Float32Array; gy: Float32Array; strong: number }

function gradients(values: Float32Array, w: number, h: number): Layer {
  const gx = new Float32Array(w * h); const gy = new Float32Array(w * h);
  const all: number[] = [];
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      gx[i] = (values[i + 1] - values[i - 1]) * 2 + values[i + 1 - w] - values[i - 1 - w] + values[i + 1 + w] - values[i - 1 + w];
      gy[i] = (values[i + w] - values[i - w]) * 2 + values[i + w - 1] - values[i - w - 1] + values[i + w + 1] - values[i - w + 1];
      if ((x + y) % 7 === 0) all.push(Math.hypot(gx[i], gy[i]));
    }
  }
  all.sort((a, b) => a - b);
  // A pale card on a pale table has weak edges, so the limit follows the photo.
  const strong = Math.min(60, Math.max(14, all[Math.floor(all.length * 0.8)]));
  return { gx, gy, strong };
}

const ANGLES = 180;

/** Long straight edges, found by voting (Hough). Direction matters: dark-to-bright is not bright-to-dark. */
function findLines(layers: Layer[], w: number, h: number): Line[] {
  const reach = Math.ceil(Math.hypot(w, h)); const bins = reach * 2 + 1;
  const cos = new Float32Array(ANGLES); const sin = new Float32Array(ANGLES);
  for (let a = 0; a < ANGLES; a += 1) { const t = (a / ANGLES) * Math.PI * 2; cos[a] = Math.cos(t); sin[a] = Math.sin(t); }
  const lines: Line[] = [];
  layers.forEach(({ gx, gy, strong }, layer) => {
    const votes = new Float32Array(ANGLES * bins);
    for (let y = 2; y < h - 2; y += 1) {
      for (let x = 2; x < w - 2; x += 1) {
        const i = y * w + x; const m = Math.hypot(gx[i], gy[i]);
        if (m < strong) continue;
        const at = Math.round((Math.atan2(gy[i], gx[i]) / (Math.PI * 2)) * ANGLES);
        for (let d = -3; d <= 3; d += 1) {
          const a = (at + d + ANGLES * 2) % ANGLES;
          votes[a * bins + Math.round(x * cos[a] + y * sin[a]) + reach] += 1;
        }
      }
    }
    const least = Math.min(w, h) * 0.2;
    const peaks: Array<{ a: number; r: number; v: number }> = [];
    for (let a = 0; a < ANGLES; a += 1) {
      for (let r = 1; r < bins - 1; r += 1) {
        const v = votes[a * bins + r - 1] + votes[a * bins + r] + votes[a * bins + r + 1];
        if (v >= least && votes[a * bins + r] >= votes[a * bins + r - 1] && votes[a * bins + r] >= votes[a * bins + r + 1]) peaks.push({ a, r, v });
      }
    }
    peaks.sort((p, q) => q.v - p.v);
    const kept: typeof peaks = [];
    for (const p of peaks) {
      if (kept.length >= 26) break;
      if (kept.some(k => {
        const da = Math.min(Math.abs(k.a - p.a), ANGLES - Math.abs(k.a - p.a));
        return da <= 4 && Math.abs(k.r - p.r) <= 5 + da * 3;
      })) continue;
      kept.push(p);
    }
    for (const p of kept) lines.push({ nx: cos[p.a], ny: sin[p.a], rho: p.r - reach, angle: p.a, votes: p.v, layer });
  });
  return lines;
}

function meet(a: Line, b: Line): Point | null {
  const den = a.nx * b.ny - a.ny * b.nx;
  if (Math.abs(den) < 0.2) return null;
  return { x: (a.rho * b.ny - b.rho * a.ny) / den, y: (a.nx * b.rho - b.nx * a.rho) / den };
}

/** Share of a side that has a real edge under it, all facing the same way. */
function edgeUnder(layer: Layer, w: number, h: number, a: Point, b: Point, inward: Point, from = 0, to = 1, every = 3): number {
  const { gx, gy } = layer; const need = layer.strong * 0.7;
  const length = dist(a, b); const steps = Math.max(10, Math.round((length * (to - from)) / every));
  let hit = 0; let seen = 0;
  for (let i = 0; i < steps; i += 1) {
    const t = from + ((i + 0.5) / steps) * (to - from);
    const px = a.x + (b.x - a.x) * t; const py = a.y + (b.y - a.y) * t;
    if (px < 1 || py < 1 || px > w - 2 || py > h - 2) continue;
    seen += 1;
    for (let o = 0; o <= 4; o += 1) {
      const off = (o & 1 ? -1 : 1) * ((o + 1) >> 1);
      const x = (px + inward.x * off + 0.5) | 0; const y = (py + inward.y * off + 0.5) | 0;
      if (x < 1 || y < 1 || x > w - 2 || y > h - 2) continue;
      if (gx[y * w + x] * inward.x + gy[y * w + x] * inward.y > need) { hit += 1; break; }
    }
  }
  // Sides outside the photo cannot be checked and must not count as found.
  return seen < steps * 0.5 ? 0 : (hit / seen) * (0.5 + 0.5 * (seen / steps));
}

interface SideCheck { layer: number; sign: 1 | -1; share: number }

function sideShare(layer: Layer, w: number, h: number, a: Point, b: Point, dir: Point, length: number): number {
  const share = edgeUnder(layer, w, h, a, b, dir, 0.04, 0.96);
  if (share <= 0.5) return share;
  // An edge that runs on past the corners belongs to a floor tile or a pattern.
  const beyond = Math.min(0.25, 40 / length);
  const more = (edgeUnder(layer, w, h, a, b, dir, -beyond, -0.04) + edgeUnder(layer, w, h, a, b, dir, 1.04, 1 + beyond)) / 2;
  return share - more * 0.35;
}

function checkSide(layers: Layer[], w: number, h: number, a: Point, b: Point, centre: Point): SideCheck {
  const length = dist(a, b) || 1;
  let n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
  if ((centre.x - a.x) * n.x + (centre.y - a.y) * n.y < 0) n = { x: -n.x, y: -n.y };
  let best: SideCheck = { layer: 0, sign: 1, share: 0 };
  layers.forEach((layer, i) => {
    for (const sign of [1, -1] as const) {
      const dir = { x: n.x * sign, y: n.y * sign };
      const share = sideShare(layer, w, h, a, b, dir, length);
      if (share > best.share) best = { layer: i, sign, share };
    }
  });
  return best;
}

/** `on` names the edge each side was built from, which makes checking it much cheaper. */
function scoreQuad(layers: Layer[], w: number, h: number, quad: Quad, on?: Line[]): number {
  const area = areaOf(quad) / (w * h);
  if (area < 0.11 || area > 0.985) return 0;
  const slack = Math.max(w, h) * 0.06;
  if (quad.some(p => p.x < -slack || p.y < -slack || p.x > w + slack || p.y > h + slack)) return 0;
  const shape = shapeScore(quad, area);
  if (shape <= 0) return 0;
  const centre = { x: quad.reduce((s, p) => s + p.x, 0) / 4, y: quad.reduce((s, p) => s + p.y, 0) / 4 };
  const sides: SideCheck[] = [];
  if (on) {
    // A quick look with few samples throws out most shapes.
    let rough = 0;
    for (let i = 0; i < 4; i += 1) {
      const share = edgeUnder(layers[on[i].layer], w, h, quad[i], quad[(i + 1) % 4], { x: on[i].nx, y: on[i].ny }, 0.04, 0.96, 12);
      if (share < 0.15) return 0;
      rough += share;
    }
    if (rough < 2.1) return 0;
    for (let i = 0; i < 4; i += 1) {
      const p = quad[i]; const { nx, ny, layer } = on[i];
      const sign = (centre.x - p.x) * nx + (centre.y - p.y) * ny > 0 ? 1 : -1;
      sides.push({ layer, sign, share: sideShare(layers[layer], w, h, p, quad[(i + 1) % 4], { x: nx, y: ny }, dist(p, quad[(i + 1) % 4]) || 1) });
    }
  } else quad.forEach((p, i) => sides.push(checkSide(layers, w, h, p, quad[(i + 1) % 4], centre)));
  const shares = sides.map(s => s.share).sort((a, b) => a - b);
  if (shares[0] < 0.25 || shares[1] < 0.45) return 0;
  // The same change (brighter inside, or darker inside) on all sides is the mark of one object.
  let agree = 0;
  for (const layer of layers.keys()) for (const sign of [1, -1]) agree = Math.max(agree, sides.filter(s => s.layer === layer && s.sign === sign).length);
  const support = (shares[0] * 1.4 + shares[1] + shares[2] + shares[3]) / 4.4;
  return support * 0.62 + shape * 0.16 + (agree / 4) * 0.12 + Math.min(1, Math.sqrt(area) * 1.6) * 0.1;
}

/**
 * True when a side runs through the paper instead of along its edge. A fold or a line of text
 * can look like an edge, but then the same paper goes on behind it, with more print on it.
 */
export function cutsThroughPrint(lum: Float32Array, pale: Float32Array, soft: Float32Array, w: number, h: number, quad: Quad): boolean {
  const centre = { x: quad.reduce((s, p) => s + p.x, 0) / 4, y: quad.reduce((s, p) => s + p.y, 0) / 4 };
  const middle = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1];
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i]; const b = quad[(i + 1) % 4]; const length = dist(a, b) || 1;
    let n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
    const depth = (centre.x - a.x) * n.x + (centre.y - a.y) * n.y;
    if (depth > 0) n = { x: -n.x, y: -n.y };
    const reach = Math.max(8, Math.abs(depth) * 2 * 0.12);
    let samples = 0; let same = 0; let print = 0;
    for (let k = 0; k < 40; k += 1) {
      const t = 0.05 + (k / 39) * 0.9;
      const px = a.x + (b.x - a.x) * t; const py = a.y + (b.y - a.y) * t;
      const out: number[] = []; const outPale: number[] = []; const inn: number[] = []; const innPale: number[] = [];
      let strokes = 0;
      for (let d = 2.5; d <= reach; d += 1) {
        const x = Math.round(px + n.x * d); const y = Math.round(py + n.y * d);
        if (x >= 0 && y >= 0 && x < w && y < h) {
          const j = y * w + x;
          out.push(lum[j]); outPale.push(pale[j]);
          if (soft[j] - lum[j] > 6) strokes += 1;
        }
        const u = Math.round(px - n.x * d); const v = Math.round(py - n.y * d);
        if (u >= 0 && v >= 0 && u < w && v < h) { inn.push(lum[v * w + u]); innPale.push(pale[v * w + u]); }
      }
      if (out.length < 5 || inn.length < 5) continue;
      samples += 1;
      if (Math.abs(middle(out) - middle(inn)) < 14 && Math.abs(middle(outPale) - middle(innPale)) < 10) { same += 1; if (strokes >= 1) print += 1; }
    }
    if (samples >= 24 && same / samples >= SAME_PAPER && print / samples >= WITH_PRINT) return true;
  }
  return false;
}
const SAME_PAPER = 0.6;
const WITH_PRINT = 0.35;

/** Moves every side onto the strongest edge right next to it, for a tight cut. */
function snapQuad(layers: Layer[], w: number, h: number, quad: Quad): Quad {
  const centre = { x: quad.reduce((s, p) => s + p.x, 0) / 4, y: quad.reduce((s, p) => s + p.y, 0) / 4 };
  const lines = quad.map((a, i) => {
    const b = quad[(i + 1) % 4]; const length = dist(a, b) || 1;
    let n = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
    if ((centre.x - a.x) * n.x + (centre.y - a.y) * n.y < 0) n = { x: -n.x, y: -n.y };
    const { layer, sign } = checkSide(layers, w, h, a, b, centre);
    const { gx, gy, strong } = layers[layer];
    const found: Array<{ t: number; o: number }> = [];
    const steps = Math.round(length / 2);
    for (let k = 0; k < steps; k += 1) {
      const t = 0.06 + (k / steps) * 0.88;
      const px = a.x + (b.x - a.x) * t; const py = a.y + (b.y - a.y) * t;
      let top = strong * 0.7; let at = NaN;
      for (let o = -5; o <= 5; o += 1) {
        const x = Math.round(px + n.x * o); const y = Math.round(py + n.y * o);
        if (x < 1 || y < 1 || x > w - 2 || y > h - 2) continue;
        const v = (gx[y * w + x] * n.x + gy[y * w + x] * n.y) * sign * (1 - Math.abs(o) * 0.04);
        if (v > top) { top = v; at = o; }
      }
      if (!Number.isNaN(at)) found.push({ t: t * length, o: at });
    }
    let slope = 0; let shift = 0;
    let use = found;
    for (let round = 0; round < 3 && use.length >= 8; round += 1) {
      const mt = use.reduce((s, f) => s + f.t, 0) / use.length; const mo = use.reduce((s, f) => s + f.o, 0) / use.length;
      const var_ = use.reduce((s, f) => s + (f.t - mt) ** 2, 0) || 1;
      slope = use.reduce((s, f) => s + (f.t - mt) * (f.o - mo), 0) / var_; shift = mo - slope * mt;
      use = found.filter(f => Math.abs(f.o - (shift + slope * f.t)) < 1.6);
    }
    const p = { x: a.x + n.x * shift, y: a.y + n.y * shift };
    const q = { x: b.x + n.x * (shift + slope * length), y: b.y + n.y * (shift + slope * length) };
    const l = dist(p, q) || 1; const nx = -(q.y - p.y) / l; const ny = (q.x - p.x) / l;
    return { nx, ny, rho: nx * p.x + ny * p.y } as Line;
  });
  const corners = lines.map((l, i) => meet(lines[(i + 3) % 4], l));
  if (corners.some((c, i) => !c || dist(c, quad[i]) > 14)) return quad;
  return corners as Quad;
}

/**
 * Looks for cards or papers in a small copy of the photo (about 400 px on the long side).
 *
 * Works on tables, bedsheets and tiles because it relies on long straight edges that form a
 * card-like shape, not on the colour of the background. When nothing convincing is found it
 * returns nothing and the whole photo is read instead.
 */
export function findCards(image: Rgba, max = 3): FoundCard[] {
  const { width: w, height: h, data } = image;
  const n = w * h;
  const lum = new Float32Array(n); const pale = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i += 1, j += 4) {
    const r = data[j]; const g = data[j + 1]; const b = data[j + 2];
    const hi = Math.max(r, g, b); const lo = Math.min(r, g, b);
    lum[i] = r * 0.299 + g * 0.587 + b * 0.114;
    // Colourfulness, not hue: cards are pale, most cloth and wood is not.
    pale[i] = 255 - (hi - lo);
  }
  const layers = [gradients(boxBlur(lum, w, h, 1), w, h), gradients(boxBlur(pale, w, h, 1), w, h)];
  const pool: FoundCard[] = [];
  const add = (corners: Point[], on?: Line[]) => {
    const score = scoreQuad(layers, w, h, corners as Quad, on);
    if (score >= 0.6) pool.push({ quad: orderCorners(corners), area: areaOf(corners) / n, score });
  };

  // 1. Four straight edges facing each other in pairs.
  const lines = findLines(layers, w, h);
  const pairs: Array<[Line, Line]> = [];
  const shortest = Math.min(w, h) * 0.24;
  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      const a = lines[i]; const b = lines[j];
      const same = a.nx * b.nx + a.ny * b.ny;
      if (Math.abs(same) < 0.93) continue;
      const gap = same > 0 ? Math.abs(a.rho - b.rho) : Math.abs(a.rho + b.rho);
      if (gap >= shortest) pairs.push([a, b]);
    }
  }
  pairs.sort((p, q) => q[0].votes + q[1].votes - p[0].votes - p[1].votes);
  const top = pairs.slice(0, 240);
  for (let i = 0; i < top.length; i += 1) {
    for (let j = i + 1; j < top.length; j += 1) {
      const [a, b] = top[i]; const [c, d] = top[j];
      if (Math.abs(a.nx * c.nx + a.ny * c.ny) > 0.4) continue;
      const corners = [meet(a, c), meet(a, d), meet(b, d), meet(b, c)];
      if (corners.some(p => !p)) continue;
      add(corners as Point[], [a, d, b, c]);
    }
  }

  // 2. Pale or bright areas: catches cards with soft or rounded edges.
  const r = Math.max(2, Math.round(Math.max(w, h) / 60));
  for (const values of [boxBlur(pale, w, h, 2), boxBlur(lum, w, h, 2)]) {
    const limit = otsu(values, 256);
    let mask: Uint8Array = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) mask[i] = values[i] > limit ? 1 : 0;
    mask = spread(spread(mask, w, h, r * 2, 1), w, h, r * 2, 0);
    mask = spread(spread(mask, w, h, r, 0), w, h, r, 1);
    for (const blob of blobs(mask, w, h, n * 0.05).slice(0, 4)) {
      const corners = toQuad(blob.hull);
      if (corners && blob.size > areaOf(corners) * 0.72) add(snapQuad(layers, w, h, orderCorners(corners)));
    }
  }

  // The best shape first; more cards only when they stand apart and look just as real.
  pool.sort((a, b) => b.score - a.score);
  const out: FoundCard[] = [];
  const soft = boxBlur(lum, w, h, 5);
  let checked = 0;
  for (const card of pool) {
    if (out.length >= max || checked >= 60) break;
    if (out.some(o => overlap(o.quad, card.quad) > 0.08)) continue;
    if (out.length > 0 && (card.score < Math.max(0.74, out[0].score - 0.14) || card.area < out[0].area * 0.4 || card.area > out[0].area * 2.5)) continue;
    const quad = snapQuad(layers, w, h, card.quad);
    checked += 1;
    if (cutsThroughPrint(lum, pale, soft, w, h, quad)) continue;
    out.push({ ...card, quad, area: areaOf(quad) / n });
  }
  // Top to bottom, then left to right.
  return out.sort((a, b) => a.quad[0].y - b.quad[0].y || a.quad[0].x - b.quad[0].x);
}

function overlap(a: Quad, b: Quad): number {
  const box = (q: Quad) => ({ x0: Math.min(...q.map(p => p.x)), y0: Math.min(...q.map(p => p.y)), x1: Math.max(...q.map(p => p.x)), y1: Math.max(...q.map(p => p.y)) });
  const p = box(a); const q = box(b);
  const both = Math.max(0, Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0)) * Math.max(0, Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0));
  return both / Math.max(1, Math.min((p.x1 - p.x0) * (p.y1 - p.y0), (q.x1 - q.x0) * (q.y1 - q.y0)));
}

export function scaleQuad(q: Quad, sx: number, sy = sx): Quad {
  return q.map(p => ({ x: p.x * sx, y: p.y * sy })) as Quad;
}

// ---------------------------------------------------------------------------
// Cutting out and flattening
// ---------------------------------------------------------------------------

/** Maps the unit square to a quad (perspective). */
function homography(q: Quad): number[] {
  const [a, b, c, d] = q;
  const dx1 = b.x - c.x; const dx2 = d.x - c.x; const dx3 = a.x - b.x + c.x - d.x;
  const dy1 = b.y - c.y; const dy2 = d.y - c.y; const dy3 = a.y - b.y + c.y - d.y;
  const den = dx1 * dy2 - dx2 * dy1 || 1e-9;
  const g = (dx3 * dy2 - dx2 * dy3) / den; const h = (dx1 * dy3 - dx3 * dy1) / den;
  return [b.x - a.x + g * b.x, d.x - a.x + h * d.x, a.x, b.y - a.y + g * b.y, d.y - a.y + h * d.y, a.y, g, h];
}

/** Cuts a quad out of the photo as a flat rectangle, averaging pixels so small text stays smooth. */
export function warpCard(image: Rgba, quad: Quad, width: number, height: number): Rgba & { data: Uint8ClampedArray<ArrayBuffer> } {
  const { width: w, height: h, data } = image;
  const m = homography(quad);
  const out = new Uint8ClampedArray(width * height * 4);
  const size = quadSize(quad);
  const taps = Math.max(size.width / width, size.height / height) > 1.3 ? 2 : 1;
  const share = 1 / (taps * taps);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let r = 0; let g = 0; let b = 0;
      for (let t = 0; t < taps * taps; t += 1) {
        const u = (x + ((t % taps) + 0.5) / taps) / width; const v = (y + ((t >> (taps - 1)) + 0.5) / taps) / height;
        const den = m[6] * u + m[7] * v + 1;
        let sx = (m[0] * u + m[1] * v + m[2]) / den - 0.5; let sy = (m[3] * u + m[4] * v + m[5]) / den - 0.5;
        sx = sx < 0 ? 0 : sx > w - 1.001 ? w - 1.001 : sx; sy = sy < 0 ? 0 : sy > h - 1.001 ? h - 1.001 : sy;
        const ix = sx | 0; const iy = sy | 0; const fx = sx - ix; const fy = sy - iy;
        const i = (iy * w + ix) * 4; const down = w * 4;
        const w00 = (1 - fx) * (1 - fy); const w10 = fx * (1 - fy); const w01 = (1 - fx) * fy; const w11 = fx * fy;
        r += data[i] * w00 + data[i + 4] * w10 + data[i + down] * w01 + data[i + down + 4] * w11;
        g += data[i + 1] * w00 + data[i + 5] * w10 + data[i + down + 1] * w01 + data[i + down + 5] * w11;
        b += data[i + 2] * w00 + data[i + 6] * w10 + data[i + down + 2] * w01 + data[i + down + 6] * w11;
      }
      const o = (y * width + x) * 4;
      out[o] = r * share; out[o + 1] = g * share; out[o + 2] = b * share; out[o + 3] = 255;
    }
  }
  return { width, height, data: out };
}

/** Even, white background with dark ink: shadows, tints and yellowing are divided out. */
export function flattenLight(image: Rgba): Gray {
  const { width: w, height: h, data } = image;
  const n = w * h;
  const gray = new Uint8ClampedArray(n);
  for (let i = 0, j = 0; i < n; i += 1, j += 4) gray[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;

  // The background changes slowly, so it is worked out on a small copy.
  const f = 8; const sw = Math.max(1, Math.ceil(w / f)); const sh = Math.max(1, Math.ceil(h / f));
  const small = new Float32Array(sw * sh); const count = new Float32Array(sw * sh);
  for (let y = 0; y < h; y += 2) {
    const sy = (y / f) | 0;
    for (let x = 0; x < w; x += 2) { const s = sy * sw + ((x / f) | 0); small[s] += gray[y * w + x]; count[s] += 1; }
  }
  for (let i = 0; i < small.length; i += 1) small[i] /= count[i] || 1;
  const r = Math.max(2, Math.round(Math.max(sw, sh) / 28));
  const bg = boxBlur(boxBlur(small, sw, sh, r), sw, sh, r);
  const out = new Uint8ClampedArray(n);
  for (let y = 0; y < h; y += 1) {
    const gy = Math.max(0, Math.min(sh - 1.001, y / f - 0.5)); const y0 = gy | 0; const fy = gy - y0; const y1 = Math.min(sh - 1, y0 + 1);
    for (let x = 0; x < w; x += 1) {
      const gx = Math.max(0, Math.min(sw - 1.001, x / f - 0.5)); const x0 = gx | 0; const fx = gx - x0; const x1 = Math.min(sw - 1, x0 + 1);
      const b = (bg[y0 * sw + x0] * (1 - fx) + bg[y0 * sw + x1] * fx) * (1 - fy) + (bg[y1 * sw + x0] * (1 - fx) + bg[y1 * sw + x1] * fx) * fy;
      out[y * w + x] = (gray[y * w + x] / Math.max(24, b)) * 235;
    }
  }
  return { width: w, height: h, data: out };
}

export function rotateGray(g: Gray, turns: 1 | 2 | 3): Gray {
  const { width: w, height: h, data } = g;
  const out = new Uint8ClampedArray(w * h);
  if (turns === 2) {
    for (let i = 0, j = w * h - 1; j >= 0; i += 1, j -= 1) out[i] = data[j];
    return { width: w, height: h, data: out };
  }
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const nx = turns === 1 ? h - 1 - y : y; const ny = turns === 1 ? x : w - 1 - x;
      out[ny * h + nx] = data[y * w + x];
    }
  }
  return { width: h, height: w, data: out };
}

/** Cuts out one line of text, enlarged to `height` pixels, with a white edge around it. */
export function cutStrip(g: Gray, box: { x0: number; y0: number; x1: number; y1: number }, height: number): { image: Gray; x: number; scale: number } | null {
  const lineHeight = box.y1 - box.y0;
  const x0 = Math.max(0, Math.floor(box.x0 - lineHeight * 0.35)); const x1 = Math.min(g.width, Math.ceil(box.x1 + lineHeight * 0.35));
  const y0 = Math.max(0, Math.floor(box.y0 - lineHeight * 0.32)); const y1 = Math.min(g.height, Math.ceil(box.y1 + lineHeight * 0.32));
  if (x1 - x0 < 8 || y1 - y0 < 8) return null;
  const edge = 14;
  const scale = Math.min(height / (y1 - y0), 2400 / (x1 - x0));
  return { image: enlarge(g, { x0, x1, y0, y1 }, scale, edge), x: x0 - edge / scale, scale };
}

/** A part of the picture at another size, with a light border around it. The box must lie inside the picture. */
export function enlarge(g: Gray, box: { x0: number; y0: number; x1: number; y1: number }, scale: number, edge = 14): Gray {
  const { x0, x1, y0, y1 } = box;
  const w = Math.max(8, Math.round((x1 - x0) * scale)); const h = Math.max(8, Math.round((y1 - y0) * scale));
  const image: Gray = { width: w + edge * 2, height: h + edge * 2, data: new Uint8ClampedArray((w + edge * 2) * (h + edge * 2)).fill(245) };
  // Cubic weights keep letters crisp when they are enlarged.
  const weights = (n: number, from: number, to: number) => Array.from({ length: n }, (_, i) => {
    const at = from + (i + 0.5) / scale - 0.5; const base = Math.floor(at); const t = at - base;
    const w4 = [-0.5 * t ** 3 + t ** 2 - 0.5 * t, 1.5 * t ** 3 - 2.5 * t ** 2 + 1, -1.5 * t ** 3 + 2 * t ** 2 + 0.5 * t, 0.5 * t ** 3 - 0.5 * t ** 2];
    return { w4, at: [-1, 0, 1, 2].map(d => Math.max(from, Math.min(to - 1, base + d))) };
  });
  const wx = weights(w, x0, x1); const wy = weights(h, y0, y1);
  const rows = new Float32Array(w * (y1 - y0));
  for (let y = y0; y < y1; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const { w4, at } = wx[x]; const r = y * g.width;
      rows[(y - y0) * w + x] = g.data[r + at[0]] * w4[0] + g.data[r + at[1]] * w4[1] + g.data[r + at[2]] * w4[2] + g.data[r + at[3]] * w4[3];
    }
  }
  for (let y = 0; y < h; y += 1) {
    const { w4, at } = wy[y];
    for (let x = 0; x < w; x += 1) {
      image.data[(y + edge) * image.width + x + edge] = rows[(at[0] - y0) * w + x] * w4[0] + rows[(at[1] - y0) * w + x] * w4[1]
        + rows[(at[2] - y0) * w + x] * w4[2] + rows[(at[3] - y0) * w + x] * w4[3];
    }
  }
  return image;
}

// ---------------------------------------------------------------------------
// Measuring
// ---------------------------------------------------------------------------

/** Small map of where the ink is. */
function inkMap(g: Gray, target: number): { w: number; h: number; ink: Float32Array } {
  const f = Math.max(1, Math.floor(Math.max(g.width, g.height) / target));
  const w = Math.floor(g.width / f); const h = Math.floor(g.height / f);
  const ink = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let dark = 255;
      for (let dy = 0; dy < f; dy += 2) for (let dx = 0; dx < f; dx += 2) dark = Math.min(dark, g.data[(y * f + dy) * g.width + x * f + dx]);
      ink[y * w + x] = dark < 150 ? 1 : 0;
    }
  }
  return { w, h, ink };
}

/** The dark points only: most of a page is empty, so this makes every measuring round several times faster. */
function inkPoints(w: number, h: number, ink: Float32Array): Int16Array {
  const out: number[] = [];
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (ink[y * w + x]) out.push(x, y);
  return Int16Array.from(out);
}

/** Variation between neighbouring rows of ink: high when lines of text run along the rows. */
function lineContrast(w: number, h: number, points: Int16Array, degrees: number): number {
  const slope = Math.tan((degrees * Math.PI) / 180);
  const rows = new Float32Array(h);
  for (let i = 0; i < points.length; i += 2) {
    const y = Math.round(points[i + 1] - (points[i] - w / 2) * slope);
    if (y >= 0 && y < h) rows[y] += 1;
  }
  let change = 0; let total = 0;
  for (let y = 1; y < h; y += 1) { change += (rows[y] - rows[y - 1]) ** 2; total += rows[y]; }
  return change / Math.max(1, total);
}

interface Letter { x: number; y: number; x0: number; x1: number; y0: number; y1: number; size: number }

/** Separate dark shapes about the size of a letter. */
function findLetters(g: Gray, darkerThan: number): Letter[] {
  const { width: w, height: h, data } = g;
  const seen = new Uint8Array(w * h); const stack = new Int32Array(w * h);
  const largest = Math.max(w, h) * 0.06;
  const out: Letter[] = [];
  for (let start = 0; start < data.length; start += 1) {
    if (seen[start] || data[start] >= darkerThan) continue;
    let top = 0; let count = 0; let x0 = w; let x1 = 0; let y0 = h; let y1 = 0;
    const go = (i: number) => { if (!seen[i] && data[i] < darkerThan) { seen[i] = 1; stack[top++] = i; } };
    go(start);
    while (top > 0) {
      const i = stack[--top]; const x = i % w; const y = (i - x) / w;
      count += 1;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0) go(i - 1);
      if (x < w - 1) go(i + 1);
      if (y > 0) go(i - w);
      if (y < h - 1) go(i + w);
    }
    const bw = x1 - x0 + 1; const bh = y1 - y0 + 1; const size = Math.max(bw, bh);
    if (size < 6 || size > largest || count < 10 || Math.min(bw, bh) < 2) continue;
    out.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, x0, x1, y0, y1, size });
  }
  return out;
}

/** How many letters have their nearest neighbour beside them, and how many above or below. */
function neighbours(letters: Letter[]): { across: number; down: number } {
  const cell = 40;
  const grid = new Map<number, number[]>();
  const at = (cx: number, cy: number) => cy * 4096 + cx;
  letters.forEach((l, i) => {
    const key = at((l.x / cell) | 0, (l.y / cell) | 0);
    const list = grid.get(key);
    if (list) list.push(i); else grid.set(key, [i]);
  });
  let across = 0; let down = 0;
  letters.forEach((l, i) => {
    let best = Infinity; let near: Letter | null = null;
    const cx = (l.x / cell) | 0; const cy = (l.y / cell) | 0;
    for (let gy = Math.max(0, cy - 2); gy <= cy + 2; gy += 1) {
      for (let gx = Math.max(0, cx - 2); gx <= cx + 2; gx += 1) {
        for (const j of grid.get(at(gx, gy)) ?? []) {
          const o = letters[j];
          if (j === i || o.size > l.size * 2 || o.size < l.size * 0.5) continue;
          const gap = Math.hypot(Math.max(0, o.x0 - l.x1, l.x0 - o.x1), Math.max(0, o.y0 - l.y1, l.y0 - o.y1));
          const d = gap + Math.hypot(o.x - l.x, o.y - l.y) * 0.25;
          if (d < best) { best = d; near = o; }
        }
      }
    }
    if (!near) return;
    const dx = Math.abs(near.x - l.x); const dy = Math.abs(near.y - l.y);
    if (dy < dx * 0.36) across += 1; else if (dx < dy * 0.36) down += 1;
  });
  return { across, down };
}

/**
 * 'across' for normal text, 'down' when the picture lies on its side.
 *
 * Letters stand closer to the next letter than to the next line, so the nearest neighbour of
 * most letters shows which way the lines run. This holds on creased paper and typewriter print,
 * where adding up the ink of whole rows does not.
 */
export function textDirection(g: Gray): 'across' | 'down' {
  // Worn printer ribbons leave pale grey letters: look again for those when there are few dark ones.
  for (const darkerThan of [140, 190]) {
    const { across, down } = neighbours(findLetters(g, darkerThan));
    if (across + down >= 40 && Math.max(across, down) > Math.min(across, down) * 1.3) return down > across ? 'down' : 'across';
  }
  const { w, h, ink } = inkMap(g, 420);
  const side = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) side[x * h + y] = ink[y * w + x];
  // The per-ink score depends on line length, so compare per pixel of width.
  const across = lineContrast(w, h, inkPoints(w, h, ink), 0) / w; const down = lineContrast(h, w, inkPoints(h, w, side), 0) / h;
  return down > across * 1.15 ? 'down' : 'across';
}

/** Higher when the lines of text run level in both halves. For comparing two cuts of one card. */
export function levelness(g: Gray): number {
  const { w, h, ink } = inkMap(g, 520);
  const half = h >> 1;
  return Math.sqrt(lineContrast(w, half, inkPoints(w, half, ink), 0) * lineContrast(w, half, inkPoints(w, half, ink.subarray(half * w)), 0));
}

/** Slant of the text lines in degrees, between -12 and 12. Positive means falling to the right. */
export function measureTilt(g: Gray): number {
  const { w, h, ink } = inkMap(g, 520);
  const points = inkPoints(w, h, ink);
  let best = 0; let top = lineContrast(w, h, points, 0) * 1.05;
  const look = (from: number, to: number, step: number) => {
    for (let a = from; a <= to + 1e-6; a += step) {
      const c = lineContrast(w, h, points, a);
      if (c > top) { top = c; best = a; }
    }
  };
  look(-12, 12, 1);
  look(best - 0.75, best + 0.75, 0.25);
  return best;
}

/** Edge crispness of the ink. Below BLURRY_BELOW small print cannot be read. */
export function sharpness(g: Gray): number {
  const { width: w, height: h, data } = g;
  let sum = 0; let count = 0;
  for (let y = 2; y < h - 2; y += 2) {
    for (let x = 2; x < w - 2; x += 1) {
      const i = y * w + x;
      const wide = Math.abs(data[i + 2] - data[i - 2]);
      if (wide < 40) continue;
      // How much of the change happens within one pixel?
      sum += Math.max(Math.abs(data[i + 1] - data[i]), Math.abs(data[i] - data[i - 1])) / wide;
      count += 1;
    }
  }
  return count < 200 ? 0 : sum / count;
}
export const BLURRY_BELOW = 0.3;
