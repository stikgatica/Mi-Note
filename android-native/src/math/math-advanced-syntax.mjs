/* Mi Note Professional — Sintaxis Matemática Avanzada 2D Nivel 4 (Agente 4).
 * Módulo ES puro, sin dependencias externas, construido sobre `math-structural.mjs`.
 *
 * Capacidades Nivel 4:
 * - Sumatorias (`\sum`), Integrales (`\int`), Límites (`\lim`)
 * - Matrices (`\begin{pmatrix}` / `\begin{bmatrix}`)
 * - Notación científica (`a \times 10^{b}`)
 * - Símbolos griegos (`\alpha`, `\beta`, `\gamma`, `\theta`, `\pi`, `\Delta`, `\Sigma`, `\Omega`)
 * - Expresiones multilínea preservando bloques 2D completos
 * - Exportación sincronizada a LaTeX, MathML y texto plano
 *
 * REGLA DE FIDELIDAD:
 * - NUNCA autocorrige símbolos inciertos ni errores matemáticos del usuario.
 * - Cuando la confianza de un símbolo es baja (`< uncertaintyThreshold`), preserva el símbolo
 *   original y devuelve alternativas rankeadas (`uncertainSymbols` y `rankedAlternatives`).
 */

import {
  normalizeBox,
  normalizeSymbol,
  parseMathStructure,
  astToLatex as baseAstToLatex,
  astToMathML as baseAstToMathML,
  astToText as baseAstToText
} from './math-structural.mjs';

export const DEFAULT_UNCERTAINTY_THRESHOLD = 0.72;

export const GREEK_LATEX_MAP = Object.freeze({
  'α': '\\alpha',
  'β': '\\beta',
  'γ': '\\gamma',
  'θ': '\\theta',
  'π': '\\pi',
  'Δ': '\\Delta',
  'Σ': '\\Sigma',
  'Ω': '\\Omega',
  '→': '\\to',
  '∞': '\\infty'
});

export const LATEX_TO_UNICODE_MAP = Object.freeze({
  '\\alpha': 'α',
  '\\beta': 'β',
  '\\gamma': 'γ',
  '\\theta': 'θ',
  '\\pi': 'π',
  '\\Delta': 'Δ',
  '\\Sigma': 'Σ',
  '\\Omega': 'Ω',
  '\\to': '→',
  '->': '→',
  '\\infty': '∞',
  '\\sum': '∑',
  '\\int': '∫',
  '\\lim': 'lim'
});

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function median(values, fallback = 30) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return fallback;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function canonicalUnicode(symStr) {
  if (LATEX_TO_UNICODE_MAP[symStr]) return LATEX_TO_UNICODE_MAP[symStr];
  return symStr;
}

function normalizeInputSymbols(rawSymbols) {
  return (Array.isArray(rawSymbols) ? rawSymbols : [])
    .map((item, idx) => {
      const n = normalizeSymbol(item, idx);
      if (!n) return null;
      const mapped = canonicalUnicode(n.symbol);
      if (mapped === n.symbol) return n;
      return Object.freeze({ ...n, symbol: mapped });
    })
    .filter(Boolean);
}

function computeMedianHeight(symbols) {
  const heights = symbols
    .filter(s => s.symbol !== '.' && s.symbol !== ',' && s.symbol !== '-' && s.symbol !== '∑' && s.symbol !== '∫')
    .map(s => s.box.h)
    .filter(h => h >= 8);
  if (heights.length) return median(heights, 30);
  return median(symbols.map(s => s.box.h).filter(h => h > 0), 30);
}

function unionBoxes(items) {
  if (!items.length) return normalizeBox({ minX: 0, minY: 0, maxX: 0, maxY: 0 });
  return normalizeBox({
    minX: Math.min(...items.map(s => s.box.minX)),
    minY: Math.min(...items.map(s => s.box.minY)),
    maxX: Math.max(...items.map(s => s.box.maxX)),
    maxY: Math.max(...items.map(s => s.box.maxY))
  });
}

// ---------------------------------------------------------------------------
// 1. Detección de símbolos inciertos y alternativas rankeadas (NUNCA autocorregir)
// ---------------------------------------------------------------------------

