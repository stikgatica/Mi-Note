import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GREEK_LATEX_MAP,
  parseAdvancedMath
} from '../src/math/math-advanced-syntax.mjs';

const sym = (id, symbol, x, y, width = 24, height = 36, extra = {}) => ({
  id,
  symbol,
  box: { x, y, width, height },
  confidence: extra.confidence ?? 0.96,
  alternatives: extra.alternatives ?? []
});

test('sumatoria 2D (\\sum) con límites inferior y superior -> LaTeX, MathML y texto plano', () => {
  const input = [
    sym('op', '∑', 100, 120, 44, 60),
    // Límite superior: n
    sym('up', 'n', 112, 82, 20, 24),
    // Límite inferior: i = 1
    sym('lo1', 'i', 92, 192, 14, 22),
    sym('lo2', '=', 110, 196, 18, 16),
    sym('lo3', '1', 132, 192, 14, 22),
    // Cuerpo: i^2
    sym('b1', 'i', 170, 132, 18, 36),
    sym('b2', '2', 192, 114, 14, 20)
  ];
  const snapshot = JSON.stringify(input);
  const res = parseAdvancedMath(input);

  assert.equal(JSON.stringify(input), snapshot, 'No debe mutar símbolos de entrada');
  assert.equal(res.ast.type, 'Summation');
  assert.ok(res.constructs.includes('summation'));
  assert.match(res.latex, /^\\sum_\{i\s*=\s*1\}\^\{n\}/);
  assert.ok(res.latex.includes('i^{2}'));
  assert.ok(res.mathml.includes('<munderover><mo>∑</mo>'));
  assert.ok(res.text.startsWith('sum('));
  assert.equal(res.autoCorrected, false);
});

test('integral definida 2D (\\int) con límites inferior y superior', () => {
  const input = [
    sym('int', '∫', 100, 110, 28, 84),
    sym('lo', '0', 112, 202, 18, 24),
    sym('hi', '1', 114, 76, 18, 24),
    sym('x', 'x', 150, 134, 22, 36),
    sym('d', 'd', 184, 134, 22, 36),
    sym('dx', 'x', 208, 134, 22, 36)
  ];
  const res = parseAdvancedMath(input);

  assert.equal(res.ast.type, 'Integral');
  assert.ok(res.constructs.includes('integral'));
  assert.ok(res.latex.startsWith('\\int_{0}^{1}'));
  assert.ok(res.mathml.includes('<msubsup><mo>∫</mo>'));
  assert.ok(res.text.startsWith('int(0..1)'));
});

test('límite 2D (\\lim) desde letras separadas l-i-m con flecha x -> 0', () => {
  const input = [
    sym('l', 'l', 100, 120, 14, 36),
    sym('i', 'i', 116, 120, 12, 36),
    sym('m', 'm', 130, 120, 26, 36),
    // Underscript: x -> 0
    sym('lx', 'x', 96, 168, 16, 22),
    sym('ar', '→', 116, 170, 22, 18),
    sym('lz', '0', 142, 168, 16, 22),
    // Cuerpo: x + 1
    sym('bx', 'x', 180, 120, 22, 36),
    sym('bp', '+', 212, 124, 22, 28),
    sym('b1', '1', 244, 120, 20, 36)
  ];
  const res = parseAdvancedMath(input);

  assert.equal(res.ast.type, 'Limit');
  assert.ok(res.constructs.includes('limit'));
  assert.ok(res.latex.includes('\\lim_{x \\to 0}'));
  assert.ok(res.mathml.includes('<munder><mo>lim</mo>'));
  assert.ok(res.text.includes('lim(x -> 0)'));
});

test('matriz 2x2 delimitada por paréntesis altos -> \\begin{pmatrix} y MathML mtable', () => {
  const input = [
    sym('lp', '(', 80, 100, 18, 120),
    sym('a', '1', 115, 112, 20, 34),
    sym('b', '2', 185, 112, 20, 34),
    sym('c', '3', 115, 174, 20, 34),
    sym('d', '4', 185, 174, 20, 34),
    sym('rp', ')', 225, 100, 18, 120)
  ];
  const res = parseAdvancedMath(input);

  assert.equal(res.ast.type, 'Matrix');
  assert.ok(res.constructs.includes('matrix'));
  assert.equal(res.latex, '\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}');
  assert.ok(res.mathml.includes('<mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>2</mn></mtd></mtr>'));
  assert.equal(res.text, '[[1, 2], [3, 4]]');
});

