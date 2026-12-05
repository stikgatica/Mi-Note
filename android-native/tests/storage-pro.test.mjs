import test from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';

import {
  MI_NOTE_SCHEMA,
  fnv1a32,
  fnv1a64,
  sha256Hex,
  sealEnvelope,
  verifyEnvelope,
  validateMiNoteV1,
  exportMiNoteV1,
  MemoryStorageAdapter,
  StorageProManager,
  NotebookSearchIndex,
  ProgressiveNotebookLoader,
} from '../src/storage-pro.mjs';

function makeSampleState(pageCount = 3) {
  const pages = [];
  for (let i = 0; i < pageCount; i++) {
    pages.push({
      id: `pg_${i + 1}`,
      title: `Hoja ${i + 1}`,
      template: 'grid',
      updatedAt: '2026-01-01T10:00:00.000Z',
      strokes: [
        {
          id: `stk_${i + 1}`,
          color: '#111827',
          width: 2.5,
          pts: [
            [100 + i * 10, 200, 0.5],
            [200 + i * 10, 250, 0.7],
          ],
        },
      ],
    });
  }
  return {
    schema: MI_NOTE_SCHEMA,
    deviceId: 'dev_test_1',
    activeNotebookId: 'nb_1',
    activePageId: 'pg_1',
    notebooks: [
      {
        id: 'nb_1',
        title: 'Matemáticas Avanzadas',
        updatedAt: '2026-01-01T10:00:00.000Z',
        pages,
      },
    ],
  };
}

test('mi-note-v1 schema validation and Drive-compatible export preserve metadata', () => {
  const state = makeSampleState(2);
  state.notebooks[0].pages[0].huion = {
    source: 'internal-memory',
    physicalPage: 1,
    digest: 'abc123',
    partial: false,
  };
  state.notebooks[0].pages[0].tags = ['álgebra'];
  state.notebooks[0].pages[0].favorite = true;

  assert.equal(validateMiNoteV1(state).valid, true);
  const backup = exportMiNoteV1(state);
  assert.equal(backup.schema, 'mi-note-v1');
  assert.equal(Array.isArray(backup.notebooks), true);
  assert.deepEqual(backup.notebooks[0].pages[0].huion, state.notebooks[0].pages[0].huion);
});

test('SHA-256 and FNV-1a corruption detection catches bit flips and truncation', async () => {
  assert.equal(fnv1a32('Mi Note X10').length, 8);
  assert.equal(fnv1a64('Mi Note X10').length, 16);
  const hash = await sha256Hex('abc');
  assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

  const state = makeSampleState(2);
  const env = await sealEnvelope(state);
  assert.equal((await verifyEnvelope(env)).valid, true);

  // Flip 1 character in payload (same byte length -> caught by FNV64 + SHA256)
  const flipped = { ...env, payload: env.payload.replace('Hoja 1', 'Hoja 9') };
  const resFlip = await verifyEnvelope(flipped);
  assert.equal(resFlip.valid, false);
  assert.equal(resFlip.reason, 'fnv64-mismatch');

  // Corrupt only SHA256 field -> caught by sha256-mismatch
  const badSha = { ...env, sha256: '0'.repeat(64) };
  const resSha = await verifyEnvelope(badSha);
  assert.equal(resSha.valid, false);
  assert.equal(resSha.reason, 'sha256-mismatch');

  // Truncate payload -> caught by byte-length-mismatch
  const truncated = { ...env, payload: env.payload.slice(0, -5) };
  const resTrunc = await verifyEnvelope(truncated);
  assert.equal(resTrunc.valid, false);
  assert.equal(resTrunc.reason, 'byte-length-mismatch');
});

test('Transactional journaled autosave & interrupted-session crash recovery', async () => {
  const adapter = new MemoryStorageAdapter();
  const storage = new StorageProManager(adapter);

  const stateV1 = makeSampleState(2);
  await storage.autosave(stateV1);
  const loaded = await storage.loadState();
  assert.equal(loaded.valid, true);
  assert.equal(loaded.state.notebooks[0].pages.length, 2);

  // Simulate crash mid-transaction: beginTransaction writes WAL journal, process crashes before commit
  const stateV2 = makeSampleState(4);
  stateV2.notebooks[0].pages[3].title = 'Hoja recuperada tras corte';
  await storage.beginTransaction(stateV2);

  // New session boots and calls recoverInterruptedSession()
  const storageAfterReboot = new StorageProManager(adapter);
  const recovery = await storageAfterReboot.recoverInterruptedSession();
  assert.equal(recovery.recovered, true);
  assert.equal(recovery.source, 'journal');
  assert.equal(recovery.state.notebooks[0].pages.length, 4);
  assert.equal(recovery.state.notebooks[0].pages[3].title, 'Hoja recuperada tras corte');

  // Subsequent loadState should now return the recovered committed state cleanly
  const afterLoad = await storageAfterReboot.loadState();
  assert.equal(afterLoad.valid, true);
  assert.equal(afterLoad.state.notebooks[0].pages.length, 4);
});

