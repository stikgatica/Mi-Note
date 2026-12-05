/* Mi Note Professional — Arquitectura Neuronal Local Experimental (Agente 6).
 * Módulo ES puro (Float32Array), 100% offline, desacoplado del motor estable.
 *
 * REGLA CRÍTICA DE SEGURIDAD:
 * - Protegido tras Feature Flag `neuralExperimental` (valor por defecto: `false`).
 * - Explícitamente marcado como `experimental: true`.
 * - JAMÁS reemplaza al motor estable sin superioridad validada en held-out eval.
 *
 * Arquitectura:
 * - Raster 16x16 anti-aliased (256 floats) + extracción de 4 mapas tipo Conv 3x3 (stride 2 -> 8x8 pooled = 64 floats)
 * - Vector cinemático y geométrico sobre `math-dsp.mjs` (X/Y, presión, tiempo, dirección, velocidad, curvatura, strokeCount, orden)
 * - MLP ligero en Float32Array (input -> hidden ReLU -> logits Softmax) entrenado con SGD determinista.
 */

import { extractPoints, extractStrokeFeatures, mergeBoundingBoxes } from './math-dsp.mjs';
import { extractStrokeSignature, compareSignatures } from './math-personalization.mjs';

export const NEURAL_EXPERIMENTAL_VERSION = '0.1.0-experimental';
export const RASTER_SIZE = 16;
export const RASTER_DIM = RASTER_SIZE * RASTER_SIZE; // 256
export const CONV_POOLED_DIM = 64; // 4 filtros 3x3 con pooling a 4x4 cada uno (4 * 16 = 64)
export const KINEMATIC_DIM = 28;
export const TOTAL_FEATURE_DIM = RASTER_DIM + CONV_POOLED_DIM + KINEMATIC_DIM; // 348

export const DEFAULT_FEATURE_FLAGS = Object.freeze({
  neuralExperimental: false
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? performance.now()
  : Date.now());

/**
 * Verifica si el feature flag experimental está explícitamente habilitado.
 */
export function isNeuralExperimentalEnabled(flags = DEFAULT_FEATURE_FLAGS) {
  return Boolean(flags && flags.neuralExperimental === true);
}

/**
 * PRNG determinista (Mulberry32) para inicialización reproducible de pesos sin aleatoriedad no controlada.
 */
function createSeededRng(seed = 1337) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Rasteriza trazos en una matriz 16x16 (Float32Array de longitud 256) preservando relación de aspecto.
 * Nunca muta los trazos originales.
 */
export function rasterizeStrokes16x16(strokes, size = RASTER_SIZE) {
  const grid = new Float32Array(size * size);
  if (!Array.isArray(strokes) || strokes.length === 0) return grid;

  const paths = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of strokes) {
    const pts = extractPoints(s, { clampToPage: false });
    if (pts.length === 0) continue;
    paths.push(pts);
    for (const p of pts) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
    }
  }
  if (!paths.length || !Number.isFinite(minX)) return grid;

  const w = Math.max(maxX - minX, 1e-3);
  const h = Math.max(maxY - minY, 1e-3);
  const span = Math.max(w, h);
  const pad = 1.5;
  const usable = Math.max(1, size - 2 * pad);
  const scale = usable / span;
  const offsetX = pad + (usable - w * scale) * 0.5;
  const offsetY = pad + (usable - h * scale) * 0.5;

  const splat = (gx, gy, weight) => {
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const fx = gx - x0;
    const fy = gy - y0;
    const coords = [
      [x0, y0, (1 - fx) * (1 - fy)],
      [x0 + 1, y0, fx * (1 - fy)],
      [x0, y0 + 1, (1 - fx) * fy],
      [x0 + 1, y0 + 1, fx * fy]
    ];
    for (const [cx, cy, wBi] of coords) {
      if (cx >= 0 && cx < size && cy >= 0 && cy < size) {
        const idx = cy * size + cx;
        grid[idx] = Math.min(1, grid[idx] + weight * wBi);
      }
    }
  };

  for (const pts of paths) {
    if (pts.length === 1) {
      const gx = (pts[0][0] - minX) * scale + offsetX;
      const gy = (pts[0][1] - minY) * scale + offsetY;
      splat(gx, gy, 1.0);
      continue;
    }
    for (let i = 1; i < pts.length; i++) {
      const x1 = (pts[i - 1][0] - minX) * scale + offsetX;
      const y1 = (pts[i - 1][1] - minY) * scale + offsetY;
      const x2 = (pts[i][0] - minX) * scale + offsetX;
      const y2 = (pts[i][1] - minY) * scale + offsetY;
      const press = clamp((Number(pts[i - 1][2] ?? 0.5) + Number(pts[i][2] ?? 0.5)) * 0.5, 0.2, 1.0);
      const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) * 2));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        splat(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 0.65 * press + 0.35);
      }
    }
  }
  return grid;
}

