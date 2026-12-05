/**
 * Mi Note X10 — Modo Docente y Pizarra Inteligente (Agent 8)
 *
 * Pure ESM, zero dependencies.
 * Exports deterministic pure state/geometry helpers testable in Node.js without DOM,
 * plus an optional DOM controller (`createTeacherBoardController`) for WebView/browser.
 *
 * Coordinate invariant:
 *   A5 portrait logical space is 1000x1400 (ratio 5:7).
 *   A5 horizontal (landscape-cw / landscape-ccw) logical space is 1400x1000 (ratio 7:5).
 *   Presentation mode NEVER mutates or distorts A5/horizontal coordinates.
 */

export const A5_PORTRAIT_WIDTH = 1000;
export const A5_PORTRAIT_HEIGHT = 1400;

export const TIMER_PRESETS_MINUTES = Object.freeze([5, 10, 15]);
export const MATH_GRID_TEMPLATES = Object.freeze(['none', 'cartesian', 'millimeter', 'geometry']);
export const TEACHER_TOOLS = Object.freeze([
  'none',
  'laser',
  'temp-highlighter',
  'curtain',
  'ruler',
  'protractor',
  'compass',
]);

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeOrientation(orientation) {
  return orientation === 'landscape-cw' || orientation === 'landscape-ccw'
    ? orientation
    : 'portrait';
}

/**
 * Returns exact logical dimensions and aspect ratio for an A5 orientation
 * without altering or distorting coordinates.
 */
export function getLogicalBoardBounds(orientation = 'portrait') {
  const mode = normalizeOrientation(orientation);
  const isLandscape = mode !== 'portrait';
  const width = isLandscape ? A5_PORTRAIT_HEIGHT : A5_PORTRAIT_WIDTH;
  const height = isLandscape ? A5_PORTRAIT_WIDTH : A5_PORTRAIT_HEIGHT;
  return {
    orientation: mode,
    width,
    height,
    aspectRatio: width / height,
    cssAspectRatio: isLandscape ? '7 / 5' : '5 / 7',
    distorted: false,
  };
}

/* ==========================================================================
 * 1. PRESENTATION MODE (TV / Classroom Projection)
 * ========================================================================== */

export const PRESENTATION_HIDDEN_CHROME = Object.freeze([
  '.sidebar',
  '.notebook-list',
  '.topbar',
  '.notice',
  '.bottom-actions',
  '#mobilePageDock',
  '#x10DirectArea',
]);

export function createPresentationState(options = {}) {
  return {
    active: Boolean(options.active ?? false),
    hideNotebookNames: options.hideNotebookNames !== false,
    hidePrivateChrome: options.hidePrivateChrome !== false,
    publicTitle: typeof options.publicTitle === 'string' && options.publicTitle.trim()
      ? options.publicTitle.trim()
      : 'Pizarra de Clase',
    preserveAspectRatio: true,
  };
}

export function setPresentationMode(state, active, overrides = {}) {
  return {
    ...state,
    ...overrides,
    active: Boolean(active),
    preserveAspectRatio: true,
  };
}

/**
 * Computes the sanitized projection view state for TV/classroom mode.
 * Private notebook names are masked when active + hideNotebookNames.
 */
export function getPresentationViewState(state, context = {}) {
  const bounds = getLogicalBoardBounds(context.orientation);
  const rawTitle = typeof context.notebookTitle === 'string' ? context.notebookTitle : '';
  const maskTitle = Boolean(state.active && state.hideNotebookNames);
  const hideChrome = Boolean(state.active && state.hidePrivateChrome);

  return {
    active: Boolean(state.active),
    displayTitle: maskTitle ? state.publicTitle : rawTitle || state.publicTitle,
    privateTitleHidden: maskTitle,
    hiddenSelectors: hideChrome ? [...PRESENTATION_HIDDEN_CHROME] : [],
    bounds,
    preserveAspectRatio: true,
  };
}

