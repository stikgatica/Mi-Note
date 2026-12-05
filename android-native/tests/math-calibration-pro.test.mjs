import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BATCH_BLOCK_SIZES,
  CONFUSABLE_PAIRS,
  getCalibrationBlockLayout,
  createCalibrationLab,
  addCalibrationBatch,
  ingestBatchFromPage,
  inspectSample,
  listSamples,
  deleteSample,
  detectDuplicateSamples,
  detectOutliersForSymbol,
  evaluateCalibrationModel,
  buildAdaptiveTrainingPlan,
  createProfileVersion,
  listProfileVersions,
  rollbackToVersion,
  exportCalibrationLab,
  importCalibrationLab
} from '../src/math/math-calibration-pro.mjs';
import { captureBatchBaseline } from '../src/math/math-batch-calibration.mjs';

// Helpers deterministas para generar trazos sintéticos variados en celdas independientes
function makeDigitOne(seed = 0, idPrefix = 'one') {
  const dx = (seed % 5) * 180;
  const dy = Math.floor(seed / 5) * 220;
  const tilt = (seed % 7) * 1.4;
  return [{
    id: `${idPrefix}_${seed}`,
    pts: [
      [40 + dx, 40 + dy],
      [42 + dx + tilt * 0.3, 80 + dy],
      [44 + dx + tilt * 0.6, 120 + dy],
      [46 + dx + tilt, 160 + dy]
    ]
  }];
}

function makeDigitSeven(seed = 0, idPrefix = 'seven') {
  const dx = (seed % 5) * 180;
  const dy = Math.floor(seed / 5) * 220;
  const w = 55 + (seed % 6) * 3;
  return [{
    id: `${idPrefix}_${seed}`,
    pts: [
      [40 + dx, 40 + dy],
      [40 + dx + w * 0.5, 40 + dy],
      [40 + dx + w, 40 + dy],
      [40 + dx + w * 0.6, 95 + dy],
      [40 + dx + w * 0.25, 155 + dy]
    ]
  }];
}