export function collectUncertainSymbols(symbols, threshold = DEFAULT_UNCERTAINTY_THRESHOLD) {
  const uncertain = [];
  for (const s of symbols) {
    const hasCloseAlternative = s.alternatives.some(
      a => a.symbol !== s.symbol && a.confidence >= s.confidence - 0.12
    );
    if (s.confidence < threshold || hasCloseAlternative) {
      const merged = new Map();
      merged.set(s.symbol, s.confidence);
      for (const alt of s.alternatives) {
        const key = canonicalUnicode(alt.symbol);
        const prev = merged.get(key) ?? -1;
        if (alt.confidence > prev) merged.set(key, alt.confidence);
      }
      const ranked = [...merged.entries()]
        .map(([symbol, confidence]) => ({ symbol, confidence: Number(confidence.toFixed(4)) }))
        .sort((a, b) => b.confidence - a.confidence);

      uncertain.push({
        id: s.id,
        symbol: s.symbol,
        confidence: Number(s.confidence.toFixed(4)),
        reason: s.confidence < threshold ? 'low_confidence' : 'close_alternative',
        alternatives: ranked
      });
    }
  }
  return uncertain;
}

// ---------------------------------------------------------------------------
// 2. Reconocimiento de bloques Nivel 4 (lim, sum, int, matrix, scientific)
// ---------------------------------------------------------------------------

/**
 * Fusiona secuencias adyacentes 'l','i','m' en un token compuesto 'lim' (sin mutar entrada).
 */
function mergeLimTokens(symbols, medH) {
  const sorted = [...symbols].sort((a, b) => a.box.minX - b.box.minX || a.box.minY - b.box.minY);
  const consumed = new Set();
  const out = [];

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (consumed.has(a.id)) continue;
    if (a.symbol === 'l') {
      const b = sorted.find(
        s => !consumed.has(s.id) && s.id !== a.id && s.symbol === 'i' &&
          s.box.minX >= a.box.minX && s.box.minX - a.box.maxX <= medH * 0.9 &&
          Math.abs(s.box.cy - a.box.cy) <= medH * 0.45
      );
      const c = b && sorted.find(
        s => !consumed.has(s.id) && s.id !== a.id && s.id !== b.id && s.symbol === 'm' &&
          s.box.minX >= b.box.minX && s.box.minX - b.box.maxX <= medH * 0.9 &&
          Math.abs(s.box.cy - b.box.cy) <= medH * 0.45
      );
      if (b && c) {
        consumed.add(a.id);
        consumed.add(b.id);
        consumed.add(c.id);
        const box = unionBoxes([a, b, c]);
        out.push(Object.freeze({
          ...a,
          id: `lim_${a.id}`,
          symbol: 'lim',
          originalSymbol: 'lim',
          box,
          confidence: Math.min(a.confidence, b.confidence, c.confidence),
          strokeIds: Object.freeze([...a.strokeIds, ...b.strokeIds, ...c.strokeIds])
        }));
        continue;
      }
    }
    out.push(a);
  }
  return out;
}

/**
 * Detecta matrices delimitadas por paréntesis o corchetes altos: ( ... ) o [ ... ].
 */
function detectMatrices(symbols, medH) {
  const opens = symbols.filter(s => (s.symbol === '(' || s.symbol === '[') && s.box.h >= medH * 1.45);
  const closes = symbols.filter(s => (s.symbol === ')' || s.symbol === ']') && s.box.h >= medH * 1.45);
  const matches = [];
  const used = new Set();

  opens.sort((a, b) => a.box.minX - b.box.minX);
  for (const open of opens) {
    if (used.has(open.id)) continue;
    const expectedClose = open.symbol === '(' ? ')' : ']';
    const close = closes
      .filter(
        c => !used.has(c.id) && c.symbol === expectedClose &&
          c.box.minX > open.box.maxX &&
          Math.abs(c.box.cy - open.box.cy) <= Math.max(open.box.h, c.box.h) * 0.35
      )
      .sort((a, b) => a.box.minX - b.box.minX)[0];
    if (!close) continue;

    const minY = Math.min(open.box.minY, close.box.minY) - medH * 0.35;
    const maxY = Math.max(open.box.maxY, close.box.maxY) + medH * 0.35;
    const interior = symbols.filter(
      s => s.id !== open.id && s.id !== close.id && !used.has(s.id) &&
        s.box.cx > open.box.minX && s.box.cx < close.box.maxX &&
        s.box.cy >= minY && s.box.cy <= maxY
    );
    if (interior.length < 2) continue;

    // Agrupar interior en filas por cy
    const rows = clusterByAxis(interior, 'y', Math.max(14, medH * 0.72));
    if (rows.length < 2) continue;

    // Detectar columnas en cada fila usando brechas horizontales mayores que el espaciado intra-token
    const colGapThreshold = Math.max(14, medH * 0.65);
    const gridRows = rows.map(rowItems => splitRowIntoCells(rowItems, colGapThreshold));

    used.add(open.id);
    used.add(close.id);
    for (const s of interior) used.add(s.id);

    matches.push({
      kind: 'Matrix',
      delimiter: open.symbol === '[' ? 'bmatrix' : 'pmatrix',
      open,
      close,
      interior,
      gridRows,
      allSymbols: [open, close, ...interior],
      box: unionBoxes([open, close, ...interior])
    });
  }
  return matches;
}