/* ==========================================================================
 * 2. VIRTUAL LASER POINTER (Fading Trail)
 * ========================================================================== */

export function createLaserState(options = {}) {
  return {
    active: Boolean(options.active ?? false),
    color: options.color ?? '#ef233c',
    ttlMs: clamp(Number(options.ttlMs ?? 700), 100, 5000),
    maxPoints: clamp(Math.floor(Number(options.maxPoints ?? 64)), 1, 256),
    radius: clamp(Number(options.radius ?? 9), 2, 32),
    trail: [],
  };
}

export function pushLaserPoint(state, point) {
  const t = Number.isFinite(point.t) ? point.t : Date.now();
  const nextPoint = {
    x: Number(point.x) || 0,
    y: Number(point.y) || 0,
    t,
  };
  const combined = [...state.trail, nextPoint];
  const trimmed = combined.length > state.maxPoints
    ? combined.slice(combined.length - state.maxPoints)
    : combined;
  return {
    ...state,
    trail: trimmed,
  };
}

/**
 * Removes expired trail points and returns active points annotated with
 * normalized `alpha` (0..1) and tapered `radius`.
 */
export function pruneLaserTrail(state, now = Date.now()) {
  const ttl = state.ttlMs;
  const fresh = [];
  for (const pt of state.trail) {
    const age = now - pt.t;
    if (age < 0 || age > ttl) continue;
    const alpha = clamp(1 - age / ttl, 0, 1);
    fresh.push({
      x: pt.x,
      y: pt.y,
      t: pt.t,
      alpha,
      radius: Math.max(1.5, state.radius * (0.35 + 0.65 * alpha)),
    });
  }
  return {
    ...state,
    trail: fresh,
  };
}

export function clearLaserTrail(state) {
  return { ...state, trail: [] };
}

/* ==========================================================================
 * 3. TEMPORARY HIGHLIGHTER (Ephemeral Strokes, Never Mutates Notebook Ink)
 * ========================================================================== */

export function createTempHighlighterState(options = {}) {
  return {
    active: Boolean(options.active ?? false),
    color: options.color ?? '#ffe066',
    width: clamp(Number(options.width ?? 22), 6, 64),
    opacity: clamp(Number(options.opacity ?? 0.45), 0.1, 0.9),
    ttlMs: clamp(Number(options.ttlMs ?? 4000), 500, 30000),
    activeStrokeId: null,
    nextId: 1,
    strokes: [],
  };
}

export function startHighlightStroke(state, point, now = Date.now()) {
  const id = `hl-${state.nextId}`;
  const stroke = {
    id,
    color: state.color,
    width: state.width,
    baseOpacity: state.opacity,
    startedAt: now,
    endedAt: null,
    points: [{ x: Number(point.x) || 0, y: Number(point.y) || 0, t: now }],
  };
  return {
    ...state,
    activeStrokeId: id,
    nextId: state.nextId + 1,
    strokes: [...state.strokes, stroke],
  };
}

export function appendHighlightPoint(state, point, now = Date.now()) {
  if (!state.activeStrokeId) return state;
  const strokes = state.strokes.map((stroke) => {
    if (stroke.id !== state.activeStrokeId) return stroke;
    return {
      ...stroke,
      points: [...stroke.points, { x: Number(point.x) || 0, y: Number(point.y) || 0, t: now }],
    };
  });
  return { ...state, strokes };
}

export function finishHighlightStroke(state, now = Date.now()) {
  if (!state.activeStrokeId) return state;
  const strokes = state.strokes.map((stroke) => {
    if (stroke.id !== state.activeStrokeId) return stroke;
    return { ...stroke, endedAt: now };
  });
  return { ...state, activeStrokeId: null, strokes };
}

/**
 * Prunes finished temporary highlight strokes whose TTL elapsed after `endedAt`.
 * Active (in-progress) strokes remain at full `baseOpacity`.
 */
