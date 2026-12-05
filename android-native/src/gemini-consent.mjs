/**
 * Mi Note X10 — IA Contextual y Privacidad Gemini (Agent 7)
 *
 * Pure ESM, zero dependencies.
 * Privacy-first, strictly manual / opt-in assistant module:
 *  - Gated by Feature Flag `geminiAssistant` (default `false`).
 *  - ZERO automatic sending.
 *  - ZERO telemetry.
 *  - ZERO hardcoded API keys.
 *  - ZERO silent INTERNET permission changes.
 *  - Strict scope isolation: ONLY the selected page / selected strokes / explicit excerpt;
 *    all other notebooks and sibling pages are excluded by construction.
 *  - Explicit preview + single-use user confirmation token + instant cancellation.
 */

import { defaultFeatureFlags } from './feature-flags.mjs';

export const GEMINI_FEATURE_FLAG = 'geminiAssistant';
export const DEFAULT_CONFIRMATION_TTL_MS = 5 * 60 * 1000; // 5 minutes

export const PRIVACY_GUARANTEES = Object.freeze({
  manualOnly: true,
  zeroAutoSend: true,
  zeroTelemetry: true,
  zeroHardcodedApiKey: true,
  zeroSilentPermissionChanges: true,
  excludesOtherNotebooks: true,
});

export const GEMINI_TASKS = Object.freeze({
  transcribe: Object.freeze({
    id: 'transcribe',
    label: 'Transcribir manuscrito',
    description: 'Convierte trazos o apuntes seleccionados en texto limpio respetando la estructura original.',
    outputFormat: 'plain-text',
  }),
  organize: Object.freeze({
    id: 'organize',
    label: 'Organizar apuntes',
    description: 'Ordena el contenido en secciones claras con títulos y viñetas sin inventar datos.',
    outputFormat: 'markdown-outline',
  }),
  summarize: Object.freeze({
    id: 'summarize',
    label: 'Resumir',
    description: 'Genera una síntesis breve con las ideas clave del extracto seleccionado.',
    outputFormat: 'summary',
  }),
  tasks: Object.freeze({
    id: 'tasks',
    label: 'Extraer tareas y pendientes',
    description: 'Identifica acciones concretas, fechas mencionadas y checklist de pendientes.',
    outputFormat: 'checklist',
  }),
  'study-questions': Object.freeze({
    id: 'study-questions',
    label: 'Preguntas de estudio',
    description: 'Crea preguntas de repaso y autoevaluación basadas exclusivamente en el extracto.',
    outputFormat: 'qa-list',
  }),
  'math-review': Object.freeze({
    id: 'math-review',
    label: 'Revisar procedimiento matemático',
    description: 'Verifica paso a paso el razonamiento matemático y señala posibles errores con explicación didáctica.',
    outputFormat: 'step-by-step-review',
  }),
  latex: Object.freeze({
    id: 'latex',
    label: 'Convertir a LaTeX',
    description: 'Transforma expresiones matemáticas y fórmulas del extracto en código LaTeX limpio.',
    outputFormat: 'latex',
  }),
  'concept-map': Object.freeze({
    id: 'concept-map',
    label: 'Mapa conceptual',
    description: 'Extrae conceptos principales y sus relaciones en una estructura jerárquica clara.',
    outputFormat: 'concept-map',
  }),
});

export const GEMINI_TASK_IDS = Object.freeze(Object.keys(GEMINI_TASKS));

export class GeminiConsentError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'GeminiConsentError';
    this.code = code;
  }
}

export function isSupportedGeminiTask(taskId) {
  return typeof taskId === 'string' && Object.prototype.hasOwnProperty.call(GEMINI_TASKS, taskId);
}

/**
 * Checks whether the `geminiAssistant` feature flag is enabled.
 * Always fails closed (`false`) if registry is missing or flag is off.
 */
export function assertGeminiFeatureEnabled(featureFlags = defaultFeatureFlags) {
  const enabled = Boolean(
    featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled(GEMINI_FEATURE_FLAG)
  );
  if (!enabled) {
    throw new GeminiConsentError(
      'FLAG_DISABLED',
      'El asistente Gemini está desactivado por defecto. Activa la feature flag "geminiAssistant" manualmente antes de usarlo.'
    );
  }
}

function sanitizeStroke(stroke, index) {
  const pts = Array.isArray(stroke?.pts)
    ? stroke.pts
        .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map((p) => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100])
    : [];
  return {
    id: typeof stroke?.id === 'string' ? stroke.id : `stroke-${index + 1}`,
    color: typeof stroke?.color === 'string' ? stroke.color : '#16233a',
    width: Number.isFinite(stroke?.width) ? stroke.width : 2,
    pointCount: pts.length,
    pts,
  };
}

