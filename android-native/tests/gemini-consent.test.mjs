import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_TASKS,
  GEMINI_TASK_IDS,
  GeminiConsentError,
  PRIVACY_GUARANTEES,
  buildConsentPreview,
  buildTaskPrompt,
  createGeminiConsentSession,
  extractScopedContent,
} from '../src/gemini-consent.mjs';
import { createFeatureFlagsRegistry, createMemoryStorageAdapter } from '../src/feature-flags.mjs';

function makeSampleWorkspace() {
  const targetPage = {
    id: 'page-2',
    strokes: [
      { id: 's1', color: '#111', width: 2, pts: [[10, 20], [30, 40]] },
      { id: 's2', color: '#111', width: 2, pts: [[50, 60], [70, 80]] },
      { id: 's3', color: '#111', width: 2, pts: [[90, 100], [110, 120]] },
    ],
  };
  const siblingPage = {
    id: 'page-1',
    secretNote: 'CONTRASEÑA_BANCO_PRIVADA',
    strokes: [{ id: 'other-stroke', pts: [[1, 1], [2, 2]] }],
  };
  const targetNotebook = {
    id: 'nb-math',
    name: 'Álgebra 1',
    pages: [siblingPage, targetPage],
  };
  const privateNotebook = {
    id: 'nb-private',
    name: 'Diario Personal Secreto',
    pages: [{ id: 'p-secret', text: 'NO_DEBE_SALIR_NUNCA', strokes: [] }],
  };
  return {
    targetNotebook,
    targetPage,
    allNotebooks: [targetNotebook, privateNotebook],
  };
}

test('geminiAssistant is strictly blocked when feature flag is off (safe default)', async () => {
  const flags = createFeatureFlagsRegistry({ storage: createMemoryStorageAdapter() });
  assert.equal(flags.isEnabled('geminiAssistant'), false);

  let transportCalled = false;
  const session = createGeminiConsentSession({
    featureFlags: flags,
    transport: async () => {
      transportCalled = true;
      return { text: 'ok' };
    },
  });

  assert.equal(session.isFeatureEnabled(), false);

  assert.throws(
    () =>
      session.prepareRequest({
        task: 'summarize',
        excerptText: 'Apuntes de clase',
      }),
    (err) => err instanceof GeminiConsentError && err.code === 'FLAG_DISABLED'
  );

  assert.equal(transportCalled, false);
});

test('explicit preview strictly isolates ONLY selected strokes/page and excludes all other notebooks & pages', () => {
  const flags = createFeatureFlagsRegistry({ storage: createMemoryStorageAdapter() });
  flags.set('geminiAssistant', true);

  const { targetNotebook, targetPage, allNotebooks } = makeSampleWorkspace();
  const preview = buildConsentPreview({
    task: 'math-review',
    notebook: targetNotebook,
    allNotebooks,
    page: targetPage,
    selectedStrokeIds: ['s2'],
    excerptText: '2x + 4 = 10 => x = 3',
    featureFlags: flags,
  });

  assert.equal(preview.scope.selectionMode, 'selected-strokes');
  assert.equal(preview.scope.includedStrokeCount, 1);
  assert.equal(preview.scope.excludedOtherNotebooksCount, 1);
  assert.equal(preview.scope.excludedOtherPagesCount, 1);
  assert.equal(preview.scope.excludesOtherNotebooks, true);
  assert.deepEqual(preview.privacyGuarantees, PRIVACY_GUARANTEES);

  // Verify zero leakage of private notebook, sibling page, or unselected strokes
  const serialized = JSON.stringify(preview.outboundPayload);
  assert.ok(serialized.includes('"s2"'));
  assert.ok(!serialized.includes('"s1"'));
  assert.ok(!serialized.includes('"s3"'));
  assert.ok(!serialized.includes('CONTRASEÑA_BANCO_PRIVADA'));
  assert.ok(!serialized.includes('NO_DEBE_SALIR_NUNCA'));
  assert.ok(!serialized.includes('Diario Personal Secreto'));
  assert.ok(preview.previewText.includes('1 otros cuadernos excluidos'));
});