export function pruneHighlightStrokes(state, now = Date.now()) {
  const ttl = state.ttlMs;
  const nextStrokes = [];
  for (const stroke of state.strokes) {
    if (stroke.endedAt === null) {
      nextStrokes.push({ ...stroke, currentOpacity: stroke.baseOpacity });
      continue;
    }
    const age = now - stroke.endedAt;
    if (age < 0 || age >= ttl) continue;
    const fade = clamp(1 - age / ttl, 0, 1);
    nextStrokes.push({
      ...stroke,
      currentOpacity: Number((stroke.baseOpacity * fade).toFixed(4)),
    });
  }
  return { ...state, strokes: nextStrokes };
}

export function clearHighlights(state) {
  return { ...state, activeStrokeId: null, strokes: [] };
}

/* ==========================================================================
 * 4. REVEAL CURTAIN (Cortina Draggable / Resizable in Normalized [0..1] Space)
 * ========================================================================== */

const MIN_CURTAIN_SIZE = 0.08;

export function createCurtainState(options = {}) {
  const x = clamp(Number(options.x ?? 0), 0, 1 - MIN_CURTAIN_SIZE);
  const y = clamp(Number(options.y ?? 0), 0, 1 - MIN_CURTAIN_SIZE);
  const width = clamp(Number(options.width ?? 1), MIN_CURTAIN_SIZE, 1 - x);
  const height = clamp(Number(options.height ?? 0.5), MIN_CURTAIN_SIZE, 1 - y);
  return {
    visible: Boolean(options.visible ?? false),
    x,
    y,
    width,
    height,
    opacity: clamp(Number(options.opacity ?? 0.94), 0.3, 1),
    label: options.label ?? 'Arrastra para revelar',
  };
}

export function setCurtainVisible(state, visible) {
  return { ...state, visible: Boolean(visible) };
}

export function moveCurtain(state, dx, dy) {
  const nextX = clamp(state.x + (Number(dx) || 0), 0, 1 - state.width);
  const nextY = clamp(state.y + (Number(dy) || 0), 0, 1 - state.height);
  return {
    ...state,
    x: Number(nextX.toFixed(6)),
    y: Number(nextY.toFixed(6)),
  };
}

/**
 * Resizes the reveal curtain from any edge or corner handle while staying strictly
 * inside the normalized [0..1] x [0..1] board bounds.
 */
export function resizeCurtain(state, handle, dx, dy) {
  const deltaX = Number(dx) || 0;
  const deltaY = Number(dy) || 0;
  let left = state.x;
  let top = state.y;
  let right = state.x + state.width;
  let bottom = state.y + state.height;

  if (handle.includes('left')) {
    left = clamp(left + deltaX, 0, right - MIN_CURTAIN_SIZE);
  }
  if (handle.includes('right')) {
    right = clamp(right + deltaX, left + MIN_CURTAIN_SIZE, 1);
  }
  if (handle.includes('top')) {
    top = clamp(top + deltaY, 0, bottom - MIN_CURTAIN_SIZE);
  }
  if (handle.includes('bottom')) {
    bottom = clamp(bottom + deltaY, top + MIN_CURTAIN_SIZE, 1);
  }

  return {
    ...state,
    x: Number(left.toFixed(6)),
    y: Number(top.toFixed(6)),
    width: Number((right - left).toFixed(6)),
    height: Number((bottom - top).toFixed(6)),
  };
}

/**
 * Quick edge-cover helper: covers a fraction [0.08..1] from 'top' | 'bottom' | 'left' | 'right'.
 */
export function setCurtainRevealEdge(state, edge, fraction) {
  const f = clamp(Number(fraction), MIN_CURTAIN_SIZE, 1);
  if (edge === 'top') return { ...state, visible: true, x: 0, y: 0, width: 1, height: f };
  if (edge === 'bottom') return { ...state, visible: true, x: 0, y: Number((1 - f).toFixed(6)), width: 1, height: f };
  if (edge === 'left') return { ...state, visible: true, x: 0, y: 0, width: f, height: 1 };
  if (edge === 'right') return { ...state, visible: true, x: Number((1 - f).toFixed(6)), y: 0, width: f, height: 1 };
  return state;
}

