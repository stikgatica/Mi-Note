/**
 * Mi Note X10 — Centralized Local Feature Flag Registry (Agent 10)
 *
 * Pure ESM, zero dependencies.
 * All experimental and optional modules default strictly to `false` (safe off-by-default).
 * Supports strict validation, injectable persistence adapter, reactive subscriptions,
 * and 1-click reset to safe defaults.
 */

export const FEATURE_FLAGS_STORAGE_KEY = 'minote.featureFlags.v1';

export const FEATURE_FLAG_DEFINITIONS = Object.freeze({
  bleTechPanel: Object.freeze({
    key: 'bleTechPanel',
    label: 'Panel Técnico BLE X10',
    description: 'Muestra diagnósticos avanzados de paquetes BLE y telemetría local del lápiz X10.',
    category: 'hardware',
    experimental: true,
    defaultValue: false,
  }),
  neuralExperimental: Object.freeze({
    key: 'neuralExperimental',
    label: 'Motor Neuronal Experimental',
    description: 'Activa modelos experimentales locales de reconocimiento de trazo y escritura.',
    category: 'recognition',
    experimental: true,
    defaultValue: false,
  }),
  geminiAssistant: Object.freeze({
    key: 'geminiAssistant',
    label: 'Asistente Gemini (Manual / Opt-in)',
    description: 'Habilita el envío manual bajo confirmación explícita de extractos a Gemini. Sin envío automático.',
    category: 'ai',
    experimental: true,
    defaultValue: false,
  }),
  teacherTools: Object.freeze({
    key: 'teacherTools',
    label: 'Modo Docente y Pizarra Inteligente',
    description: 'Puntero láser virtual, cortina de revelado, plantillas matemáticas, regla/transportador/compás y temporizador de aula.',
    category: 'classroom',
    experimental: true,
    defaultValue: false,
  }),
  inkLassoPro: Object.freeze({
    key: 'inkLassoPro',
    label: 'Lazo de Tinta Pro',
    description: 'Herramientas avanzadas de selección, agrupación y transformación de trazos.',
    category: 'ink',
    experimental: true,
    defaultValue: false,
  }),
  storageTrashPro: Object.freeze({
    key: 'storageTrashPro',
    label: 'Papelera y Recuperación Pro',
    description: 'Papelera local con retención configurable y restauración selectiva de páginas y cuadernos.',
    category: 'storage',
    experimental: true,
    defaultValue: false,
  }),
});

export const FEATURE_FLAG_KEYS = Object.freeze(Object.keys(FEATURE_FLAG_DEFINITIONS));

export const DEFAULT_FEATURE_FLAGS = Object.freeze(
  Object.fromEntries(FEATURE_FLAG_KEYS.map((key) => [key, false]))
);

/**
 * Checks whether a flag key exists in the central registry.
 * @param {unknown} key
 * @returns {boolean}
 */
export function isKnownFlag(key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(FEATURE_FLAG_DEFINITIONS, key);
}

/**
 * Validates a single flag key and boolean value.
 * @param {unknown} key
 * @param {unknown} value
 * @returns {{ ok: true, key: string, value: boolean } | { ok: false, error: string, code: string }}
 */
export function validateFlagEntry(key, value) {
  if (!isKnownFlag(key)) {
    return {
      ok: false,
      code: 'UNKNOWN_FLAG',
      error: `Feature flag desconocida: "${String(key)}".`,
    };
  }
  if (typeof value !== 'boolean') {
    return {
      ok: false,
      code: 'INVALID_FLAG_VALUE',
      error: `El valor de "${key}" debe ser booleano (true/false); se recibió ${typeof value}.`,
    };
  }
  return { ok: true, key, value };
}

/**
 * Validates a partial patch object of flag updates.
 * @param {unknown} patch
 * @returns {{ ok: true, sanitized: Record<string, boolean> } | { ok: false, errors: Array<{ key: string, code: string, error: string }> }}
 */
export function validateFlagsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return {
      ok: false,
      errors: [
        {
          key: '*',
          code: 'INVALID_PATCH',
          error: 'El parche de feature flags debe ser un objeto plano.',
        },
      ],
    };
  }

  const errors = [];
  const sanitized = {};

  for (const [key, value] of Object.entries(patch)) {
    const check = validateFlagEntry(key, value);
    if (!check.ok) {
      errors.push({ key, code: check.code, error: check.error });
    } else {
      sanitized[key] = check.value;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, sanitized };
}

/**
 * Creates a simple in-memory storage adapter compatible with Web Storage (localStorage).
 * @param {Record<string, string>} [initialEntries]
 */
export function createMemoryStorageAdapter(initialEntries = {}) {
  const store = new Map(Object.entries(initialEntries));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

function resolveDefaultStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage context: fall back safely to in-memory storage.
  }
  return createMemoryStorageAdapter();
}

function readPersistedFlags(storage, storageKey) {
  const result = { ...DEFAULT_FEATURE_FLAGS };
  if (!storage || typeof storage.getItem !== 'function') {
    return result;
  }

  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return result;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return result;
    }
    for (const key of FEATURE_FLAG_KEYS) {
      if (typeof parsed[key] === 'boolean') {
        result[key] = parsed[key];
      }
    }
  } catch {
    // Corrupted JSON or storage error: keep safe defaults (all false).
  }
  return result;
}

