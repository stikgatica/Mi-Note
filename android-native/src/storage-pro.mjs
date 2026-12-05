/**
 * Mi Note X10 — Almacenamiento Transaccional, Recuperación y Búsqueda (storage-pro.mjs)
 * Pure ESM, zero dependencies.
 *
 * Guarantees:
 *  - 100% backward compatibility with `mi-note-v1` schema.
 *  - Never alters Drive AES-GCM / PBKDF2 encryption (`personal-backup.js`).
 *  - Never overwrites an unknown future schema version.
 *  - Never permanently deletes trashed pages without explicit confirmation.
 */

export const MI_NOTE_SCHEMA = 'mi-note-v1';

const KEY_MAIN = 'state_pro_main';
const KEY_JOURNAL = 'state_pro_journal';
const KEY_SNAPSHOTS = 'state_pro_snapshots';
const KEY_TRASH = 'state_pro_trash';
const KEY_QUARANTINE = 'state_pro_quarantine';
const KEY_RECOG_INDEX = 'state_pro_recog_index';

const KEY_MANIFEST_PREFIX = 'nb_manifest:';
const KEY_PAGE_CHUNK_PREFIX = 'nb_page:';

// ---------------------------------------------------------------------------
// Utility & Hashing (FNV-1a 32/64 + SHA-256 with pure-JS fallback)
// ---------------------------------------------------------------------------

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function nowIso() {
  return new Date().toISOString();
}

