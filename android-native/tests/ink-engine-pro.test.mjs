import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  INK_PAGE_WIDTH,
  INK_PAGE_HEIGHT,
  InkEnginePro,
  SpatialTileIndex,
  ViewportTransform,
  computeAdaptiveWidth,
  catmullRomToCubicBezier,
  selectStrokesByLasso,
  buildRecognitionFeed,
} from '../src/ink-engine-pro.mjs';

function makeLineStroke(id, x0, y0, x1, y1, count = 12, extra = {}) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0 : i / (count - 1);
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    const p = 0.25 + 0.65 * Math.sin(t * Math.PI);
    pts.push([x, y, p, i * 16]);
  }
  return { id, color: '#111827', width: 2.5, pts, ...extra };
}

function createMockCtx() {
  const calls = { save: 0, restore: 0, clip: 0, bezier: 0, arc: 0, rect: null };
  return {
    calls,
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: '',
    lineJoin: '',
    save() { calls.save++; },
    restore() { calls.restore++; },
    setTransform() {},
    beginPath() {},
    rect(x, y, w, h) { calls.rect = { x, y, w, h }; },
    clip() { calls.clip++; },
    moveTo() {},
    bezierCurveTo() { calls.bezier++; },
    arc() { calls.arc++; },
    stroke() {},
    fill() {},
  };
}

test('A5 coordinate constants match Mi Note 1000x1400', () => {
  assert.equal(INK_PAGE_WIDTH, 1000);
  assert.equal(INK_PAGE_HEIGHT, 1400);
});

test('Layer 1 (originalInk): strictly immutable raw X10 coords across transforms and erasing', () => {
  const engine = new InkEnginePro();
  const x10Stroke = makeLineStroke('x10-1', 100, 100, 300, 100, 15, {
    x10: {
      device: 'Huion Note X10',
      mode: 'note',
      rotation: 0,
      limits: { maxX: 15000, maxY: 21000, maxPressure: 8191 },
      raw: [
        [1500, 1500, 2048],
        [4500, 1500, 4096],
      ],
    },
  });

  engine.addStroke(x10Stroke);
  const orig = engine.getOriginalStroke('x10-1');
  const snapshotBefore = JSON.stringify(orig);

  // Attempting to mutate frozen originalInk throws in strict mode
  assert.throws(() => { orig.pts[0][0] = 999; }, TypeError);
  assert.throws(() => { orig.x10.raw[0][0] = 0; }, TypeError);

  // Transform, segment-erase, full-erase, and recognition feed must not mutate originalInk
  engine.transformStrokes(['x10-1'], { tx: 120, ty: 80, scale: 1.5, rotation: Math.PI / 6, pivotX: 200, pivotY: 100 });
  engine.eraseSegment([320, 180], 20);
  engine.getRecognitionFeed({ normalize: true, orientation: 'landscape-cw' });

  assert.equal(engine.originalInk.verifyImmutability(), true);
  assert.equal(JSON.stringify(engine.getOriginalStroke('x10-1')), snapshotBefore);
});

test('Layer 2 (visualInk): adaptive pressure width & Catmull-Rom cubic Bézier path cache', () => {
  const light = computeAdaptiveWidth(3, 0.1, 10);
  const heavy = computeAdaptiveWidth(3, 0.95, 2);
  assert.ok(heavy > light, `heavy (${heavy}) should be wider than light (${light})`);

  const fast = computeAdaptiveWidth(3, 0.6, 40);
  const slow = computeAdaptiveWidth(3, 0.6, 2);
  assert.ok(slow > fast, 'slower stroke should produce slightly thicker ink than fast stroke');

  const engine = new InkEnginePro();
  engine.addStroke(makeLineStroke('s1', 50, 50, 250, 120, 10));
  const v1 = engine.getVisualStroke('s1');
  const v2 = engine.getVisualStroke('s1');
  assert.strictEqual(v1, v2, 'visual path cache should reuse identical object when stroke unchanged');
  assert.equal(v1.segments.length, 9);
  assert.ok(Array.isArray(v1.segments[0].cp1) && Array.isArray(v1.segments[0].cp2));

  // Single-point dot stroke
  const dotSegs = catmullRomToCubicBezier([[100, 200, 0.7]], { baseWidth: 4 });
  assert.equal(dotSegs.length, 1);
  assert.equal(dotSegs[0].dot, true);
});

test('Layer 2 (visualInk): incremental dirty-rect rendering only draws affected strokes', () => {
  const engine = new InkEnginePro();
  // Stroke A in top-left, Stroke B in bottom-right
  engine.addStroke(makeLineStroke('top-left', 20, 20, 120, 80, 8));
  engine.addStroke(makeLineStroke('bottom-right', 800, 1200, 950, 1320, 8));

  const ctx = createMockCtx();
  const first = engine.renderDirty(ctx, { forceFull: true });
  assert.equal(first.renderedStrokes, 2);
  assert.equal(ctx.calls.clip, 1);

  // Now nothing is dirty
  const idle = engine.renderDirty(ctx);
  assert.equal(idle.renderedStrokes, 0);
  assert.equal(idle.dirtyRect, null);

  // Transform only bottom-right stroke -> only 1 stroke should be re-rendered!
  engine.transformStrokes(['bottom-right'], { tx: -20, ty: -10 });
  const incremental = engine.renderDirty(ctx);
  assert.equal(incremental.renderedStrokes, 1);
  assert.ok(incremental.dirtyRect.minX > 700, 'dirty rect should be localized to bottom-right');
});