function writePersistedFlags(storage, storageKey, state) {
  if (!storage || typeof storage.setItem !== 'function') {
    return false;
  }
  try {
    storage.setItem(storageKey, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a centralized local Feature Flag registry instance.
 *
 * @param {object} [options]
 * @param {{ getItem: Function, setItem: Function, removeItem?: Function }} [options.storage]
 * @param {string} [options.storageKey]
 * @param {Record<string, boolean>} [options.initialOverrides]
 */
export function createFeatureFlagsRegistry(options = {}) {
  const storage = options.storage ?? resolveDefaultStorage();
  const storageKey = options.storageKey ?? FEATURE_FLAGS_STORAGE_KEY;
  const listeners = new Set();

  let state = readPersistedFlags(storage, storageKey);

  if (options.initialOverrides) {
    const check = validateFlagsPatch(options.initialOverrides);
    if (!check.ok) {
      const msg = check.errors.map((e) => e.error).join(' ');
      throw new TypeError(`Invalid initialOverrides: ${msg}`);
    }
    state = { ...state, ...check.sanitized };
    writePersistedFlags(storage, storageKey, state);
  }

  function notify(changedKeys, reason) {
    const snapshot = Object.freeze({ ...state });
    for (const listener of listeners) {
      try {
        listener(snapshot, { changedKeys: [...changedKeys], reason });
      } catch {
        // Isolate subscriber errors so registry state remains consistent.
      }
    }
  }

  return {
    storageKey,

    /** Returns the boolean value of a flag (throws for unknown keys). */
    get(key) {
      if (!isKnownFlag(key)) {
        throw new TypeError(`Feature flag desconocida: "${String(key)}".`);
      }
      return state[key] === true;
    },

    /** Safe boolean check; returns false for unknown flags without throwing. */
    isEnabled(key) {
      return isKnownFlag(key) && state[key] === true;
    },

    /** Returns an immutable shallow copy of all current flags. */
    getAll() {
      return Object.freeze({ ...state });
    },

    /** Returns the metadata definitions for UI rendering. */
    getDefinitions() {
      return FEATURE_FLAG_DEFINITIONS;
    },

    /** Sets a single flag with strict validation and persistence. */
    set(key, value) {
      const check = validateFlagEntry(key, value);
      if (!check.ok) {
        throw new TypeError(check.error);
      }
      const prev = state[key];
      state[key] = value;
      writePersistedFlags(storage, storageKey, state);
      if (prev !== value) {
        notify([key], 'set');
      }
      return state[key];
    },

    /** Atomically validates and applies multiple flag updates. */
    setMany(patch) {
      const check = validateFlagsPatch(patch);
      if (!check.ok) {
        const msg = check.errors.map((e) => e.error).join(' ');
        throw new TypeError(msg);
      }
      const changed = [];
      for (const [key, value] of Object.entries(check.sanitized)) {
        if (state[key] !== value) {
          state[key] = value;
          changed.push(key);
        }
      }
      writePersistedFlags(storage, storageKey, state);
      if (changed.length > 0) {
        notify(changed, 'setMany');
      }
      return Object.freeze({ ...state });
    },

    /** Toggles a single known flag. */
    toggle(key) {
      if (!isKnownFlag(key)) {
        throw new TypeError(`Feature flag desconocida: "${String(key)}".`);
      }
      return this.set(key, !state[key]);
    },

    /** Resets a single flag back to its safe default (`false`). */
    resetFlag(key) {
      if (!isKnownFlag(key)) {
        throw new TypeError(`Feature flag desconocida: "${String(key)}".`);
      }
      return this.set(key, FEATURE_FLAG_DEFINITIONS[key].defaultValue);
    },

    /** 1-click reset: restores every flag to `false` and clears/updates storage. */
    resetAll() {
      const changed = FEATURE_FLAG_KEYS.filter((key) => state[key] !== false);
      state = { ...DEFAULT_FEATURE_FLAGS };
      try {
        if (storage && typeof storage.removeItem === 'function') {
          storage.removeItem(storageKey);
        } else {
          writePersistedFlags(storage, storageKey, state);
        }
      } catch {
        // Ignore storage removal errors; memory state is already reset.
      }
      if (changed.length > 0) {
        notify(changed, 'resetAll');
      }
      return Object.freeze({ ...state });
    },

    /** Returns true if at least one experimental flag is currently enabled. */
    hasAnyEnabled() {
      return FEATURE_FLAG_KEYS.some((key) => state[key] === true);
    },

    /** Reloads state from the persistence adapter. */
    reload() {
      const next = readPersistedFlags(storage, storageKey);
      const changed = FEATURE_FLAG_KEYS.filter((key) => state[key] !== next[key]);
      state = next;
      if (changed.length > 0) {
        notify(changed, 'reload');
      }
      return Object.freeze({ ...state });
    },

    /** Subscribes to flag state changes; returns an unsubscribe function. */
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError('El listener de feature flags debe ser una función.');
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Exports a serializable snapshot for diagnostics/UI. */
    exportSnapshot() {
      return {
        version: 1,
        storageKey,
        flags: { ...state },
        enabledCount: FEATURE_FLAG_KEYS.filter((k) => state[k]).length,
        totalCount: FEATURE_FLAG_KEYS.length,
      };
    },
  };
}

export const defaultFeatureFlags = createFeatureFlagsRegistry();