// 4 kernels convolucionales fijos 3x3 (bordes H, V, diag /, diag \) -> ReLU -> MaxPool 4x4
const CONV_KERNELS = [
  new Float32Array([-1, -1, -1, 0, 0, 0, 1, 1, 1]),      // horizontal
  new Float32Array([-1, 0, 1, -1, 0, 1, -1, 0, 1]),      // vertical
  new Float32Array([0, 1, 1, -1, 0, 1, -1, -1, 0]),      // diagonal /
  new Float32Array([1, 1, 0, 1, 0, -1, 0, -1, -1])       // diagonal \
];

function extractConvPooledFeatures(raster16) {
  const out = new Float32Array(CONV_POOLED_DIM);
  const size = RASTER_SIZE;
  const poolSize = 4; // 16 / 4 = 4x4 blocks

  for (let k = 0; k < CONV_KERNELS.length; k++) {
    const kernel = CONV_KERNELS[k];
    const baseOffset = k * 16;
    for (let py = 0; py < 4; py++) {
      for (let px = 0; px < 4; px++) {
        let maxAct = 0;
        for (let dy = 0; dy < poolSize; dy++) {
          for (let dx = 0; dx < poolSize; dx++) {
            const y = py * poolSize + dy;
            const x = px * poolSize + dx;
            let sum = 0;
            for (let ky = -1; ky <= 1; ky++) {
              const sy = y + ky;
              if (sy < 0 || sy >= size) continue;
              for (let kx = -1; kx <= 1; kx++) {
                const sx = x + kx;
                if (sx < 0 || sx >= size) continue;
                sum += raster16[sy * size + sx] * kernel[(ky + 1) * 3 + (kx + 1)];
              }
            }
            const act = Math.abs(sum) / 3;
            if (act > maxAct) maxAct = act;
          }
        }
        out[baseOffset + py * 4 + px] = clamp(maxAct, 0, 1);
      }
    }
  }
  return out;
}

/**
 * Extrae vector cinemático y geométrico de 28 floats usando `math-dsp.mjs`:
 * X/Y, presión, tiempo, dirección (histograma 8 bins + ángulo neto), velocidad,
 * curvatura, cantidad de trazos y orden de trazos.
 */