test('Layer 2 (visualInk): Zoom & pan viewport math preserves focal point and round-trips', () => {
  const vp = new ViewportTransform();
  vp.fitToViewport(500, 700);
  assert.ok(Math.abs(vp.zoom - 0.5) < 1e-6);

  // Zoom 2x around screen point (250, 350) -> page point under cursor must stay fixed
  const beforePage = vp.screenToPage(250, 350);
  vp.zoomAt(250, 350, 2);
  const afterPage = vp.screenToPage(250, 350);
  assert.ok(Math.abs(beforePage[0] - afterPage[0]) < 1e-6);
  assert.ok(Math.abs(beforePage[1] - afterPage[1]) < 1e-6);

  const [sx, sy] = vp.pageToScreen(400, 600);
  const [px, py] = vp.screenToPage(sx, sy);
  assert.ok(Math.abs(px - 400) < 1e-6);
  assert.ok(Math.abs(py - 600) < 1e-6);

  const visible = vp.getVisiblePageRect(500, 700);
  assert.ok(visible.maxX > visible.minX && visible.maxY > visible.minY);
});

test('Layer 3 (recognitionInk): independent normalized feed decoupled from visual styling', () => {
  const engine = new InkEnginePro();
  engine.addStroke(makeLineStroke('r1', 100, 200, 300, 200, 5, { color: '#ff0000', width: 9 }));
  engine.addStroke(makeLineStroke('r2', 100, 300, 300, 300, 5, { color: '#00ff00', width: 1 }));

  const feed = engine.getRecognitionFeed({ resampleSpacing: 10, normalize: true });
  assert.equal(feed.normalized, true);
  assert.equal(feed.strokes.length, 2);
  // Resampled points should be more numerous than raw 5 points for length 200 with spacing 10
  assert.ok(feed.strokes[0].pts.length >= 18);
  // Normalized coordinates must be within [0, 1]
  for (const s of feed.strokes) {
    assert.equal(s.color, undefined, 'recognition feed should not carry visual color');
    for (const [x, y] of s.pts) {
      assert.ok(x >= -1e-6 && x <= 1 + 1e-6);
      assert.ok(y >= -1e-6 && y <= 1 + 1e-6);
    }
  }

  // Landscape orientation transforms coordinates without mutating originalInk
  const cwFeed = buildRecognitionFeed([engine.getOriginalStroke('r1')], { orientation: 'landscape-cw', resampleSpacing: 0 });
  assert.deepEqual(cwFeed.strokes[0].pts[0], [INK_PAGE_HEIGHT - 200, 100]);
});

test('Lasso selection (selectStrokesByLasso): majority, contain, and intersect modes', () => {
  const engine = new InkEnginePro();
  engine.addStroke(makeLineStroke('inside', 120, 120, 180, 180, 10));
  engine.addStroke(makeLineStroke('crossing', 50, 150, 300, 150, 10));
  engine.addStroke(makeLineStroke('outside', 600, 600, 700, 700, 10));

  const lasso = [
    [100, 100],
    [200, 100],
    [200, 200],
    [100, 200],
  ];

  assert.deepEqual(engine.selectStrokesByLasso(lasso, { mode: 'contain' }), ['inside']);
  const intersected = engine.selectStrokesByLasso(lasso, { mode: 'intersect' }).sort();
  assert.deepEqual(intersected, ['crossing', 'inside']);

  // Standalone function test
  const standalone = selectStrokesByLasso(engine.exportMiNoteStrokes(), lasso, { mode: 'contain' });
  assert.deepEqual(standalone, ['inside']);
});

