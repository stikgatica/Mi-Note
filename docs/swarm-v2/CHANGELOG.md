# Changelog — Mi Note X10 Upgrade v2 (`CHANGELOG.md`)

Todos los cambios notables de **Mi Note X10 Upgrade v2** a partir del commit base `0884614` se documentan aquí con trazabilidad real de pruebas.

---

## [v2.0.0-alpha.1 — Etapa A] — 2026-12-04 (`audit-v2`)

### Agregado
- **Simulador BLE Determinista (`android-native/src/ble-replay-simulator.mjs`):**
  - Módulo ESM puro sin dependencias para tramas Huion Note X10 (`0x81`, `0x82`, `0x85`, `0x86`, `0x87`, `0x88`, `0x8D`, `0x8E`, `0x8F`, `0x95`, `0x96`).
  - Inyección determinista de fallos mediante PRNG con semilla: *packet drop*, *silent disconnect* (por conteo y por tiempo virtual), entrega fuera de orden (*out-of-order*), latencia/jitter y fragmentación de `0x8D`.
  - Bloqueo estricto de comandos destructivos `0x8B` (`DELETE_PAGE`) y `0x8C` (`CLEAR_CACHE`).
  - Adaptador `createMockX10Connection` compatible con `offline-x10.js` y `x10-vendor-status.mjs`, claramente etiquetado como `source: 'ble-replay-simulator'` e `isPhysicalHardware: false`.
- **Pruebas del Simulador BLE (`android-native/tests/ble-replay-simulator.test.mjs`):**
  - 8/8 pruebas pasando (`513.54 ms`), incluyendo integración con `x10-ble.js`, `offline-x10.js` y `x10-vendor-status.mjs`.
- **Documentación Upgrade v2 (`docs/swarm-v2/`):**
  - `SWARM_AUDIT.md`, `SWARM_PLAN.md`, `SWARM_PROGRESS.md`, `ARCHITECTURE.md`, `BENCHMARK_REPORT.md`, `MATH_RECOGNITION_REPORT.md`, `X10_PHYSICAL_TESTS.md`, `REGRESSION_REPORT.md`, `CHANGELOG.md`.

### Verificado (Línea Base `0884614`)
- Confirmado merge `fix/math-calibration-x10` en `0884614`.
- Línea base ejecutada en Node.js portable `v22.11.0`: **397/397** tests aprobados (`1855.16 ms`, excluyendo `huion-archive.test.mjs` por ausencia local de `jszip`).

---

## [Pendiente de Integración — Etapa B]
- `ble-pro`: `x10-ble-engine.mjs`, `x10-tech-panel.js/.css` + tests.
- `ink-engine-pro`: `ink-engine-pro.mjs`, `storage-pro.mjs` + tests.
- `math-lab-ai`: `math-calibration-pro.mjs`, `math-neural-experimental.mjs`, `math-advanced-syntax.mjs` + tests.
- `teacher-ux-ai`: `feature-flags.mjs`, `teacher-board.js/.css`, `gemini-consent.mjs` + tests.