/**
 * Strictly extracts ONLY the explicitly selected page, selected strokes, and/or excerpt text.
 * Never includes other notebooks, sibling pages, private device identifiers, or credentials.
 */
export function extractScopedContent({
  notebook = null,
  allNotebooks = null,
  page = null,
  selectedStrokeIds = null,
  excerptText = '',
} = {}) {
  const targetNotebookId = notebook && typeof notebook.id === 'string' ? notebook.id : null;
  const targetPage = page
    ?? (Array.isArray(notebook?.pages) && notebook.pages.length === 1 ? notebook.pages[0] : null);
  const targetPageId = targetPage && typeof targetPage.id === 'string' ? targetPage.id : null;

  const rawStrokes = Array.isArray(targetPage?.strokes) ? targetPage.strokes : [];
  let filteredStrokes = rawStrokes;
  let selectionMode = 'page';

  if (Array.isArray(selectedStrokeIds) && selectedStrokeIds.length > 0) {
    const allowedIds = new Set(selectedStrokeIds.map(String));
    filteredStrokes = rawStrokes.filter((s, idx) => allowedIds.has(String(s?.id ?? `stroke-${idx + 1}`)));
    selectionMode = 'selected-strokes';
  }

  const sanitizedStrokes = filteredStrokes.map(sanitizeStroke);
  const cleanExcerpt = typeof excerptText === 'string' ? excerptText.trim() : '';

  if (sanitizedStrokes.length === 0 && cleanExcerpt.length === 0) {
    selectionMode = 'empty';
  } else if (sanitizedStrokes.length === 0 && cleanExcerpt.length > 0) {
    selectionMode = 'excerpt-only';
  }

  const totalNotebooks = Array.isArray(allNotebooks) ? allNotebooks.length : (notebook ? 1 : 0);
  const excludedOtherNotebooksCount = Math.max(0, totalNotebooks - (notebook ? 1 : 0));
  const totalPagesInNotebook = Array.isArray(notebook?.pages) ? notebook.pages.length : (targetPage ? 1 : 0);
  const excludedOtherPagesCount = Math.max(0, totalPagesInNotebook - (targetPage ? 1 : 0));

  return {
    scope: {
      selectionMode,
      notebookId: targetNotebookId,
      pageId: targetPageId,
      includedStrokeCount: sanitizedStrokes.length,
      excludedOtherNotebooksCount,
      excludedOtherPagesCount,
      excludesOtherNotebooks: true,
    },
    excerptText: cleanExcerpt,
    strokes: sanitizedStrokes,
  };
}

/**
 * Deterministic structured prompt builder for all 8 supported Gemini tasks.
 */
export function buildTaskPrompt(taskId, scopedContent, options = {}) {
  if (!isSupportedGeminiTask(taskId)) {
    throw new GeminiConsentError(
      'UNSUPPORTED_TASK',
      `Tarea Gemini no soportada: "${String(taskId)}". Tareas válidas: ${GEMINI_TASK_IDS.join(', ')}.`
    );
  }

  const taskMeta = GEMINI_TASKS[taskId];
  const language = typeof options.language === 'string' && options.language.trim()
    ? options.language.trim()
    : 'es';

  const instructionsByTask = {
    transcribe:
      'Transcribe fielmente el contenido manuscrito o extracto proporcionado a texto limpio. Conserva títulos, listas y símbolos tal como aparecen, sin añadir información externa.',
    organize:
      'Organiza el contenido proporcionado en secciones claras con encabezados y viñetas jerárquicas. No inventes datos que no estén presentes en el extracto.',
    summarize:
      'Redacta un resumen conciso con las ideas principales y conclusiones clave del extracto proporcionado.',
    tasks:
      'Extrae una lista estructurada de tareas, pendientes y fechas mencionadas en el extracto. Usa formato checklist (- [ ] tarea).',
    'study-questions':
      'Genera preguntas de estudio y repaso (con respuestas breves separadas) basadas exclusivamente en el contenido proporcionado.',
    'math-review':
      'Revisa paso a paso el procedimiento matemático del extracto. Indica si cada paso es correcto, explica claramente cualquier error detectado y muestra la corrección.',
    latex:
      'Convierte las expresiones, ecuaciones y fórmulas matemáticas del extracto a código LaTeX válido y bien formateado.',
    'concept-map':
      'Construye un mapa conceptual jerárquico (nodos principales, subnodos y relaciones explícitas) usando únicamente los conceptos del extracto.',
  };

  const excerptBlock = scopedContent.excerptText
    ? `Extracto seleccionado:\n${scopedContent.excerptText}`
    : 'Extracto de texto: (ninguno)';

  const strokeSummary = scopedContent.strokes.length > 0
    ? `Trazos seleccionados: ${scopedContent.strokes.length} trazo(s) de la página ${scopedContent.scope.pageId ?? 'actual'}.`
    : 'Trazos seleccionados: 0.';

  return {
    task: taskId,
    label: taskMeta.label,
    outputFormat: taskMeta.outputFormat,
    language,
    systemInstruction:
      'Eres un asistente educativo privado. Responde solo sobre el extracto explícitamente enviado por el usuario. No solicites ni asumas contexto de otros cuadernos.',
    userPrompt: `${instructionsByTask[taskId]}\n\nIdioma de respuesta: ${language}.\n${strokeSummary}\n\n${excerptBlock}`,
  };
}

