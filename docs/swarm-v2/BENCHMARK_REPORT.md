# Reporte de Benchmarks — Mi Note X10 Upgrade v2 (`BENCHMARK_REPORT.md`)

> **Política de honestidad métrica:** Este documento reporta **únicamente mediciones reales ejecutadas** en este entorno (Windows + Node.js portable `v22.11.0`) sobre la rama `feat/minote-x10-upgrade-v2`. Ninguna cifra ha sido estimada ni inventada. **No se ejecutaron pruebas en hardware físico Android ni Huion Note X10**; toda validación física permanece marcada como **Pendiente físico**.

---

## 1. Mediciones Reales Post-Integración (Etapa E — `feat/minote-x10-upgrade-v2`)

Ejecución real con `node --test` (Node.js portable `v22.11.0`, Windows) tras integrar los 5 commits de Ola 1 (`f2f453c`, `f940772`, `934b9d7`, `dd4a20a`, `763d707`) y cablear `mobile.mjs` + `math-stage.mjs`:

| Suite / Pipeline | Origen de Datos | Ejecución Real | Resultado | Duración Medida |
| :--- | :---: | :--- | :---: | :---: |
| **Suite completa del repositorio (79 archivos, excl. `huion-archive.test.mjs`)** | Unitario / Simulado | `node --test` (v22.11.0) | **468 / 468 pass** (`0 fail`, `0 skip`) | **`1759.91 ms`** (`1856 ms` wall) |
| **Línea base heredada (69 archivos, `0884614`)** | Unitario / Simulado | Incluida en ejecución completa | **397 / 397 pass** | *(incluida en total)* |
| **Nuevos tests Upgrade v2 (10 archivos)** | Unitario / Simulado (`isPhysicalHardware: false`) | `node --test` individual por archivo | **71 / 71 pass** | *(ver desglose §2)* |
| **Pipeline completo `stage/` (12 scripts + 5 `assert-v018..v022` + `node --check` en 71 `.js`/`.mjs`)** | Build staging local | `prepare` → `math-stage` → asserts → checks | **100% OK** (13/13 v2 verificados) | **`5811 ms`** (wall) |

> **Nota sobre `huion-archive.test.mjs`:** Excluido en ejecución local por ausencia de `node_modules/jszip` (`KI-001`); se ejecuta en GitHub Actions (`android-test.yml`) tras `npm install`.

---

## 2. Desglose Medido por Suite Upgrade v2 (10 Archivos, 71 Tests)

Cada archivo se midió individualmente con `node --test` en Node.js `v22.11.0`:

| Archivo de Prueba | Commit | Origen | Resultado | Duración (`node --test`) |
| :--- | :---: | :---: | :---: | :---: |
| `ble-replay-simulator.test.mjs` | `f2f453c` | Simulado (`ble-replay-simulator`) | **8 / 8 pass** | `519.05 ms` |
| `x10-ble-engine.test.mjs` | `f940772` | Simulado (`ble-replay-simulator`) | **9 / 9 pass** | `256.78 ms` |
| `ink-engine-pro.test.mjs` | `934b9d7` | Sintético / Unitario (incl. 2,000 trazos) | **10 / 10 pass** | `200.82 ms` |
| `storage-pro.test.mjs` | `934b9d7` | Sintético / Unitario (recovery + papelera) | **9 / 9 pass** | `129.35 ms` |
| `math-calibration-pro.test.mjs` | `dd4a20a` | Sintético / Held-out split | **7 / 7 pass** | `146.47 ms` |
| `math-neural-experimental.test.mjs` | `dd4a20a` | Sintético / `benchmarkNeuralVsBaseline` | **4 / 4 pass** | `255.73 ms` |
| `math-advanced-syntax.test.mjs` | `dd4a20a` | Sintético / Nivel 4 (`\sum`, `\int`, `\lim`, matrices) | **7 / 7 pass** | `106.62 ms` |
| `feature-flags.test.mjs` | `763d707` | Unitario (persistencia local + reset) | **4 / 4 pass** | `87.32 ms` |
| `teacher-board.test.mjs` | `763d707` | Unitario (geometría A5 + temporizador) | **8 / 8 pass** | `97.16 ms` |
| `gemini-consent.test.mjs` | `763d707` | Unitario (aislamiento y confirmación, sin red) | **5 / 5 pass** | `91.58 ms` |
| **Subtotal Upgrade v2** | **5 commits** | **100% simulado / unitario** | **71 / 71 pass** | **`1890.88 ms` (suma aislada)** |

---

## 3. Referencia Heredada del Pipeline Matemático v1 (`docs/swarm/BENCHMARKS.md`)

Mediciones reales registradas en v1 sobre el arnés determinista `math-replay-harness.mjs` (`seed: 2026`, `split: 'evaluation'`, 9 muestras **`source: 'simulated'`**):

| Modo | Muestras (`simulated`) | Latencia p50 | Latencia p95 | Precisión (`simulated`) | Muestras Hardware X10 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Lote (`progressive: false`)** | 9 | `9.21 ms` | `54.49 ms` | `9/9 (100.00%)` | **0 (Pendiente físico)** |
| **Progresivo (`progressive: true`)** | 9 | `9.00 ms` | `56.35 ms` | `9/9 (100.00%)` | **0 (Pendiente físico)** |

---

## 4. Benchmarks Pendientes en Hardware Real y CI

| Escenario | Estado | Motivo |
| :--- | :---: | :--- |
| **`vite build` + `huion-archive.test.mjs` en CI (`android-test.yml`)** | **Pendiente CI** | Requiere `npm install` (`vite`, `jszip`, `@capacitor/*`) en GitHub Actions |
| **Hardware Android + Huion Note X10 físico** | **Pendiente físico** | Latencia lápiz→pantalla (Hz reales), reconexión BLE real, batería GATT/`0x8E` y escritura humana real requieren dispositivo físico (ver `X10_PHYSICAL_TESTS.md`) |