test('notación científica (a \\times 10^{b}) incluyendo exponentes negativos', () => {
  const input = [
    sym('m1', '3', 100, 140, 20, 36),
    sym('dot', '.', 124, 166, 8, 8),
    sym('m2', '5', 136, 140, 20, 36),
    sym('mul', '×', 168, 146, 22, 24),
    sym('t1', '1', 202, 140, 18, 36),
    sym('t0', '0', 224, 140, 20, 36),
    // Exponente elevado: -3
    sym('em', '-', 248, 122, 14, 10),
    sym('e3', '3', 266, 116, 16, 22)
  ];
  const res = parseAdvancedMath(input);

  assert.equal(res.ast.type, 'ScientificNotation');
  assert.ok(res.constructs.includes('scientific_notation'));
  assert.equal(res.latex, '3.5 \\times 10^{-3}');
  assert.ok(res.mathml.includes('<msup><mn>10</mn>'));
  assert.equal(res.text, '3.5 × 10^(-3)');
});

test('símbolos griegos (\\alpha, \\beta, \\gamma, \\theta, \\pi, \\Delta, \\Sigma, \\Omega) y expresiones multilínea', () => {
  for (const [uni, tex] of [
    ['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['θ', '\\theta'],
    ['π', '\\pi'], ['Δ', '\\Delta'], ['Σ', '\\Sigma'], ['Ω', '\\Omega']
  ]) {
    assert.equal(GREEK_LATEX_MAP[uni], tex);
  }

  const multiline = [
    // Línea 1: α + β = γ
    sym('g1', 'α', 100, 100, 24, 34),
    sym('p1', '+', 134, 104, 22, 26),
    sym('g2', 'β', 166, 100, 24, 34),
    sym('eq1', '=', 200, 108, 22, 18),
    sym('g3', 'γ', 232, 100, 24, 34),
    // Línea 2: Δ + θ = Ω
    sym('g4', 'Δ', 100, 220, 26, 34),
    sym('p2', '+', 136, 224, 22, 26),
    sym('g5', 'θ', 168, 220, 24, 34),
    sym('eq2', '=', 202, 228, 22, 18),
    sym('g6', 'Ω', 234, 220, 26, 34)
  ];
  const res = parseAdvancedMath(multiline);

  assert.equal(res.ast.type, 'Multiline');
  assert.ok(res.constructs.includes('multiline'));
  assert.ok(res.constructs.includes('greek'));
  assert.ok(res.latex.includes('\\alpha'));
  assert.ok(res.latex.includes('\\beta'));
  assert.ok(res.latex.includes('\\gamma'));
  assert.ok(res.latex.includes('\\Delta'));
  assert.ok(res.latex.includes('\\theta'));
  assert.ok(res.latex.includes('\\Omega'));
  assert.ok(res.latex.includes(' \\\\ '));
  assert.ok(res.mathml.includes('<mtable><mtr><mtd>'));
  assert.equal(res.text.split('\n').length, 2);
});

test('NUNCA autocorrige símbolos inciertos y devuelve alternativas rankeadas cuando la confianza es baja', () => {
  const input = [
    sym('u1', '1', 100, 120, 20, 36, {
      confidence: 0.54,
      alternatives: [
        { symbol: '7', confidence: 0.49 },
        { symbol: 'l', confidence: 0.25 }
      ]
    }),
    sym('op', '+', 130, 124, 22, 28, { confidence: 0.97 }),
    sym('u2', '2', 162, 120, 22, 36, { confidence: 0.95 })
  ];
  const res = parseAdvancedMath(input);

  // Jamás debe cambiar '1' por '7' automáticamente
  assert.equal(res.autoCorrected, false);
  assert.equal(res.needsReview, true);
  assert.equal(res.latex, '1 + 2');
  assert.equal(res.uncertainSymbols.length, 1);
  assert.equal(res.uncertainSymbols[0].id, 'u1');
  assert.equal(res.uncertainSymbols[0].symbol, '1');
  assert.deepEqual(
    res.uncertainSymbols[0].alternatives.map(a => a.symbol),
    ['1', '7', 'l']
  );

  // Alternativas rankeadas a nivel de expresión
  assert.equal(res.rankedAlternatives.length, 3);
  assert.equal(res.rankedAlternatives[0].latex, '1 + 2');
  assert.equal(res.rankedAlternatives[1].latex, '7 + 2');
  assert.ok(res.rankedAlternatives[0].confidence >= res.rankedAlternatives[1].confidence);
});