function clusterByAxis(items, axis, tol) {
  const coord = axis === 'y' ? s => s.box.cy : s => s.box.cx;
  const sorted = [...items].sort((a, b) => coord(a) - coord(b));
  const groups = [];
  for (const s of sorted) {
    const c = coord(s);
    const g = groups.find(gr => Math.abs(c - gr.center) <= tol);
    if (!g) {
      groups.push({ items: [s], center: c });
    } else {
      g.items.push(s);
      g.center = g.items.reduce((acc, it) => acc + coord(it), 0) / g.items.length;
    }
  }
  return groups.sort((a, b) => a.center - b.center).map(g => g.items);
}

function splitRowIntoCells(rowItems, gapThreshold) {
  const sorted = [...rowItems].sort((a, b) => a.box.minX - b.box.minX);
  const cells = [];
  let cur = [sorted[0]];
  let curMaxX = sorted[0].box.maxX;

  for (let i = 1; i < sorted.length; i++) {
    const s = sorted[i];
    const gap = s.box.minX - curMaxX;
    if (gap >= gapThreshold) {
      cells.push(cur);
      cur = [s];
      curMaxX = s.box.maxX;
    } else {
      cur.push(s);
      curMaxX = Math.max(curMaxX, s.box.maxX);
    }
  }
  if (cur.length) cells.push(cur);
  return cells;
}

/**
 * Parsea una sub-expresión simple (límites, celdas de matriz, cuerpo de sumatoria/integral/límite)
 * manejando flechas `→` (`\to`), griegos y expresiones 2D vía `parseMathStructure`.
 */
function parseSubExpression(subSymbols, options, constructs) {
  if (!subSymbols || !subSymbols.length) return { type: 'Empty' };

  // Detectar flecha de límite (ej. x → 0 o x → ∞)
  const sorted = [...subSymbols].sort((a, b) => a.box.minX - b.box.minX);
  const arrowIdx = sorted.findIndex(s => s.symbol === '→');
  if (arrowIdx > 0 && arrowIdx < sorted.length - 1) {
    const leftAst = parseSubExpression(sorted.slice(0, arrowIdx), options, constructs);
    const rightAst = parseSubExpression(sorted.slice(arrowIdx + 1), options, constructs);
    return { type: 'ArrowRelation', operator: '→', left: leftAst, right: rightAst };
  }

  // Registrar símbolos griegos detectados
  for (const s of sorted) {
    if (GREEK_LATEX_MAP[s.symbol] && s.symbol !== '→' && s.symbol !== '∞') {
      constructs.add('greek');
    }
  }

  // Detectar notación científica explícita: <mantissa> (×|·|x) 10 ^ <exp>
  const sci = tryParseScientificNotation(sorted, options, constructs);
  if (sci) {
    constructs.add('scientific_notation');
    return sci;
  }

  // Fallback limpio al parser estructural 2D existente
  const parsed = parseMathStructure(sorted, options);
  for (const c of parsed.constructs || []) constructs.add(c);
  return parsed.ast;
}

/**
 * Detecta notación científica 2D: `a × 10^{b}` (soporta signo negativo en exponente y decimales).
 */