export function resetCurtain(state) {
  return createCurtainState({ visible: state.visible, opacity: state.opacity, label: state.label });
}

/* ==========================================================================
 * 5. MATH GRID TEMPLATES (Cartesian, Millimeter Paper, Geometry Grid)
 * ========================================================================== */

/**
 * Generates deterministic vector primitives for classroom math grids.
 * @param {'none'|'cartesian'|'millimeter'|'geometry'} templateId
 * @param {object} [options]
 */
export function buildMathGridTemplate(templateId = 'none', options = {}) {
  const bounds = getLogicalBoardBounds(options.orientation);
  const width = Number.isFinite(options.width) && options.width > 0 ? options.width : bounds.width;
  const height = Number.isFinite(options.height) && options.height > 0 ? options.height : bounds.height;
  const template = MATH_GRID_TEMPLATES.includes(templateId) ? templateId : 'none';

  const result = {
    template,
    bounds: { width, height, orientation: bounds.orientation },
    lines: [],
    axes: [],
    ticks: [],
    labels: [],
  };

  if (template === 'none') {
    return result;
  }

  if (template === 'cartesian') {
    const step = clamp(Number(options.stepPx ?? 50), 10, 250);
    const originX = Number.isFinite(options.originX) ? options.originX : Math.round(width / 2);
    const originY = Number.isFinite(options.originY) ? options.originY : Math.round(height / 2);
    const showLabels = options.showLabels !== false;

    for (let x = originX % step; x <= width; x += step) {
      result.lines.push({ x1: x, y1: 0, x2: x, y2: height, weight: 'minor' });
    }
    for (let y = originY % step; y <= height; y += step) {
      result.lines.push({ x1: 0, y1: y, x2: width, y2: y, weight: 'minor' });
    }

    result.axes.push(
      { id: 'x-axis', x1: 0, y1: originY, x2: width, y2: originY, label: 'X' },
      { id: 'y-axis', x1: originX, y1: 0, x2: originX, y2: height, label: 'Y' }
    );

    const maxStepsX = Math.floor(Math.max(originX, width - originX) / step);
    for (let i = -maxStepsX; i <= maxStepsX; i += 1) {
      if (i === 0) continue;
      const x = originX + i * step;
      if (x < 0 || x > width) continue;
      result.ticks.push({ x1: x, y1: originY - 5, x2: x, y2: originY + 5, axis: 'x', value: i });
      if (showLabels) {
        result.labels.push({ x, y: originY + 18, text: String(i), axis: 'x' });
      }
    }

    const maxStepsY = Math.floor(Math.max(originY, height - originY) / step);
    for (let j = -maxStepsY; j <= maxStepsY; j += 1) {
      if (j === 0) continue;
      const y = originY - j * step;
      if (y < 0 || y > height) continue;
      result.ticks.push({ x1: originX - 5, y1: y, x2: originX + 5, y2: y, axis: 'y', value: j });
      if (showLabels) {
        result.labels.push({ x: originX + 12, y: y + 4, text: String(j), axis: 'y' });
      }
    }
    return result;
  }

  if (template === 'millimeter') {
    const minorStep = clamp(Number(options.stepPx ?? 10), 4, 40);
    for (let i = 0; i * minorStep <= width; i += 1) {
      const x = i * minorStep;
      const weight = i % 10 === 0 ? 'major' : i % 5 === 0 ? 'medium' : 'minor';
      result.lines.push({ x1: x, y1: 0, x2: x, y2: height, weight });
    }
    for (let j = 0; j * minorStep <= height; j += 1) {
      const y = j * minorStep;
      const weight = j % 10 === 0 ? 'major' : j % 5 === 0 ? 'medium' : 'minor';
      result.lines.push({ x1: 0, y1: y, x2: width, y2: y, weight });
    }
    return result;
  }

  if (template === 'geometry') {
    const step = clamp(Number(options.stepPx ?? 40), 16, 160);
    // Orthogonal square grid + diagonal 45° guide lines for geometric constructions
    for (let x = 0; x <= width; x += step) {
      const isMajor = Math.round(x / step) % 5 === 0;
      result.lines.push({ x1: x, y1: 0, x2: x, y2: height, weight: isMajor ? 'major' : 'minor' });
    }
    for (let y = 0; y <= height; y += step) {
      const isMajor = Math.round(y / step) % 5 === 0;
      result.lines.push({ x1: 0, y1: y, x2: width, y2: y, weight: isMajor ? 'major' : 'minor' });
    }
    // Subtle 45° diagonal guides spaced by 4*step
    const diagStep = step * 4;
    for (let offset = -height; offset <= width; offset += diagStep) {
      result.lines.push({
        x1: Math.max(0, offset),
        y1: Math.max(0, -offset),
        x2: Math.min(width, offset + height),
        y2: Math.min(height, height - Math.max(0, offset + height - width)),
        weight: 'guide',
      });
    }
    return result;
  }

  return result;
}

