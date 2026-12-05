import test from 'node:test';
import assert from 'node:assert/strict';
import {
  A5_PORTRAIT_HEIGHT,
  A5_PORTRAIT_WIDTH,
  TIMER_PRESETS_MINUTES,
  appendHighlightPoint,
  buildMathGridTemplate,
  clearHighlights,
  clearLaserTrail,
  createClassroomTimerState,
  createCompassState,
  createCurtainState,
  createLaserState,
  createPresentationState,
  createProtractorState,
  createRulerState,
  createTeacherBoardController,
  createTempHighlighterState,
  finishHighlightStroke,
  formatTimerDisplay,
  getLogicalBoardBounds,
  getPresentationViewState,
  measureAlongRuler,
  measureProtractorAngle,
  moveCurtain,
  moveRuler,
  pauseTimer,
  playAttentionChime,
  pruneHighlightStrokes,
  pruneLaserTrail,
  pushLaserPoint,
  resetCurtain,
  resetTimer,
  resizeCurtain,
  rotateRuler,
  sampleCompassArc,
  selectTimerPreset,
  setCompassRadius,
  setCurtainRevealEdge,
  setCurtainVisible,
  setPresentationMode,
  snapAngleToProtractor,
  snapPointToRulerEdge,
  startHighlightStroke,
  startTimer,
  tickTimer,
} from '../src/teacher-board.js';
import { createFeatureFlagsRegistry, createMemoryStorageAdapter } from '../src/feature-flags.mjs';

test('presentation mode hides private notebook names & chrome without distorting A5/horizontal coordinates', () => {
  let pres = createPresentationState({ publicTitle: 'Clase de Álgebra' });
  const offView = getPresentationViewState(pres, {
    orientation: 'portrait',
    notebookTitle: 'Notas Privadas Salario 2026',
  });
  assert.equal(offView.active, false);
  assert.equal(offView.privateTitleHidden, false);
  assert.equal(offView.displayTitle, 'Notas Privadas Salario 2026');
  assert.equal(offView.hiddenSelectors.length, 0);
  assert.equal(offView.bounds.width, A5_PORTRAIT_WIDTH);
  assert.equal(offView.bounds.height, A5_PORTRAIT_HEIGHT);
  assert.equal(offView.bounds.distorted, false);

  pres = setPresentationMode(pres, true);
  const onLandscape = getPresentationViewState(pres, {
    orientation: 'landscape-cw',
    notebookTitle: 'Notas Privadas Salario 2026',
  });
  assert.equal(onLandscape.active, true);
  assert.equal(onLandscape.privateTitleHidden, true);
  assert.equal(onLandscape.displayTitle, 'Clase de Álgebra');
  assert.ok(onLandscape.hiddenSelectors.includes('.sidebar'));
  assert.ok(onLandscape.hiddenSelectors.includes('.notebook-list'));
  assert.equal(onLandscape.bounds.width, 1400);
  assert.equal(onLandscape.bounds.height, 1000);
  assert.equal(onLandscape.bounds.cssAspectRatio, '7 / 5');
  assert.equal(onLandscape.bounds.distorted, false);

  const portraitBounds = getLogicalBoardBounds('portrait');
  assert.equal(portraitBounds.cssAspectRatio, '5 / 7');
});

test('virtual laser pointer records trail, computes fading alpha, and prunes expired points', () => {
  let laser = createLaserState({ ttlMs: 500, maxPoints: 3, radius: 10 });
  laser = pushLaserPoint(laser, { x: 10, y: 20, t: 1000 });
  laser = pushLaserPoint(laser, { x: 20, y: 30, t: 1200 });
  laser = pushLaserPoint(laser, { x: 30, y: 40, t: 1400 });
  laser = pushLaserPoint(laser, { x: 40, y: 50, t: 1500 });
  // maxPoints = 3 keeps only the latest 3
  assert.equal(laser.trail.length, 3);
  assert.equal(laser.trail[0].x, 20);

  const pruned = pruneLaserTrail(laser, 1600);
  // t=1200 (age 400 -> alpha 0.2), t=1400 (age 200 -> alpha 0.6), t=1500 (age 100 -> alpha 0.8)
  assert.equal(pruned.trail.length, 3);
  assert.ok(Math.abs(pruned.trail[0].alpha - 0.2) < 1e-6);
  assert.ok(Math.abs(pruned.trail[2].alpha - 0.8) < 1e-6);
  assert.ok(pruned.trail[2].radius > pruned.trail[0].radius);

  const expired = pruneLaserTrail(laser, 2500);
  assert.equal(expired.trail.length, 0);

  const cleared = clearLaserTrail(laser);
  assert.equal(cleared.trail.length, 0);
});

