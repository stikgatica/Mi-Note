/* Mi Note Professional — Laboratorio Inteligente de Caligrafía Pro (Agente 5).
 * Módulo ES puro, sin dependencias externas, 100% local e inmutable.
 *
 * Capacidades:
 * - Bloques por lote de 5, 10, 15 y 20 muestras con entrenamiento acumulativo.
 * - Inspección y eliminación individual de muestras.
 * - Detección de duplicados (por ID de trazo y similitud geométrica).
 * - Detección estadística de outliers (IQR y z-score sobre distancia de firma).
 * - Separación estricta train vs held-out eval sin fuga de datos.
 * - Perfiles versionados con rollback/restore e importación/exportación JSON.
 * - Entrenador adaptativo priorizado por pares confusables reales y matriz de confusión real.
 */

import {
  createUserProfile,
  deserializeUserProfile,
  extractStrokeSignature,
  compareSignatures,
  recordUserCorrection
} from './math-personalization.mjs';
import { BATCH_COUNTS, batchLayout, readBatchCells } from './math-batch-calibration.mjs';

export const LAB_SCHEMA_VERSION = 1;
export const BATCH_BLOCK_SIZES = Object.freeze([...BATCH_COUNTS]); // [5, 10, 15, 20]

export const CONFUSABLE_PAIRS = Object.freeze([
  Object.freeze(['1', '7']),
  Object.freeze(['0', '6']),
  Object.freeze(['2', 'Z']),
  Object.freeze(['5', 'S']),
  Object.freeze(['8', 'B']),
  Object.freeze(['x', '×']),
  Object.freeze(['-', 'frac']),
  Object.freeze(['.', '·'])
]);

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function sanitizeSymbol(symbol) {
  const s = String(symbol ?? '').trim();
  if (!s || s.length > 24) return null;
  if (s === '__proto__' || s === 'constructor' || s === 'prototype') return null;
  return s;
}