function tryParseScientificNotation(sorted, options, constructs) {
  if (sorted.length < 4) return null;
  const medH = computeMedianHeight(sorted);

  for (let i = 1; i < sorted.length - 2; i++) {
    const op = sorted[i];
    if (op.symbol !== '×' && op.symbol !== '·' && op.symbol !== 'x' && op.symbol !== 'X') continue;

    // Buscar '1' seguido de '0' a la derecha del operador
    const d1 = sorted[i + 1];
    const d0 = sorted[i + 2];
    if (!d1 || !d0) continue;
    if (d1.symbol !== '1' || d0.symbol !== '0') continue;
    if (Math.abs(d1.box.cy - d0.box.cy) > medH * 0.45) continue;

    const mantissaSyms = sorted.slice(0, i);
    const afterTen = sorted.slice(i + 3);
    if (!mantissaSyms.length || !afterTen.length) continue;

    // Todos los símbolos de mantisa deben ser dígitos, punto/coma decimal o signo inicial
    const mantissaOk = mantissaSyms.every(
      (s, idx) => /^\d+$/.test(s.symbol) || s.symbol === '.' || s.symbol === ',' || (idx === 0 && (s.symbol === '-' || s.symbol === '+'))
    );
    if (!mantissaOk) continue;

    // Los símbolos posteriores a '10' deben estar elevados (superíndice)
    const expSyms = afterTen.filter(s => s.box.cy < d0.box.cy - d0.box.h * 0.15);
    if (expSyms.length !== afterTen.length) continue;

    const mantissaText = mantissaSyms.map(s => s.symbol).join('');
    const mantissaAst = { type: 'NumberLiteral', raw: mantissaText };
    const expAst = parseMathStructure(expSyms, { ...options, category: 'numbers' }).ast;
    return {
      type: 'ScientificNotation',
      mantissa: mantissaAst,
      exponent: expAst
    };
  }
  return null;
}

/**
 * Parsea una línea lógica que puede contener operadores avanzados (`∑`, `∫`, `lim`),
 * matrices, notación científica, símbolos griegos o expresiones estructurales 2D.
 */
function parseAdvancedLine(lineSymbols, medH, options, constructs) {
  if (!lineSymbols.length) return { type: 'Empty' };

  const merged = mergeLimTokens(lineSymbols, medH);

  // 1. Verificar matriz
  const matrices = detectMatrices(merged, medH);
  if (matrices.length > 0) {
    constructs.add('matrix');
    const mat = matrices[0];
    const matrixIds = new Set(mat.allSymbols.map(s => s.id));
    const remaining = merged.filter(s => !matrixIds.has(s.id));

    const matrixAst = {
      type: 'Matrix',
      delimiter: mat.delimiter,
      rows: mat.gridRows.map(row => row.map(cellSyms => parseSubExpression(cellSyms, options, constructs)))
    };

    // Si hay prefijo (ej. A = [matriz])
    if (remaining.length >= 2) {
      const remSorted = [...remaining].sort((a, b) => a.box.minX - b.box.minX);
      const lastRem = remSorted[remSorted.length - 1];
      if (lastRem.symbol === '=' && lastRem.box.maxX <= mat.box.minX + medH) {
        const lhs = parseSubExpression(remSorted.slice(0, -1), options, constructs);
        return { type: 'Relation', operator: '=', left: lhs, right: matrixAst };
      }
    }
    return matrixAst;
  }

  // 2. Verificar sumatoria (∑), integral (∫) o límite (lim)
  const bigOp = merged.find(
    s => s.symbol === '∑' || s.symbol === '∫' || s.symbol === 'lim' ||
      (s.symbol === 'Σ' && s.box.h >= medH * 1.35)
  );
  if (bigOp) {
    const opType = bigOp.symbol === '∫'
      ? 'Integral'
      : bigOp.symbol === 'lim'
        ? 'Limit'
        : 'Summation';

    const horizPad = Math.max(medH * 0.9, bigOp.box.w * 0.75);
    const lowerSyms = [];
    const upperSyms = [];
    const leftSyms = [];
    const bodySyms = [];

    for (const s of merged) {
      if (s.id === bigOp.id) continue;
      const inLowerX = s.box.cx >= bigOp.box.minX - horizPad && s.box.cx <= bigOp.box.maxX + horizPad;
      const inUpperX = s.box.cx >= bigOp.box.minX - horizPad && s.box.cx <= bigOp.box.maxX + horizPad;

      if (inLowerX && s.box.minY >= bigOp.box.maxY - medH * 0.35) {
        lowerSyms.push(s);
      } else if (opType !== 'Limit' && inUpperX && s.box.maxY <= bigOp.box.minY + medH * 0.35) {
        upperSyms.push(s);
      } else if (s.box.maxX <= bigOp.box.minX + medH * 0.2) {
        leftSyms.push(s);
      } else {
        bodySyms.push(s);
      }
    }

    const lowerAst = lowerSyms.length ? parseSubExpression(lowerSyms, options, constructs) : null;
    const upperAst = upperSyms.length ? parseSubExpression(upperSyms, options, constructs) : null;
    const bodyAst = bodySyms.length ? parseAdvancedLine(bodySyms, medH, options, constructs) : { type: 'Empty' };

    let opNode;
    if (opType === 'Summation') {
      constructs.add('summation');
      opNode = { type: 'Summation', lower: lowerAst, upper: upperAst, body: bodyAst };
    } else if (opType === 'Integral') {
      constructs.add('integral');
      opNode = { type: 'Integral', lower: lowerAst, upper: upperAst, body: bodyAst };
    } else {
      constructs.add('limit');
      opNode = { type: 'Limit', target: lowerAst, body: bodyAst };
    }

    // Si hay prefijo a la izquierda con '=' (ej. S = \sum ...)
    if (leftSyms.length >= 2) {
      const leftSorted = [...leftSyms].sort((a, b) => a.box.minX - b.box.minX);
      const lastLeft = leftSorted[leftSorted.length - 1];
      if (lastLeft.symbol === '=') {
        const lhs = parseSubExpression(leftSorted.slice(0, -1), options, constructs);
        return { type: 'Relation', operator: '=', left: lhs, right: opNode };
      }
    }
    return opNode;
  }

  // 3. Expresión estándar + notación científica + griegos
  return parseSubExpression(merged, options, constructs);
}