test('temporary highlighter creates ephemeral strokes that fade and expire cleanly', () => {
  let hl = createTempHighlighterState({ ttlMs: 2000, opacity: 0.5 });
  hl = startHighlightStroke(hl, { x: 100, y: 200 }, 1000);
  hl = appendHighlightPoint(hl, { x: 150, y: 210 }, 1050);
  assert.equal(hl.strokes.length, 1);
  assert.equal(hl.strokes[0].points.length, 2);

  // While still active, opacity stays at full baseOpacity
  const midDraw = pruneHighlightStrokes(hl, 5000);
  assert.equal(midDraw.strokes.length, 1);
  assert.equal(midDraw.strokes[0].currentOpacity, 0.5);

  hl = finishHighlightStroke(hl, 2000);
  assert.equal(hl.activeStrokeId, null);

  // Halfway through 2000ms TTL -> opacity is half (0.25)
  const halfFaded = pruneHighlightStrokes(hl, 3000);
  assert.equal(halfFaded.strokes.length, 1);
  assert.equal(halfFaded.strokes[0].currentOpacity, 0.25);

  // After TTL elapsed -> removed completely
  const gone = pruneHighlightStrokes(hl, 4000);
  assert.equal(gone.strokes.length, 0);

  assert.equal(clearHighlights(hl).strokes.length, 0);
});

test('reveal curtain supports drag, edge/corner resize, edge presets, and stays clamped inside [0..1]', () => {
  let curtain = createCurtainState({ visible: false, x: 0, y: 0, width: 0.5, height: 0.5 });
  curtain = setCurtainVisible(curtain, true);
  assert.equal(curtain.visible, true);

  // Drag past bottom-right clamps cleanly at (0.5, 0.5)
  curtain = moveCurtain(curtain, 2.0, 2.0);
  assert.equal(curtain.x, 0.5);
  assert.equal(curtain.y, 0.5);

  // Resize from top-left inwards and outwards
  curtain = resizeCurtain(curtain, 'top-left', -0.2, -0.1);
  assert.equal(curtain.x, 0.3);
  assert.equal(curtain.y, 0.4);
  assert.equal(curtain.width, 0.7);
  assert.equal(curtain.height, 0.6);

  // Quick edge reveal presets
  const bottomCover = setCurtainRevealEdge(curtain, 'bottom', 0.35);
  assert.equal(bottomCover.x, 0);
  assert.equal(bottomCover.y, 0.65);
  assert.equal(bottomCover.width, 1);
  assert.equal(bottomCover.height, 0.35);

  const reset = resetCurtain(bottomCover);
  assert.equal(reset.x, 0);
  assert.equal(reset.y, 0);
  assert.equal(reset.width, 1);
  assert.equal(reset.height, 0.5);
});

test('math grid templates generate deterministic Cartesian, millimeter, and geometry primitives', () => {
  const none = buildMathGridTemplate('none');
  assert.equal(none.lines.length, 0);
  assert.equal(none.axes.length, 0);

  const cartesian = buildMathGridTemplate('cartesian', { orientation: 'landscape-cw', stepPx: 100 });
  assert.equal(cartesian.bounds.width, 1400);
  assert.equal(cartesian.bounds.height, 1000);
  assert.equal(cartesian.axes.length, 2);
  assert.ok(cartesian.ticks.length > 10);
  assert.ok(cartesian.labels.length > 10);

  const millimeter = buildMathGridTemplate('millimeter', { width: 200, height: 200, stepPx: 10 });
  const majorLines = millimeter.lines.filter((l) => l.weight === 'major');
  const mediumLines = millimeter.lines.filter((l) => l.weight === 'medium');
  const minorLines = millimeter.lines.filter((l) => l.weight === 'minor');
  assert.ok(majorLines.length > 0);
  assert.ok(mediumLines.length > 0);
  assert.ok(minorLines.length > 0);

  const geometry = buildMathGridTemplate('geometry', { width: 400, height: 400, stepPx: 40 });
  const guides = geometry.lines.filter((l) => l.weight === 'guide');
  assert.ok(guides.length > 0);
});