/* ==========================================================================
 * 6. VIRTUAL GEOMETRY INSTRUMENTS (Ruler, Protractor, Compass)
 * ========================================================================== */

function degToRad(deg) {
  return (deg * Math.PI) / 180;
}

function radToDeg(rad) {
  return (rad * 180) / Math.PI;
}

function normalizeAngleDeg(deg) {
  const mod = ((Number(deg) || 0) % 360 + 360) % 360;
  return mod === 360 ? 0 : mod;
}

// --- Virtual Ruler ---

export function createRulerState(options = {}) {
  return {
    visible: Boolean(options.visible ?? false),
    x: Number(options.x ?? 200),
    y: Number(options.y ?? 500),
    angleDeg: normalizeAngleDeg(options.angleDeg ?? 0),
    lengthPx: clamp(Number(options.lengthPx ?? 600), 100, 1400),
    pxPerCm: clamp(Number(options.pxPerCm ?? 50), 10, 200),
  };
}

export function moveRuler(ruler, dx, dy) {
  return {
    ...ruler,
    x: ruler.x + (Number(dx) || 0),
    y: ruler.y + (Number(dy) || 0),
  };
}

export function rotateRuler(ruler, deltaDeg) {
  return {
    ...ruler,
    angleDeg: normalizeAngleDeg(ruler.angleDeg + (Number(deltaDeg) || 0)),
  };
}

/**
 * Projects a point onto the ruler's straight edge. If within `thresholdPx`,
 * returns `snapped: true` and the projected edge coordinates.
 */
export function snapPointToRulerEdge(point, ruler, thresholdPx = 28) {
  const rad = degToRad(ruler.angleDeg);
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = (Number(point.x) || 0) - ruler.x;
  const vy = (Number(point.y) || 0) - ruler.y;

  const along = vx * ux + vy * uy;
  const perp = Math.abs(-vx * uy + vy * ux);
  const clampedAlong = clamp(along, 0, ruler.lengthPx);

  const projX = ruler.x + clampedAlong * ux;
  const projY = ruler.y + clampedAlong * uy;
  const withinSegment = along >= -thresholdPx && along <= ruler.lengthPx + thresholdPx;
  const snapped = withinSegment && perp <= thresholdPx;

  return {
    snapped,
    x: snapped ? Number(projX.toFixed(3)) : Number(point.x) || 0,
    y: snapped ? Number(projY.toFixed(3)) : Number(point.y) || 0,
    distanceToEdgePx: Number(perp.toFixed(3)),
    positionCm: Number((clampedAlong / ruler.pxPerCm).toFixed(2)),
  };
}