/**
 * Agrupa símbolos en líneas lógicas sin partir matrices, sumatorias, integrales, límites ni fracciones.
 */
function clusterAdvancedLines(symbols, medH) {
  if (!symbols.length) return [];

  const merged = mergeLimTokens(symbols, medH);
  const parent = new Map(merged.map(s => [s.id, s.id]));
  const find = id => {
    let cur = id;
    while (parent.get(cur) !== cur) cur = parent.get(cur);
    return cur;
  };
  const union = (a, b) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  // 1. Unir componentes de matrices
  for (const mat of detectMatrices(merged, medH)) {
    for (const s of mat.allSymbols) union(mat.open.id, s.id);
  }

  // 2. Unir límites superior/inferior de ∑, ∫, lim con su operador
  for (const op of merged) {
    if (op.symbol !== '∑' && op.symbol !== '∫' && op.symbol !== 'lim' && !(op.symbol === 'Σ' && op.box.h >= medH * 1.35)) {
      continue;
    }
    const horizPad = Math.max(medH * 0.9, op.box.w * 0.75);
    const vertSpan = Math.max(medH * 2.2, op.box.h * 1.2);
    for (const s of merged) {
      if (s.id === op.id) continue;
      const inX = s.box.cx >= op.box.minX - horizPad && s.box.cx <= op.box.maxX + horizPad;
      const isBelow = s.box.minY >= op.box.maxY - medH * 0.35 && s.box.minY - op.box.maxY <= vertSpan;
      const isAbove = s.box.maxY <= op.box.minY + medH * 0.35 && op.box.minY - s.box.maxY <= vertSpan;
      if (inX && (isBelow || isAbove)) union(op.id, s.id);
    }
  }

  // 3. Unir numerador/denominador con barras de fracción
  for (const bar of merged) {
    if ((bar.symbol === '-' || bar.symbol === '−' || bar.isBar) && bar.box.w >= medH * 0.6 && bar.box.w / Math.max(1, bar.box.h) >= 2.2) {
      const pad = Math.max(6, medH * 0.25);
      const above = merged.filter(s => s.id !== bar.id && s.box.cx >= bar.box.minX - pad && s.box.cx <= bar.box.maxX + pad && s.box.maxY <= bar.box.cy + medH * 0.2 && bar.box.minY - s.box.maxY <= medH * 2.5);
      const below = merged.filter(s => s.id !== bar.id && s.box.cx >= bar.box.minX - pad && s.box.cx <= bar.box.maxX + pad && s.box.minY >= bar.box.cy - medH * 0.2 && s.box.minY - bar.box.maxY <= medH * 2.5);
      if (above.length && below.length) {
        for (const s of [...above, ...below]) union(bar.id, s.id);
      }
    }
  }

  // Construir unidades conexas
  const groups = new Map();
  for (const s of merged) {
    const root = find(s.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(s);
  }

  const units = [...groups.values()].map(items => {
    const box = unionBoxes(items);
    const anchor = items.find(s => s.symbol === '∑' || s.symbol === '∫' || s.symbol === 'lim');
    return { items, box, cy: anchor ? anchor.box.cy : box.cy };
  });

  units.sort((a, b) => a.cy - b.cy);
  const rows = [];
  const rowTol = Math.max(22, medH * 1.15);

  for (const unit of units) {
    let bestRow = null;
    let bestDist = Infinity;
    for (const row of rows) {
      const dist = Math.abs(unit.cy - row.cy);
      const vOverlap = unit.box.minY <= row.maxY + medH * 0.15 && unit.box.maxY >= row.minY - medH * 0.15;
      if ((dist <= rowTol || (vOverlap && dist <= medH * 1.6)) && dist < bestDist) {
        bestRow = row;
        bestDist = dist;
      }
    }
    if (!bestRow) {
      rows.push({ units: [unit], cy: unit.cy, minY: unit.box.minY, maxY: unit.box.maxY });
    } else {
      bestRow.units.push(unit);
      bestRow.cy = bestRow.units.reduce((acc, u) => acc + u.cy, 0) / bestRow.units.length;
      bestRow.minY = Math.min(bestRow.minY, unit.box.minY);
      bestRow.maxY = Math.max(bestRow.maxY, unit.box.maxY);
    }
  }

  return rows
    .sort((a, b) => a.cy - b.cy)
    .map(r => r.units.flatMap(u => u.items).sort((a, b) => a.box.minX - b.box.minX));
}

// ---------------------------------------------------------------------------
// 3. Exportadores sincronizados: LaTeX, MathML y Texto Plano
// ---------------------------------------------------------------------------

function replaceGreekWithLatex(str) {
  let out = String(str || '');
  for (const [uni, tex] of Object.entries(GREEK_LATEX_MAP)) {
    out = out.split(uni).join(tex);
  }
  return out;
}

export function advancedAstToLatex(node) {
  if (!node || node.type === 'Empty') return '';
  switch (node.type) {
    case 'Summation': {
      const lo = node.lower ? `_{${advancedAstToLatex(node.lower)}}` : '';
      const hi = node.upper ? `^{${advancedAstToLatex(node.upper)}}` : '';
      const body = advancedAstToLatex(node.body);
      return `\\sum${lo}${hi}${body ? ` ${body}` : ''}`;
    }
    case 'Integral': {
      const lo = node.lower ? `_{${advancedAstToLatex(node.lower)}}` : '';
      const hi = node.upper ? `^{${advancedAstToLatex(node.upper)}}` : '';
      const body = advancedAstToLatex(node.body);
      return `\\int${lo}${hi}${body ? ` ${body}` : ''}`;
    }
    case 'Limit': {
      const target = node.target ? `_{${advancedAstToLatex(node.target)}}` : '';
      const body = advancedAstToLatex(node.body);
      return `\\lim${target}${body ? ` ${body}` : ''}`;
    }
    case 'ArrowRelation':
      return `${advancedAstToLatex(node.left)} \\to ${advancedAstToLatex(node.right)}`;
    case 'Matrix': {
      const env = node.delimiter === 'bmatrix' ? 'bmatrix' : 'pmatrix';
      const rowsTex = node.rows.map(r => r.map(advancedAstToLatex).join(' & ')).join(' \\\\ ');
      return `\\begin{${env}} ${rowsTex} \\end{${env}}`;
    }
    case 'ScientificNotation':
      return `${advancedAstToLatex(node.mantissa)} \\times 10^{${advancedAstToLatex(node.exponent)}}`;
    case 'Relation':
      return `${advancedAstToLatex(node.left)} ${node.operator} ${advancedAstToLatex(node.right)}`;
    case 'Multiline':
      return node.lines.map(advancedAstToLatex).join(' \\\\ ');
    default:
      return replaceGreekWithLatex(baseAstToLatex(node));
  }
}

function advancedNodeToMathMLInner(node) {
  if (!node || node.type === 'Empty') return '';
  switch (node.type) {
    case 'Summation': {
      const lo = node.lower ? `<mrow>${advancedNodeToMathMLInner(node.lower)}</mrow>` : '';
      const hi = node.upper ? `<mrow>${advancedNodeToMathMLInner(node.upper)}</mrow>` : '';
      let op;
      if (lo && hi) op = `<munderover><mo>∑</mo>${lo}${hi}</munderover>`;
      else if (lo) op = `<munder><mo>∑</mo>${lo}</munder>`;
      else if (hi) op = `<mover><mo>∑</mo>${hi}</mover>`;
      else op = '<mo>∑</mo>';
      return `<mrow>${op}${advancedNodeToMathMLInner(node.body)}</mrow>`;
    }
    case 'Integral': {
      const lo = node.lower ? `<mrow>${advancedNodeToMathMLInner(node.lower)}</mrow>` : '';
      const hi = node.upper ? `<mrow>${advancedNodeToMathMLInner(node.upper)}</mrow>` : '';
      let op;
      if (lo && hi) op = `<msubsup><mo>∫</mo>${lo}${hi}</msubsup>`;
      else if (lo) op = `<msub><mo>∫</mo>${lo}</msub>`;
      else if (hi) op = `<msup><mo>∫</mo>${hi}</msup>`;
      else op = '<mo>∫</mo>';
      return `<mrow>${op}${advancedNodeToMathMLInner(node.body)}</mrow>`;
    }
    case 'Limit': {
      const lo = node.target ? `<mrow>${advancedNodeToMathMLInner(node.target)}</mrow>` : '';
      const op = lo ? `<munder><mo>lim</mo>${lo}</munder>` : '<mo>lim</mo>';
      return `<mrow>${op}${advancedNodeToMathMLInner(node.body)}</mrow>`;
    }
    case 'ArrowRelation':
      return `<mrow>${advancedNodeToMathMLInner(node.left)}<mo>→</mo>${advancedNodeToMathMLInner(node.right)}</mrow>`;
    case 'Matrix': {
      const open = node.delimiter === 'bmatrix' ? '[' : '(';
      const close = node.delimiter === 'bmatrix' ? ']' : ')';
      const rowsXml = node.rows
        .map(r => `<mtr>${r.map(c => `<mtd>${advancedNodeToMathMLInner(c)}</mtd>`).join('')}</mtr>`)
        .join('');
      return `<mrow><mo>${open}</mo><mtable>${rowsXml}</mtable><mo>${close}</mo></mrow>`;
    }
    case 'ScientificNotation':
      return `<mrow>${advancedNodeToMathMLInner(node.mantissa)}<mo>×</mo><msup><mn>10</mn><mrow>${advancedNodeToMathMLInner(node.exponent)}</mrow></msup></mrow>`;
    case 'Relation':
      return `<mrow>${advancedNodeToMathMLInner(node.left)}<mo>${escapeXml(node.operator)}</mo>${advancedNodeToMathMLInner(node.right)}</mrow>`;
    case 'Multiline': {
      const rows = node.lines.map(l => `<mtr><mtd>${advancedNodeToMathMLInner(l)}</mtd></mtr>`).join('');
      return `<mtable>${rows}</mtable>`;
    }
    default: {
      const wrapped = baseAstToMathML(node);
      return wrapped.replace(/^<math[^>]*>/, '').replace(/<\/math>$/, '');
    }
  }
}

export function advancedAstToMathML(node) {
  return `<math xmlns="http://www.w3.org/1998/Math/MathML">${advancedNodeToMathMLInner(node)}</math>`;
}

export function advancedAstToPlainText(node) {
  if (!node || node.type === 'Empty') return '';
  switch (node.type) {
    case 'Summation': {
      const lo = node.lower ? advancedAstToPlainText(node.lower) : '';
      const hi = node.upper ? advancedAstToPlainText(node.upper) : '';
      const bounds = (lo || hi) ? `(${lo}..${hi})` : '';
      const body = advancedAstToPlainText(node.body);
      return `sum${bounds}${body ? ` ${body}` : ''}`;
    }
    case 'Integral': {
      const lo = node.lower ? advancedAstToPlainText(node.lower) : '';
      const hi = node.upper ? advancedAstToPlainText(node.upper) : '';
      const bounds = (lo || hi) ? `(${lo}..${hi})` : '';
      const body = advancedAstToPlainText(node.body);
      return `int${bounds}${body ? ` ${body}` : ''}`;
    }
    case 'Limit': {
      const target = node.target ? `(${advancedAstToPlainText(node.target)})` : '';
      const body = advancedAstToPlainText(node.body);
      return `lim${target}${body ? ` ${body}` : ''}`;
    }
    case 'ArrowRelation':
      return `${advancedAstToPlainText(node.left)} -> ${advancedAstToPlainText(node.right)}`;
    case 'Matrix':
      return `[${node.rows.map(r => `[${r.map(advancedAstToPlainText).join(', ')}]`).join(', ')}]`;
    case 'ScientificNotation':
      return `${advancedAstToPlainText(node.mantissa)} × 10^(${advancedAstToPlainText(node.exponent)})`;
    case 'Relation':
      return `${advancedAstToPlainText(node.left)} ${node.operator} ${advancedAstToPlainText(node.right)}`;
    case 'Multiline':
      return node.lines.map(advancedAstToPlainText).join('\n');
    default:
      return baseAstToText(node);
  }
}

// ---------------------------------------------------------------------------
// 4. Orquestador Nivel 4 con preservación estricta de incertidumbre
// ---------------------------------------------------------------------------

function buildExpressionAlternatives(symbols, uncertainSymbols, options, maxAlternatives = 3) {
  if (!uncertainSymbols.length) return [];
  // Generar alternativas rankeadas sustituyendo el símbolo más incierto por sus candidatos
  const primaryUncertain = [...uncertainSymbols].sort((a, b) => a.confidence - b.confidence)[0];
  const alts = [];
  for (const cand of primaryUncertain.alternatives.slice(0, maxAlternatives)) {
    const substituted = symbols.map(s =>
      s.id === primaryUncertain.id
        ? Object.freeze({ ...s, symbol: cand.symbol, confidence: cand.confidence })
        : s
    );
    const res = parseCoreWithoutAlternatives(substituted, options);
    alts.push({
      replacedSymbolId: primaryUncertain.id,
      symbol: cand.symbol,
      confidence: cand.confidence,
      latex: res.latex,
      mathml: res.mathml,
      text: res.text
    });
  }
  return alts;
}

function parseCoreWithoutAlternatives(symbols, options) {
  const medH = computeMedianHeight(symbols);
  const constructs = new Set();
  const lines = clusterAdvancedLines(symbols, medH);

  let ast;
  if (lines.length >= 2) {
    constructs.add('multiline');
    ast = {
      type: 'Multiline',
      lines: lines.map(lineSyms => parseAdvancedLine(lineSyms, medH, options, constructs))
    };
  } else {
    ast = parseAdvancedLine(lines[0] || symbols, medH, options, constructs);
  }

  return {
    ast,
    latex: advancedAstToLatex(ast),
    mathml: advancedAstToMathML(ast),
    text: advancedAstToPlainText(ast),
    constructs: [...constructs]
  };
}

/**
 * Parsea expresiones matemáticas avanzadas Nivel 4 en 2D y exporta a LaTeX, MathML y texto plano.
 * Jamás autocorrige símbolos inciertos: si hay baja confianza, preserva el símbolo original
 * y retorna `uncertainSymbols` + `rankedAlternatives`.
 */
export function parseAdvancedMath(rawSymbols, options = {}) {
  const uncertaintyThreshold = clamp(Number(options.uncertaintyThreshold ?? DEFAULT_UNCERTAINTY_THRESHOLD), 0.3, 0.95);
  const symbols = normalizeInputSymbols(rawSymbols);

  if (!symbols.length) {
    return {
      ast: { type: 'Empty' },
      latex: '',
      mathml: advancedAstToMathML({ type: 'Empty' }),
      text: '',
      constructs: [],
      autoCorrected: false,
      needsReview: false,
      confidence: { score: 0, tier: 'low', minSymbolConfidence: 0 },
      uncertainSymbols: [],
      rankedAlternatives: []
    };
  }

  const core = parseCoreWithoutAlternatives(symbols, options);
  const uncertainSymbols = collectUncertainSymbols(symbols, uncertaintyThreshold);
  const confs = symbols.map(s => s.confidence);
  const meanConf = confs.reduce((a, b) => a + b, 0) / confs.length;
  const minConf = Math.min(...confs);
  const score = Number(clamp(meanConf * 0.65 + minConf * 0.35, 0, 1).toFixed(4));
  const tier = score >= 0.82 && uncertainSymbols.length === 0 ? 'high' : score >= 0.55 ? 'medium' : 'low';

  const rankedAlternatives = buildExpressionAlternatives(symbols, uncertainSymbols, options, options.maxAlternatives ?? 3);

  return {
    ast: core.ast,
    latex: core.latex,
    mathml: core.mathml,
    text: core.text,
    constructs: core.constructs,
    autoCorrected: false,
    needsReview: uncertainSymbols.length > 0 || tier !== 'high',
    confidence: {
      score,
      tier,
      meanSymbolConfidence: Number(meanConf.toFixed(4)),
      minSymbolConfidence: Number(minConf.toFixed(4))
    },
    uncertainSymbols,
    rankedAlternatives
  };
}