test('virtual ruler, protractor, and compass geometry helpers compute accurate projections and arcs', () => {
  // Ruler horizontal at y=500, x=100..700, 50px per cm
  let ruler = createRulerState({ x: 100, y: 500, angleDeg: 0, lengthPx: 600, pxPerCm: 50 });
  const snapped = snapPointToRulerEdge({ x: 250, y: 512 }, ruler, 20);
  assert.equal(snapped.snapped, true);
  assert.equal(snapped.x, 250);
  assert.equal(snapped.y, 500);
  assert.equal(snapped.positionCm, 3);

  const far = snapPointToRulerEdge({ x: 250, y: 600 }, ruler, 20);
  assert.equal(far.snapped, false);

  const dist = measureAlongRuler({ x: 100, y: 500 }, { x: 350, y: 500 }, ruler);
  assert.equal(dist.px, 250);
  assert.equal(dist.cm, 5);

  ruler = rotateRuler(moveRuler(ruler, 50, -50), 90);
  assert.equal(ruler.x, 150);
  assert.equal(ruler.y, 450);
  assert.equal(ruler.angleDeg, 90);

  // Protractor measuring exact 90 degree angle
  const protractor = createProtractorState({ cx: 500, cy: 500, radius: 150 });
  const angle = measureProtractorAngle(protractor, { x: 600, y: 500 }, { x: 500, y: 600 });
  assert.equal(angle.interiorDeg, 90);
  assert.equal(angle.supplementaryDeg, 90);
  assert.equal(snapAngleToProtractor(43.8, 5), 45);

  // Compass arc sampling verifies all points lie on exact radius
  let compass = createCompassState({ cx: 300, cy: 400, radius: 100, startAngleDeg: 0, sweepAngleDeg: 180 });
  compass = setCompassRadius(compass, 120);
  const pts = sampleCompassArc(compass, 12);
  assert.equal(pts.length, 13);
  for (const [px, py] of pts) {
    const r = Math.hypot(px - 300, py - 400);
    assert.ok(Math.abs(r - 120) < 0.01);
  }
});

test('configurable classroom timer supports 5/10/15 min presets, play/pause/reset, and optional Web Audio chime', () => {
  assert.deepEqual([...TIMER_PRESETS_MINUTES], [5, 10, 15]);

  let timer = createClassroomTimerState({ presetMinutes: 5, chimeEnabled: true });
  assert.equal(formatTimerDisplay(timer.remainingMs), '05:00');
  assert.equal(timer.status, 'idle');

  timer = selectTimerPreset(timer, 10);
  assert.equal(formatTimerDisplay(timer.remainingMs), '10:00');

  timer = selectTimerPreset(timer, 15);
  assert.equal(formatTimerDisplay(timer.remainingMs), '15:00');

  timer = startTimer(timer, 1000);
  assert.equal(timer.status, 'running');

  timer = tickTimer(timer, 61000); // 1 minute elapsed
  assert.equal(formatTimerDisplay(timer.remainingMs), '14:00');
  assert.equal(timer.justFinished, false);

  timer = pauseTimer(timer, 91000); // 30 more seconds elapsed
  assert.equal(timer.status, 'paused');
  assert.equal(formatTimerDisplay(timer.remainingMs), '13:30');

  timer = startTimer(timer, 100000);
  timer = tickTimer(timer, 100000 + 13 * 60 * 1000 + 30 * 1000);
  assert.equal(timer.status, 'finished');
  assert.equal(timer.remainingMs, 0);
  assert.equal(timer.justFinished, true);
  assert.equal(formatTimerDisplay(timer.remainingMs), '00:00');

  timer = resetTimer(timer);
  assert.equal(timer.status, 'idle');
  assert.equal(formatTimerDisplay(timer.remainingMs), '15:00');

  // Chime disabled -> no-op
  assert.deepEqual(playAttentionChime({ enabled: false }), { played: false, reason: 'disabled' });

  // Chime with mock Web Audio API -> plays 2 notes
  let startedOscs = 0;
  class MockAudioContext {
    constructor() {
      this.currentTime = 0;
      this.destination = {};
    }
    createOscillator() {
      return {
        type: 'sine',
        frequency: { setValueAtTime() {} },
        connect() {},
        start() { startedOscs += 1; },
        stop() {},
      };
    }
    createGain() {
      return {
        gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
        connect() {},
      };
    }
  }
  const chimeResult = playAttentionChime({ enabled: true, audioContextFactory: MockAudioContext });
  assert.equal(chimeResult.played, true);
  assert.equal(startedOscs, 2);
});

test('teacher board controller respects teacherTools feature flag (safe off-by-default)', () => {
  const flags = createFeatureFlagsRegistry({ storage: createMemoryStorageAdapter() });
  const controller = createTeacherBoardController({ featureFlags: flags });

  // Off by default: actions are blocked safely
  assert.equal(controller.isAllowed(), false);
  controller.setActiveTool('laser');
  controller.setGridTemplate('cartesian');
  controller.setPresentation(true);
  assert.equal(controller.getState().activeTool, 'none');
  assert.equal(controller.getState().gridTemplate, 'none');
  assert.equal(controller.getState().presentation.active, false);

  // Enable flag -> actions succeed
  flags.set('teacherTools', true);
  assert.equal(controller.isAllowed(), true);
  controller.setActiveTool('laser');
  controller.setGridTemplate('cartesian');
  controller.setPresentation(true);
  assert.equal(controller.getState().activeTool, 'laser');
  assert.equal(controller.getState().gridTemplate, 'cartesian');
  assert.equal(controller.getState().presentation.active, true);
  controller.destroy();
});
