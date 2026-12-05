/**
 * Mi Note X10 — Motor Profesional de Tinta Digital (ink-engine-pro.mjs)
 * Pure ESM, zero dependencies, 100% compatible with mi-note-v1 & 1000x1400 A5 coordinates.
 *
 * Architecture — STRICT 3-LAYER SEPARATION:
 *  1. originalInk    : Strictly immutable (deep-frozen) raw X10 / touch coordinates.
 *  2. visualInk      : Adaptive pressure width, Catmull-Rom -> cubic Bézier path cache,
 *                      spatial tile/grid index, incremental dirty-rect rendering, zoom/pan viewport.
 *  3. recognitionInk : Independent normalized stroke feed for OCR/Math engines.
 */

export const INK_PAGE_WIDTH = 1000;
export const INK_PAGE_HEIGHT = 1400;
export const DEFAULT_TILE_SIZE = 64;

const IDENTITY_MATRIX = Object.freeze([1, 0, 0, 1, 0, 0]);

// ---------------------------------------------------------------------------
// Utility helpers
// ---------------------------------------------------------------------------

function generateId(prefix = 'stk') {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (!Object.isFrozen(obj)) Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function dist2(ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  return dx * dx + dy * dy;
}

export function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function segmentsIntersect(a1x, a1y, a2x, a2y, b1x, b1y, b2x, b2y) {
  const ccw = (px, py, qx, qy, rx, ry) => (ry - py) * (qx - px) > (qy - py) * (rx - px);
  return (
    ccw(a1x, a1y, b1x, b1y, b2x, b2y) !== ccw(a2x, a2y, b1x, b1y, b2x, b2y) &&
    ccw(a1x, a1y, a2x, a2y, b1x, b1y) !== ccw(a1x, a1y, a2x, a2y, b2x, b2y)
  );
}

// ---------------------------------------------------------------------------
// 2D Affine Matrix math [a, b, c, d, e, f]
//   x' = a*x + c*y + e
//   y' = b*x + d*y + f
// ---------------------------------------------------------------------------

export function multiplyMatrices(m1, m2) {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

export function createAffineMatrix({
  tx = 0,
  ty = 0,
  dx,
  dy,
  scaleX,
  scaleY,
  scale = 1,
  rotation = 0,
  angle,
  pivotX = 0,
  pivotY = 0,
} = {}) {
  const shiftX = Number.isFinite(dx) ? dx : tx;
  const shiftY = Number.isFinite(dy) ? dy : ty;
  const sx = Number.isFinite(scaleX) ? scaleX : scale;
  const sy = Number.isFinite(scaleY) ? scaleY : scale;
  const rad = Number.isFinite(angle) ? angle : rotation;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  // Translate(-pivot) -> Scale -> Rotate -> Translate(+pivot + shift)
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  const e = pivotX + shiftX - (a * pivotX + c * pivotY);
  const f = pivotY + shiftY - (b * pivotX + d * pivotY);
  return [a, b, c, d, e, f];
}

export function applyMatrixToPoint(pt, m) {
  const x = m[0] * pt[0] + m[2] * pt[1] + m[4];
  const y = m[1] * pt[0] + m[3] * pt[1] + m[5];
  if (pt.length > 3) return [x, y, pt[2], pt[3]];
  if (pt.length === 3) return [x, y, pt[2]];
  return [x, y, 0.5];
}

function isIdentityMatrix(m) {
  if (!m) return true;
  return (
    Math.abs(m[0] - 1) < 1e-9 &&
    Math.abs(m[1]) < 1e-9 &&
    Math.abs(m[2]) < 1e-9 &&
    Math.abs(m[3] - 1) < 1e-9 &&
    Math.abs(m[4]) < 1e-9 &&
    Math.abs(m[5]) < 1e-9
  );
}

// ---------------------------------------------------------------------------
// LAYER 1: originalInk (strictly immutable raw X10 / touch coordinates)
// ---------------------------------------------------------------------------

/**
 * Creates a strictly immutable original stroke record.
 * Compatible with mi-note-v1 strokes ({ id, color, width, pts, x10 }).
 */
export function createOriginalStroke(input) {
  if (!input || !Array.isArray(input.pts) || input.pts.length === 0) {
    throw new TypeError('Stroke must contain a non-empty pts array.');
  }
  const id = typeof input.id === 'string' && input.id.length > 0 ? input.id : generateId('stk');
  const color = typeof input.color === 'string' ? input.color : '#111827';
  const width = Number.isFinite(Number(input.width)) && Number(input.width) > 0 ? Number(input.width) : 2.5;
  const source = input.source || (input.x10 ? 'x10' : 'pen');

  const frozenPts = input.pts.map((pt) => {
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    const p = Number.isFinite(Number(pt[2])) ? clamp(Number(pt[2]), 0.05, 1) : 0.5;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new TypeError('Stroke point coordinates must be finite numbers.');
    }
    if (pt.length > 3 && Number.isFinite(Number(pt[3]))) {
      return Object.freeze([x, y, p, Number(pt[3])]);
    }
    return Object.freeze([x, y, p]);
  });

  const record = {
    id,
    source,
    color,
    width,
    pts: Object.freeze(frozenPts),
    createdAt: input.createdAt || new Date().toISOString(),
  };

  if (input.x10 && typeof input.x10 === 'object') {
    record.x10 = deepFreeze(JSON.parse(JSON.stringify(input.x10)));
  }

  return Object.freeze(record);
}

export class OriginalInkLayer {
  #store = new Map();

  add(strokeInput) {
    const frozen = Object.isFrozen(strokeInput) && strokeInput.pts && Object.isFrozen(strokeInput.pts)
      ? strokeInput
      : createOriginalStroke(strokeInput);
    if (this.#store.has(frozen.id)) {
      throw new Error(`Original stroke "${frozen.id}" already exists and is immutable.`);
    }
    this.#store.set(frozen.id, frozen);
    return frozen;
  }

  get(id) {
    return this.#store.get(id) || null;
  }

  has(id) {
    return this.#store.has(id);
  }

  get size() {
    return this.#store.size;
  }

  all() {
    return Array.from(this.#store.values());
  }

  /**
   * Verifies that every stored original stroke and its point arrays remain frozen.
   */
  verifyImmutability() {
    for (const s of this.#store.values()) {
      if (!Object.isFrozen(s) || !Object.isFrozen(s.pts)) return false;
      for (const pt of s.pts) {
        if (!Object.isFrozen(pt)) return false;
      }
      if (s.x10 && !Object.isFrozen(s.x10)) return false;
    }
    return true;
  }
}

// ---------------------------------------------------------------------------
// LAYER 2: visualInk (pressure width, Bézier cache, spatial index, dirty rects, viewport)
// ---------------------------------------------------------------------------

/**
 * Adaptive pressure + velocity width computation for natural ink feel.
 */
export function computeAdaptiveWidth(baseWidth, pressure = 0.5, velocity = 0, options = {}) {
  const {
    minFactor = 0.38,
    maxFactor = 1.28,
    pressureGamma = 0.85,
    velocityWeight = 0.18,
    taper = 1,
  } = options;
  const w = Math.max(0.5, Number(baseWidth) || 2.5);
  const p = clamp(Number.isFinite(pressure) ? pressure : 0.5, 0.05, 1);
  const curvedP = Math.pow(p, pressureGamma);
  const velPenalty = clamp(velocity / 45, 0, 1) * velocityWeight;
  const factor = clamp(minFactor + (maxFactor - minFactor) * curvedP - velPenalty, minFactor, maxFactor);
  return Math.max(0.4, w * factor * clamp(taper, 0.25, 1));
}

/**
 * Converts a polyline of points [[x,y,p,t?], ...] into smooth Catmull-Rom -> cubic Bézier segments.
 * Each segment: { p0, cp1, cp2, p3, width }
 */
export function catmullRomToCubicBezier(pts, options = {}) {
  const tension = Number.isFinite(options.tension) ? options.tension : 0.5;
  const baseWidth = Number(options.baseWidth) || 2.5;
  const n = pts.length;
  if (n === 0) return [];
  if (n === 1) {
    const p0 = pts[0];
    return [
      {
        dot: true,
        x: p0[0],
        y: p0[1],
        radius: computeAdaptiveWidth(baseWidth, p0[2], 0, options) / 2,
      },
    ];
  }

  const segments = [];
  const scale = tension / 3;
  let prevWidth = computeAdaptiveWidth(baseWidth, pts[0][2], 0, options);

  for (let i = 0; i < n - 1; i++) {
    const pm1 = pts[i > 0 ? i - 1 : i];
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const p2 = pts[i + 2 < n ? i + 2 : i + 1];

    const cp1x = p0[0] + (p1[0] - pm1[0]) * scale;
    const cp1y = p0[1] + (p1[1] - pm1[1]) * scale;
    const cp2x = p1[0] - (p2[0] - p0[0]) * scale;
    const cp2y = p1[1] - (p2[1] - p0[1]) * scale;

    const segDist = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const dt = p0.length > 3 && p1.length > 3 ? Math.max(1, p1[3] - p0[3]) : 16;
    const velocity = (segDist / dt) * 16;
    const avgPressure = ((p0[2] ?? 0.5) + (p1[2] ?? 0.5)) / 2;

    // Subtle start/end taper for calligraphic polish
    const taper = i === 0 || i === n - 2 ? 0.82 : 1;
    const rawW = computeAdaptiveWidth(baseWidth, avgPressure, velocity, { ...options, taper });
    const smoothW = prevWidth * 0.35 + rawW * 0.65;
    prevWidth = smoothW;

    segments.push({
      p0: [p0[0], p0[1]],
      cp1: [cp1x, cp1y],
      cp2: [cp2x, cp2y],
      p3: [p1[0], p1[1]],
      width: smoothW,
    });
  }

  return segments;
}

export function computeStrokeBBox(pts, padding = 4) {
  if (!pts || pts.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0];
    const y = pts[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return {
    minX: minX - padding,
    minY: minY - padding,
    maxX: maxX + padding,
    maxY: maxY + padding,
  };
}

export function rectsIntersect(a, b) {
  if (!a || !b) return false;
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

/**
 * Spatial tile/grid index for fast lookup across thousands of strokes.
 */
export class SpatialTileIndex {
  constructor({ width = INK_PAGE_WIDTH, height = INK_PAGE_HEIGHT, tileSize = DEFAULT_TILE_SIZE } = {}) {
    this.width = width;
    this.height = height;
    this.tileSize = Math.max(8, tileSize);
    this.cols = Math.ceil(width / this.tileSize);
    this.rows = Math.ceil(height / this.tileSize);
    this.cells = new Map(); // cellKey -> Set<strokeId>
    this.entryCells = new Map(); // strokeId -> { bbox, keys: number[] }
  }

  #cellCoords(bbox) {
    const c0 = clamp(Math.floor(bbox.minX / this.tileSize), 0, this.cols - 1);
    const c1 = clamp(Math.floor(bbox.maxX / this.tileSize), 0, this.cols - 1);
    const r0 = clamp(Math.floor(bbox.minY / this.tileSize), 0, this.rows - 1);
    const r1 = clamp(Math.floor(bbox.maxY / this.tileSize), 0, this.rows - 1);
    return { c0, c1, r0, r1 };
  }

  insert(id, bbox) {
    if (!bbox) return;
    if (this.entryCells.has(id)) this.remove(id);
    const { c0, c1, r0, r1 } = this.#cellCoords(bbox);
    const keys = [];
    for (let r = r0; r <= r1; r++) {
      const rowOffset = r * this.cols;
      for (let c = c0; c <= c1; c++) {
        const key = rowOffset + c;
        keys.push(key);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = new Set();
          this.cells.set(key, bucket);
        }
        bucket.add(id);
      }
    }
    this.entryCells.set(id, { bbox, keys });
  }

  remove(id) {
    const entry = this.entryCells.get(id);
    if (!entry) return false;
    for (let i = 0; i < entry.keys.length; i++) {
      const key = entry.keys[i];
      const bucket = this.cells.get(key);
      if (bucket) {
        bucket.delete(id);
        if (bucket.size === 0) this.cells.delete(key);
      }
    }
    this.entryCells.delete(id);
    return true;
  }

  update(id, bbox) {
    this.remove(id);
    this.insert(id, bbox);
  }

  queryRect(rect) {
    if (!rect) return [];
    const { c0, c1, r0, r1 } = this.#cellCoords(rect);
    const seen = new Set();
    const results = [];
    for (let r = r0; r <= r1; r++) {
      const rowOffset = r * this.cols;
      for (let c = c0; c <= c1; c++) {
        const bucket = this.cells.get(rowOffset + c);
        if (!bucket) continue;
        for (const id of bucket) {
          if (seen.has(id)) continue;
          seen.add(id);
          const entry = this.entryCells.get(id);
          if (entry && rectsIntersect(entry.bbox, rect)) {
            results.push(id);
          }
        }
      }
    }
    return results;
  }

  queryPoint(x, y, radius = 0) {
    return this.queryRect({
      minX: x - radius,
      minY: y - radius,
      maxX: x + radius,
      maxY: y + radius,
    });
  }

  clear() {
    this.cells.clear();
    this.entryCells.clear();
  }

  get size() {
    return this.entryCells.size;
  }
}

/**
 * Incremental dirty-rect tracker for minimal redraws.
 */
export class DirtyRectTracker {
  constructor({ width = INK_PAGE_WIDTH, height = INK_PAGE_HEIGHT } = {}) {
    this.width = width;
    this.height = height;
    this.dirtyRect = null;
  }

  markDirty(rect, padding = 2) {
    if (!rect) return;
    const clamped = {
      minX: clamp(Math.floor(rect.minX - padding), 0, this.width),
      minY: clamp(Math.floor(rect.minY - padding), 0, this.height),
      maxX: clamp(Math.ceil(rect.maxX + padding), 0, this.width),
      maxY: clamp(Math.ceil(rect.maxY + padding), 0, this.height),
    };
    if (clamped.maxX <= clamped.minX || clamped.maxY <= clamped.minY) return;
    if (!this.dirtyRect) {
      this.dirtyRect = clamped;
    } else {
      this.dirtyRect = {
        minX: Math.min(this.dirtyRect.minX, clamped.minX),
        minY: Math.min(this.dirtyRect.minY, clamped.minY),
        maxX: Math.max(this.dirtyRect.maxX, clamped.maxX),
        maxY: Math.max(this.dirtyRect.maxY, clamped.maxY),
      };
    }
  }

  markFullDirty() {
    this.dirtyRect = { minX: 0, minY: 0, maxX: this.width, maxY: this.height };
  }

  hasDirty() {
    return this.dirtyRect !== null;
  }

  consume() {
    const rect = this.dirtyRect;
    this.dirtyRect = null;
    return rect;
  }
}

/**
 * Zoom & pan viewport math for the 1000x1400 A5 page.
 */
export class ViewportTransform {
  constructor({
    pageWidth = INK_PAGE_WIDTH,
    pageHeight = INK_PAGE_HEIGHT,
    minZoom = 0.25,
    maxZoom = 8.0,
  } = {}) {
    this.pageWidth = pageWidth;
    this.pageHeight = pageHeight;
    this.minZoom = minZoom;
    this.maxZoom = maxZoom;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
  }

  pageToScreen(px, py) {
    return [px * this.zoom + this.panX, py * this.zoom + this.panY];
  }

  screenToPage(sx, sy) {
    return [(sx - this.panX) / this.zoom, (sy - this.panY) / this.zoom];
  }

  panBy(dx, dy) {
    this.panX += dx;
    this.panY += dy;
    return this;
  }

  zoomAt(screenX, screenY, factor) {
    const nextZoom = clamp(this.zoom * factor, this.minZoom, this.maxZoom);
    const [pageX, pageY] = this.screenToPage(screenX, screenY);
    this.zoom = nextZoom;
    this.panX = screenX - pageX * this.zoom;
    this.panY = screenY - pageY * this.zoom;
    return this;
  }

  fitToViewport(viewportWidth, viewportHeight, margin = 0) {
    const availW = Math.max(1, viewportWidth - margin * 2);
    const availH = Math.max(1, viewportHeight - margin * 2);
    this.zoom = clamp(Math.min(availW / this.pageWidth, availH / this.pageHeight), this.minZoom, this.maxZoom);
    this.panX = (viewportWidth - this.pageWidth * this.zoom) / 2;
    this.panY = (viewportHeight - this.pageHeight * this.zoom) / 2;
    return this;
  }

  getVisiblePageRect(viewportWidth, viewportHeight) {
    const [x0, y0] = this.screenToPage(0, 0);
    const [x1, y1] = this.screenToPage(viewportWidth, viewportHeight);
    return {
      minX: clamp(Math.min(x0, x1), 0, this.pageWidth),
      minY: clamp(Math.min(y0, y1), 0, this.pageHeight),
      maxX: clamp(Math.max(x0, x1), 0, this.pageWidth),
      maxY: clamp(Math.max(y0, y1), 0, this.pageHeight),
    };
  }

  getCanvasMatrix(dpr = 1) {
    return [this.zoom * dpr, 0, 0, this.zoom * dpr, this.panX * dpr, this.panY * dpr];
  }
}

// ---------------------------------------------------------------------------
// LAYER 3: recognitionInk (independent normalized feed for OCR / Math)
// ---------------------------------------------------------------------------

/**
 * Resamples a stroke at uniform arc-length intervals without mutating input.
 */
export function resampleStrokePoints(pts, spacing = 6) {
  if (!pts || pts.length <= 1) return pts ? pts.map((p) => [p[0], p[1]]) : [];
  const step = Math.max(1, spacing);
  const out = [[pts[0][0], pts[0][1]]];
  let accum = 0;
  let prevX = pts[0][0];
  let prevY = pts[0][1];

  for (let i = 1; i < pts.length; i++) {
    let curX = pts[i][0];
    let curY = pts[i][1];
    let segLen = Math.hypot(curX - prevX, curY - prevY);
    if (segLen < 1e-6) continue;

    while (accum + segLen >= step) {
      const remain = step - accum;
      const t = remain / segLen;
      const nx = prevX + t * (curX - prevX);
      const ny = prevY + t * (curY - prevY);
      out.push([nx, ny]);
      prevX = nx;
      prevY = ny;
      segLen = Math.hypot(curX - prevX, curY - prevY);
      accum = 0;
    }
    accum += segLen;
    prevX = curX;
    prevY = curY;
  }

  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > step * 0.25) {
    out.push([last[0], last[1]]);
  }
  return out;
}

/**
 * Builds an independent recognition feed from active strokes.
 * Completely decoupled from visualInk smoothing/widths/colors.
 */
export function buildRecognitionFeed(strokes, options = {}) {
  const {
    resampleSpacing = 6,
    normalize = false,
    orientation = 'portrait',
    pageWidth = INK_PAGE_WIDTH,
    pageHeight = INK_PAGE_HEIGHT,
  } = options;

  const rotatePt = (pt) => {
    const [x, y] = pt;
    if (orientation === 'landscape-cw') return [pageHeight - y, x];
    if (orientation === 'landscape-ccw') return [y, pageWidth - x];
    return [x, y];
  };

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const rawList = strokes.map((s) => {
    const rotated = (s.pts || []).map(rotatePt);
    const resampled = resampleSpacing > 0 ? resampleStrokePoints(rotated, resampleSpacing) : rotated;
    for (let i = 0; i < resampled.length; i++) {
      const [x, y] = resampled[i];
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    return {
      id: s.id,
      originalStrokeId: s.originalStrokeId || s.id,
      pts: resampled,
    };
  });

  if (!normalize || rawList.length === 0) {
    return {
      orientation,
      normalized: false,
      bounds: rawList.length ? { minX, minY, maxX, maxY } : null,
      strokes: rawList,
    };
  }

  const span = Math.max(1e-6, Math.max(maxX - minX, maxY - minY));
  const normStrokes = rawList.map((s) => ({
    id: s.id,
    originalStrokeId: s.originalStrokeId,
    pts: s.pts.map(([x, y]) => [(x - minX) / span, (y - minY) / span]),
  }));

  return {
    orientation,
    normalized: true,
    bounds: { minX, minY, maxX, maxY },
    strokes: normStrokes,
  };
}

// ---------------------------------------------------------------------------
// Lasso selection
// ---------------------------------------------------------------------------

export function pointInPolygon(x, y, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Selects strokes enclosed or intersected by a lasso polygon [[x,y], ...].
 * @param {Array} strokes - Strokes with { id, pts }
 * @param {Array<[number, number]>} polygon - Closed or open lasso polygon vertices
 * @param {Object} options - { mode: 'majority'|'intersect'|'contain', minRatio: 0.5 }
 */
export function selectStrokesByLasso(strokes, polygon, options = {}) {
  if (!Array.isArray(strokes) || !Array.isArray(polygon) || polygon.length < 3) {
    return [];
  }
  const mode = options.mode || 'majority';
  const minRatio = Number.isFinite(options.minRatio) ? options.minRatio : 0.5;
  const polyBBox = computeStrokeBBox(polygon, 0);
  if (!polyBBox) return [];

  const selectedIds = [];
  for (let sIdx = 0; sIdx < strokes.length; sIdx++) {
    const stroke = strokes[sIdx];
    const pts = stroke.pts;
    if (!pts || pts.length === 0) continue;

    const sBBox = stroke.bbox || computeStrokeBBox(pts, 0);
    if (!rectsIntersect(sBBox, polyBBox)) continue;

    let insideCount = 0;
    for (let i = 0; i < pts.length; i++) {
      if (pointInPolygon(pts[i][0], pts[i][1], polygon)) {
        insideCount++;
      }
    }

    if (mode === 'contain') {
      if (insideCount === pts.length) selectedIds.push(stroke.id);
    } else if (mode === 'intersect') {
      if (insideCount > 0) {
        selectedIds.push(stroke.id);
      } else {
        // Check segment-vs-polygon-edge intersection
        let crossed = false;
        for (let i = 1; i < pts.length && !crossed; i++) {
          const a = pts[i - 1];
          const b = pts[i];
          for (let j = 0, k = polygon.length - 1; j < polygon.length; k = j++) {
            if (segmentsIntersect(a[0], a[1], b[0], b[1], polygon[k][0], polygon[k][1], polygon[j][0], polygon[j][1])) {
              crossed = true;
              break;
            }
          }
        }
        if (crossed) selectedIds.push(stroke.id);
      }
    } else {
      // 'majority'
      if (insideCount / pts.length >= minRatio) {
        selectedIds.push(stroke.id);
      }
    }
  }
  return selectedIds;
}

// ---------------------------------------------------------------------------
// Delta-compressed Undo/Redo History Stack
// ---------------------------------------------------------------------------

export class DeltaHistoryStack {
  constructor({ maxDepth = 200 } = {}) {
    this.maxDepth = Math.max(1, maxDepth);
    this.undoStack = [];
    this.redoStack = [];
  }

  push(delta) {
    this.undoStack.push(delta);
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  popUndo() {
    if (this.undoStack.length === 0) return null;
    const delta = this.undoStack.pop();
    this.redoStack.push(delta);
    return delta;
  }

  popRedo() {
    if (this.redoStack.length === 0) return null;
    const delta = this.redoStack.pop();
    this.undoStack.push(delta);
    return delta;
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  getStats() {
    const undoBytes = JSON.stringify(this.undoStack).length;
    const redoBytes = JSON.stringify(this.redoStack).length;
    return {
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      estimatedBytes: undoBytes + redoBytes,
    };
  }
}

// ---------------------------------------------------------------------------
// Main Engine: InkEnginePro
// ---------------------------------------------------------------------------

export class InkEnginePro {
  constructor(options = {}) {
    this.width = options.width || INK_PAGE_WIDTH;
    this.height = options.height || INK_PAGE_HEIGHT;
    this.tileSize = options.tileSize || DEFAULT_TILE_SIZE;

    // Layer 1: strictly immutable raw strokes
    this.originalInk = new OriginalInkLayer();

    // Active stroke descriptors (non-destructive references to originalInk + optional slice & affine matrix)
    // id -> { id, originalStrokeId, slice: [start, end] | null, matrix: [6], active: boolean, order: number }
    this.#descriptors = new Map();
    this.#orderCounter = 0;

    // Layer 2: visualInk caches & spatial structures
    this.visualInk = {
      pathCache: new Map(), // strokeId -> { key, pts, segments, bbox, color, width }
      spatialIndex: new SpatialTileIndex({ width: this.width, height: this.height, tileSize: this.tileSize }),
      dirtyTracker: new DirtyRectTracker({ width: this.width, height: this.height }),
      viewport: new ViewportTransform({ pageWidth: this.width, pageHeight: this.height }),
    };

    // Layer 3: independent recognitionInk cache/versioning
    this.#recognitionVersion = 0;
    this.#recognitionCache = new Map();

    // Delta-compressed undo/redo stack
    this.history = new DeltaHistoryStack({ maxDepth: options.maxUndoDepth || 200 });
  }

  #descriptors;
  #orderCounter;
  #recognitionVersion;
  #recognitionCache;

  // --- Internal helpers ---

  #computeActivePoints(desc) {
    const orig = this.originalInk.get(desc.originalStrokeId);
    if (!orig) return [];
    const basePts = desc.slice ? orig.pts.slice(desc.slice[0], desc.slice[1]) : orig.pts;
    if (isIdentityMatrix(desc.matrix)) {
      return basePts;
    }
    return basePts.map((pt) => applyMatrixToPoint(pt, desc.matrix));
  }

  #buildVisualEntry(desc) {
    const orig = this.originalInk.get(desc.originalStrokeId);
    const cacheKey = `${desc.id}:${desc.slice ? desc.slice.join('-') : 'full'}:${desc.matrix.map((v) => v.toFixed(4)).join(',')}`;
    const existing = this.visualInk.pathCache.get(desc.id);
    if (existing && existing.key === cacheKey) return existing;

    const pts = this.#computeActivePoints(desc);
    const segments = catmullRomToCubicBezier(pts, { baseWidth: orig.width });
    const maxW = segments.reduce((m, s) => Math.max(m, s.width || (s.radius || 1) * 2), orig.width);
    const bbox = computeStrokeBBox(pts, Math.ceil(maxW * 0.75) + 2);

    const entry = {
      key: cacheKey,
      id: desc.id,
      originalStrokeId: desc.originalStrokeId,
      color: orig.color,
      width: orig.width,
      pts,
      segments,
      bbox,
    };
    this.visualInk.pathCache.set(desc.id, entry);
    return entry;
  }

  #activateDescriptor(desc) {
    desc.active = true;
    const visual = this.#buildVisualEntry(desc);
    if (visual.bbox) {
      this.visualInk.spatialIndex.insert(desc.id, visual.bbox);
      this.visualInk.dirtyTracker.markDirty(visual.bbox);
    }
    this.#invalidateRecognition();
  }

  #deactivateDescriptor(desc) {
    if (!desc.active) return;
    desc.active = false;
    const visual = this.visualInk.pathCache.get(desc.id);
    if (visual?.bbox) {
      this.visualInk.dirtyTracker.markDirty(visual.bbox);
    }
    this.visualInk.spatialIndex.remove(desc.id);
    this.visualInk.pathCache.delete(desc.id);
    this.#invalidateRecognition();
  }

  #invalidateRecognition() {
    this.#recognitionVersion++;
    this.#recognitionCache.clear();
  }

  // --- Public Stroke API ---

  addStroke(strokeInput, { recordHistory = true } = {}) {
    const orig = this.originalInk.add(strokeInput);
    const matrix = Array.isArray(strokeInput.transform?.matrix) && strokeInput.transform.matrix.length === 6
      ? strokeInput.transform.matrix.slice()
      : IDENTITY_MATRIX.slice();
    const desc = {
      id: orig.id,
      originalStrokeId: orig.id,
      slice: null,
      matrix,
      active: true,
      order: this.#orderCounter++,
    };
    this.#descriptors.set(desc.id, desc);
    this.#activateDescriptor(desc);

    if (recordHistory) {
      this.history.push({ op: 'add', strokeId: desc.id });
    }
    return desc.id;
  }

  /**
   * Loads an array of mi-note-v1 strokes without polluting the undo stack.
   */
  loadMiNoteStrokes(strokes = []) {
    const ids = [];
    for (const s of strokes) {
      if (!s || !Array.isArray(s.pts) || s.pts.length === 0) continue;
      ids.push(this.addStroke(s, { recordHistory: false }));
    }
    return ids;
  }

  /**
   * Exports active strokes in 100% mi-note-v1 compatible format.
   * Preserves x10.raw untouched while exporting rendered pts + optional non-breaking transform metadata.
   */
  exportMiNoteStrokes() {
    const activeDescs = this.#getOrderedActiveDescriptors();
    return activeDescs.map((desc) => {
      const orig = this.originalInk.get(desc.originalStrokeId);
      const pts = this.#computeActivePoints(desc).map((p) => p.slice());
      const out = {
        id: desc.id,
        color: orig.color,
        width: orig.width,
        pts,
      };
      if (orig.x10) {
        out.x10 = JSON.parse(JSON.stringify(orig.x10));
      }
      if (!isIdentityMatrix(desc.matrix) || desc.slice) {
        out.transform = {
          originalStrokeId: desc.originalStrokeId,
          matrix: desc.matrix.slice(),
          ...(desc.slice ? { slice: desc.slice.slice() } : {}),
        };
      }
      return out;
    });
  }

  #getOrderedActiveDescriptors() {
    const list = [];
    for (const d of this.#descriptors.values()) {
      if (d.active) list.push(d);
    }
    list.sort((a, b) => a.order - b.order);
    return list;
  }

  getActiveStrokeCount() {
    return this.visualInk.spatialIndex.size;
  }

  getVisualStroke(id) {
    const desc = this.#descriptors.get(id);
    if (!desc || !desc.active) return null;
    return this.#buildVisualEntry(desc);
  }

  getOriginalStroke(id) {
    const desc = this.#descriptors.get(id);
    return this.originalInk.get(desc ? desc.originalStrokeId : id);
  }

  // --- Lasso Selection ---

  selectStrokesByLasso(polygon, options = {}) {
    if (!Array.isArray(polygon) || polygon.length < 3) return [];
    const polyBBox = computeStrokeBBox(polygon, 0);
    if (!polyBBox) return [];
    const candidateIds = this.visualInk.spatialIndex.queryRect(polyBBox);
    const candidates = candidateIds.map((id) => this.getVisualStroke(id)).filter(Boolean);
    return selectStrokesByLasso(candidates, polygon, options);
  }

  // --- Non-destructive Affine Transform ---

  transformStrokes(strokeIds, transformParams, { recordHistory = true } = {}) {
    const ids = Array.isArray(strokeIds) ? strokeIds : [strokeIds];
    const deltaMatrix = Array.isArray(transformParams) && transformParams.length === 6
      ? transformParams
      : createAffineMatrix(transformParams);

    const entries = [];
    for (const id of ids) {
      const desc = this.#descriptors.get(id);
      if (!desc || !desc.active) continue;

      const oldVisual = this.visualInk.pathCache.get(id);
      if (oldVisual?.bbox) {
        this.visualInk.dirtyTracker.markDirty(oldVisual.bbox);
      }

      const before = desc.matrix.slice();
      const after = multiplyMatrices(deltaMatrix, before);
      desc.matrix = after;

      const nextVisual = this.#buildVisualEntry(desc);
      if (nextVisual.bbox) {
        this.visualInk.spatialIndex.update(id, nextVisual.bbox);
        this.visualInk.dirtyTracker.markDirty(nextVisual.bbox);
      }
      entries.push({ id, before, after });
    }

    if (entries.length > 0) {
      this.#invalidateRecognition();
      if (recordHistory) {
        this.history.push({ op: 'transform', entries });
      }
    }
    return entries.map((e) => e.id);
  }

  resetStrokeTransforms(strokeIds, { recordHistory = true } = {}) {
    const ids = Array.isArray(strokeIds) ? strokeIds : [strokeIds];
    const entries = [];
    for (const id of ids) {
      const desc = this.#descriptors.get(id);
      if (!desc || !desc.active || isIdentityMatrix(desc.matrix)) continue;

      const oldVisual = this.visualInk.pathCache.get(id);
      if (oldVisual?.bbox) this.visualInk.dirtyTracker.markDirty(oldVisual.bbox);

      const before = desc.matrix.slice();
      const after = IDENTITY_MATRIX.slice();
      desc.matrix = after;

      const nextVisual = this.#buildVisualEntry(desc);
      if (nextVisual.bbox) {
        this.visualInk.spatialIndex.update(id, nextVisual.bbox);
        this.visualInk.dirtyTracker.markDirty(nextVisual.bbox);
      }
      entries.push({ id, before, after });
    }
    if (entries.length > 0) {
      this.#invalidateRecognition();
      if (recordHistory) {
        this.history.push({ op: 'transform', entries });
      }
    }
    return entries.map((e) => e.id);
  }

  // --- Full-Stroke & Segment-Level Eraser ---

  #normalizeEraserPoints(pointOrPath) {
    if (!Array.isArray(pointOrPath) || pointOrPath.length === 0) return [];
    if (typeof pointOrPath[0] === 'number') return [pointOrPath];
    return pointOrPath;
  }

  eraseFullStroke(pointOrPath, radius = 18, { recordHistory = true } = {}) {
    const eraserPts = this.#normalizeEraserPoints(pointOrPath);
    if (eraserPts.length === 0) return [];

    const queryBox = computeStrokeBBox(eraserPts, radius);
    const candidates = this.visualInk.spatialIndex.queryRect(queryBox);
    const removedIds = [];

    for (const id of candidates) {
      const visual = this.getVisualStroke(id);
      if (!visual) continue;
      const pts = visual.pts;
      let hit = false;

      for (let e = 0; e < eraserPts.length && !hit; e++) {
        const ex = eraserPts[e][0];
        const ey = eraserPts[e][1];
        if (pts.length === 1) {
          if (Math.hypot(ex - pts[0][0], ey - pts[0][1]) <= radius) hit = true;
        } else {
          for (let i = 1; i < pts.length; i++) {
            if (pointSegmentDistance(ex, ey, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= radius) {
              hit = true;
              break;
            }
          }
        }
      }

      if (hit) {
        const desc = this.#descriptors.get(id);
        this.#deactivateDescriptor(desc);
        removedIds.push(id);
      }
    }

    if (removedIds.length > 0 && recordHistory) {
      this.history.push({ op: 'remove', strokeIds: removedIds });
    }
    return removedIds;
  }

  /**
   * Segment-level eraser: splits hit strokes into surviving sub-strokes without mutating originalInk.
   */
  eraseSegment(pointOrPath, radius = 14, { recordHistory = true } = {}) {
    const eraserPts = this.#normalizeEraserPoints(pointOrPath);
    if (eraserPts.length === 0) return { removedIds: [], createdIds: [] };

    const queryBox = computeStrokeBBox(eraserPts, radius);
    const candidates = this.visualInk.spatialIndex.queryRect(queryBox);
    const splits = [];
    const allRemoved = [];
    const allCreated = [];

    for (const id of candidates) {
      const desc = this.#descriptors.get(id);
      const visual = this.getVisualStroke(id);
      if (!desc || !visual) continue;

      const pts = visual.pts;
      const baseOffset = desc.slice ? desc.slice[0] : 0;
      const erasedMask = new Uint8Array(pts.length);
      let anyErased = false;

      for (let i = 0; i < pts.length; i++) {
        const px = pts[i][0];
        const py = pts[i][1];
        for (let e = 0; e < eraserPts.length; e++) {
          if (dist2(px, py, eraserPts[e][0], eraserPts[e][1]) <= radius * radius) {
            erasedMask[i] = 1;
            anyErased = true;
            break;
          }
        }
      }

      // Also check eraser point against stroke segments between points
      if (!anyErased && pts.length > 1) {
        for (let i = 1; i < pts.length; i++) {
          for (let e = 0; e < eraserPts.length; e++) {
            if (pointSegmentDistance(eraserPts[e][0], eraserPts[e][1], pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= radius) {
              erasedMask[i - 1] = 1;
              erasedMask[i] = 1;
              anyErased = true;
              break;
            }
          }
        }
      }

      if (!anyErased) continue;

      // Collect contiguous surviving runs
      const survivingRuns = [];
      let runStart = -1;
      for (let i = 0; i < pts.length; i++) {
        if (erasedMask[i] === 0) {
          if (runStart === -1) runStart = i;
        } else if (runStart !== -1) {
          if (i - runStart >= 1) survivingRuns.push([baseOffset + runStart, baseOffset + i]);
          runStart = -1;
        }
      }
      if (runStart !== -1 && pts.length - runStart >= 1) {
        survivingRuns.push([baseOffset + runStart, baseOffset + pts.length]);
      }

      // Deactivate original descriptor and create child slice descriptors
      this.#deactivateDescriptor(desc);
      allRemoved.push(id);

      const createdForStroke = [];
      for (let r = 0; r < survivingRuns.length; r++) {
        const childId = generateId('seg');
        const childDesc = {
          id: childId,
          originalStrokeId: desc.originalStrokeId,
          slice: survivingRuns[r],
          matrix: desc.matrix.slice(),
          active: true,
          order: desc.order + (r + 1) * 0.0001,
        };
        this.#descriptors.set(childId, childDesc);
        this.#activateDescriptor(childDesc);
        createdForStroke.push(childId);
        allCreated.push(childId);
      }

      splits.push({ removedId: id, createdIds: createdForStroke });
    }

    if (splits.length > 0 && recordHistory) {
      this.history.push({ op: 'split', splits });
    }
    return { removedIds: allRemoved, createdIds: allCreated };
  }

  // --- Undo / Redo (Delta-Compressed) ---

  undo() {
    const delta = this.history.popUndo();
    if (!delta) return false;
    this.#applyDelta(delta, true);
    return true;
  }

  redo() {
    const delta = this.history.popRedo();
    if (!delta) return false;
    this.#applyDelta(delta, false);
    return true;
  }

  #applyDelta(delta, isUndo) {
    if (delta.op === 'add') {
      const desc = this.#descriptors.get(delta.strokeId);
      if (!desc) return;
      if (isUndo) this.#deactivateDescriptor(desc);
      else this.#activateDescriptor(desc);
    } else if (delta.op === 'remove') {
      for (const id of delta.strokeIds) {
        const desc = this.#descriptors.get(id);
        if (!desc) continue;
        if (isUndo) this.#activateDescriptor(desc);
        else this.#deactivateDescriptor(desc);
      }
    } else if (delta.op === 'split') {
      for (const s of delta.splits) {
        const removed = this.#descriptors.get(s.removedId);
        if (isUndo) {
          for (const cid of s.createdIds) {
            const c = this.#descriptors.get(cid);
            if (c) this.#deactivateDescriptor(c);
          }
          if (removed) this.#activateDescriptor(removed);
        } else {
          if (removed) this.#deactivateDescriptor(removed);
          for (const cid of s.createdIds) {
            const c = this.#descriptors.get(cid);
            if (c) this.#activateDescriptor(c);
          }
        }
      }
    } else if (delta.op === 'transform') {
      for (const entry of delta.entries) {
        const desc = this.#descriptors.get(entry.id);
        if (!desc) continue;
        const oldVisual = this.visualInk.pathCache.get(entry.id);
        if (oldVisual?.bbox) this.visualInk.dirtyTracker.markDirty(oldVisual.bbox);

        desc.matrix = (isUndo ? entry.before : entry.after).slice();
        if (desc.active) {
          const nextVisual = this.#buildVisualEntry(desc);
          if (nextVisual.bbox) {
            this.visualInk.spatialIndex.update(entry.id, nextVisual.bbox);
            this.visualInk.dirtyTracker.markDirty(nextVisual.bbox);
          }
        }
      }
      this.#invalidateRecognition();
    }
  }

  // --- Incremental Dirty-Rect Rendering ---

  /**
   * Renders only strokes intersecting the accumulated dirty rect (or full page if forceFull=true).
   * Accepts any CanvasRenderingContext2D-compatible object.
   */
  renderDirty(ctx, { forceFull = false, drawBackground = null, dpr = 1 } = {}) {
    if (forceFull) this.visualInk.dirtyTracker.markFullDirty();
    const dirty = this.visualInk.dirtyTracker.consume();
    if (!dirty) return { renderedStrokes: 0, dirtyRect: null };

    const strokeIds = this.visualInk.spatialIndex.queryRect(dirty);
    const ordered = strokeIds
      .map((id) => this.#descriptors.get(id))
      .filter((d) => d && d.active)
      .sort((a, b) => a.order - b.order);

    if (ctx) {
      const m = this.visualInk.viewport.getCanvasMatrix(dpr);
      ctx.save();
      ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
      ctx.beginPath();
      ctx.rect(dirty.minX, dirty.minY, dirty.maxX - dirty.minX, dirty.maxY - dirty.minY);
      ctx.clip();

      if (typeof drawBackground === 'function') {
        drawBackground(ctx, dirty);
      }

      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (let i = 0; i < ordered.length; i++) {
        const visual = this.#buildVisualEntry(ordered[i]);
        ctx.strokeStyle = visual.color;
        ctx.fillStyle = visual.color;
        const segs = visual.segments;
        for (let s = 0; s < segs.length; s++) {
          const seg = segs[s];
          if (seg.dot) {
            ctx.beginPath();
            ctx.arc(seg.x, seg.y, seg.radius, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.lineWidth = seg.width;
            ctx.beginPath();
            ctx.moveTo(seg.p0[0], seg.p0[1]);
            ctx.bezierCurveTo(seg.cp1[0], seg.cp1[1], seg.cp2[0], seg.cp2[1], seg.p3[0], seg.p3[1]);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    }

    return { renderedStrokes: ordered.length, dirtyRect: dirty };
  }

  // --- Layer 3: Independent Recognition Feed ---

  getRecognitionFeed(options = {}) {
    const key = `${this.#recognitionVersion}:${options.resampleSpacing ?? 6}:${!!options.normalize}:${options.orientation || 'portrait'}`;
    if (this.#recognitionCache.has(key)) {
      return this.#recognitionCache.get(key);
    }
    const active = this.#getOrderedActiveDescriptors().map((desc) => ({
      id: desc.id,
      originalStrokeId: desc.originalStrokeId,
      pts: this.#computeActivePoints(desc),
    }));
    const feed = buildRecognitionFeed(active, {
      ...options,
      pageWidth: this.width,
      pageHeight: this.height,
    });
    this.#recognitionCache.set(key, feed);
    return feed;
  }
}