function deterministicHash(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function generateNonce() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function safeTokenEquals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Builds an explicit user-facing consent preview before ANY external call is possible.
 */
export function buildConsentPreview({
  task,
  notebook = null,
  allNotebooks = null,
  page = null,
  selectedStrokeIds = null,
  excerptText = '',
  options = {},
  featureFlags = defaultFeatureFlags,
} = {}) {
  assertGeminiFeatureEnabled(featureFlags);

  if (!isSupportedGeminiTask(task)) {
    throw new GeminiConsentError(
      'UNSUPPORTED_TASK',
      `Tarea Gemini no soportada: "${String(task)}".`
    );
  }

  const scopedContent = extractScopedContent({
    notebook,
    allNotebooks,
    page,
    selectedStrokeIds,
    excerptText,
  });

  if (scopedContent.scope.selectionMode === 'empty') {
    throw new GeminiConsentError(
      'EMPTY_SELECTION',
      'Selecciona al menos un trazo o un extracto de texto antes de preparar el envío a Gemini.'
    );
  }

  const promptPayload = buildTaskPrompt(task, scopedContent, options);
  const outboundPayload = Object.freeze({
    task: promptPayload.task,
    language: promptPayload.language,
    outputFormat: promptPayload.outputFormat,
    systemInstruction: promptPayload.systemInstruction,
    userPrompt: promptPayload.userPrompt,
    scopedContent: {
      pageId: scopedContent.scope.pageId,
      selectionMode: scopedContent.scope.selectionMode,
      excerptText: scopedContent.excerptText,
      strokes: scopedContent.strokes,
    },
  });

  const serialized = JSON.stringify(outboundPayload);
  const payloadHash = deterministicHash(serialized);

  const previewLines = [
    `Tarea: ${GEMINI_TASKS[task].label} (${task})`,
    `Alcance: ${scopedContent.scope.selectionMode} | Página: ${scopedContent.scope.pageId ?? 'sin-id'} | Trazos incluidos: ${scopedContent.scope.includedStrokeCount}`,
    `Privacidad: ${scopedContent.scope.excludedOtherNotebooksCount} otros cuadernos excluidos, ${scopedContent.scope.excludedOtherPagesCount} otras páginas excluidas.`,
    scopedContent.excerptText
      ? `Extracto a enviar (${scopedContent.excerptText.length} caracteres): "${scopedContent.excerptText.slice(0, 180)}${scopedContent.excerptText.length > 180 ? '…' : ''}"`
      : 'Extracto de texto: (solo trazos seleccionados)',
  ];

  return {
    task,
    taskMeta: GEMINI_TASKS[task],
    scope: scopedContent.scope,
    previewText: previewLines.join('\n'),
    estimatedChars: serialized.length,
    payloadHash,
    outboundPayload,
    privacyGuarantees: PRIVACY_GUARANTEES,
  };
}

/**
 * Creates a strictly manual, opt-in Gemini consent session.
 * - Requires explicit `prepareRequest` -> user reviews preview -> `confirmAndSend` with token + apiKey.
 * - Supports instant cancellation (`cancelRequest` / `cancelAll`) both before and during transport.
 * - Never sends anything automatically and never attaches telemetry.
 */
export function createGeminiConsentSession({
  featureFlags = defaultFeatureFlags,
  transport = null,
  confirmationTtlMs = DEFAULT_CONFIRMATION_TTL_MS,
  now = () => Date.now(),
} = {}) {
  const pendingRequests = new Map();

  return {
    /** Returns true only when the `geminiAssistant` flag is manually enabled. */
    isFeatureEnabled() {
      return Boolean(
        featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled(GEMINI_FEATURE_FLAG)
      );
    },

    /**
     * Step 1 (Local only, zero network): builds an explicit preview and issues
     * a single-use confirmation token bound to the exact preview payload.
     */
    prepareRequest(params) {
      const preview = buildConsentPreview({ ...params, featureFlags });
      const createdAt = now();
      const requestId = `gem-req-${generateNonce()}`;
      const confirmationToken = `confirm-${preview.payloadHash}-${generateNonce()}`;
      const abortController = typeof AbortController === 'function' ? new AbortController() : null;

      const record = {
        requestId,
        confirmationToken,
        payloadHash: preview.payloadHash,
        preview,
        status: 'pending', // 'pending' | 'sending' | 'sent' | 'cancelled' | 'failed'
        createdAt,
        expiresAt: createdAt + confirmationTtlMs,
        abortController,
      };

      pendingRequests.set(requestId, record);

      return {
        requestId,
        confirmationToken,
        expiresAt: record.expiresAt,
        status: record.status,
        preview,
      };
    },

    /**
     * Step 2 (Manual opt-in): validates flag, confirmation token, non-cancelled state,
     * and user-supplied API key before invoking the injected transport.
     */
    async confirmAndSend({ requestId, confirmationToken, apiKey } = {}) {
      assertGeminiFeatureEnabled(featureFlags);

      const record = pendingRequests.get(requestId);
      if (!record) {
        throw new GeminiConsentError('UNKNOWN_REQUEST', 'Solicitud no encontrada o ya eliminada.');
      }
      if (record.status === 'cancelled') {
        throw new GeminiConsentError('REQUEST_CANCELLED', 'La solicitud fue cancelada por el usuario.');
      }
      if (record.status !== 'pending') {
        throw new GeminiConsentError(
          'TOKEN_ALREADY_USED',
          `El token de confirmación ya fue utilizado (estado actual: ${record.status}).`
        );
      }
      if (now() > record.expiresAt) {
        record.status = 'cancelled';
        throw new GeminiConsentError(
          'TOKEN_EXPIRED',
          'La vista previa expiró. Genera una nueva vista previa antes de enviar.'
        );
      }
      if (!safeTokenEquals(confirmationToken, record.confirmationToken)) {
        throw new GeminiConsentError(
          'INVALID_CONFIRMATION_TOKEN',
          'Token de confirmación inválido. Se requiere confirmación explícita del usuario.'
        );
      }
      if (typeof apiKey !== 'string' || apiKey.trim().length < 8) {
        throw new GeminiConsentError(
          'MISSING_API_KEY',
          'Debes proporcionar tu propia clave API de Gemini en el momento del envío. No existen claves embebidas.'
        );
      }
      if (typeof transport !== 'function') {
        throw new GeminiConsentError(
          'NO_TRANSPORT',
          'No hay un adaptador de transporte configurado para realizar el envío manual.'
        );
      }

      record.status = 'sending';

      try {
        const response = await transport({
          requestId: record.requestId,
          payload: record.preview.outboundPayload,
          apiKey: apiKey.trim(),
          signal: record.abortController ? record.abortController.signal : undefined,
          telemetry: false,
        });

        if (record.status === 'cancelled' || record.abortController?.signal?.aborted) {
          record.status = 'cancelled';
          throw new GeminiConsentError('REQUEST_CANCELLED', 'Envío cancelado por el usuario.');
        }

        record.status = 'sent';
        return {
          ok: true,
          requestId: record.requestId,
          task: record.preview.task,
          payloadHash: record.payloadHash,
          response,
        };
      } catch (err) {
        if (err instanceof GeminiConsentError) {
          throw err;
        }
        if (record.status === 'cancelled' || record.abortController?.signal?.aborted) {
          record.status = 'cancelled';
          throw new GeminiConsentError('REQUEST_CANCELLED', 'Envío cancelado por el usuario.');
        }
        record.status = 'failed';
        throw err;
      }
    },

    /** Instant cancellation of a pending or in-flight request. */
    cancelRequest(requestId) {
      const record = pendingRequests.get(requestId);
      if (!record) return { cancelled: false, reason: 'not-found' };
      if (record.status === 'sent') return { cancelled: false, reason: 'already-sent' };
      record.status = 'cancelled';
      if (record.abortController && !record.abortController.signal.aborted) {
        record.abortController.abort('USER_CANCELLED');
      }
      return { cancelled: true, requestId };
    },

    /** Cancels all pending or in-flight requests immediately. */
    cancelAll() {
      let count = 0;
      for (const [id, record] of pendingRequests.entries()) {
        if (record.status === 'pending' || record.status === 'sending') {
          this.cancelRequest(id);
          count += 1;
        }
      }
      return { cancelledCount: count };
    },

    /** Returns safe status metadata (never leaks API keys or tokens). */
    getRequestStatus(requestId) {
      const record = pendingRequests.get(requestId);
      if (!record) return null;
      return {
        requestId: record.requestId,
        status: record.status,
        task: record.preview.task,
        payloadHash: record.payloadHash,
        expiresAt: record.expiresAt,
      };
    },
  };
}