export function extractKinematicFeatures(strokes) {
  const vec = new Float32Array(KINEMATIC_DIM);
  if (!Array.isArray(strokes) || strokes.length === 0) return vec;

  const feats = [];
  const allPts = [];
  let prevEndTime = null;
  for (let i = 0; i < strokes.length; i++) {
    const pts = extractPoints(strokes[i], { clampToPage: false });
    if (pts.length === 0) continue;
    const f = extractStrokeFeatures(strokes[i], { clampToPage: false, index: i, previousEndTime: prevEndTime });
    feats.push({ f, pts });
    allPts.push(...pts);
    if (f.timing.endTime !== null) prevEndTime = f.timing.endTime;
  }
  if (!feats.length) return vec;

  const globalBox = mergeBoundingBoxes(feats.map(x => x.f.bbox));
  const w = Math.max(globalBox.width, 1e-3);
  const h = Math.max(globalBox.height, 1e-3);

  // 1. X/Y normalizados: inicio del primer trazo, fin del último trazo, centroide y aspectRatio (0..6)
  const firstPt = feats[0].pts[0];
  const lastStrokePts = feats[feats.length - 1].pts;
  const lastPt = lastStrokePts[lastStrokePts.length - 1];
  let meanX = 0, meanY = 0;
  let sumP = 0, sumP2 = 0, minP = 1, maxP = 0;
  for (const p of allPts) {
    meanX += p[0];
    meanY += p[1];
    const pr = Number.isFinite(p[2]) ? clamp(p[2], 0, 1) : 0.5;
    sumP += pr;
    sumP2 += pr * pr;
    if (pr < minP) minP = pr;
    if (pr > maxP) maxP = pr;
  }
  meanX /= allPts.length;
  meanY /= allPts.length;
  const meanP = sumP / allPts.length;
  const stdP = Math.sqrt(Math.max(0, sumP2 / allPts.length - meanP * meanP));

  vec[0] = clamp((firstPt[0] - globalBox.minX) / w, 0, 1);
  vec[1] = clamp((firstPt[1] - globalBox.minY) / h, 0, 1);
  vec[2] = clamp((lastPt[0] - globalBox.minX) / w, 0, 1);
  vec[3] = clamp((lastPt[1] - globalBox.minY) / h, 0, 1);
  vec[4] = clamp((meanX - globalBox.minX) / w, 0, 1);
  vec[5] = clamp((meanY - globalBox.minY) / h, 0, 1);
  vec[6] = clamp(Math.log1p(w / h) / 3, 0, 1);

  // 2. Presión (7..9)
  vec[7] = meanP;
  vec[8] = clamp(stdP * 2, 0, 1);
  vec[9] = clamp(maxP - minP, 0, 1);

  // 3. Tiempo / duración (10..11)
  const totalDurationMs = feats.reduce((acc, x) => acc + (x.f.timing.durationMs || 0), 0);
  const gapTotalMs = feats.reduce((acc, x) => acc + Math.max(0, x.f.timing.gapFromPrevMs || 0), 0);
  vec[10] = clamp(Math.log1p(totalDurationMs) / 8, 0, 1);
  vec[11] = clamp(gapTotalMs / Math.max(1, totalDurationMs + gapTotalMs), 0, 1);

  // 4. Dirección: histograma de 8 orientaciones (12..19)
  let totalDirs = 0;
  for (const { f } of feats) {
    for (const ang of f.geometry.directionAngles) {
      const norm = (ang + Math.PI) / (2 * Math.PI); // [0, 1)
      const bin = Math.min(7, Math.floor(norm * 8));
      vec[12 + bin] += 1;
      totalDirs += 1;
    }
  }
  if (totalDirs > 0) {
    for (let b = 0; b < 8; b++) vec[12 + b] /= totalDirs;
  }

  // 5. Velocidad (20..21)
  const meanVel = feats.reduce((acc, x) => acc + x.f.kinematics.velocity.mean, 0) / feats.length;
  const stdVel = feats.reduce((acc, x) => acc + x.f.kinematics.velocity.std, 0) / feats.length;
  vec[20] = clamp(Math.log1p(meanVel) / 8, 0, 1);
  vec[21] = clamp(stdVel / Math.max(1, meanVel), 0, 1);

  // 6. Curvatura y rectitud (22..24)
  const meanCurv = feats.reduce((acc, x) => acc + x.f.geometry.meanAbsCurvature, 0) / feats.length;
  const totalSigned = feats.reduce((acc, x) => acc + x.f.geometry.totalSignedAngle, 0);
  const meanStraight = feats.reduce((acc, x) => acc + x.f.straightness, 0) / feats.length;
  vec[22] = clamp(Math.tanh(meanCurv * 10), 0, 1);
  vec[23] = clamp((Math.tanh(totalSigned / (2 * Math.PI)) + 1) * 0.5, 0, 1);
  vec[24] = clamp(meanStraight, 0, 1);

  // 7. Cantidad de trazos y orden de trazos (25..27)
  vec[25] = clamp(feats.length / 6, 0, 1);
  if (feats.length >= 2) {
    const cFirst = feats[0].f.bbox;
    const cLast = feats[feats.length - 1].f.bbox;
    vec[26] = clamp(((cLast.cx - cFirst.cx) / w + 1) * 0.5, 0, 1);
    vec[27] = clamp(((cLast.cy - cFirst.cy) / h + 1) * 0.5, 0, 1);
  } else {
    vec[26] = 0.5;
    vec[27] = 0.5;
  }

  return vec;
}

