# Changelog — Mi Note X10 Upgrade v2 (`CHANGELOG.md`)

Todos los cambios notables de **Mi Note X10 Upgrade v2** en la rama `feat/minote-x10-upgrade-v2` a partir del commit base `0884614` se documentan aquí con trazabilidad real de commits y pruebas.

---

## [v2.0.0-alpha.2 — Etapa E: Integración y Pipeline] — 2026-12-04 (`integrator-v2`)

### Integrado en el Pipeline Android (`stage/` y `vite build`)
- **`android-native/scripts/mobile.mjs`:** Copia los 10 nuevos módulos raíz v2 a `stage/`: `feature-flags.mjs`, `x10-ble-engine.mjs`, `x10-tech-panel.js`, `x10-tech-panel.css`, `ink-engine-pro.mjs`, `storage-pro.mjs`, `teacher-board.js`, `teacher-board.css`, `gemini-consent.mjs`, `ble-replay-simulator.mjs`.
- **`android-native/scripts/math-stage.mjs`:** Verifica explícitamente los 3 nuevos módulos matemáticos v2 (`math-calibration-pro.mjs`, `math-neural-experimental.mjs`, `math-advanced-syntax.mjs`) en `requiredProMathFiles` y registra en `stage/android-ui-main.js` un cargador diferido (`window.MiNoteV2Modules`) gobernado por `createFeatureFlagsRegistry()`, manteniendo todos los flags experimentales en `false` por defecto y preservando 100% las anclas V0.18–V0.22/V0.80.
- **Documentación finalizada (`docs/swarm-v2/`):** Actualizados `SWARM_PROGRESS.md`, `BENCHMARK_REPORT.md`, `REGRESSION_REPORT.md` y `CHANGELOG.md` con conteos y tiempos reales medidos.

### Verificado (Etapa E)
- **Suite completa del repositorio:** **468 / 468** pruebas aprobadas (`0` fallos, `79` archivos, `1759.91 ms` en Node.js `v22.11.0`; excluye `huion-archive.test.mjs` por ausencia local de `jszip`).
- **Pipeline `stage/` completo:** 12 scripts de empaquetado + 5/5 `assert-v018..v022.mjs` + `node --check` en **71/71** `.js`/`.mjs` staged + **13/13** archivos v2 verificados (`5811 ms`).
- **Hardware físico Android + Huion Note X10:** No ejecutado en este entorno (**Pendiente físico**).

---

## [Ola 1 — Módulos Integrados en `feat/minote-x10-upgrade-v2`] — 2026-12-04

### `763d707` — Feature Flags, Modo Docente y Consentimiento Gemini (`teacher-ux-ai`)
- `android-native/src/feature-flags.mjs` + `tests/feature-flags.test.mjs` (`4/4` pass, `87.32 ms`): registro centralizado de 6 flags experimentales con `defaultValue: false`, validación estricta, persistencia local y reset en 1 clic.
- `android-native/src/teacher-board.js` + `.css` + `tests/teacher-board.test.mjs` (`8/8` pass, `97.16 ms`): modo presentación A5 sin distorsión, puntero láser, cortina de revelado, plantillas matemáticas, regla/transportador/compás y temporizador de aula.
- `android-native/src/gemini-consent.mjs` + `tests/gemini-consent.test.mjs` (`5/5` pass, `91.58 ms`): asistente opt-in estrictamente manual con vista previa, token de confirmación de un solo uso, aislamiento de cuadernos y cero envío automático/telemetría.

### `dd4a20a` — Calibración Pro, Motor Neuronal Experimental y Sintaxis Nivel 4 (`math-lab-ai`)
- `android-native/src/math/math-calibration-pro.mjs` + `tests/math-calibration-pro.test.mjs` (`7/7` pass, `146.47 ms`): bloques 5/10/15/20, detección de duplicados y outliers (IQR/z-score), separación estricta train/held-out, entrenador adaptativo de pares confusables y versionado/rollback JSON.
- `android-native/src/math/math-neural-experimental.mjs` + `tests/math-neural-experimental.test.mjs` (`4/4` pass, `255.73 ms`): raster 16×16 + cinemática en `Float32Array`, bloqueado por defecto bajo `neuralExperimental: false`, con `benchmarkNeuralVsBaseline`.
- `android-native/src/math/math-advanced-syntax.mjs` + `tests/math-advanced-syntax.test.mjs` (`7/7` pass, `106.62 ms`): sumatorias, integrales definidas, límites, matrices, notación científica, símbolos griegos y alternativas rankeadas sin autocorrección forzada.

### `934b9d7` — Motor de Tinta Pro y Almacenamiento Pro (`ink-engine-pro`)
- `android-native/src/ink-engine-pro.mjs` + `tests/ink-engine-pro.test.mjs` (`10/10` pass, `200.82 ms`): arquitectura de 3 capas, suavizado, índice espacial validado con 2,000 trazos, lazo/transformaciones y undo/redo delta.
- `android-native/src/storage-pro.mjs` + `tests/storage-pro.test.mjs` (`9/9` pass, `129.35 ms`): almacenamiento con recuperación tras cierre abrupto, integridad, búsqueda y papelera local reversible.

### `f940772` — Motor BLE X10 v2 y Panel Técnico (`ble-pro`)
- `android-native/src/x10-ble-engine.mjs` + `x10-tech-panel.js/.css` + `tests/x10-ble-engine.test.mjs` (`9/9` pass, `256.78 ms`): máquina de estados BLE, cola FIFO, detección de `silent_disconnect`, telemetría local y panel técnico de solo lectura oculto por defecto (`bleTechPanel: false`).

### `f2f453c` — Auditoría Fase 0, Documentación v2 y Simulador BLE Determinista (`audit-v2`)
- `android-native/src/ble-replay-simulator.mjs` + `tests/ble-replay-simulator.test.mjs` (`8/8` pass, `519.05 ms`): simulador determinista de 11 opcodes Huion X10 con inyección de fallos, bloqueo estricto `0x8B`/`0x8C` y compatibilidad con `x10-ble.js`, `offline-x10.js` y `x10-vendor-status.mjs`.
- Suite inicial de 9 documentos en `docs/swarm-v2/`.