test('Corruption recovery falls back to latest valid snapshot and quarantines corrupt main', async () => {
  const adapter = new MemoryStorageAdapter();
  const storage = new StorageProManager(adapter);

  const state = makeSampleState(3);
  await storage.autosave(state);
  const snap = await storage.createSnapshot(state, { label: 'Antes de fallo' });

  // Corrupt the main storage record directly
  const rawMain = await adapter.get('state_pro_main');
  rawMain.payload = rawMain.payload.replace('Hoja 1', 'XXXX 1');
  await adapter.set('state_pro_main', rawMain);

  const recovery = await storage.recoverInterruptedSession();
  assert.equal(recovery.recovered, true);
  assert.equal(recovery.source, 'snapshot');
  assert.equal(recovery.snapshotId, snap.id);
  assert.equal(recovery.quarantinedCorruptMain, true);
  assert.equal(recovery.state.notebooks[0].pages[0].title, 'Hoja 1');

  const quarantine = await storage.listQuarantine();
  assert.equal(quarantine.length, 1);
  assert.equal(quarantine[0].reason, 'main-corrupt');
});

test('Unknown future schema version is NEVER overwritten during recovery', async () => {
  const adapter = new MemoryStorageAdapter();
  const storage = new StorageProManager(adapter);

  const futureState = { schema: 'mi-note-v99', notebooks: [] };
  const sealed = await sealEnvelope(futureState, { seq: 1, status: 'committed' });
  await adapter.set('state_pro_main', sealed);

  await assert.rejects(
    () => storage.recoverInterruptedSession(),
    /Formato de cuadernos incompatible/
  );
  // Original main record remains untouched
  const stillThere = await adapter.get('state_pro_main');
  assert.equal(stillThere.sha256, sealed.sha256);
});

test('Document version snapshots: retention limit, restore, and diff', async () => {
  const adapter = new MemoryStorageAdapter();
  const storage = new StorageProManager(adapter, { maxSnapshots: 3 });

  const s1 = makeSampleState(1);
  const snap1 = await storage.createSnapshot(s1, { label: 'v1' });
  const s2 = makeSampleState(2);
  const snap2 = await storage.createSnapshot(s2, { label: 'v2' });
  const s3 = makeSampleState(3);
  await storage.createSnapshot(s3, { label: 'v3' });
  const s4 = makeSampleState(4);
  await storage.createSnapshot(s4, { label: 'v4' });

  const list = await storage.listSnapshots();
  assert.equal(list.length, 3, 'maxSnapshots retention should cap at 3');
  assert.equal(list[0].label, 'v2');

  const restored = await storage.restoreSnapshot(snap2.id);
  assert.equal(restored.notebooks[0].pages.length, 2);

  const diff = await storage.diffSnapshots(snap2.id, list[2].id);
  assert.deepEqual(diff.addedPages, ['pg_3', 'pg_4']);
  assert.equal(snap1.pageCount, 1);
});

test('Page Trash (Papelera): restore and mandatory explicit confirmation for permanent delete', async () => {
  const adapter = new MemoryStorageAdapter();
  const storage = new StorageProManager(adapter);
  const state = makeSampleState(3);

  // Move page 2 to trash
  const trashed = await storage.movePageToTrash(state, 'nb_1', 'pg_2');
  assert.equal(state.notebooks[0].pages.length, 2);
  assert.equal((await storage.listTrash()).length, 1);

  // Attempting permanent delete without explicit confirmation MUST fail
  await assert.rejects(() => storage.permanentlyDeleteFromTrash(trashed.trashId), /confirmación explícita/);
  await assert.rejects(
    () => storage.permanentlyDeleteFromTrash(trashed.trashId, { confirmed: true, confirmationToken: 'wrong' }),
    /confirmación explícita/
  );
  assert.equal((await storage.listTrash()).length, 1, 'page must remain in trash after rejected delete');

  // Restore page back to its original index (index 1)
  const restored = await storage.restorePageFromTrash(state, trashed.trashId);
  assert.equal(restored.restoredPageId, 'pg_2');
  assert.equal(restored.index, 1);
  assert.equal(state.notebooks[0].pages.length, 3);
  assert.equal(state.notebooks[0].pages[1].id, 'pg_2');
  assert.equal((await storage.listTrash()).length, 0);

  // Trash again and permanently delete WITH explicit confirmation
  const trashedAgain = await storage.movePageToTrash(state, 'nb_1', 'pg_3');
  const delRes = await storage.permanentlyDeleteFromTrash(trashedAgain.trashId, {
    confirmed: true,
    confirmationToken: trashedAgain.trashId,
  });
  assert.equal(delRes.deleted, true);
  assert.equal((await storage.listTrash()).length, 0);

  // Guard: cannot delete the last remaining page when enforceMinOnePage=true
  await storage.movePageToTrash(state, 'nb_1', 'pg_2');
  await assert.rejects(() => storage.movePageToTrash(state, 'nb_1', 'pg_1'), /al menos una hoja/);

  // emptyTrash requires confirmed: true AND matching expectedCount
  await assert.rejects(() => storage.emptyTrash({ confirmed: true, expectedCount: 99 }), /Vaciar papelera bloqueado/);
  const emptied = await storage.emptyTrash({ confirmed: true, expectedCount: 1 });
  assert.equal(emptied.deletedCount, 1);
});