test('Non-destructive affine transform, reset, and mi-note-v1 export compatibility', () => {
  const engine = new InkEnginePro();
  engine.addStroke(makeLineStroke('t1', 100, 100, 200, 100, 5, {
    x10: { device: 'Huion Note X10', raw: [[1000, 1000, 3000]] },
  }));

  engine.transformStrokes(['t1'], { tx: 50, ty: 25 });
  engine.transformStrokes(['t1'], { scale: 2, pivotX: 150, pivotY: 125 });

  const exported = engine.exportMiNoteStrokes();
  assert.equal(exported.length, 1);
  // First point was (100,100) -> + (50,25) = (150,125) -> scale 2 around (150,125) = (150,125)
  assert.ok(Math.abs(exported[0].pts[0][0] - 150) < 1e-6);
  assert.ok(Math.abs(exported[0].pts[0][1] - 125) < 1e-6);
  // Second endpoint was (200,100) -> (250,125) -> scale 2 around (150,125) = (350,125)
  assert.ok(Math.abs(exported[0].pts[4][0] - 350) < 1e-6);
  // x10.raw preserved untouched
  assert.deepEqual(exported[0].x10.raw, [[1000, 1000, 3000]]);
  assert.ok(Array.isArray(exported[0].transform.matrix));

  // Reset restores exact original coordinates
  engine.resetStrokeTransforms(['t1']);
  const resetExport = engine.exportMiNoteStrokes();
  assert.ok(Math.abs(resetExport[0].pts[0][0] - 100) < 1e-6);
  assert.ok(Math.abs(resetExport[0].pts[4][0] - 200) < 1e-6);
  assert.equal(resetExport[0].transform, undefined);
});

test('Segment-level AND full-stroke eraser with exact delta undo/redo', () => {
  const engine = new InkEnginePro();
  engine.addStroke(makeLineStroke('long-stroke', 100, 200, 500, 200, 41));
  engine.addStroke(makeLineStroke('other-stroke', 100, 400, 300, 400, 10));

  // Segment-erase the middle of 'long-stroke' around x=300, y=200
  const splitRes = engine.eraseSegment([300, 200], 25);
  assert.deepEqual(splitRes.removedIds, ['long-stroke']);
  assert.equal(splitRes.createdIds.length, 2, 'erasing the middle should split stroke into 2 surviving segments');
  assert.equal(engine.getActiveStrokeCount(), 3);

  // Undo restores the exact unbroken stroke
  assert.equal(engine.undo(), true);
  assert.equal(engine.getActiveStrokeCount(), 2);
  assert.ok(engine.getVisualStroke('long-stroke'));

  // Redo splits it again
  assert.equal(engine.redo(), true);
  assert.equal(engine.getActiveStrokeCount(), 3);

  // Full-stroke erase removes 'other-stroke' completely
  const removed = engine.eraseFullStroke([200, 400], 20);
  assert.deepEqual(removed, ['other-stroke']);
  assert.equal(engine.getActiveStrokeCount(), 2);

  // Undo restores 'other-stroke'
  engine.undo();
  assert.equal(engine.getActiveStrokeCount(), 3);
  assert.equal(engine.originalInk.verifyImmutability(), true);
});

test('Performance & memory: 2,000-stroke spatial index & delta-compressed undo/redo', () => {
  const engine = new InkEnginePro({ tileSize: 64 });
  const t0 = performance.now();

  for (let i = 0; i < 2000; i++) {
    const col = i % 40;
    const row = Math.floor(i / 40);
    const x0 = 10 + col * 24;
    const y0 = 10 + row * 27;
    engine.addStroke(makeLineStroke(`bulk_${i}`, x0, y0, x0 + 18, y0 + 14, 12), { recordHistory: false });
  }
  const insertMs = performance.now() - t0;
  assert.equal(engine.getActiveStrokeCount(), 2000);
  assert.ok(insertMs < 2000, `Inserting 2,000 strokes took ${insertMs.toFixed(1)}ms`);

  // Spatial query on a small 80x80 region should be very fast and return only local strokes
  const qStart = performance.now();
  let hits = [];
  for (let k = 0; k < 100; k++) {
    hits = engine.visualInk.spatialIndex.queryRect({ minX: 200, minY: 200, maxX: 280, maxY: 280 });
  }
  const avgQueryMs = (performance.now() - qStart) / 100;
  assert.ok(hits.length > 0 && hits.length < 60, `Expected localized hits, got ${hits.length}`);
  assert.ok(avgQueryMs < 5, `Average spatial query took ${avgQueryMs.toFixed(3)}ms`);

  // Perform 50 operations on the 2,000-stroke page and check delta undo/redo memory footprint
  for (let i = 0; i < 25; i++) {
    engine.transformStrokes([`bulk_${i}`], { tx: 5, ty: 5 });
  }
  for (let i = 25; i < 50; i++) {
    engine.addStroke(makeLineStroke(`extra_${i}`, 500 + i, 500, 520 + i, 520, 8));
  }

  const stats = engine.history.getStats();
  assert.equal(stats.undoCount, 50);
  // Full-snapshot undo for 50 steps of 2,000 strokes would be > 25 MB; delta stack must be < 25 KB!
  assert.ok(
    stats.estimatedBytes < 25_000,
    `Delta undo stack should be compact (<25KB), got ${stats.estimatedBytes} bytes`
  );

  // Undo all 50 operations and verify count returns to 2,000
  for (let i = 0; i < 50; i++) assert.equal(engine.undo(), true);
  assert.equal(engine.getActiveStrokeCount(), 2000);

  // Redo all 50 operations and verify count returns to 2,025
  for (let i = 0; i < 50; i++) assert.equal(engine.redo(), true);
  assert.equal(engine.getActiveStrokeCount(), 2025);
});
