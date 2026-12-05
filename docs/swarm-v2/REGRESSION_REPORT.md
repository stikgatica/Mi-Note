# Reporte de Regresiones — Mi Note X10 Upgrade v2 (`REGRESSION_REPORT.md`)

> **Rama verificada:** `feat/minote-x10-upgrade-v2` (sobre commit base `0884614`; `main` sin modificar)  
> **Commits de Ola 1 integrados:** `f2f453c`, `f940772`, `934b9d7`, `dd4a20a`, `763d707`  
> **Runtime:** Node.js portable `v22.11.0` (Windows)

---

## 1. Resumen de Ejecución de Regresiones Post-Integración (Etapa E)

| Conjunto de Pruebas | Archivos | Pass | Fail | Skipped | Duración | Notas |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Línea base existente (`0884614`)** | 69 | **397** | **0** | 0 | *(en suite total)* | Excluye `huion-archive.test.mjs` (`jszip` ausente localmente, `KI-001`). |
| **Nuevas suites Upgrade v2 (Ola 1)** | 10 | **71** | **0** | 0 | `1890.88 ms` (aisladas) | BLE simulator/engine, Ink Pro, Storage Pro, Math Cal/Neural/L4, Flags, Teacher, Gemini. |
| **Suite completa post-integración (Etapa E)** | **79** | **468** | **0** | **0** | **`1759.91 ms`** (`1856 ms` wall) | **0 regresiones** sobre código existente ni en módulos v2. |
| **Pipeline `stage/` + Asserts V0.18–V0.22** | 12 scripts + 5 asserts | **17/17 OK** | **0** | 0 | **`5811 ms`** (wall) | Incluye `node --check` sobre **71** archivos `.js`/`.mjs` staged y verificación de **13/13** módulos v2. |

---

## 2. Verificación del Pipeline de Empaquetado (`stage/`)

Ejecutado en orden idéntico a `.github/workflows/android-release.yml` (normalizando `stage/` a LF en Windows) y limpiando `android-native/stage/` al finalizar:

1. `scripts/prepare.mjs` → OK
2. `scripts/features.mjs` → OK
3. `scripts/mobile.mjs` (con copia de los 10 módulos raíz v2) → OK
4. `scripts/landscape.mjs` → OK
5. `scripts/safe-page-delete.mjs` → OK
6. `scripts/android-actions.mjs` → OK
7. `scripts/enable-v019.mjs` → OK
8. `scripts/performance-v020.mjs` → OK
9. `scripts/enable-v021.mjs` → OK
10. `scripts/battery-v022.mjs` → OK
11. `scripts/enable-v022.mjs` → OK
12. `scripts/math-stage.mjs` (con los 3 módulos Math v2 y registro lazy bajo Feature Flags en `android-ui-main.js`) → OK
13. Asserts de no-regresión:
    - `assert-v018.mjs` → **OK** (V0.41 hoja y barra automáticas, `landscape-cw`)
    - `assert-v019.mjs` → **OK** (menú simplificado)
    - `assert-v020.mjs` → **OK** (tinta incremental y guardado diferido 400ms)
    - `assert-v021.mjs` → **OK** (biblioteca visual y portadas)
    - `assert-v022.mjs` → **OK** (tinta sobre overlay transparente y batería GATT)
14. Validación sintáctica (`node --check`): **71/71** archivos `.js`/`.mjs` en `stage/` sin errores.
15. Módulos v2 presentes en `stage/`: **13/13** verificados (`feature-flags.mjs`, `x10-ble-engine.mjs`, `x10-tech-panel.js/.css`, `ink-engine-pro.mjs`, `storage-pro.mjs`, `teacher-board.js/.css`, `gemini-consent.mjs`, `ble-replay-simulator.mjs`, `math/math-calibration-pro.mjs`, `math/math-neural-experimental.mjs`, `math/math-advanced-syntax.mjs`).

---

## 3. Invariantes de Seguridad y No-Regresión Confirmados

1. **Anclas legacy intactas:** `x10-ble.js`, `math-worker.js`, `math-controller.js`, `app.js` y todos los contratos `assert-v018..v022.mjs` permanecen 100% intactos.
2. **Feature Flags seguros por defecto (`default: false`):** Los 6 flags experimentales (`bleTechPanel`, `neuralExperimental`, `geminiAssistant`, `teacherTools`, `inkLassoPro`, `storageTrashPro`) inician estrictamente en `false`; los módulos v2 se cargan de forma diferida (`import()` dinámico) solo cuando se activan.
3. **Seguridad BLE (`0x8B`/`0x8C`):** Bloqueados en el simulador y en `x10-ble-engine.mjs`; cero comandos destructivos emitidos automáticamente.
4. **Privacidad y red:** Cero permisos `INTERNET` agregados, cero secretos/API keys hardcodeadas, `gemini-consent.mjs` estrictamente manual/opt-in y sin envío automático.
5. **Honestidad sobre hardware físico:** Ninguna prueba de esta etapa sustituye la validación física en Android + Huion Note X10 (pendiente en `X10_PHYSICAL_TESTS.md`).