export function measureAlongRuler(p1, p2, ruler) {
  const dx = (Number(p2.x) || 0) - (Number(p1.x) || 0);
  const dy = (Number(p2.y) || 0) - (Number(p1.y) || 0);
  const px = Math.hypot(dx, dy);
  const cm = px / ruler.pxPerCm;
  return {
    px: Number(px.toFixed(2)),
    cm: Number(cm.toFixed(2)),
  };
}

// --- Virtual Protractor ---

export function createProtractorState(options = {}) {
  return {
    visible: Boolean(options.visible ?? false),
    cx: Number(options.cx ?? 500),
    cy: Number(options.cy ?? 700),
    radius: clamp(Number(options.radius ?? 180), 60, 500),
    baseAngleDeg: normalizeAngleDeg(options.baseAngleDeg ?? 0),
  };
}

/**
 * Measures the angle formed by rays (center -> pointA) and (center -> pointB).
 */
export function measureProtractorAngle(protractor, pointA, pointB) {
  const angA = normalizeAngleDeg(radToDeg(Math.atan2(pointA.y - protractor.cy, pointA.x - protractor.cx)));
  const angB = normalizeAngleDeg(radToDeg(Math.atan2(pointB.y - protractor.cy, pointB.x - protractor.cx)));
  const delta = normalizeAngleDeg(angB - angA);
  const interior = delta > 180 ? 360 - delta : delta;
  return {
    angleADeg: Number(angA.toFixed(2)),
    angleBDeg: Number(angB.toFixed(2)),
    sweepDeg: Number(delta.toFixed(2)),
    interiorDeg: Number(interior.toFixed(2)),
    supplementaryDeg: Number(Math.max(0, 180 - interior).toFixed(2)),
  };
}

export function snapAngleToProtractor(angleDeg, stepDeg = 5) {
  const step = Math.max(1, Number(stepDeg) || 5);
  return normalizeAngleDeg(Math.round(normalizeAngleDeg(angleDeg) / step) * step);
}

// --- Virtual Compass ---

export function createCompassState(options = {}) {
  return {
    visible: Boolean(options.visible ?? false),
    cx: Number(options.cx ?? 500),
    cy: Number(options.cy ?? 700),
    radius: clamp(Number(options.radius ?? 150), 15, 650),
    startAngleDeg: normalizeAngleDeg(options.startAngleDeg ?? 0),
    sweepAngleDeg: clamp(Number(options.sweepAngleDeg ?? 360), 1, 360),
  };
}

export function setCompassRadius(compass, radius) {
  return {
    ...compass,
    radius: clamp(Number(radius) || compass.radius, 15, 650),
  };
}

/**
 * Samples deterministic [x, y] points along the compass circular arc.
 */
export function sampleCompassArc(compass, segments = 72) {
  const count = clamp(Math.floor(Number(segments) || 72), 4, 360);
  const points = [];
  for (let i = 0; i <= count; i += 1) {
    const deg = compass.startAngleDeg + (compass.sweepAngleDeg * i) / count;
    const rad = degToRad(deg);
    points.push([
      Number((compass.cx + compass.radius * Math.cos(rad)).toFixed(3)),
      Number((compass.cy + compass.radius * Math.sin(rad)).toFixed(3)),
    ]);
  }
  return points;
}

/* ==========================================================================
 * 7. CONFIGURABLE CLASSROOM TIMER (5 / 10 / 15 min + Optional Web Audio Chime)
 * ========================================================================== */

export function createClassroomTimerState(options = {}) {
  const presetMinutes = clamp(Number(options.presetMinutes ?? 5), 1, 180);
  const totalMs = Math.round(presetMinutes * 60 * 1000);
  return {
    presetMinutes,
    totalMs,
    remainingMs: totalMs,
    status: 'idle', // 'idle' | 'running' | 'paused' | 'finished'
    startedAtMs: null,
    chimeEnabled: options.chimeEnabled !== false,
    justFinished: false,
  };
}

