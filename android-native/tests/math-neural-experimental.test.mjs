import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FEATURE_FLAGS,
  RASTER_DIM,
  KINEMATIC_DIM,
  TOTAL_FEATURE_DIM,
  isNeuralExperimentalEnabled,
  rasterizeStrokes16x16,
  extractKinematicFeatures,
  extractNeuralFeatureVector,
  trainExperimentalNeuralModel,
  predictExperimentalNeural,
  serializeNeuralModel,
  deserializeNeuralModel,
  benchmarkNeuralVsBaseline
} from '../src/math/math-neural-experimental.mjs';

function makeStrokeSample(symbol, variant = 0) {
  const jitter = (variant % 5) * 2.5;
  const t0 = 1000 + variant * 50;
  if (symbol === '1') {
    return {
      symbol,
      strokes: [{
        id: `s1_${variant}`,
        pts: [
          [100 + jitter, 100, 0.5, t0],
          [102 + jitter, 150, 0.6, t0 + 16],
          [103 + jitter, 210, 0.55, t0 + 32]
        ]
      }]
    };
  }
  if (symbol === '0') {
    const pts = [];
    for (let k = 0; k <= 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      pts.push([140 + Math.cos(a) * (32 + jitter * 0.5), 160 + Math.sin(a) * 48, 0.65, t0 + k * 12]);
    }
    return { symbol, strokes: [{ id: `s0_${variant}`, pts }] };
  }
  if (symbol === '+') {
    return {
      symbol,
      strokes: [
        {
          id: `sp_v_${variant}`,
          pts: [
            [140, 110 + jitter, 0.7, t0],
            [140, 200 + jitter, 0.7, t0 + 25]
          ]
        },
        {
          id: `sp_h_${variant}`,
          pts: [
            [95 + jitter, 155, 0.7, t0 + 60],
            [185 + jitter, 155, 0.7, t0 + 85]
          ]
        }
      ]
    };
  }
  // '7'
  return {
    symbol: '7',
    strokes: [{
      id: `s7_${variant}`,
      pts: [
        [100 + jitter, 100, 0.6, t0],
        [170 + jitter, 100, 0.6, t0 + 18],
        [120 + jitter, 210, 0.5, t0 + 44]
      ]
    }]
  };
}

test('feature flag neuralExperimental es false por defecto y bloquea inferencia cuando está desactivado', () => {
  assert.equal(DEFAULT_FEATURE_FLAGS.neuralExperimental, false);
  assert.equal(isNeuralExperimentalEnabled(), false);
  assert.equal(isNeuralExperimentalEnabled({ neuralExperimental: false }), false);
  assert.equal(isNeuralExperimentalEnabled({ neuralExperimental: true }), true);

  const train = ['1', '0', '+'].flatMap(sym => [0, 1, 2].map(v => makeStrokeSample(sym, v)));
  const model = trainExperimentalNeuralModel(train, { epochs: 15, hiddenDim: 24 });
  assert.equal(model.experimental, true);

  // Sin activar flag -> no reemplaza al motor estable
  const gated = predictExperimentalNeural(model, makeStrokeSample('1', 9).strokes);
  assert.equal(gated.enabled, false);
  assert.equal(gated.usedFallback, true);
  assert.equal(gated.reason, 'feature_flag_disabled');
  assert.equal(gated.predicted, null);
  assert.deepEqual(gated.predictions, []);
});

test('raster 16x16 y extracción cinemática completa en Float32Array sin mutar trazos', () => {
  const sample = makeStrokeSample('+', 1);
  const snapshot = JSON.stringify(sample);

  const raster = rasterizeStrokes16x16(sample.strokes);
  assert.ok(raster instanceof Float32Array);
  assert.equal(raster.length, RASTER_DIM);
  assert.ok(raster.some(v => v > 0), 'El raster debe tener tinta');

  const kin = extractKinematicFeatures(sample.strokes);
  assert.ok(kin instanceof Float32Array);
  assert.equal(kin.length, KINEMATIC_DIM);
  assert.ok(kin.every(v => Number.isFinite(v)));
  // strokeCount = 2 -> kin[25] = 2/6
  assert.ok(Math.abs(kin[25] - 2 / 6) < 1e-4);

  const full = extractNeuralFeatureVector(sample.strokes);
  assert.ok(full instanceof Float32Array);
  assert.equal(full.length, TOTAL_FEATURE_DIM);

  // Inmutabilidad estricta
  assert.equal(JSON.stringify(sample), snapshot);
});

test('entrenamiento local, predicción con flag activo y serialización Float32Array', () => {
  const classes = ['1', '0', '+', '7'];
  const train = classes.flatMap(sym => [0, 1, 2, 3, 4].map(v => makeStrokeSample(sym, v)));
  const model = trainExperimentalNeuralModel(train, { epochs: 40, hiddenDim: 32, seed: 42 });

  assert.equal(model.experimental, true);
  assert.ok(model.memoryBytes > 0);
  assert.ok(model.finalTrainLoss < 0.5);

  for (const sym of classes) {
    const testSample = makeStrokeSample(sym, 8);
    const pred = predictExperimentalNeural(model, testSample.strokes, {
      featureFlags: { neuralExperimental: true }
    });
    assert.equal(pred.enabled, true);
    assert.equal(pred.experimental, true);
    assert.equal(pred.predicted, sym);
    assert.ok(pred.confidence > 0.5);
  }

  // Serialización y deserialización preservan predicción exacta
  const rawJson = serializeNeuralModel(model);
  const restored = deserializeNeuralModel(rawJson);
  assert.ok(restored.weights.w1 instanceof Float32Array);
  assert.equal(restored.memoryBytes, model.memoryBytes);

  const predRestored = predictExperimentalNeural(restored, makeStrokeSample('+', 9).strokes, {
    featureFlags: { neuralExperimental: true }
  });
  assert.equal(predRestored.predicted, '+');
});

test('benchmarkNeuralVsBaseline mide precisión, latencia y memoria honestamente sin reemplazar baseline sin superioridad', () => {
  const classes = ['1', '0', '+', '7'];
  const trainSamples = classes.flatMap(sym => [0, 1, 2, 3].map(v => makeStrokeSample(sym, v)));
  const evalSamples = classes.flatMap(sym => [6, 7].map(v => makeStrokeSample(sym, v)));

  const report = benchmarkNeuralVsBaseline({
    trainSamples,
    evalSamples,
    neuralOptions: { epochs: 35, hiddenDim: 32, seed: 7 }
  });

  assert.equal(report.experimental, true);
  assert.equal(report.stableEngineDefault, true);
  assert.equal(report.defaultFeatureFlag, false);
  assert.equal(report.evalCount, evalSamples.length);
  assert.ok(report.baseline.accuracy >= 0 && report.baseline.accuracy <= 1);
  assert.ok(report.neural.accuracy >= 0 && report.neural.accuracy <= 1);
  assert.ok(report.neural.memoryBytes > 0);
  assert.ok(report.neural.latency.meanMs >= 0);

  // Como baseline ya obtiene 1.0 en este set limpio, delta <= 0 -> debe mantener baseline estable
  assert.equal(report.comparison.validatedSuperiority, false);
  assert.equal(report.comparison.recommendation, 'keep_stable_baseline');

  // Con evalSamples vacío, accuracy debe ser null (nunca inventado)
  const emptyBench = benchmarkNeuralVsBaseline({ trainSamples, evalSamples: [] });
  assert.equal(emptyBench.baseline.accuracy, null);
  assert.equal(emptyBench.neural.accuracy, null);
  assert.equal(emptyBench.comparison.recommendation, 'keep_stable_baseline');
});