/**
 * Extrae el tensor completo (Float32Array de 348 elementos) combinando
 * raster 16x16 + características tipo Conv 3x3 + vector cinemático completo.
 */
export function extractNeuralFeatureVector(strokes) {
  const raster = rasterizeStrokes16x16(strokes, RASTER_SIZE);
  const conv = extractConvPooledFeatures(raster);
  const kinematic = extractKinematicFeatures(strokes);

  const combined = new Float32Array(TOTAL_FEATURE_DIM);
  combined.set(raster, 0);
  combined.set(conv, RASTER_DIM);
  combined.set(kinematic, RASTER_DIM + CONV_POOLED_DIM);
  return combined;
}

/**
 * Estima la memoria exacta (en bytes) ocupada por los tensores Float32Array del modelo.
 */
export function computeModelMemoryBytes(model) {
  if (!model?.weights) return 0;
  const { w1, b1, w2, b2 } = model.weights;
  const floatBytes =
    (w1?.byteLength || 0) +
    (b1?.byteLength || 0) +
    (w2?.byteLength || 0) +
    (b2?.byteLength || 0);
  const labelBytes = (model.labels || []).reduce((acc, s) => acc + s.length * 2, 0);
  return floatBytes + labelBytes;
}

/**
 * Crea un modelo MLP experimental en Float32Array listo para entrenamiento local.
 */
export function createExperimentalNeuralModel(labels, options = {}) {
  const uniqueLabels = [...new Set((Array.isArray(labels) ? labels : []).map(String).filter(Boolean))];
  if (uniqueLabels.length < 1) {
    throw new Error('Se requiere al menos una clase/símbolo para crear el modelo experimental.');
  }

  const inputDim = options.inputDim || TOTAL_FEATURE_DIM;
  const hiddenDim = clamp(Math.floor(Number(options.hiddenDim ?? 48)), 8, 256);
  const numClasses = uniqueLabels.length;
  const rng = createSeededRng(options.seed ?? 2026);

  // Inicialización He / Xavier escalada en Float32Array
  const w1 = new Float32Array(hiddenDim * inputDim);
  const b1 = new Float32Array(hiddenDim);
  const w2 = new Float32Array(numClasses * hiddenDim);
  const b2 = new Float32Array(numClasses);

  const scale1 = Math.sqrt(2 / inputDim);
  for (let i = 0; i < w1.length; i++) w1[i] = (rng() * 2 - 1) * scale1;
  const scale2 = Math.sqrt(1 / hiddenDim);
  for (let i = 0; i < w2.length; i++) w2[i] = (rng() * 2 - 1) * scale2;

  const model = {
    version: NEURAL_EXPERIMENTAL_VERSION,
    experimental: true,
    architecture: 'conv3x3-raster16x16+kinematic-mlp',
    inputDim,
    hiddenDim,
    numClasses,
    labels: uniqueLabels,
    trainedEpochs: 0,
    trainedSamples: 0,
    weights: { w1, b1, w2, b2 }
  };
  model.memoryBytes = computeModelMemoryBytes(model);
  return model;
}

function forwardPass(model, x) {
  const { inputDim, hiddenDim, numClasses, weights } = model;
  const { w1, b1, w2, b2 } = weights;

  const h = new Float32Array(hiddenDim);
  for (let j = 0; j < hiddenDim; j++) {
    let sum = b1[j];
    const rowOff = j * inputDim;
    for (let i = 0; i < inputDim; i++) {
      sum += w1[rowOff + i] * x[i];
    }
    h[j] = sum > 0 ? sum : 0; // ReLU
  }

  const logits = new Float32Array(numClasses);
  let maxLogit = -Infinity;
  for (let c = 0; c < numClasses; c++) {
    let sum = b2[c];
    const rowOff = c * hiddenDim;
    for (let j = 0; j < hiddenDim; j++) {
      sum += w2[rowOff + j] * h[j];
    }
    logits[c] = sum;
    if (sum > maxLogit) maxLogit = sum;
  }

  const probs = new Float32Array(numClasses);
  let sumExp = 0;
  for (let c = 0; c < numClasses; c++) {
    const e = Math.exp(clamp(logits[c] - maxLogit, -30, 30));
    probs[c] = e;
    sumExp += e;
  }
  for (let c = 0; c < numClasses; c++) probs[c] /= sumExp || 1;

  return { h, logits, probs };
}