test('enforces explicit confirmation token, user-provided API key, single-use replay protection, and zero telemetry', async () => {
  const flags = createFeatureFlagsRegistry({ storage: createMemoryStorageAdapter() });
  flags.set('geminiAssistant', true);

  const sentPayloads = [];
  const session = createGeminiConsentSession({
    featureFlags: flags,
    transport: async (req) => {
      sentPayloads.push(req);
      return { outputText: 'Resultado limpio' };
    },
  });

  const prepared = session.prepareRequest({
    task: 'summarize',
    excerptText: 'Resumen de derivadas e integrales.',
  });

  // Preparing NEVER sends anything automatically
  assert.equal(sentPayloads.length, 0);
  assert.equal(prepared.status, 'pending');

  // Wrong confirmation token is rejected
  await assert.rejects(
    () =>
      session.confirmAndSend({
        requestId: prepared.requestId,
        confirmationToken: 'wrong-token',
        apiKey: 'user-provided-test-key-1234',
      }),
    (err) => err instanceof GeminiConsentError && err.code === 'INVALID_CONFIRMATION_TOKEN'
  );
  assert.equal(sentPayloads.length, 0);

  // Missing API key is rejected (zero hardcoded keys)
  await assert.rejects(
    () =>
      session.confirmAndSend({
        requestId: prepared.requestId,
        confirmationToken: prepared.confirmationToken,
        apiKey: '   ',
      }),
    (err) => err instanceof GeminiConsentError && err.code === 'MISSING_API_KEY'
  );
  assert.equal(sentPayloads.length, 0);

  // Valid confirmation token + user-provided API key succeeds
  const result = await session.confirmAndSend({
    requestId: prepared.requestId,
    confirmationToken: prepared.confirmationToken,
    apiKey: 'user-provided-test-key-1234',
  });
  assert.equal(result.ok, true);
  assert.equal(result.task, 'summarize');
  assert.equal(sentPayloads.length, 1);
  assert.equal(sentPayloads[0].telemetry, false);

  // Single-use token: replay is strictly rejected
  await assert.rejects(
    () =>
      session.confirmAndSend({
        requestId: prepared.requestId,
        confirmationToken: prepared.confirmationToken,
        apiKey: 'user-provided-test-key-1234',
      }),
    (err) => err instanceof GeminiConsentError && err.code === 'TOKEN_ALREADY_USED'
  );
});

test('supports instant cancellation before and during external transport call', async () => {
  const flags = createFeatureFlagsRegistry({ storage: createMemoryStorageAdapter() });
  flags.set('geminiAssistant', true);

  let abortedDuringFlight = false;
  const session = createGeminiConsentSession({
    featureFlags: flags,
    transport: ({ signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          abortedDuringFlight = true;
          reject(new Error('Aborted'));
        });
      }),
  });

  // 1. Cancel before sending
  const req1 = session.prepareRequest({
    task: 'transcribe',
    excerptText: 'Texto de prueba 1',
  });
  const cancelRes = session.cancelRequest(req1.requestId);
  assert.equal(cancelRes.cancelled, true);
  assert.equal(session.getRequestStatus(req1.requestId).status, 'cancelled');

  await assert.rejects(
    () =>
      session.confirmAndSend({
        requestId: req1.requestId,
        confirmationToken: req1.confirmationToken,
        apiKey: 'user-provided-test-key-1234',
      }),
    (err) => err instanceof GeminiConsentError && err.code === 'REQUEST_CANCELLED'
  );

  // 2. Cancel while in-flight
  const req2 = session.prepareRequest({
    task: 'latex',
    excerptText: 'x^2 + y^2 = r^2',
  });
  const sendPromise = session.confirmAndSend({
    requestId: req2.requestId,
    confirmationToken: req2.confirmationToken,
    apiKey: 'user-provided-test-key-1234',
  });
  session.cancelRequest(req2.requestId);

  await assert.rejects(
    () => sendPromise,
    (err) => err instanceof GeminiConsentError && err.code === 'REQUEST_CANCELLED'
  );
  assert.equal(abortedDuringFlight, true);
});

test('all 8 structured task builders produce valid, deterministic prompts', () => {
  const expectedTasks = [
    'transcribe',
    'organize',
    'summarize',
    'tasks',
    'study-questions',
    'math-review',
    'latex',
    'concept-map',
  ];
  assert.deepEqual([...GEMINI_TASK_IDS], expectedTasks);

  const scoped = extractScopedContent({
    page: { id: 'p-10', strokes: [{ id: 'st-1', pts: [[0, 0], [10, 10]] }] },
    excerptText: 'Teorema de Pitágoras: a^2 + b^2 = c^2',
  });

  for (const taskId of expectedTasks) {
    assert.ok(GEMINI_TASKS[taskId]);
    const built = buildTaskPrompt(taskId, scoped, { language: 'es' });
    assert.equal(built.task, taskId);
    assert.equal(built.outputFormat, GEMINI_TASKS[taskId].outputFormat);
    assert.ok(built.userPrompt.includes('Teorema de Pitágoras'));
    assert.ok(built.systemInstruction.includes('No solicites ni asumas contexto de otros cuadernos'));
  }

  assert.throws(
    () => buildTaskPrompt('invalid-task', scoped),
    (err) => err instanceof GeminiConsentError && err.code === 'UNSUPPORTED_TASK'
  );
});
