import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FEATURE_FLAGS,
  FEATURE_FLAG_DEFINITIONS,
  FEATURE_FLAG_KEYS,
  FEATURE_FLAGS_STORAGE_KEY,
  createFeatureFlagsRegistry,
  createMemoryStorageAdapter,
  isKnownFlag,
  validateFlagEntry,
  validateFlagsPatch,
} from '../src/feature-flags.mjs';

test('all 6 experimental feature flags exist and default strictly to false (off-by-default)', () => {
  const expected = [
    'bleTechPanel',
    'neuralExperimental',
    'geminiAssistant',
    'teacherTools',
    'inkLassoPro',
    'storageTrashPro',
  ];
  assert.deepEqual([...FEATURE_FLAG_KEYS].sort(), [...expected].sort());
  for (const key of expected) {
    assert.equal(DEFAULT_FEATURE_FLAGS[key], false);
    assert.equal(FEATURE_FLAG_DEFINITIONS[key].defaultValue, false);
    assert.equal(FEATURE_FLAG_DEFINITIONS[key].experimental, true);
  }

  const registry = createFeatureFlagsRegistry({ storage: createMemoryStorageAdapter() });
  assert.equal(registry.hasAnyEnabled(), false);
  for (const key of expected) {
    assert.equal(registry.get(key), false);
    assert.equal(registry.isEnabled(key), false);
  }
});

test('strict validation rejects unknown flags and non-boolean values', () => {
  assert.equal(isKnownFlag('geminiAssistant'), true);
  assert.equal(isKnownFlag('unknownExperimentalFlag'), false);

  const badKey = validateFlagEntry('nonExistent', true);
  assert.equal(badKey.ok, false);
  assert.equal(badKey.code, 'UNKNOWN_FLAG');

  const badVal = validateFlagEntry('teacherTools', 'true');
  assert.equal(badVal.ok, false);
  assert.equal(badVal.code, 'INVALID_FLAG_VALUE');

  const patchCheck = validateFlagsPatch({ teacherTools: true, bleTechPanel: 1 });
  assert.equal(patchCheck.ok, false);
  assert.equal(patchCheck.errors.length, 1);

  const registry = createFeatureFlagsRegistry({ storage: createMemoryStorageAdapter() });
  assert.throws(() => registry.set('unknownFlag', true), TypeError);
  assert.throws(() => registry.set('geminiAssistant', 1), TypeError);
  assert.throws(() => registry.setMany({ geminiAssistant: true, bogus: true }), TypeError);
  // Atomic failure: geminiAssistant must remain false after failed setMany
  assert.equal(registry.get('geminiAssistant'), false);
  // Safe isEnabled never throws for unknown keys
  assert.equal(registry.isEnabled('bogus'), false);
});

test('persistence adapter saves, reloads, and ignores corrupted JSON safely', () => {
  const storage = createMemoryStorageAdapter();
  const reg1 = createFeatureFlagsRegistry({ storage });
  reg1.set('teacherTools', true);
  reg1.set('inkLassoPro', true);

  const raw = storage.getItem(FEATURE_FLAGS_STORAGE_KEY);
  assert.ok(raw);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.teacherTools, true);
  assert.equal(parsed.inkLassoPro, true);
  assert.equal(parsed.geminiAssistant, false);

  // New registry instance reading same storage restores persisted flags
  const reg2 = createFeatureFlagsRegistry({ storage });
  assert.equal(reg2.get('teacherTools'), true);
  assert.equal(reg2.get('inkLassoPro'), true);
  assert.equal(reg2.get('geminiAssistant'), false);

  // Corrupted storage falls back safely to all false
  const corrupted = createMemoryStorageAdapter({
    [FEATURE_FLAGS_STORAGE_KEY]: '{not valid json',
  });
  const reg3 = createFeatureFlagsRegistry({ storage: corrupted });
  assert.equal(reg3.hasAnyEnabled(), false);

  // Non-boolean and unknown persisted fields are ignored
  const dirty = createMemoryStorageAdapter({
    [FEATURE_FLAGS_STORAGE_KEY]: JSON.stringify({
      teacherTools: 'yes',
      bleTechPanel: true,
      injectedKey: true,
    }),
  });
  const reg4 = createFeatureFlagsRegistry({ storage: dirty });
  assert.equal(reg4.get('teacherTools'), false);
  assert.equal(reg4.get('bleTechPanel'), true);
  assert.equal(reg4.isEnabled('injectedKey'), false);
});

test('1-click resetAll restores every flag to false and notifies subscribers', () => {
  const storage = createMemoryStorageAdapter();
  const registry = createFeatureFlagsRegistry({ storage });
  const events = [];
  const unsubscribe = registry.subscribe((snapshot, meta) => {
    events.push({ snapshot, meta });
  });

  registry.setMany({
    bleTechPanel: true,
    geminiAssistant: true,
    storageTrashPro: true,
  });
  assert.equal(registry.hasAnyEnabled(), true);
  assert.equal(registry.exportSnapshot().enabledCount, 3);

  const afterReset = registry.resetAll();
  assert.equal(registry.hasAnyEnabled(), false);
  assert.deepEqual(afterReset, DEFAULT_FEATURE_FLAGS);
  assert.equal(storage.getItem(FEATURE_FLAGS_STORAGE_KEY), null);
  assert.equal(events.length, 2);
  assert.equal(events[1].meta.reason, 'resetAll');
  assert.equal(events[1].meta.changedKeys.length, 3);

  unsubscribe();
  registry.toggle('teacherTools');
  assert.equal(registry.get('teacherTools'), true);
  assert.equal(events.length, 2); // No more notifications after unsubscribe
});