/**
 * Entrena un modelo neuronal local experimental desde cero sobre muestras `{ symbol, strokes }`.
 * No muta las muestras de entrada.
 */
export function trainExperimentalNeuralModel(samples, options = {}) {
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('Se requieren muestras de entrenamiento válidas.');
  }

  const t0 = nowMs();
  const labels = [...new Set(samples.map(s => String(s?.symbol || '').trim()).filter(Boolean))].sort();
  const labelToIdx = new Map(labels.map((l, idx) => [l, idx]));

  const dataset = [];
  for (const s of samples) {
    const idx = labelToIdx.get(String(s?.symbol || '').trim());
    if (idx === undefined || !Array.isArray(s?.strokes) || s.strokes.length === 0) continue;
    dataset.push({ x: extractNeuralFeatureVector(s.strokes), y: idx });
  }
  if (!dataset.length) {
    throw new Error('Ninguna muestra de entrenamiento contenía trazos válidos.');
  }

  const model = createExperimentalNeuralModel(labels, options);
  const epochs = clamp(Math.floor(Number(options.epochs ?? 35)), 1, 200);
  const lr = Number.isFinite(Number(options.learningRate)) ? Number(options.learningRate) : 0.08;
  const weightDecay = Number.isFinite(Number(options.weightDecay)) ? Number(options.weightDecay) : 1e-4;
  const rng = createSeededRng((options.seed ?? 2026) + 99);

  const { inputDim, hiddenDim, numClasses, weights } = model;
  const { w1, b1, w2, b2 } = weights;
  const order = Array.from({ length: dataset.length }, (_, i) => i);

  let finalLoss = 0;
  const dh = new Float32Array(hiddenDim);
  const dLogits = new Float32Array(numClasses);

  for (let ep = 0; ep < epochs; ep++) {
    // Barajado determinista Fisher-Yates
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = order[i];
      order[i] = order[j];
      order[j] = tmp;
    }

    let epochLoss = 0;
    const stepLr = lr / (1 + ep * 0.02);

    for (const idx of order) {
      const { x, y } = dataset[idx];
      const { h, probs } = forwardPass(model, x);
      epochLoss -= Math.log(Math.max(probs[y], 1e-7));

      for (let c = 0; c < numClasses; c++) {
        dLogits[c] = probs[c] - (c === y ? 1 : 0);
      }

      // Backprop capa 2 -> hidden
      dh.fill(0);
      for (let c = 0; c < numClasses; c++) {
        const g = dLogits[c];
        b2[c] -= stepLr * g;
        const rowOff = c * hiddenDim;
        for (let j = 0; j < hiddenDim; j++) {
          dh[j] += w2[rowOff + j] * g;
          w2[rowOff + j] -= stepLr * (g * h[j] + weightDecay * w2[rowOff + j]);
        }
      }

      // Backprop ReLU -> capa 1
      for (let j = 0; j < hiddenDim; j++) {
        if (h[j] <= 0) continue;
        const gj = dh[j];
        b1[j] -= stepLr * gj;
        const rowOff = j * inputDim;
        for (let i = 0; i < inputDim; i++) {
          const xi = x[i];
          if (xi !== 0) {
            w1[rowOff + i] -= stepLr * (gj * xi + weightDecay * w1[rowOff + i]);
          }
        }
      }
    }
    finalLoss = epochLoss / dataset.length;
  }

  model.trainedEpochs = epochs;
  model.trainedSamples = dataset.length;
  model.finalTrainLoss = Number(finalLoss.toFixed(4));
  model.trainTimeMs = Number((nowMs() - t0).toFixed(2));
  model.memoryBytes = computeModelMemoryBytes(model);

  return model;
}

/**
 * Predice candidatos ordenados por probabilidad usando el modelo neuronal experimental.
 * Respeta el Feature Flag `neuralExperimental` (default: `false`).
 */