function cloneStrokes(strokes) {
  if (!Array.isArray(strokes)) return [];
  return strokes.map((s, idx) => ({
    id: s?.id != null ? String(s.id) : `s_${idx}`,
    pts: Array.isArray(s?.pts)
      ? s.pts.filter(p => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
          .map(p => p.slice())
      : []
  })).filter(s => s.pts.length >= 2);
}

function computeContentHash(strokes) {
  const parts = [];
  for (const s of strokes) {
    const pts = s.pts || [];
    const rounded = pts.map(p => `${Math.round(Number(p[0]) * 10)},${Math.round(Number(p[1]) * 10)}`).join(';');
    parts.push(rounded);
  }
  const raw = parts.join('|');
  // FNV-1a 32-bit determinista
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i++) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function inferCategory(symbol) {
  if (/^\d$/.test(symbol)) return 'numbers';
  if (/^[a-zA-Z]$/.test(symbol)) return 'algebra';
  if (symbol === 'frac') return 'fractions';
  return 'operators';
}

function quantile(sortedAsc, q) {
  if (!sortedAsc.length) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const pos = clamp(q, 0, 1) * (sortedAsc.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
}

function computeMeanStd(values) {
  if (!values.length) return { mean: 0, std: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  let variance = 0;
  for (const v of values) variance += (v - mean) ** 2;
  variance /= values.length;
  return { mean, std: Math.sqrt(variance) };
}

/**
 * Valida el tamaño de bloque (5, 10, 15 o 20) y devuelve su diseño espacial.
 */
export function getCalibrationBlockLayout(blockSize = 10, orientation = 'portrait') {
  if (!BATCH_BLOCK_SIZES.includes(blockSize)) {
    throw new Error(`Tamaño de bloque inválido (${blockSize}). Valores permitidos: ${BATCH_BLOCK_SIZES.join(', ')}.`);
  }
  return batchLayout(blockSize, orientation);
}

/**
 * Crea un estado limpio e inmutable del Laboratorio de Caligrafía Pro.
 */
export function createCalibrationLab(options = {}) {
  const now = options.now || new Date().toISOString();
  const baseProfile = createUserProfile(options.initialProfile || {});
  const evalRatio = clamp(Number(options.evalRatio ?? 0.2), 0.1, 0.5);

  const initialVersion = {
    versionId: 1,
    label: options.initialLabel || 'initial',
    createdAt: now,
    sampleCount: 0,
    trainCount: 0,
    evalCount: 0,
    profile: deepClone(baseProfile),
    sampleIds: []
  };

  return {
    schemaVersion: LAB_SCHEMA_VERSION,
    createdAt: now,
    updatedAt: now,
    evalRatio,
    nextSampleSeq: 1,
    nextBatchSeq: 1,
    nextVersionSeq: 2,
    activeVersionId: 1,
    samples: [],
    batches: [],
    profile: baseProfile,
    versions: [initialVersion]
  };
}

/**
 * Determina la partición train/eval de forma determinista y estratificada por símbolo.
 * Garantiza que el primer ejemplo de un símbolo siempre va a `train`, y luego asigna
 * a `eval` según `evalRatio` (ej. 1 de cada 5 muestras cuando evalRatio = 0.2).
 */
function assignDeterministicSplit(existingCountForSymbol, evalRatio) {
  if (existingCountForSymbol === 0) return 'train';
  const step = Math.max(2, Math.round(1 / clamp(evalRatio, 0.1, 0.5)));
  // índice 0 -> train, índice (step-1) -> eval, etc.
  return (existingCountForSymbol + 1) % step === 0 ? 'eval' : 'train';
}

/**
 * Reconstruye un UserHandwritingProfile estrictamente a partir de las muestras
 * activas en `train` (excluyendo `eval` y opcionalmente outliers).
 */
export function compileUserProfileFromLab(labState, options = {}) {
  const excludeOutliers = options.excludeOutliers !== false;
  const basePrefs = labState?.profile?.preferences || {};
  const maxBiasDelta = labState?.profile?.maxBiasDelta;
  let profile = createUserProfile({
    enabled: labState?.profile?.enabled !== false,
    preferences: basePrefs,
    maxBiasDelta
  });

  const activeSamples = (labState?.samples || []).filter(s => !s.deleted);
  const outlierSet = excludeOutliers
    ? new Set(detectOutliersBySymbol(activeSamples, options.outlierOptions).outlierIds)
    : new Set();

  const trainSamples = activeSamples.filter(s => s.split === 'train' && !outlierSet.has(s.id));
  for (const sample of trainSamples) {
    profile = recordUserCorrection(profile, {
      actual: sample.symbol,
      strokes: sample.strokes,
      category: sample.category || inferCategory(sample.symbol)
    });
  }
  return profile;
}

/**
 * Detecta muestras duplicadas dentro de una lista o contra muestras existentes.
 * Criterios:
 * 1) Solapamiento de stroke IDs no genéricos.
 * 2) Mismo hash de contenido de puntos.
 * 3) Similitud geométrica de firma >= `similarityThreshold` (default 0.985) y mismo símbolo/strokeCount.
 */
export function detectDuplicateSamples(samples, options = {}) {
  const similarityThreshold = clamp(Number(options.similarityThreshold ?? 0.985), 0.85, 1.0);
  const active = (Array.isArray(samples) ? samples : []).filter(s => s && !s.deleted);
  const duplicates = [];
  const seenByStrokeId = new Map();
  const seenByHash = new Map();

  for (let i = 0; i < active.length; i++) {
    const cur = active[i];
    const reasons = [];
    let matchedWith = null;

    // 1. Stroke ID overlap
    for (const st of cur.strokes || []) {
      if (st?.id && !st.id.startsWith('s_') && seenByStrokeId.has(st.id)) {
        reasons.push(`duplicate_stroke_id:${st.id}`);
        matchedWith = seenByStrokeId.get(st.id);
        break;
      }
    }

    // 2. Exact content hash match (same symbol)
    const hashKey = `${cur.symbol}::${cur.contentHash || computeContentHash(cur.strokes || [])}`;
    if (!matchedWith && seenByHash.has(hashKey)) {
      reasons.push('identical_ink_geometry');
      matchedWith = seenByHash.get(hashKey);
    }

    // 3. Near-identical signature + same spatial bbox (re-submitted/jittered copy of same ink)
    if (!matchedWith && cur.signature) {
      for (let j = 0; j < i; j++) {
        const prev = active[j];
        if (prev.symbol !== cur.symbol) continue;
        if (!prev.signature) continue;
        if (prev.signature.strokeCount !== cur.signature.strokeCount) continue;
        const sim = compareSignatures(prev.signature, cur.signature);
        if (sim >= similarityThreshold) {
          const bA = prev.signature.bbox;
          const bB = cur.signature.bbox;
          const samePosition = bA && bB
            ? Math.abs(bA.minX - bB.minX) <= 3 &&
              Math.abs(bA.minY - bB.minY) <= 3 &&
              Math.abs(bA.width - bB.width) <= 3 &&
              Math.abs(bA.height - bB.height) <= 3
            : true;
          if (samePosition) {
            reasons.push(`near_identical_signature:${sim.toFixed(4)}`);
            matchedWith = prev.id;
            break;
          }
        }
      }
    }

    if (matchedWith) {
      duplicates.push({
        sampleId: cur.id,
        duplicateOf: matchedWith,
        symbol: cur.symbol,
        reasons
      });
    } else {
      for (const st of cur.strokes || []) {
        if (st?.id && !st.id.startsWith('s_')) seenByStrokeId.set(st.id, cur.id);
      }
      seenByHash.set(hashKey, cur.id);
    }
  }

  return {
    totalChecked: active.length,
    duplicateCount: duplicates.length,
    duplicateIds: duplicates.map(d => d.sampleId),
    duplicates
  };
}

/**
 * Detección estadística de outliers (IQR y z-score) sobre la distancia media
 * de firma de cada muestra respecto a las demás muestras del mismo símbolo.
 */
export function detectOutliersForSymbol(samples, options = {}) {
  const minSamples = Math.max(3, Math.floor(Number(options.minSamples ?? 4)));
  const iqrMultiplier = Number.isFinite(Number(options.iqrMultiplier)) ? Number(options.iqrMultiplier) : 1.5;
  const zThreshold = Number.isFinite(Number(options.zThreshold)) ? Number(options.zThreshold) : 2.0;
  const minAbsoluteDistance = Number.isFinite(Number(options.minAbsoluteDistance))
    ? Number(options.minAbsoluteDistance)
    : 0.18;
  const method = options.method || 'both'; // 'both' | 'iqr' | 'zscore'

  const valid = (Array.isArray(samples) ? samples : []).filter(s => s && !s.deleted && s.signature);
  if (valid.length < minSamples) {
    return {
      evaluated: valid.length,
      stats: null,
      items: valid.map(s => ({
        sampleId: s.id,
        symbol: s.symbol,
        meanDistance: 0,
        zScore: 0,
        iqrOutlier: false,
        zOutlier: false,
        isOutlier: false,
        reasons: ['insufficient_samples_for_outlier_test']
      })),
      outlierIds: []
    };
  }

  // Distancia media de cada muestra al resto de muestras del mismo símbolo: d = 1 - sim
  const distances = valid.map((s, i) => {
    let sum = 0;
    for (let j = 0; j < valid.length; j++) {
      if (i === j) continue;
      sum += 1 - compareSignatures(s.signature, valid[j].signature);
    }
    return sum / (valid.length - 1);
  });

  const sorted = [...distances].sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25);
  const medianVal = quantile(sorted, 0.5);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;
  // Si el cluster principal es casi idéntico (iqr ~ 0), usar un piso pequeño para evitar falsos positivos por redondeo
  const upperFence = q3 + iqrMultiplier * Math.max(iqr, 0.015);
  const { mean, std } = computeMeanStd(distances);

  const items = valid.map((s, idx) => {
    const d = distances[idx];
    const zScore = std > 1e-6 ? (d - mean) / std : 0;
    const iqrOutlier = d > upperFence && d >= minAbsoluteDistance;
    const zOutlier = zScore >= zThreshold && d >= minAbsoluteDistance;

    let isOutlier = false;
    if (method === 'iqr') isOutlier = iqrOutlier;
    else if (method === 'zscore') isOutlier = zOutlier;
    else isOutlier = iqrOutlier || zOutlier;

    const reasons = [];
    if (iqrOutlier) reasons.push(`iqr_exceeded:${d.toFixed(4)}>${upperFence.toFixed(4)}`);
    if (zOutlier) reasons.push(`zscore_exceeded:${zScore.toFixed(2)}>=${zThreshold}`);

    return {
      sampleId: s.id,
      symbol: s.symbol,
      meanDistance: Number(d.toFixed(4)),
      zScore: Number(zScore.toFixed(4)),
      iqrOutlier,
      zOutlier,
      isOutlier,
      reasons
    };
  });

  return {
    evaluated: valid.length,
    stats: {
      q1: Number(q1.toFixed(4)),
      median: Number(medianVal.toFixed(4)),
      q3: Number(q3.toFixed(4)),
      iqr: Number(iqr.toFixed(4)),
      upperFence: Number(upperFence.toFixed(4)),
      mean: Number(mean.toFixed(4)),
      std: Number(std.toFixed(4))
    },
    items,
    outlierIds: items.filter(it => it.isOutlier).map(it => it.sampleId)
  };
}

/**
 * Ejecuta detección estadística de outliers agrupada por símbolo.
 */
export function detectOutliersBySymbol(samples, options = {}) {
  const bySymbol = new Map();
  for (const s of samples || []) {
    if (!s || s.deleted) continue;
    if (!bySymbol.has(s.symbol)) bySymbol.set(s.symbol, []);
    bySymbol.get(s.symbol).push(s);
  }
  const perSymbol = {};
  const outlierIds = [];
  for (const [sym, list] of bySymbol.entries()) {
    const res = detectOutliersForSymbol(list, options);
    perSymbol[sym] = res;
    outlierIds.push(...res.outlierIds);
  }
  return { perSymbol, outlierIds };
}

/**
 * Agrega un bloque de muestras (5, 10, 15 o 20) de forma acumulativa e inmutable.
 * Soporta detección y rechazo opcional de duplicados, asignación determinista train/eval
 * y actualización automática de versión opcional.
 */
export function addCalibrationBatch(
  labState,
  {
    symbol,
    blockSize = 10,
    samples = [],
    category = null,
    rejectDuplicates = true,
    similarityThreshold = 0.985,
    autoSnapshot = true,
    snapshotLabel = null,
    now = new Date().toISOString()
  } = {}
) {
  const sym = sanitizeSymbol(symbol);
  if (!sym) throw new Error('Símbolo inválido.');
  if (!BATCH_BLOCK_SIZES.includes(blockSize)) {
    throw new Error(`Tamaño de bloque inválido (${blockSize}). Use 5, 10, 15 o 20.`);
  }
  if (!Array.isArray(samples) || samples.length === 0) {
    throw new Error('El bloque debe contener al menos una muestra.');
  }
  if (samples.length > blockSize) {
    throw new Error(`El bloque recibió ${samples.length} muestras, pero su tamaño máximo es ${blockSize}.`);
  }

  const next = deepClone(labState || createCalibrationLab({ now }));
  const batchId = `batch_${next.nextBatchSeq++}`;
  const cat = category || inferCategory(sym);

  const existingForSym = next.samples.filter(s => !s.deleted && s.symbol === sym);
  let symCounter = existingForSym.length;

  const accepted = [];
  const rejected = [];

  for (let i = 0; i < samples.length; i++) {
    const raw = samples[i];
    const strokes = cloneStrokes(Array.isArray(raw) ? raw : raw?.strokes);
    const sig = extractStrokeSignature(strokes);
    if (!sig || sig.bbox.diag < 4) {
      rejected.push({ index: i, reason: 'insufficient_ink' });
      continue;
    }

    const sampleId = `smp_${next.nextSampleSeq++}`;
    const contentHash = computeContentHash(strokes);
    const split = raw?.forceSplit === 'train' || raw?.forceSplit === 'eval'
      ? raw.forceSplit
      : assignDeterministicSplit(symCounter, next.evalRatio);

    const candidateSample = {
      id: sampleId,
      batchId,
      cellIndex: Number.isInteger(raw?.cellIndex) ? raw.cellIndex : i,
      symbol: sym,
      category: cat,
      strokes,
      signature: sig,
      contentHash,
      split,
      createdAt: now,
      deleted: false
    };

    // Comprobar duplicado contra todas las muestras activas acumuladas + ya aceptadas en este lote
    if (rejectDuplicates) {
      const pool = [...next.samples.filter(s => !s.deleted), ...accepted, candidateSample];
      const dupReport = detectDuplicateSamples(pool, { similarityThreshold });
      const dupHit = dupReport.duplicates.find(d => d.sampleId === sampleId);
      if (dupHit) {
        rejected.push({
          index: i,
          reason: 'duplicate_sample',
          duplicateOf: dupHit.duplicateOf,
          details: dupHit.reasons
        });
        continue;
      }
    }

    accepted.push(candidateSample);
    symCounter += 1;
  }

  next.samples.push(...accepted);
  next.batches.push({
    batchId,
    symbol: sym,
    blockSize,
    submitted: samples.length,
    acceptedCount: accepted.length,
    rejectedCount: rejected.length,
    createdAt: now
  });
  next.updatedAt = now;
  next.profile = compileUserProfileFromLab(next);

  const outliers = detectOutliersForSymbol(next.samples.filter(s => !s.deleted && s.symbol === sym));

  let version = null;
  if (autoSnapshot && accepted.length > 0) {
    const snap = createProfileVersion(next, {
      label: snapshotLabel || `batch:${sym}(+${accepted.length})`,
      now
    });
    next.versions = snap.lab.versions;
    next.nextVersionSeq = snap.lab.nextVersionSeq;
    next.activeVersionId = snap.lab.activeVersionId;
    version = snap.version;
  }

  return {
    lab: next,
    batchId,
    accepted,
    rejected,
    outliers,
    version
  };
}

/**
 * Helper de integración directa con `readBatchCells` de `math-batch-calibration.mjs`.
 */
export function ingestBatchFromPage(labState, page, baseline, symbol, options = {}) {
  const read = readBatchCells(page, baseline);
  const validCells = read.cells.filter(c => c.valid).map(c => ({
    cellIndex: c.index,
    strokes: c.strokes
  }));
  const res = addCalibrationBatch(labState, {
    ...options,
    symbol,
    blockSize: baseline.count,
    samples: validCells
  });
  return { ...res, pageRejectedStrokes: read.rejected, layout: read.layout };
}

/**
 * Inspecciona una muestra individual con estadísticas de distancia, estado outlier y trazos.
 */
export function inspectSample(labState, sampleId) {
  const sample = (labState?.samples || []).find(s => s.id === sampleId);
  if (!sample) return null;
  const peers = (labState?.samples || []).filter(s => !s.deleted && s.symbol === sample.symbol);
  const outlierReport = detectOutliersForSymbol(peers);
  const outlierEntry = outlierReport.items.find(it => it.sampleId === sampleId) || null;

  return deepClone({
    id: sample.id,
    batchId: sample.batchId,
    cellIndex: sample.cellIndex,
    symbol: sample.symbol,
    category: sample.category,
    split: sample.split,
    createdAt: sample.createdAt,
    deleted: Boolean(sample.deleted),
    strokeCount: sample.strokes.length,
    bbox: sample.signature?.bbox || null,
    aspectRatio: sample.signature?.aspectRatio || null,
    contentHash: sample.contentHash,
    strokes: sample.strokes,
    outlierAnalysis: outlierEntry
  });
}

/**
 * Lista muestras filtradas por símbolo, partición o estado de eliminación.
 */
export function listSamples(labState, { symbol = null, split = null, includeDeleted = false } = {}) {
  return (labState?.samples || [])
    .filter(s => {
      if (!includeDeleted && s.deleted) return false;
      if (symbol && s.symbol !== symbol) return false;
      if (split && s.split !== split) return false;
      return true;
    })
    .map(s => ({
      id: s.id,
      batchId: s.batchId,
      symbol: s.symbol,
      split: s.split,
      strokeCount: s.strokes.length,
      createdAt: s.createdAt,
      deleted: Boolean(s.deleted)
    }));
}

/**
 * Elimina (soft-delete o hard-delete) una muestra individual y recompila el perfil.
 */
export function deleteSample(labState, sampleId, { hardDelete = false, now = new Date().toISOString() } = {}) {
  const next = deepClone(labState);
  const idx = next.samples.findIndex(s => s.id === sampleId);
  if (idx === -1) {
    return { lab: next, deleted: false, reason: 'not_found' };
  }
  if (hardDelete) {
    next.samples.splice(idx, 1);
  } else {
    next.samples[idx].deleted = true;
    next.samples[idx].deletedAt = now;
  }
  next.updatedAt = now;
  next.profile = compileUserProfileFromLab(next);
  return { lab: next, deleted: true, sampleId };
}

/**
 * Crea una versión inmutable del perfil y del conjunto de muestras activas.
 */
export function createProfileVersion(labState, { label = 'snapshot', now = new Date().toISOString() } = {}) {
  const next = deepClone(labState);
  const active = next.samples.filter(s => !s.deleted);
  const versionId = next.nextVersionSeq++;
  const version = {
    versionId,
    label: String(label).slice(0, 64),
    createdAt: now,
    sampleCount: active.length,
    trainCount: active.filter(s => s.split === 'train').length,
    evalCount: active.filter(s => s.split === 'eval').length,
    profile: deepClone(next.profile),
    sampleIds: active.map(s => s.id)
  };
  next.versions.push(version);
  next.activeVersionId = versionId;
  next.updatedAt = now;
  return { lab: next, version };
}

/**
 * Lista el historial de versiones del perfil.
 */
export function listProfileVersions(labState) {
  return (labState?.versions || []).map(v => ({
    versionId: v.versionId,
    label: v.label,
    createdAt: v.createdAt,
    sampleCount: v.sampleCount,
    trainCount: v.trainCount,
    evalCount: v.evalCount,
    active: v.versionId === labState.activeVersionId
  }));
}

/**
 * Restaura (rollback) el laboratorio y perfil a una versión previa sin destruir el historial.
 */
export function rollbackToVersion(labState, versionId, { now = new Date().toISOString() } = {}) {
  const next = deepClone(labState);
  const target = next.versions.find(v => v.versionId === versionId);
  if (!target) {
    throw new Error(`Versión de perfil no encontrada: ${versionId}.`);
  }
  const allowedIds = new Set(target.sampleIds || []);
  for (const s of next.samples) {
    s.deleted = !allowedIds.has(s.id);
    if (!s.deleted) delete s.deletedAt;
  }
  next.profile = deserializeUserProfile(JSON.stringify(target.profile));
  next.activeVersionId = target.versionId;
  next.updatedAt = now;
  return { lab: next, restoredVersion: deepClone(target) };
}

/**
 * Clasificador basado estrictamente en las muestras de entrenamiento (k-NN / prototipo).
 * Usado para evaluación held-out real sin fuga de datos.
 */
function classifySignatureAgainstTrainSet(signature, trainSamples, { k = 3 } = {}) {
  if (!signature || !trainSamples.length) return { predicted: null, scores: [] };
  const perSymbolSims = new Map();
  for (const tr of trainSamples) {
    const sim = compareSignatures(signature, tr.signature);
    if (!perSymbolSims.has(tr.symbol)) perSymbolSims.set(tr.symbol, []);
    perSymbolSims.get(tr.symbol).push(sim);
  }

  const ranked = [];
  for (const [symbol, sims] of perSymbolSims.entries()) {
    sims.sort((a, b) => b - a);
    const topK = sims.slice(0, Math.min(k, sims.length));
    const score = topK.reduce((a, b) => a + b, 0) / topK.length;
    ranked.push({ symbol, score: Number(score.toFixed(4)) });
  }
  ranked.sort((a, b) => b.score - a.score);
  return {
    predicted: ranked[0]?.symbol ?? null,
    confidence: ranked[0]?.score ?? 0,
    scores: ranked
  };
}

/**
 * Evalúa el modelo estrictamente sobre muestras held-out (`split === 'eval'`),
 * construyendo las referencias únicamente con `split === 'train'`.
 * NUNCA inventa porcentajes: si no hay muestras `eval`, `accuracy` es `null`.
 */
export function evaluateCalibrationModel(labState, options = {}) {
  const excludeOutliersFromTrain = options.excludeOutliersFromTrain !== false;
  const k = Math.max(1, Math.floor(Number(options.k ?? 3)));
  const active = (labState?.samples || []).filter(s => !s.deleted && s.signature);

  const rawTrain = active.filter(s => s.split === 'train');
  const evalSet = active.filter(s => s.split === 'eval');

  const outlierIds = excludeOutliersFromTrain
    ? new Set(detectOutliersBySymbol(rawTrain, options.outlierOptions).outlierIds)
    : new Set();
  const trainSet = rawTrain.filter(s => !outlierIds.has(s.id));

  // Verificación estricta de cero fuga de datos entre train y eval
  const trainIdSet = new Set(trainSet.map(s => s.id));
  const trainStrokeIdSet = new Set(
    trainSet.flatMap(s => s.strokes.map(st => st.id).filter(id => id && !id.startsWith('s_')))
  );
  let sampleIdOverlap = 0;
  let strokeIdOverlap = 0;
  for (const ev of evalSet) {
    if (trainIdSet.has(ev.id)) sampleIdOverlap += 1;
    for (const st of ev.strokes) {
      if (st.id && !st.id.startsWith('s_') && trainStrokeIdSet.has(st.id)) strokeIdOverlap += 1;
    }
  }

  const confusionMatrix = {};
  const perSymbolStats = {};
  const predictions = [];
  let correct = 0;

  const ensureSymbol = sym => {
    if (!confusionMatrix[sym]) confusionMatrix[sym] = {};
    if (!perSymbolStats[sym]) {
      perSymbolStats[sym] = { tp: 0, fp: 0, fn: 0, support: 0, precision: null, recall: null, f1: null };
    }
  };

  for (const ev of evalSet) {
    ensureSymbol(ev.symbol);
    perSymbolStats[ev.symbol].support += 1;

    const pred = classifySignatureAgainstTrainSet(ev.signature, trainSet, { k });
    const predictedSymbol = pred.predicted || '__unclassified__';
    ensureSymbol(predictedSymbol);

    confusionMatrix[ev.symbol][predictedSymbol] = (confusionMatrix[ev.symbol][predictedSymbol] || 0) + 1;

    const isCorrect = predictedSymbol === ev.symbol;
    if (isCorrect) {
      correct += 1;
      perSymbolStats[ev.symbol].tp += 1;
    } else {
      perSymbolStats[ev.symbol].fn += 1;
      perSymbolStats[predictedSymbol].fp += 1;
    }

    predictions.push({
      sampleId: ev.id,
      actual: ev.symbol,
      predicted: predictedSymbol,
      correct: isCorrect,
      confidence: pred.confidence,
      topAlternatives: pred.scores.slice(0, 3)
    });
  }

  // Calcular precision / recall / F1 reales por símbolo
  for (const [sym, st] of Object.entries(perSymbolStats)) {
    if (sym === '__unclassified__') continue;
    const precDenom = st.tp + st.fp;
    const recDenom = st.tp + st.fn;
    st.precision = precDenom > 0 ? Number((st.tp / precDenom).toFixed(4)) : null;
    st.recall = recDenom > 0 ? Number((st.tp / recDenom).toFixed(4)) : null;
    st.f1 = st.precision !== null && st.recall !== null && (st.precision + st.recall) > 0
      ? Number(((2 * st.precision * st.recall) / (st.precision + st.recall)).toFixed(4))
      : (st.support > 0 ? 0 : null);
  }

  // Extraer pares confundidos reales ordenados descendentemente
  const confusedPairs = [];
  for (const [actual, row] of Object.entries(confusionMatrix)) {
    for (const [predicted, count] of Object.entries(row)) {
      if (actual !== predicted && count > 0) {
        confusedPairs.push({ actual, predicted, count });
      }
    }
  }
  confusedPairs.sort((a, b) => b.count - a.count || a.actual.localeCompare(b.actual));

  const totalEvaluated = evalSet.length;
  const accuracy = totalEvaluated > 0 ? Number((correct / totalEvaluated).toFixed(4)) : null;

  return {
    trainCount: trainSet.length,
    excludedTrainOutliers: outlierIds.size,
    evalCount: totalEvaluated,
    correct,
    incorrect: totalEvaluated - correct,
    accuracy,
    confusionMatrix,
    confusedPairs,
    perSymbol: perSymbolStats,
    predictions,
    leakageCheck: {
      hasLeakage: sampleIdOverlap > 0 || strokeIdOverlap > 0,
      sampleIdOverlap,
      strokeIdOverlap
    }
  };
}

/**
 * Entrenador adaptativo priorizado por pares confusables (`1/7`, `0/6`, `2/Z`, `5/S`,
 * `8/B`, `x/×`, `-/frac`, `./·`) y por confusiones reales medidas en held-out eval.
 */
export function buildAdaptiveTrainingPlan(labState, evaluation = null, options = {}) {
  const evalReport = evaluation || evaluateCalibrationModel(labState, options);
  const targetSamplesPerSymbol = Math.max(5, Math.floor(Number(options.targetSamplesPerSymbol ?? 10)));
  const active = (labState?.samples || []).filter(s => !s.deleted);

  const countBySymbol = new Map();
  for (const s of active) {
    countBySymbol.set(s.symbol, (countBySymbol.get(s.symbol) || 0) + 1);
  }

  // Unir pares base confusables + pares con errores reales en held-out
  const pairMap = new Map();
  const keyOf = (a, b) => [a, b].sort().join('||');

  for (const [a, b] of CONFUSABLE_PAIRS) {
    pairMap.set(keyOf(a, b), { pair: [a, b], predefined: true, observedErrors: 0 });
  }
  for (const err of evalReport.confusedPairs || []) {
    if (err.predicted === '__unclassified__') continue;
    const k = keyOf(err.actual, err.predicted);
    if (!pairMap.has(k)) {
      pairMap.set(k, { pair: [err.actual, err.predicted], predefined: false, observedErrors: 0 });
    }
    pairMap.get(k).observedErrors += err.count;
  }

  // También sumar confusiones registradas en el perfil histórico
  for (const [rawKey, count] of Object.entries(labState?.profile?.confusionMatrix || {})) {
    const [a, b] = rawKey.split('->');
    if (!a || !b) continue;
    const k = keyOf(a, b);
    if (pairMap.has(k)) {
      pairMap.get(k).profileErrors = (pairMap.get(k).profileErrors || 0) + Number(count || 0);
    }
  }

  const recommendations = [];
  for (const entry of pairMap.values()) {
    const [a, b] = entry.pair;
    const countA = countBySymbol.get(a) || 0;
    const countB = countBySymbol.get(b) || 0;
    const deficitA = Math.max(0, targetSamplesPerSymbol - countA);
    const deficitB = Math.max(0, targetSamplesPerSymbol - countB);
    const observedErrors = entry.observedErrors || 0;
    const profileErrors = entry.profileErrors || 0;

    // Prioridad: errores held-out reales dominan, luego historial de confusión, luego déficit de muestras
    const priorityScore = Number(
      (observedErrors * 10 + profileErrors * 2.5 + (deficitA + deficitB) * 0.35 + (entry.predefined ? 1 : 0)).toFixed(2)
    );

    const maxDeficit = Math.max(deficitA, deficitB);
    let recommendedBlockSize = 5;
    if (observedErrors >= 3 || maxDeficit >= 15) recommendedBlockSize = 20;
    else if (observedErrors >= 2 || maxDeficit >= 10) recommendedBlockSize = 15;
    else if (observedErrors >= 1 || maxDeficit >= 6) recommendedBlockSize = 10;

    recommendations.push({
      pair: [a, b],
      priorityScore,
      observedEvalErrors: observedErrors,
      profileErrors,
      counts: { [a]: countA, [b]: countB },
      recommendedBlockSize,
      reason: observedErrors > 0
        ? 'heldout_confusion_detected'
        : profileErrors > 0
          ? 'historical_confusion_detected'
          : (deficitA > 0 || deficitB > 0)
            ? 'confusable_pair_underrepresented'
            : 'maintenance'
    });
  }

  recommendations.sort((a, b) => b.priorityScore - a.priorityScore);
  return {
    evaluatedAccuracy: evalReport.accuracy,
    evalCount: evalReport.evalCount,
    recommendations
  };
}

/**
 * Exporta el estado completo del laboratorio a JSON portátil y determinista.
 */
export function exportCalibrationLab(labState) {
  const safe = deepClone(labState || createCalibrationLab());
  return JSON.stringify(safe);
}

/**
 * Importa y valida estrictamente un JSON exportado del laboratorio.
 */
export function importCalibrationLab(jsonText) {
  let parsed;
  try {
    parsed = typeof jsonText === 'string' ? JSON.parse(jsonText) : jsonText;
  } catch {
    throw new Error('JSON de laboratorio de calibración inválido.');
  }
  if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== LAB_SCHEMA_VERSION) {
    throw new Error('Esquema de laboratorio de calibración incompatible.');
  }
  if (!Array.isArray(parsed.samples) || !Array.isArray(parsed.versions)) {
    throw new Error('Estructura de muestras o versiones incompleta.');
  }

  const samples = [];
  for (const s of parsed.samples) {
    const sym = sanitizeSymbol(s?.symbol);
    if (!sym || !s?.id) continue;
    const strokes = cloneStrokes(s.strokes);
    const sig = extractStrokeSignature(strokes);
    if (!sig) continue;
    samples.push({
      id: String(s.id),
      batchId: String(s.batchId || 'imported'),
      cellIndex: Number.isInteger(s.cellIndex) ? s.cellIndex : 0,
      symbol: sym,
      category: String(s.category || inferCategory(sym)),
      strokes,
      signature: sig,
      contentHash: String(s.contentHash || computeContentHash(strokes)),
      split: s.split === 'eval' ? 'eval' : 'train',
      createdAt: typeof s.createdAt === 'string' ? s.createdAt : new Date().toISOString(),
      deleted: Boolean(s.deleted)
    });
  }

  const versions = parsed.versions
    .filter(v => v && Number.isInteger(v.versionId))
    .map(v => ({
      versionId: v.versionId,
      label: String(v.label || `v${v.versionId}`).slice(0, 64),
      createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date().toISOString(),
      sampleCount: Math.max(0, Math.floor(Number(v.sampleCount) || 0)),
      trainCount: Math.max(0, Math.floor(Number(v.trainCount) || 0)),
      evalCount: Math.max(0, Math.floor(Number(v.evalCount) || 0)),
      profile: deserializeUserProfile(JSON.stringify(v.profile || {})),
      sampleIds: Array.isArray(v.sampleIds) ? v.sampleIds.map(String) : []
    }));

  const restored = {
    schemaVersion: LAB_SCHEMA_VERSION,
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : new Date().toISOString(),
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    evalRatio: clamp(Number(parsed.evalRatio ?? 0.2), 0.1, 0.5),
    nextSampleSeq: Math.max(samples.length + 1, Math.floor(Number(parsed.nextSampleSeq) || samples.length + 1)),
    nextBatchSeq: Math.max(1, Math.floor(Number(parsed.nextBatchSeq) || 1)),
    nextVersionSeq: Math.max(versions.length + 1, Math.floor(Number(parsed.nextVersionSeq) || versions.length + 1)),
    activeVersionId: Number.isInteger(parsed.activeVersionId)
      ? parsed.activeVersionId
      : (versions[versions.length - 1]?.versionId ?? 1),
    samples,
    batches: Array.isArray(parsed.batches) ? deepClone(parsed.batches) : [],
    profile: deserializeUserProfile(JSON.stringify(parsed.profile || {})),
    versions: versions.length ? versions : createCalibrationLab().versions
  };

  return restored;
}
