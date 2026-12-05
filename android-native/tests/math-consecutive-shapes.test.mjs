import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { recognizeAutomatic, mergeAutomatic } from '../src/math/math-auto.mjs';

function makeCircleStroke(id, cx, cy, r, steps = 48) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0.5]);
  }
  return { id, color: '#000000', width: 2.5, pts };
}

function makeLineStroke(id, x1, y1, x2, y2, steps = 16) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 0.5]);
  }
  return { id, color: '#000000', width: 2.5, pts };
}

test('math-controller wires auto+smart geometry fallback and consecutive recent-end sweep', () => {
  const src = fs.readFileSync(new URL('../src/math/math-controller.js', import.meta.url), 'utf8');
  assert.match(src, /const allowGeoFallback=cat==='auto'&&level==='smart'&&pipeResult\.winner\.domain==='geometry';/);
  assert.match(src, /const ends=Array\.from\(\{length:total-begin\},\(_,i\)=>begin\+i\+1\);/);
  assert.match(src, /const window=current\.strokes\.slice\(end-count,end\)\.filter\(s=>!closedIds\.has\(s\.id\)\);/);
});

test('consecutive circles and a following 4-stroke square all auto-convert without manual rescan', () => {
  const strokes = [
    makeCircleStroke('c1', 180, 220, 55),
    makeCircleStroke('c2', 360, 220, 55),
    makeCircleStroke('c3', 540, 220, 55),
    makeLineStroke('s1', 200, 420, 340, 420),
    makeLineStroke('s2', 340, 420, 340, 560),
    makeLineStroke('s3', 340, 560, 200, 560),
    makeLineStroke('s4', 200, 560, 200, 420),
  ];

  let objects = [];
  const total = strokes.length;
  const begin = Math.max(0, total - 9);
  const ends = Array.from({ length: total - begin }, (_, i) => begin + i + 1);

  for (const end of ends) {
    const closedIds = new Set();
    for (const obj of objects) {
      const kind = obj?.geometry?.kind;
      if (kind === 'circle' || kind === 'polygon' || kind === 'ellipse' || kind === 'text') {
        for (const src of obj.sources || []) closedIds.add(src.id);
      }
    }
    const endStroke = strokes[end - 1];
    if (!endStroke || closedIds.has(endStroke.id)) continue;
    const count = Math.min(end, 9);
    const window = strokes.slice(end - count, end).filter((s) => !closedIds.has(s.id));
    const recognized = recognizeAutomatic(window, 'auto', 'portrait');
    if (!recognized) continue;
    const merged = mergeAutomatic(objects, recognized);
    if (!merged) continue;
    objects = [...merged.objects, { ...recognized, id: 'obj-' + end, automatic: true }];
  }

  const circles = objects.filter((o) => o.geometry?.kind === 'circle');
  const polygons = objects.filter((o) => o.geometry?.kind === 'polygon');
  assert.equal(circles.length, 3, 'all 3 consecutive circles should convert automatically');
  assert.equal(polygons.length, 1, 'following 4-stroke square should still merge into 1 polygon');
});