export function selectTimerPreset(state, minutes) {
  const validMinutes = clamp(Number(minutes), 1, 180);
  const totalMs = Math.round(validMinutes * 60 * 1000);
  return {
    ...state,
    presetMinutes: validMinutes,
    totalMs,
    remainingMs: totalMs,
    status: 'idle',
    startedAtMs: null,
    justFinished: false,
  };
}

export function startTimer(state, nowMs = Date.now()) {
  if (state.status === 'running') return { ...state, justFinished: false };
  const remainingMs = state.status === 'finished' || state.remainingMs <= 0
    ? state.totalMs
    : state.remainingMs;
  return {
    ...state,
    remainingMs,
    status: 'running',
    startedAtMs: nowMs,
    justFinished: false,
  };
}

export function pauseTimer(state, nowMs = Date.now()) {
  if (state.status !== 'running') return state;
  const elapsed = Math.max(0, nowMs - (state.startedAtMs ?? nowMs));
  const remainingMs = Math.max(0, state.remainingMs - elapsed);
  return {
    ...state,
    remainingMs,
    status: remainingMs === 0 ? 'finished' : 'paused',
    startedAtMs: null,
    justFinished: remainingMs === 0,
  };
}

export function resetTimer(state) {
  return {
    ...state,
    remainingMs: state.totalMs,
    status: 'idle',
    startedAtMs: null,
    justFinished: false,
  };
}

export function tickTimer(state, nowMs = Date.now()) {
  if (state.status !== 'running') {
    return { ...state, justFinished: false };
  }
  const elapsed = Math.max(0, nowMs - (state.startedAtMs ?? nowMs));
  const remainingMs = Math.max(0, state.remainingMs - elapsed);
  if (remainingMs <= 0) {
    return {
      ...state,
      remainingMs: 0,
      status: 'finished',
      startedAtMs: null,
      justFinished: true,
    };
  }
  return {
    ...state,
    remainingMs,
    startedAtMs: nowMs,
    justFinished: false,
  };
}

export function formatTimerDisplay(remainingMs) {
  const totalSeconds = Math.max(0, Math.ceil((Number(remainingMs) || 0) / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Plays a gentle two-tone classroom attention chime using Web Audio API when enabled.
 * Safely no-ops in headless/Node environments or when muted.
 */
export function playAttentionChime(options = {}) {
  if (options.enabled === false) {
    return { played: false, reason: 'disabled' };
  }
  const AudioCtx = options.audioContextFactory
    ?? (typeof globalThis !== 'undefined'
      ? (globalThis.AudioContext || globalThis.webkitAudioContext)
      : null);

  if (!AudioCtx) {
    return { played: false, reason: 'audio-unavailable' };
  }

  try {
    const ctx = typeof AudioCtx === 'function' ? new AudioCtx() : AudioCtx;
    const now = ctx.currentTime ?? 0;
    const notes = [587.33, 880]; // D5 -> A5 pleasant fifth chime

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.22);
      gain.gain.setValueAtTime(0.001, now + idx * 0.22);
      gain.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.22 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.22 + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.22);
      osc.stop(now + idx * 0.22 + 0.48);
    });

    return { played: true, reason: 'ok' };
  } catch {
    return { played: false, reason: 'audio-error' };
  }
}

/* ==========================================================================
 * 8. COMPOSITE TEACHER BOARD STATE + OPTIONAL DOM CONTROLLER
 * ========================================================================== */

export function createTeacherBoardState(options = {}) {
  return {
    activeTool: 'none',
    gridTemplate: 'none',
    orientation: normalizeOrientation(options.orientation),
    presentation: createPresentationState(options.presentation),
    laser: createLaserState(options.laser),
    highlighter: createTempHighlighterState(options.highlighter),
    curtain: createCurtainState(options.curtain),
    ruler: createRulerState(options.ruler),
    protractor: createProtractorState(options.protractor),
    compass: createCompassState(options.compass),
    timer: createClassroomTimerState(options.timer),
  };
}

/**
 * Optional browser/WebView DOM controller.
 * Mounts only when `teacherTools` feature flag is enabled (or not restricted).
 */