test('Fast notebook search, tags, favorites, and local recognized-text index', async () => {
  const adapter = new MemoryStorageAdapter();
  const index = new NotebookSearchIndex(adapter);
  const state = makeSampleState(5);

  index.addTag(state.notebooks[0].pages[0], 'Física');
  index.addTag(state.notebooks[0].pages[0], 'Examen');
  index.setFavorite(state.notebooks[0].pages[0], true);
  index.addTag(state.notebooks[0].pages[1], 'Álgebra');

  index.rebuild(state);
  await index.indexRecognizedText('pg_1', 'Ecuación de energía cinética E = 1/2 m v^2');
  await index.indexRecognizedText('pg_2', 'Derivada parcial e integral definida');

  // Accent-insensitive search in recognized text
  const res1 = index.search('ecuacion energia');
  assert.equal(res1.length, 1);
  assert.equal(res1[0].pageId, 'pg_1');

  // Filter by tag & favorite
  const resFav = index.search('', { favoriteOnly: true, tags: ['fisica'] });
  assert.equal(resFav.length, 1);
  assert.equal(resFav[0].pageId, 'pg_1');

  // Search 500 pages quickly
  const bigState = makeSampleState(500);
  bigState.notebooks[0].pages[420].title = 'Teorema de Pitágoras';
  index.rebuild(bigState);
  const t0 = performance.now();
  const hits = index.search('pitagoras');
  const elapsed = performance.now() - t0;
  assert.equal(hits.length, 1);
  assert.equal(hits[0].pageId, 'pg_421');
  assert.ok(elapsed < 50, `Search over 500 pages took ${elapsed.toFixed(2)}ms`);
});

test('Lazy / progressive page loading with LRU cache & full mi-note-v1 materialization', async () => {
  const adapter = new MemoryStorageAdapter();
  const loader = new ProgressiveNotebookLoader(adapter, { maxCachedPages: 4 });
  const bigState = makeSampleState(40);
  const originalNb = bigState.notebooks[0];

  const manifest = await loader.saveNotebookProgressive(originalNb);
  assert.equal(manifest.pageCount, 40);
  assert.equal(loader.stats.diskReads, 0, 'saving manifest does not load pages into cache');

  // Loading manifest alone does not touch individual page chunks
  const loadedManifest = await loader.loadManifest('nb_1');
  assert.equal(loadedManifest.pages.length, 40);
  assert.equal(loader.stats.diskReads, 0);

  // Preload window around page index 10 (indices 9, 10, 11 -> 3 pages)
  const win = await loader.preloadWindow('nb_1', 10, 1);
  assert.equal(win.length, 3);
  assert.equal(loader.stats.diskReads, 3);

  // Loading pg_11 again hits LRU cache (no extra disk read)
  const cachedPage = await loader.loadPage('pg_11');
  assert.equal(cachedPage.id, 'pg_11');
  assert.equal(loader.stats.cacheHits, 1);
  assert.equal(loader.stats.diskReads, 3);

  // Loading more pages evicts oldest entries so cache stays <= 4
  await loader.loadPage('pg_20');
  await loader.loadPage('pg_21');
  assert.equal(loader.getCachedPageIds().length, 4);

  // Materialize full notebook for Drive backup -> 100% mi-note-v1 compatible
  const materialized = await loader.materializeNotebook('nb_1');
  assert.equal(materialized.pages.length, 40);
  assert.equal(
    validateMiNoteV1({
      schema: MI_NOTE_SCHEMA,
      deviceId: 'd1',
      activeNotebookId: 'nb_1',
      activePageId: 'pg_1',
      notebooks: [materialized],
    }).valid,
    true
  );
});