function makeDigitZero(seed = 0, idPrefix = 'zero') {
  const cx = 140 + (seed % 5) * 3;
  const cy = 160 + Math.floor(seed / 5) * 3;
  const rx = 28 + (seed % 4) * 2;
  const ry = 42 + (seed % 3) * 2;
  const pts = [];
  for (let k = 0; k <= 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return [{ id: `${idPrefix}_${seed}`, pts }];
}

function makeWildOutlier(id = 'outlier_z') {
  // Zig-zag horizontal totalmente distinto a un '1' vertical
  return [{
    id,
    pts: [
      [100, 100], [180, 100], [120, 130], [210, 130], [130, 160], [240, 160]
    ]
  }];
}

test('soporta bloques de 5, 10, 15 y 20 muestras y rechaza tamaños inválidos', () => {
  assert.deepEqual(BATCH_BLOCK_SIZES, [5, 10, 15, 20]);
  for (const size of [5, 10, 15, 20]) {
    const layout = getCalibrationBlockLayout(size, 'portrait');
    assert.equal(layout.count, size);
    assert.equal(layout.cols * layout.rows, size);
  }
  assert.throws(() => getCalibrationBlockLayout(7), /inválido/i);
  assert.throws(() => getCalibrationBlockLayout(25), /inválido/i);
});

test('entrenamiento acumulativo, inspección y eliminación individual de muestras', () => {
  let lab = createCalibrationLab({ evalRatio: 0.2 });

  // Bloque 1 de 5 muestras de '1'
  const b1 = addCalibrationBatch(lab, {
    symbol: '1',
    blockSize: 5,
    samples: Array.from({ length: 5 }, (_, i) => makeDigitOne(i, 'b1_one'))
  });
  assert.equal(b1.accepted.length, 5);
  assert.equal(b1.rejected.length, 0);
  lab = b1.lab;

  // Bloque 2 acumulativo de 5 muestras más de '1' (distintas)
  const b2 = addCalibrationBatch(lab, {
    symbol: '1',
    blockSize: 5,
    samples: Array.from({ length: 5 }, (_, i) => makeDigitOne(i + 10, 'b2_one'))
  });
  assert.equal(b2.accepted.length, 5);
  lab = b2.lab;

  const allOnes = listSamples(lab, { symbol: '1' });
  assert.equal(allOnes.length, 10);

  // Inspeccionar una muestra individual
  const inspected = inspectSample(lab, allOnes[0].id);
  assert.equal(inspected.symbol, '1');
  assert.equal(inspected.strokeCount, 1);
  assert.ok(inspected.bbox.height > 80);

  // Eliminar muestra individual
  const del = deleteSample(lab, allOnes[0].id);
  assert.equal(del.deleted, true);
  assert.equal(listSamples(del.lab, { symbol: '1' }).length, 9);
  assert.equal(listSamples(del.lab, { symbol: '1', includeDeleted: true }).length, 10);
});

test('detección y rechazo de muestras duplicadas por stroke ID y geometría idéntica', () => {
  let lab = createCalibrationLab();
  const baseSample = makeDigitSeven(1, 'dup_test');
  const cloneSameGeometryDifferentId = [{
    id: 'different_stroke_id',
    pts: baseSample[0].pts.map(p => p.slice())
  }];

  const res = addCalibrationBatch(lab, {
    symbol: '7',
    blockSize: 5,
    samples: [baseSample, baseSample, cloneSameGeometryDifferentId, makeDigitSeven(2, 'uniq_7')]
  });

  assert.equal(res.accepted.length, 2);
  assert.equal(res.rejected.length, 2);
  assert.ok(res.rejected.every(r => r.reason === 'duplicate_sample'));

  // Verificar helper standalone detectDuplicateSamples
  const dupCheck = detectDuplicateSamples([
    { id: 'a', symbol: '7', strokes: baseSample, signature: res.accepted[0].signature },
    { id: 'b', symbol: '7', strokes: cloneSameGeometryDifferentId, signature: res.accepted[0].signature }
  ]);
  assert.equal(dupCheck.duplicateCount, 1);
  assert.deepEqual(dupCheck.duplicateIds, ['b']);
});

test('detección estadística de outliers por IQR y z-score sobre distancia de firma', () => {
  let lab = createCalibrationLab();
  const normalOnes = Array.from({ length: 8 }, (_, i) => makeDigitOne(i, 'norm_1'));
  const batch = addCalibrationBatch(lab, {
    symbol: '1',
    blockSize: 10,
    samples: [...normalOnes, makeWildOutlier('wild_1')],
    rejectDuplicates: false
  });

  assert.equal(batch.accepted.length, 9);
  const outlierSample = batch.accepted.find(s => s.strokes[0].id === 'wild_1');
  assert.ok(outlierSample);

  const report = detectOutliersForSymbol(batch.lab.samples);
  assert.ok(report.stats);
  assert.ok(report.outlierIds.includes(outlierSample.id), 'Debe detectar la muestra anómala como outlier');
  const entry = report.items.find(it => it.sampleId === outlierSample.id);
  assert.equal(entry.isOutlier, true);
  assert.ok(entry.iqrOutlier || entry.zOutlier);
});

test('separación estricta train vs held-out eval sin fuga de datos y métricas reales (nunca falsas)', () => {
  let lab = createCalibrationLab({ evalRatio: 0.2 });

  // Sin muestras eval -> accuracy debe ser null, jamás un porcentaje inventado
  const emptyEval = evaluateCalibrationModel(lab);
  assert.equal(emptyEval.evalCount, 0);
  assert.equal(emptyEval.accuracy, null);
  assert.equal(emptyEval.leakageCheck.hasLeakage, false);

  // Entrenar 10 muestras de '1', 10 de '7' y 10 de '0'
  lab = addCalibrationBatch(lab, {
    symbol: '1',
    blockSize: 10,
    samples: Array.from({ length: 10 }, (_, i) => makeDigitOne(i, 'ev_1')),
    rejectDuplicates: false
  }).lab;
  lab = addCalibrationBatch(lab, {
    symbol: '7',
    blockSize: 10,
    samples: Array.from({ length: 10 }, (_, i) => makeDigitSeven(i, 'ev_7')),
    rejectDuplicates: false
  }).lab;
  lab = addCalibrationBatch(lab, {
    symbol: '0',
    blockSize: 10,
    samples: Array.from({ length: 10 }, (_, i) => makeDigitZero(i, 'ev_0')),
    rejectDuplicates: false
  }).lab;

  const evalRes = evaluateCalibrationModel(lab);
  assert.equal(evalRes.leakageCheck.hasLeakage, false);
  assert.equal(evalRes.leakageCheck.sampleIdOverlap, 0);
  assert.equal(evalRes.leakageCheck.strokeIdOverlap, 0);
  assert.equal(evalRes.evalCount, 6); // 20% de 30 = 6 muestras held-out
  assert.equal(evalRes.trainCount, 24);
  assert.equal(evalRes.accuracy, 1);
  assert.equal(evalRes.confusionMatrix['1']['1'], 2);
  assert.equal(evalRes.confusionMatrix['7']['7'], 2);
  assert.equal(evalRes.confusionMatrix['0']['0'], 2);
});

test('entrenador adaptativo prioriza pares confusables con errores reales en held-out', () => {
  assert.ok(CONFUSABLE_PAIRS.some(([a, b]) => a === '1' && b === '7'));
  assert.ok(CONFUSABLE_PAIRS.some(([a, b]) => a === 'x' && b === '×'));

  let lab = createCalibrationLab({ evalRatio: 0.2 });
  // Agregar 4 muestras train de '1' y 4 de '7'
  lab = addCalibrationBatch(lab, {
    symbol: '1',
    blockSize: 5,
    samples: Array.from({ length: 4 }, (_, i) => ({ strokes: makeDigitOne(i, 'tr1'), forceSplit: 'train' })),
    rejectDuplicates: false
  }).lab;
  lab = addCalibrationBatch(lab, {
    symbol: '7',
    blockSize: 5,
    samples: Array.from({ length: 4 }, (_, i) => ({ strokes: makeDigitSeven(i, 'tr7'), forceSplit: 'train' })),
    rejectDuplicates: false
  }).lab;
  // Agregar 2 muestras eval etiquetadas '7' pero escritas como '1' (simula confusión real 7->1)
  lab = addCalibrationBatch(lab, {
    symbol: '7',
    blockSize: 5,
    samples: [
      { strokes: makeDigitOne(20, 'conf_7a'), forceSplit: 'eval' },
      { strokes: makeDigitOne(21, 'conf_7b'), forceSplit: 'eval' }
    ],
    rejectDuplicates: false
  }).lab;

  const evalRes = evaluateCalibrationModel(lab);
  assert.equal(evalRes.evalCount, 2);
  assert.equal(evalRes.correct, 0);
  assert.equal(evalRes.accuracy, 0);
  assert.equal(evalRes.confusionMatrix['7']['1'], 2);

  const plan = buildAdaptiveTrainingPlan(lab, evalRes);
  assert.equal(plan.evaluatedAccuracy, 0);
  assert.deepEqual(plan.recommendations[0].pair, ['1', '7']);
  assert.equal(plan.recommendations[0].observedEvalErrors, 2);
  assert.equal(plan.recommendations[0].reason, 'heldout_confusion_detected');
});

test('versionado de perfiles, rollback y export/import JSON portátil', () => {
  let lab = createCalibrationLab();
  assert.equal(listProfileVersions(lab).length, 1);

  const b1 = addCalibrationBatch(lab, {
    symbol: '1',
    blockSize: 5,
    samples: Array.from({ length: 5 }, (_, i) => makeDigitOne(i, 'v1_1')),
    snapshotLabel: 'after-ones',
    rejectDuplicates: false
  });
  lab = b1.lab;
  const vAfterOnes = b1.version.versionId;

  const b2 = addCalibrationBatch(lab, {
    symbol: '7',
    blockSize: 5,
    samples: Array.from({ length: 5 }, (_, i) => makeDigitSeven(i, 'v2_7')),
    snapshotLabel: 'after-sevens',
    rejectDuplicates: false
  });
  lab = b2.lab;
  assert.equal(listSamples(lab).length, 10);

  // Snapshot manual adicional
  const manual = createProfileVersion(lab, { label: 'manual-checkpoint' });
  lab = manual.lab;
  assert.equal(listProfileVersions(lab).length, 4);

  // Rollback a vAfterOnes -> solo quedan las 5 muestras de '1' activas
  const rolled = rollbackToVersion(lab, vAfterOnes);
  assert.equal(rolled.lab.activeVersionId, vAfterOnes);
  assert.equal(listSamples(rolled.lab).length, 5);
  assert.ok(listSamples(rolled.lab).every(s => s.symbol === '1'));

  // Exportar e importar JSON preserva estado exacto
  const exported = exportCalibrationLab(rolled.lab);
  const imported = importCalibrationLab(exported);
  assert.equal(imported.activeVersionId, vAfterOnes);
  assert.equal(listSamples(imported).length, 5);
  assert.equal(listProfileVersions(imported).length, 4);

  // Integración directa con página de math-batch-calibration
  const page = { id: 'cal_page_1', orientation: 'portrait', strokes: [] };
  const baseline = captureBatchBaseline(page, 5);
  page.strokes.push(
    { id: 'p1', pts: [[40, 40], [45, 180]] },
    { id: 'p2', pts: [[240, 40], [250, 180]] }
  );
  const ingested = ingestBatchFromPage(imported, page, baseline, '1', { rejectDuplicates: false });
  assert.equal(ingested.accepted.length, 2);
});