export function predictExperimentalNeural(model, strokes, options = {}) {
  const flags = options.featureFlags ?? DEFAULT_FEATURE_FLAGS;
  const topK = clamp(Math.floor(Number(options.topK ?? 3)), 1, 10);

  if (!isNeuralExperimentalEnabled(flags)) {
    return {
      enabled: false,
      experimental: true,
      usedFallback: true,
      reason: 'feature_flag_disabled',
      predicted: null,
      confidence: 0,
      predictions: [],
      latencyMs: 0
    };
  }

  if (!model?.weights || !Array.isArray(strokes) || strokes.length === 0) {
    return {
      enabled: true,
      experimental: true,
      usedFallback: true,
      reason: 'invalid_model_or_strokes',
      predicted: null,
      confidence: 0,
      predictions: [],
      latencyMs: 0
    };
  }

  const t0 = nowMs();
  const x = extractNeuralFeatureVector(strokes);
  const { probs } = forwardPass(model, x);
  const latencyMs = Number((nowMs() - t0).toFixed(4));

  const ranked = model.labels
    .map((symbol, idx) => ({ symbol, score: Number(probs[idx].toFixed(4)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);

  return {
    enabled: true,
    experimental: true,
    usedFallback: false,
    reason: 'ok',
    predicted: ranked[0]?.symbol ?? null,
    confidence: ranked[0]?.score ?? 0,
    predictions: ranked,
    latencyMs
  };
}

/**
 * Serializa y deserializa pesos Float32Array para almacenamiento local offline.
 */
export function serializeNeuralModel(model) {
  return JSON.stringify({
    version: model.version,
    experimental: true,
    architecture: model.architecture,
    inputDim: model.inputDim,
    hiddenDim: model.hiddenDim,
    numClasses: model.numClasses,
    labels: model.labels,
    trainedEpochs: model.trainedEpochs,
    trainedSamples: model.trainedSamples,
    finalTrainLoss: model.finalTrainLoss ?? null,
    weights: {
      w1: Array.from(model.weights.w1),
      b1: Array.from(model.weights.b1),
      w2: Array.from(model.weights.w2),
      b2: Array.from(model.weights.b2)
    }
  });
}

export function deserializeNeuralModel(jsonText) {
  const parsed = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
  if (!parsed || !parsed.weights || !Array.isArray(parsed.labels)) {
    throw new Error('Modelo neuronal experimental inválido.');
  }
  const model = {
    version: parsed.version || NEURAL_EXPERIMENTAL_VERSION,
    experimental: true,
    architecture: parsed.architecture || 'conv3x3-raster16x16+kinematic-mlp',
    inputDim: Number(parsed.inputDim),
    hiddenDim: Number(parsed.hiddenDim),
    numClasses: Number(parsed.numClasses),
    labels: parsed.labels.map(String),
    trainedEpochs: Number(parsed.trainedEpochs || 0),
    trainedSamples: Number(parsed.trainedSamples || 0),
    finalTrainLoss: parsed.finalTrainLoss ?? null,
    weights: {
      w1: new Float32Array(parsed.weights.w1),
      b1: new Float32Array(parsed.weights.b1),
      w2: new Float32Array(parsed.weights.w2),
      b2: new Float32Array(parsed.weights.b2)
    }
  };
  model.memoryBytes = computeModelMemoryBytes(model);
  return model;
}

/**
 * Clasificador baseline estable basado en firmas geométricas de `math-personalization.mjs`.
 */
function buildDefaultBaselineClassifier(trainSamples) {
  const refs = [];
  for (const s of trainSamples) {
    const sig = extractStrokeSignature(s.strokes);
    if (sig) refs.push({ symbol: s.symbol, sig });
  }
  const approxMemoryBytes = refs.length * (20 * 2 * 8 + 19 * 8 + 64);

  return {
    name: 'stable-signature-baseline',
    memoryBytes: approxMemoryBytes,
    predict(strokes) {
      const sig = extractStrokeSignature(strokes);
      if (!sig || !refs.length) return { predicted: null, confidence: 0 };
      const bestBySymbol = new Map();
      for (const r of refs) {
        const sim = compareSignatures(sig, r.sig);
        const prev = bestBySymbol.get(r.symbol) ?? -1;
        if (sim > prev) bestBySymbol.set(r.symbol, sim);
      }
      let bestSym = null;
      let bestScore = -1;
      for (const [sym, score] of bestBySymbol.entries()) {
        if (score > bestScore) {
          bestScore = score;
          bestSym = sym;
        }
      }
      return { predicted: bestSym, confidence: Math.max(0, bestScore) };
    }
  };
}

function summarizeLatencies(samplesMs) {
  if (!samplesMs.length) return { meanMs: 0, p95Ms: 0, totalMs: 0 };
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const total = sorted.reduce((a, b) => a + b, 0);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    meanMs: Number((total / sorted.length).toFixed(4)),
    p95Ms: Number(sorted[p95Idx].toFixed(4)),
    totalMs: Number(total.toFixed(4))
  };
}

/**
 * Benchmark comparativo honesto entre el motor neuronal experimental y el baseline estable.
 * Mide precisión real en held-out (`evalSamples`), latencia y memoria.
 * Nunca recomienda reemplazar el motor estable salvo superioridad validada.
 */
export function benchmarkNeuralVsBaseline({
  trainSamples = [],
  evalSamples = [],
  baselineClassifier = null,
  neuralOptions = {},
  minEvalSamples = 5,
  maxAllowedLatencyRatio = 5.0
} = {}) {
  const baseline = baselineClassifier || buildDefaultBaselineClassifier(trainSamples);
  const neuralModel = trainExperimentalNeuralModel(trainSamples, neuralOptions);

  const baselineLatencies = [];
  const neuralLatencies = [];
  let baselineCorrect = 0;
  let neuralCorrect = 0;

  for (const ev of evalSamples) {
    const tb0 = nowMs();
    const bPred = baseline.predict(ev.strokes);
    baselineLatencies.push(nowMs() - tb0);
    if (bPred?.predicted === ev.symbol) baselineCorrect += 1;

    const tn0 = nowMs();
    const nPred = predictExperimentalNeural(neuralModel, ev.strokes, {
      featureFlags: { neuralExperimental: true }
    });
    neuralLatencies.push(nowMs() - tn0);
    if (nPred?.predicted === ev.symbol) neuralCorrect += 1;
  }

  const totalEval = evalSamples.length;
  const baselineAccuracy = totalEval > 0 ? Number((baselineCorrect / totalEval).toFixed(4)) : null;
  const neuralAccuracy = totalEval > 0 ? Number((neuralCorrect / totalEval).toFixed(4)) : null;

  const baselineLatency = summarizeLatencies(baselineLatencies);
  const neuralLatency = summarizeLatencies(neuralLatencies);
  const latencyRatio = baselineLatency.meanMs > 0
    ? Number((neuralLatency.meanMs / baselineLatency.meanMs).toFixed(2))
    : 1;

  const accuracyDelta = (neuralAccuracy !== null && baselineAccuracy !== null)
    ? Number((neuralAccuracy - baselineAccuracy).toFixed(4))
    : null;

  const validatedSuperiority = Boolean(
    totalEval >= minEvalSamples &&
    accuracyDelta !== null &&
    accuracyDelta > 0 &&
    latencyRatio <= maxAllowedLatencyRatio
  );

  return {
    experimental: true,
    stableEngineDefault: true,
    defaultFeatureFlag: DEFAULT_FEATURE_FLAGS.neuralExperimental,
    trainCount: trainSamples.length,
    evalCount: totalEval,
    baseline: {
      name: baseline.name || 'custom-baseline',
      correct: baselineCorrect,
      accuracy: baselineAccuracy,
      latency: baselineLatency,
      memoryBytes: Number(baseline.memoryBytes || 0)
    },
    neural: {
      version: neuralModel.version,
      architecture: neuralModel.architecture,
      correct: neuralCorrect,
      accuracy: neuralAccuracy,
      latency: neuralLatency,
      trainTimeMs: neuralModel.trainTimeMs,
      memoryBytes: neuralModel.memoryBytes
    },
    comparison: {
      accuracyDelta,
      latencyRatio,
      memoryDeltaBytes: neuralModel.memoryBytes - Number(baseline.memoryBytes || 0),
      validatedSuperiority,
      recommendation: validatedSuperiority
        ? 'eligible_for_opt_in_ab_test'
        : 'keep_stable_baseline'
    }
  };
}