function generateId(prefix = 'id') {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const textEncoder = new TextEncoder();

/**
 * Fast 32-bit FNV-1a hash (hex string).
 */
export function fnv1a32(input) {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Fast 64-bit FNV-1a hash using BigInt (16-char hex string).
 */
export function fnv1a64(input) {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

// Pure-JS SHA-256 fallback for environments without crypto.subtle
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Pure(bytes) {
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) & ~63);
  const padded = new Uint8Array(padLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  const rotr = (v, n) => (v >>> n) | (v << (32 - n));

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export async function sha256Hex(input) {
  const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
  if (globalThis.crypto?.subtle?.digest) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Pure(bytes);
}

/**
 * Seals any JSON-serializable payload with FNV-1a 64-bit + SHA-256 integrity checksums.
 */
export async function sealEnvelope(payload, meta = {}) {
  const json = JSON.stringify(payload);
  const bytes = textEncoder.encode(json);
  const fnv64 = fnv1a64(bytes);
  const sha256 = await sha256Hex(bytes);
  return {
    envelopeVersion: 1,
    savedAt: nowIso(),
    byteLength: bytes.length,
    fnv64,
    sha256,
    ...meta,
    payload: json,
  };
}

/**
 * Verifies an envelope's FNV-1a and SHA-256 checksums and parses its payload.
 */
export async function verifyEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object' || typeof envelope.payload !== 'string') {
    return { valid: false, reason: 'missing-envelope-or-payload', data: null };
  }
  const bytes = textEncoder.encode(envelope.payload);
  if (Number.isFinite(envelope.byteLength) && bytes.length !== envelope.byteLength) {
    return { valid: false, reason: 'byte-length-mismatch', data: null };
  }
  const actualFnv = fnv1a64(bytes);
  if (envelope.fnv64 && actualFnv !== envelope.fnv64) {
    return { valid: false, reason: 'fnv64-mismatch', expected: envelope.fnv64, actual: actualFnv, data: null };
  }
  const actualSha = await sha256Hex(bytes);
  if (envelope.sha256 && actualSha !== envelope.sha256) {
    return { valid: false, reason: 'sha256-mismatch', expected: envelope.sha256, actual: actualSha, data: null };
  }
  try {
    const data = JSON.parse(envelope.payload);
    return { valid: true, reason: null, data };
  } catch (err) {
    return { valid: false, reason: 'json-parse-error', error: err.message, data: null };
  }
}

// ---------------------------------------------------------------------------
// mi-note-v1 Compatibility Helpers
// ---------------------------------------------------------------------------

export function validateMiNoteV1(state) {
  if (!state || typeof state !== 'object') {
    return { valid: false, unknownSchema: false, reason: 'State is not an object.' };
  }
  if (state.schema !== MI_NOTE_SCHEMA) {
    return {
      valid: false,
      unknownSchema: typeof state.schema === 'string' && state.schema.length > 0,
      reason: `Incompatible schema "${state.schema}". Expected "${MI_NOTE_SCHEMA}".`,
    };
  }
  if (!Array.isArray(state.notebooks) || state.notebooks.length >= 10000) {
    return { valid: false, unknownSchema: false, reason: 'Invalid notebooks array.' };
  }
  for (const nb of state.notebooks) {
    if (!nb || typeof nb.id !== 'string' || !Array.isArray(nb.pages) || nb.pages.length >= 10000) {
      return { valid: false, unknownSchema: false, reason: `Invalid notebook "${nb?.id}".` };
    }
    for (const pg of nb.pages) {
      if (!pg || typeof pg.id !== 'string' || !Array.isArray(pg.strokes)) {
        return { valid: false, unknownSchema: false, reason: `Invalid page "${pg?.id}".` };
      }
    }
  }
  return { valid: true, unknownSchema: false, reason: null };
}

/**
 * Produces a clean mi-note-v1 backup snapshot compatible with app.js and personal-backup.js
 * (never touches Drive encryption).
 */
export function exportMiNoteV1(state) {
  const check = validateMiNoteV1(state);
  if (!check.valid) throw new Error(check.reason);
  return {
    schema: MI_NOTE_SCHEMA,
    exportedAt: nowIso(),
    notebooks: clone(state.notebooks),
  };
}

// ---------------------------------------------------------------------------
// Storage Adapters (In-Memory for Node/Tests + IndexedDB for Android/WebView)
// ---------------------------------------------------------------------------

export class MemoryStorageAdapter {
  constructor() {
    this.map = new Map();
  }
  async get(key) {
    return this.map.has(key) ? clone(this.map.get(key)) : undefined;
  }
  async set(key, value) {
    this.map.set(key, clone(value));
  }
  async delete(key) {
    this.map.delete(key);
  }
  async keys(prefix = '') {
    const out = [];
    for (const k of this.map.keys()) {
      if (!prefix || k.startsWith(prefix)) out.push(k);
    }
    return out;
  }
}

export class IndexedDBAdapter {
  constructor({ dbName = 'MiNoteProStorage', storeName = 'kv', version = 1 } = {}) {
    this.dbName = dbName;
    this.storeName = storeName;
    this.version = version;
    this._dbPromise = null;
  }
  _open() {
    if (!this._dbPromise) {
      this._dbPromise = new Promise((resolve, reject) => {
        const req = globalThis.indexedDB.open(this.dbName, this.version);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(this.storeName)) {
            req.result.createObjectStore(this.storeName);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return this._dbPromise;
  }
  async get(key) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const req = db.transaction(this.storeName, 'readonly').objectStore(this.storeName).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async set(key, value) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      tx.objectStore(this.storeName).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  async delete(key) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      tx.objectStore(this.storeName).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  async keys(prefix = '') {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const req = db.transaction(this.storeName, 'readonly').objectStore(this.storeName).getAllKeys();
      req.onsuccess = () => {
        const all = req.result.map(String);
        resolve(prefix ? all.filter((k) => k.startsWith(prefix)) : all);
      };
      req.onerror = () => reject(req.error);
    });
  }
}

// ---------------------------------------------------------------------------
// Transactional Journaled Autosave + Crash Recovery + Snapshots + Trash
// ---------------------------------------------------------------------------

export class StorageProManager {
  constructor(adapter = new MemoryStorageAdapter(), options = {}) {
    this.adapter = adapter;
    this.maxSnapshots = Math.max(1, options.maxSnapshots || 30);
    this._seq = 0;
    this._writeQueue = Promise.resolve();
  }

  /**
   * Begins a write-ahead journal transaction (status: 'pending').
   * Useful for testing interrupted sessions or two-phase commits.
   */
  async beginTransaction(state, meta = {}) {
    const check = validateMiNoteV1(state);
    if (!check.valid) throw new Error(`Refusing to journal invalid state: ${check.reason}`);

    const txId = generateId('tx');
    const seq = ++this._seq;
    const envelope = await sealEnvelope(state, { txId, seq, status: 'pending', ...meta });
    await this.adapter.set(KEY_JOURNAL, envelope);
    return { txId, seq, envelope };
  }

  /**
   * Commits a previously begun journal transaction to the main slot atomically.
   */
  async commitTransaction(txId) {
    const journal = await this.adapter.get(KEY_JOURNAL);
    if (!journal || journal.txId !== txId) {
      throw new Error(`No pending journal transaction matching "${txId}".`);
    }
    const verified = await verifyEnvelope(journal);
    if (!verified.valid) {
      throw new Error(`Cannot commit corrupted journal "${txId}": ${verified.reason}`);
    }
    const committed = { ...journal, status: 'committed', committedAt: nowIso() };
    await this.adapter.set(KEY_MAIN, committed);
    await this.adapter.delete(KEY_JOURNAL);
    return { txId, seq: committed.seq, sha256: committed.sha256, fnv64: committed.fnv64 };
  }

  /**
   * Queued transactional autosave: writes WAL journal first, then commits to main slot.
   */
  autosave(state, meta = {}) {
    const snapshot = clone(state);
    const task = this._writeQueue.catch(() => {}).then(async () => {
      const { txId } = await this.beginTransaction(snapshot, meta);
      return this.commitTransaction(txId);
    });
    this._writeQueue = task.catch(() => {});
    return task;
  }

  /**
   * Loads and verifies the committed main state.
   */
  async loadState() {
    const main = await this.adapter.get(KEY_MAIN);
    if (!main) return { state: null, valid: true, reason: 'empty' };
    const check = await verifyEnvelope(main);
    if (!check.valid) {
      return { state: null, valid: false, reason: check.reason };
    }
    const schemaCheck = validateMiNoteV1(check.data);
    if (!schemaCheck.valid) {
      return {
        state: null,
        valid: false,
        unknownSchema: schemaCheck.unknownSchema,
        reason: schemaCheck.reason,
      };
    }
    if (Number.isFinite(main.seq) && main.seq > this._seq) {
      this._seq = main.seq;
    }
    return { state: check.data, valid: true, reason: null, sha256: main.sha256, fnv64: main.fnv64 };
  }

  /**
   * Recovers from an interrupted session or storage corruption without losing data.
   * Never overwrites an unknown future schema version.
   */
  async recoverInterruptedSession() {
    const journal = await this.adapter.get(KEY_JOURNAL);
    const main = await this.adapter.get(KEY_MAIN);

    const journalCheck = journal ? await verifyEnvelope(journal) : null;
    const mainCheck = main ? await verifyEnvelope(main) : null;

    // Preserve unknown future schema versions (never overwrite with starter/fallback)
    if (mainCheck?.valid) {
      const schemaCheck = validateMiNoteV1(mainCheck.data);
      if (schemaCheck.unknownSchema) {
        throw new Error(
          `Formato de cuadernos incompatible (${mainCheck.data.schema}). La base original permanece intacta.`
        );
      }
    }

    // Case 1: Valid pending journal exists -> replay & commit it
    if (journalCheck?.valid && validateMiNoteV1(journalCheck.data).valid) {
      const journalSeq = journal.seq ?? 0;
      const mainSeq = mainCheck?.valid ? (main.seq ?? 0) : -1;
      if (!mainCheck?.valid || journalSeq >= mainSeq) {
        if (main && !mainCheck?.valid) {
          await this._quarantine('main-corrupt', main);
        }
        const committed = { ...journal, status: 'committed', recoveredAt: nowIso() };
        await this.adapter.set(KEY_MAIN, committed);
        await this.adapter.delete(KEY_JOURNAL);
        if (journalSeq > this._seq) this._seq = journalSeq;
        return {
          recovered: true,
          source: 'journal',
          state: journalCheck.data,
          quarantinedCorruptMain: !!(main && !mainCheck?.valid),
        };
      }
      // Stale journal older than valid main: clean up journal
      await this.adapter.delete(KEY_JOURNAL);
      return { recovered: false, source: 'main', state: mainCheck.data, discardedStaleJournal: true };
    }

    // Case 2: Corrupted pending journal, but main is intact
    if (journal && !journalCheck?.valid) {
      await this._quarantine('journal-corrupt', journal);
      await this.adapter.delete(KEY_JOURNAL);
      if (mainCheck?.valid && validateMiNoteV1(mainCheck.data).valid) {
        return {
          recovered: true,
          source: 'main',
          state: mainCheck.data,
          discardedCorruptJournal: true,
        };
      }
    }

    // Case 3: Main is intact and no pending journal
    if (mainCheck?.valid && validateMiNoteV1(mainCheck.data).valid) {
      return { recovered: false, source: 'main', state: mainCheck.data };
    }

    // Case 4: Main is corrupted -> fall back to latest valid snapshot
    if (main && !mainCheck?.valid) {
      await this._quarantine('main-corrupt', main);
      const snapshots = (await this.adapter.get(KEY_SNAPSHOTS)) || [];
      for (let i = snapshots.length - 1; i >= 0; i--) {
        const snapCheck = await verifyEnvelope(snapshots[i].envelope);
        if (snapCheck.valid && validateMiNoteV1(snapCheck.data).valid) {
          const restoredEnv = await sealEnvelope(snapCheck.data, {
            seq: ++this._seq,
            status: 'committed',
            recoveredFromSnapshotId: snapshots[i].id,
          });
          await this.adapter.set(KEY_MAIN, restoredEnv);
          return {
            recovered: true,
            source: 'snapshot',
            snapshotId: snapshots[i].id,
            state: snapCheck.data,
            quarantinedCorruptMain: true,
          };
        }
      }
      return {
        recovered: false,
        source: 'none',
        state: null,
        corrupted: true,
        reason: mainCheck?.reason || 'unrecoverable-corruption',
      };
    }

    return { recovered: false, source: 'empty', state: null };
  }

  async _quarantine(reason, rawRecord) {
    const list = (await this.adapter.get(KEY_QUARANTINE)) || [];
    list.push({ id: generateId('quar'), reason, quarantinedAt: nowIso(), raw: rawRecord });
    if (list.length > 10) list.shift();
    await this.adapter.set(KEY_QUARANTINE, list);
  }

  async listQuarantine() {
    return (await this.adapter.get(KEY_QUARANTINE)) || [];
  }

  // --- Document Version Snapshots ---

  async createSnapshot(state, { label = 'Versión automática', auto = true } = {}) {
    const check = validateMiNoteV1(state);
    if (!check.valid) throw new Error(`Cannot snapshot invalid state: ${check.reason}`);

    const id = generateId('snap');
    const envelope = await sealEnvelope(state, { snapshotId: id });
    const pageCount = state.notebooks.reduce((sum, n) => sum + n.pages.length, 0);
    const strokeCount = state.notebooks.reduce(
      (sum, n) => sum + n.pages.reduce((ps, p) => ps + p.strokes.length, 0),
      0
    );

    const record = {
      id,
      label,
      auto: !!auto,
      createdAt: nowIso(),
      notebookCount: state.notebooks.length,
      pageCount,
      strokeCount,
      sha256: envelope.sha256,
      fnv64: envelope.fnv64,
      envelope,
    };

    const list = (await this.adapter.get(KEY_SNAPSHOTS)) || [];
    list.push(record);
    while (list.length > this.maxSnapshots) {
      list.shift();
    }
    await this.adapter.set(KEY_SNAPSHOTS, list);
    return {
      id: record.id,
      label: record.label,
      createdAt: record.createdAt,
      notebookCount: record.notebookCount,
      pageCount: record.pageCount,
      strokeCount: record.strokeCount,
      sha256: record.sha256,
    };
  }

  async listSnapshots() {
    const list = (await this.adapter.get(KEY_SNAPSHOTS)) || [];
    return list.map(({ envelope, ...meta }) => meta);
  }

  async restoreSnapshot(snapshotId) {
    const list = (await this.adapter.get(KEY_SNAPSHOTS)) || [];
    const found = list.find((s) => s.id === snapshotId);
    if (!found) throw new Error(`Snapshot "${snapshotId}" not found.`);
    const verified = await verifyEnvelope(found.envelope);
    if (!verified.valid) {
      throw new Error(`Snapshot "${snapshotId}" failed integrity check: ${verified.reason}`);
    }
    const schemaCheck = validateMiNoteV1(verified.data);
    if (!schemaCheck.valid) {
      throw new Error(`Snapshot "${snapshotId}" schema invalid: ${schemaCheck.reason}`);
    }
    return verified.data;
  }

  async diffSnapshots(idA, idB) {
    const stateA = await this.restoreSnapshot(idA);
    const stateB = await this.restoreSnapshot(idB);
    const mapPages = (st) => {
      const m = new Map();
      for (const nb of st.notebooks) {
        for (const pg of nb.pages) m.set(pg.id, { notebookId: nb.id, strokes: pg.strokes.length, title: pg.title });
      }
      return m;
    };
    const pagesA = mapPages(stateA);
    const pagesB = mapPages(stateB);
    const added = [];
    const removed = [];
    const modified = [];
    for (const [id, infoB] of pagesB) {
      if (!pagesA.has(id)) added.push(id);
      else if (pagesA.get(id).strokes !== infoB.strokes || pagesA.get(id).title !== infoB.title) {
        modified.push(id);
      }
    }
    for (const id of pagesA.keys()) {
      if (!pagesB.has(id)) removed.push(id);
    }
    return { addedPages: added, removedPages: removed, modifiedPages: modified };
  }

  // --- Page Trash / Papelera (with mandatory confirmation for permanent delete) ---

  async movePageToTrash(state, notebookId, pageId, { enforceMinOnePage = true } = {}) {
    const nb = state.notebooks.find((n) => n.id === notebookId);
    if (!nb) throw new Error(`Notebook "${notebookId}" not found.`);
    const idx = nb.pages.findIndex((p) => p.id === pageId);
    if (idx === -1) throw new Error(`Page "${pageId}" not found in notebook "${notebookId}".`);
    if (enforceMinOnePage && nb.pages.length <= 1) {
      throw new Error('Un cuaderno debe conservar al menos una hoja.');
    }

    const [removedPage] = nb.pages.splice(idx, 1);
    nb.updatedAt = nowIso();
    if (state.activePageId === pageId && nb.pages.length > 0) {
      state.activePageId = nb.pages[Math.max(0, idx - 1)].id;
    }

    const trashId = generateId('trash');
    const envelope = await sealEnvelope(removedPage, { trashId });
    const entry = {
      trashId,
      pageId: removedPage.id,
      pageTitle: removedPage.title || 'Hoja',
      strokeCount: removedPage.strokes.length,
      originNotebookId: notebookId,
      originNotebookTitle: nb.title || 'Cuaderno',
      originIndex: idx,
      trashedAt: nowIso(),
      envelope,
    };

    const trash = (await this.adapter.get(KEY_TRASH)) || [];
    trash.push(entry);
    await this.adapter.set(KEY_TRASH, trash);
    return {
      trashId: entry.trashId,
      pageId: entry.pageId,
      pageTitle: entry.pageTitle,
      trashedAt: entry.trashedAt,
    };
  }

  async listTrash() {
    const trash = (await this.adapter.get(KEY_TRASH)) || [];
    return trash.map(({ envelope, ...meta }) => meta);
  }

  async restorePageFromTrash(state, trashId, targetNotebookId = null) {
    const trash = (await this.adapter.get(KEY_TRASH)) || [];
    const idx = trash.findIndex((t) => t.trashId === trashId);
    if (idx === -1) throw new Error(`Trash entry "${trashId}" not found.`);
    const entry = trash[idx];

    const verified = await verifyEnvelope(entry.envelope);
    if (!verified.valid) {
      throw new Error(`Trashed page "${trashId}" failed integrity check: ${verified.reason}`);
    }

    const nbId = targetNotebookId || entry.originNotebookId;
    const targetNb = state.notebooks.find((n) => n.id === nbId) || state.notebooks[0];
    if (!targetNb) throw new Error('No notebook available to restore page.');

    const insertAt = Math.min(Math.max(0, entry.originIndex ?? targetNb.pages.length), targetNb.pages.length);
    const restoredPage = verified.data;
    restoredPage.updatedAt = nowIso();
    targetNb.pages.splice(insertAt, 0, restoredPage);
    targetNb.updatedAt = nowIso();

    trash.splice(idx, 1);
    await this.adapter.set(KEY_TRASH, trash);

    return { restoredPageId: restoredPage.id, notebookId: targetNb.id, index: insertAt };
  }

  /**
   * Permanently deletes a single trashed page.
   * NEVER deletes without explicit { confirmed: true, confirmationToken: trashId }.
   */
  async permanentlyDeleteFromTrash(trashId, confirmation = {}) {
    if (!confirmation || confirmation.confirmed !== true || confirmation.confirmationToken !== trashId) {
      throw new Error(
        'Eliminación permanente bloqueada: se requiere confirmación explícita ({ confirmed: true, confirmationToken: trashId }).'
      );
    }
    const trash = (await this.adapter.get(KEY_TRASH)) || [];
    const idx = trash.findIndex((t) => t.trashId === trashId);
    if (idx === -1) throw new Error(`Trash entry "${trashId}" not found.`);
    trash.splice(idx, 1);
    await this.adapter.set(KEY_TRASH, trash);
    return { deleted: true, trashId };
  }

  /**
   * Empties the entire trash.
   * NEVER deletes without explicit { confirmed: true, expectedCount }.
   */
  async emptyTrash(confirmation = {}) {
    const trash = (await this.adapter.get(KEY_TRASH)) || [];
    if (
      !confirmation ||
      confirmation.confirmed !== true ||
      confirmation.expectedCount !== trash.length
    ) {
      throw new Error(
        `Vaciar papelera bloqueado: se requiere { confirmed: true, expectedCount: ${trash.length} }.`
      );
    }
    const count = trash.length;
    await this.adapter.set(KEY_TRASH, []);
    return { emptied: true, deletedCount: count };
  }
}

// ---------------------------------------------------------------------------
// Fast Notebook Search + Tags + Favorites + Local Recognized-Text Index
// ---------------------------------------------------------------------------

function normalizeSearchText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function tokenize(str) {
  const norm = normalizeSearchText(str);
  if (!norm) return [];
  return norm.split(/[^a-z0-9_+#]+/).filter(Boolean);
}

export class NotebookSearchIndex {
  constructor(adapter = null) {
    this.adapter = adapter;
    this.docs = new Map(); // pageId -> { pageId, notebookId, notebookTitle, pageTitle, tags, favorite, recognizedText, updatedAt }
    this.inverted = new Map(); // token -> Set<pageId>
    this.recognizedTextStore = new Map(); // pageId -> { text, updatedAt, metadata }
  }

  // --- Tags & Favorites (non-breaking optional fields on mi-note-v1 pages/notebooks) ---

  addTag(target, tag) {
    const clean = String(tag || '').trim();
    if (!clean) return [];
    if (!Array.isArray(target.tags)) target.tags = [];
    const norm = normalizeSearchText(clean);
    if (!target.tags.some((t) => normalizeSearchText(t) === norm)) {
      target.tags.push(clean);
    }
    return target.tags;
  }

  removeTag(target, tag) {
    if (!Array.isArray(target.tags)) return [];
    const norm = normalizeSearchText(tag);
    target.tags = target.tags.filter((t) => normalizeSearchText(t) !== norm);
    return target.tags;
  }

  setFavorite(target, isFavorite) {
    target.favorite = !!isFavorite;
    return target.favorite;
  }

  toggleFavorite(target) {
    target.favorite = !target.favorite;
    return target.favorite;
  }

  // --- Local Recognized-Text Index ---

  async indexRecognizedText(pageId, text, metadata = {}) {
    const entry = {
      text: String(text || ''),
      updatedAt: nowIso(),
      metadata: clone(metadata),
    };
    this.recognizedTextStore.set(pageId, entry);
    if (this.docs.has(pageId)) {
      const doc = this.docs.get(pageId);
      this._removeDocTokens(pageId);
      doc.recognizedText = entry.text;
      this._indexDocTokens(doc);
    }
    if (this.adapter) {
      const persisted = {};
      for (const [k, v] of this.recognizedTextStore.entries()) persisted[k] = v;
      await this.adapter.set(KEY_RECOG_INDEX, persisted);
    }
    return entry;
  }

  async loadPersistedRecognizedText() {
    if (!this.adapter) return;
    const persisted = await this.adapter.get(KEY_RECOG_INDEX);
    if (!persisted || typeof persisted !== 'object') return;
    for (const [pageId, entry] of Object.entries(persisted)) {
      this.recognizedTextStore.set(pageId, entry);
    }
  }

  // --- Rebuild / Upsert Index ---

  rebuild(state) {
    this.docs.clear();
    this.inverted.clear();
    if (!state || !Array.isArray(state.notebooks)) return;

    for (const nb of state.notebooks) {
      const nbTags = Array.isArray(nb.tags) ? nb.tags : [];
      for (const pg of nb.pages || []) {
        const pgTags = Array.isArray(pg.tags) ? pg.tags : [];
        const mergedTags = Array.from(new Set([...nbTags, ...pgTags]));
        const recog = this.recognizedTextStore.get(pg.id)?.text || pg.recognizedText || '';
        const doc = {
          pageId: pg.id,
          notebookId: nb.id,
          notebookTitle: nb.title || '',
          pageTitle: pg.title || '',
          tags: mergedTags,
          favorite: !!(pg.favorite || nb.favorite),
          recognizedText: recog,
          updatedAt: pg.updatedAt || nb.updatedAt || '',
        };
        this.docs.set(pg.id, doc);
        this._indexDocTokens(doc);
      }
    }
  }

  _indexDocTokens(doc) {
    const tokens = new Set([
      ...tokenize(doc.notebookTitle),
      ...tokenize(doc.pageTitle),
      ...doc.tags.flatMap((t) => tokenize(t)),
      ...tokenize(doc.recognizedText),
    ]);
    doc._tokens = tokens;
    for (const tok of tokens) {
      let set = this.inverted.get(tok);
      if (!set) {
        set = new Set();
        this.inverted.set(tok, set);
      }
      set.add(doc.pageId);
    }
  }

  _removeDocTokens(pageId) {
    const doc = this.docs.get(pageId);
    if (!doc || !doc._tokens) return;
    for (const tok of doc._tokens) {
      const set = this.inverted.get(tok);
      if (set) {
        set.delete(pageId);
        if (set.size === 0) this.inverted.delete(tok);
      }
    }
    doc._tokens = null;
  }

  /**
   * Fast search across notebook titles, page titles, tags, favorites, and recognized text.
   */
  search(query = '', filters = {}) {
    const {
      tags = null,
      favoriteOnly = false,
      notebookId = null,
      limit = 50,
    } = filters;

    const qTokens = tokenize(query);
    const normQuery = normalizeSearchText(query);
    const requiredTags = Array.isArray(tags) ? tags.map(normalizeSearchText).filter(Boolean) : [];

    // Candidate narrowing via inverted index (prefix-aware)
    let candidates;
    if (qTokens.length > 0) {
      candidates = null;
      for (const qt of qTokens) {
        const matched = new Set();
        for (const [tok, pageSet] of this.inverted.entries()) {
          if (tok.startsWith(qt)) {
            for (const pid of pageSet) matched.add(pid);
          }
        }
        if (candidates === null) {
          candidates = matched;
        } else {
          for (const pid of candidates) {
            if (!matched.has(pid)) candidates.delete(pid);
          }
        }
        if (candidates.size === 0) return [];
      }
    } else {
      candidates = new Set(this.docs.keys());
    }

    const scored = [];
    for (const pid of candidates) {
      const doc = this.docs.get(pid);
      if (!doc) continue;
      if (favoriteOnly && !doc.favorite) continue;
      if (notebookId && doc.notebookId !== notebookId) continue;
      if (requiredTags.length > 0) {
        const docTagSet = new Set(doc.tags.map(normalizeSearchText));
        if (!requiredTags.every((t) => docTagSet.has(t))) continue;
      }

      let score = doc.favorite ? 2 : 0;
      if (normQuery) {
        const normPage = normalizeSearchText(doc.pageTitle);
        const normNb = normalizeSearchText(doc.notebookTitle);
        const normRecog = normalizeSearchText(doc.recognizedText);
        if (normPage.includes(normQuery)) score += 20;
        if (normNb.includes(normQuery)) score += 12;
        if (doc.tags.some((t) => normalizeSearchText(t).includes(normQuery))) score += 15;
        if (normRecog.includes(normQuery)) score += 10;
        score += qTokens.length * 3;
      }

      scored.push({
        pageId: doc.pageId,
        notebookId: doc.notebookId,
        notebookTitle: doc.notebookTitle,
        pageTitle: doc.pageTitle,
        tags: doc.tags.slice(),
        favorite: doc.favorite,
        snippet: doc.recognizedText ? doc.recognizedText.slice(0, 120) : '',
        score,
      });
    }

    scored.sort((a, b) => b.score - a.score || a.pageTitle.localeCompare(b.pageTitle));
    return scored.slice(0, limit);
  }
}

// ---------------------------------------------------------------------------
// Lazy / Progressive Page Loader for Large Notebooks
// ---------------------------------------------------------------------------

export class ProgressiveNotebookLoader {
  constructor(adapter = new MemoryStorageAdapter(), { maxCachedPages = 12 } = {}) {
    this.adapter = adapter;
    this.maxCachedPages = Math.max(1, maxCachedPages);
    this._cache = new Map(); // pageId -> page (insertion order = LRU)
    this.stats = { diskReads: 0, cacheHits: 0 };
  }

  /**
   * Stores a notebook as a lightweight manifest + individual checksummed page chunks.
   */
  async saveNotebookProgressive(notebook) {
    if (!notebook || typeof notebook.id !== 'string' || !Array.isArray(notebook.pages)) {
      throw new TypeError('Invalid notebook for progressive storage.');
    }
    const pageHeaders = [];
    for (const pg of notebook.pages) {
      const env = await sealEnvelope(pg, { notebookId: notebook.id, pageId: pg.id });
      await this.adapter.set(`${KEY_PAGE_CHUNK_PREFIX}${pg.id}`, env);
      pageHeaders.push({
        id: pg.id,
        title: pg.title || 'Hoja',
        template: pg.template || 'grid',
        strokeCount: Array.isArray(pg.strokes) ? pg.strokes.length : 0,
        updatedAt: pg.updatedAt || nowIso(),
        tags: Array.isArray(pg.tags) ? pg.tags.slice() : [],
        favorite: !!pg.favorite,
        sha256: env.sha256,
      });
    }

    const manifest = {
      schema: MI_NOTE_SCHEMA,
      id: notebook.id,
      title: notebook.title || 'Cuaderno',
      updatedAt: notebook.updatedAt || nowIso(),
      tags: Array.isArray(notebook.tags) ? notebook.tags.slice() : [],
      favorite: !!notebook.favorite,
      pageCount: pageHeaders.length,
      pages: pageHeaders,
    };
    const manifestEnv = await sealEnvelope(manifest, { notebookId: notebook.id, kind: 'manifest' });
    await this.adapter.set(`${KEY_MANIFEST_PREFIX}${notebook.id}`, manifestEnv);
    return manifest;
  }

  async loadManifest(notebookId) {
    const env = await this.adapter.get(`${KEY_MANIFEST_PREFIX}${notebookId}`);
    if (!env) return null;
    const verified = await verifyEnvelope(env);
    if (!verified.valid) {
      throw new Error(`Corrupted notebook manifest "${notebookId}": ${verified.reason}`);
    }
    return verified.data;
  }

  async loadPage(pageId) {
    if (this._cache.has(pageId)) {
      this.stats.cacheHits++;
      const cached = this._cache.get(pageId);
      // Refresh LRU position
      this._cache.delete(pageId);
      this._cache.set(pageId, cached);
      return clone(cached);
    }

    this.stats.diskReads++;
    const env = await this.adapter.get(`${KEY_PAGE_CHUNK_PREFIX}${pageId}`);
    if (!env) return null;
    const verified = await verifyEnvelope(env);
    if (!verified.valid) {
      throw new Error(`Corrupted page chunk "${pageId}": ${verified.reason}`);
    }

    this._putCache(pageId, verified.data);
    return clone(verified.data);
  }

  _putCache(pageId, pageData) {
    if (this._cache.has(pageId)) this._cache.delete(pageId);
    this._cache.set(pageId, pageData);
    while (this._cache.size > this.maxCachedPages) {
      const oldestKey = this._cache.keys().next().value;
      this._cache.delete(oldestKey);
    }
  }

  getCachedPageIds() {
    return Array.from(this._cache.keys());
  }

  /**
   * Progressively preloads pages around centerIndex (centerIndex - radius .. centerIndex + radius).
   */
  async preloadWindow(notebookId, centerIndex, radius = 1) {
    const manifest = await this.loadManifest(notebookId);
    if (!manifest) return [];
    const start = Math.max(0, centerIndex - radius);
    const end = Math.min(manifest.pages.length - 1, centerIndex + radius);
    const loaded = [];
    for (let i = start; i <= end; i++) {
      const pg = await this.loadPage(manifest.pages[i].id);
      if (pg) loaded.push(pg);
    }
    return loaded;
  }

  /**
   * Materializes a complete mi-note-v1 notebook (e.g., for Drive encrypted backup or JSON export).
   */
  async materializeNotebook(notebookId) {
    const manifest = await this.loadManifest(notebookId);
    if (!manifest) return null;
    const pages = [];
    for (const header of manifest.pages) {
      const pg = await this.loadPage(header.id);
      if (!pg) throw new Error(`Missing page chunk "${header.id}" in notebook "${notebookId}".`);
      pages.push(pg);
    }
    return {
      id: manifest.id,
      title: manifest.title,
      updatedAt: manifest.updatedAt,
      ...(manifest.tags.length ? { tags: manifest.tags } : {}),
      ...(manifest.favorite ? { favorite: true } : {}),
      pages,
    };
  }
}