export function createTeacherBoardController({
  rootElement = null,
  boardShell = null,
  featureFlags = null,
  initialOptions = {},
  onStateChange = null,
} = {}) {
  let state = createTeacherBoardState(initialOptions);
  let timerIntervalId = null;

  function isAllowed() {
    if (!featureFlags || typeof featureFlags.isEnabled !== 'function') return true;
    return featureFlags.isEnabled('teacherTools');
  }

  function applyDomClasses() {
    if (!rootElement || !rootElement.classList) return;
    const enabled = isAllowed();
    rootElement.classList.toggle('teacher-board-enabled', enabled);
    rootElement.classList.toggle('teacher-presentation-mode', enabled && state.presentation.active);
    if (boardShell && boardShell.dataset) {
      const bounds = getLogicalBoardBounds(state.orientation);
      boardShell.dataset.teacherGrid = enabled ? state.gridTemplate : 'none';
      boardShell.dataset.teacherAspect = bounds.cssAspectRatio;
    }
  }

  function emit() {
    applyDomClasses();
    if (typeof onStateChange === 'function') {
      onStateChange(state);
    }
  }

  function stopInterval() {
    if (timerIntervalId !== null) {
      clearInterval(timerIntervalId);
      timerIntervalId = null;
    }
  }

  return {
    isAllowed,
    getState() {
      return state;
    },
    setActiveTool(tool) {
      if (!isAllowed()) return state;
      const valid = TEACHER_TOOLS.includes(tool) ? tool : 'none';
      state = {
        ...state,
        activeTool: valid,
        laser: { ...state.laser, active: valid === 'laser' },
        highlighter: { ...state.highlighter, active: valid === 'temp-highlighter' },
        curtain: valid === 'curtain' ? setCurtainVisible(state.curtain, true) : state.curtain,
        ruler: { ...state.ruler, visible: valid === 'ruler' ? true : state.ruler.visible },
        protractor: { ...state.protractor, visible: valid === 'protractor' ? true : state.protractor.visible },
        compass: { ...state.compass, visible: valid === 'compass' ? true : state.compass.visible },
      };
      emit();
      return state;
    },
    setGridTemplate(templateId) {
      if (!isAllowed()) return state;
      state = {
        ...state,
        gridTemplate: MATH_GRID_TEMPLATES.includes(templateId) ? templateId : 'none',
      };
      emit();
      return state;
    },
    setPresentation(active, overrides) {
      if (!isAllowed()) return state;
      state = {
        ...state,
        presentation: setPresentationMode(state.presentation, active, overrides),
      };
      emit();
      return state;
    },
    selectTimerMinutes(minutes) {
      if (!isAllowed()) return state;
      stopInterval();
      state = { ...state, timer: selectTimerPreset(state.timer, minutes) };
      emit();
      return state;
    },
    startClassroomTimer(nowMs = Date.now()) {
      if (!isAllowed()) return state;
      state = { ...state, timer: startTimer(state.timer, nowMs) };
      emit();
      if (timerIntervalId === null && typeof setInterval === 'function') {
        timerIntervalId = setInterval(() => {
          state = { ...state, timer: tickTimer(state.timer, Date.now()) };
          if (state.timer.justFinished) {
            playAttentionChime({ enabled: state.timer.chimeEnabled });
            stopInterval();
          }
          emit();
        }, 250);
      }
      return state;
    },
    pauseClassroomTimer(nowMs = Date.now()) {
      stopInterval();
      state = { ...state, timer: pauseTimer(state.timer, nowMs) };
      emit();
      return state;
    },
    resetClassroomTimer() {
      stopInterval();
      state = { ...state, timer: resetTimer(state.timer) };
      emit();
      return state;
    },
    destroy() {
      stopInterval();
      if (rootElement && rootElement.classList) {
        rootElement.classList.remove('teacher-board-enabled', 'teacher-presentation-mode');
      }
    },
  };
}
