# Reporte de Benchmarks — Mi Note X10 Upgrade v2 (`BENCHMARK_REPORT.md`)

> **Política de honestidad métrica:** Este documento reporta **únicamente mediciones reales ejecutadas** en este entorno (Windows + Node.js portable `v22.11.0`). Ninguna cifra ha sido estimada ni inventada. Las métricas de módulos v2 aún en desarrollo y las mediciones en hardware Android + Huion Note X10 físico se marcan explícitamente como **Pendiente**.

---

## 1. Mediciones Reales de Línea Base (HEAD `0884614` + Simulador BLE)

| Suite / Escenario | Origen de Datos | Ejecución Real | Resultado | Duración Medida |
| :--- | :---: | :--- | :---: | :---: |
| **Suite completa existente (69 archivos, excl. `huion-archive.test.mjs`)** | Unitario / Simulado | `node --test` (v22.11.0) | **397 / 397 pass** | **`1855.16 ms`** |
| **Simulador BLE Determinista (`ble-replay-simulator.test.mjs`)** | `ble-replay-simulator` (`isPhysicalHardware: false`) | `node --test` (v22.11.0) | **8 / 8 pass** | **`513.54 ms`** |
| **Combinado Etapa A (70 archivos ejecutados)** | Unitario / Simulado | Verificado en rama `swarm-audit-v2-9807e607` | **405 / 405 pass** | **`1720.27 ms`** |

---

## 2. Referencia Heredada del Pipeline Matemático v1 (`docs/swarm/BENCHMARKS.md`)

Mediciones reales registradas en v1 sobre el arnés determinista `math-replay-harness.mjs` (`seed: 2026`, `split: 'evaluation'`, 9 muestras **`source: 'simulated'`**):

| Modo | Muestras (`simulated`) | Latencia p50 | Latencia p95 | Precisión (`simulated`) | Muestras Hardware X10 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Lote (`progressive: false`)** | 9 | `9.21 ms` | `54.49 ms` | `9/9 (100.00%)` | **0 (Pendiente)** |
| **Progresivo (`progressive: true`)** | 9 | `9.00 ms` | `56.35 ms` | `9/9 (100.00%)` | **0 (Pendiente)** |

---

## 3. Benchmarks de Módulos Upgrade v2 (Pendientes de Ejecución Tras Merge)

| Módulo v2 | Escenario Objetivo | Estado | Resultado |
| :--- | :--- | :---: | :---: |
| `x10-ble-engine.mjs` | Reintento de handshake + cola FIFO + detección de `silent_disconnect` | Pendiente (`ble-pro`) | *Por medir tras verificación* |
| `ink-engine-pro.mjs` | Índice espacial con 2,000 trazos + memoria undo/redo delta | Pendiente (`ink-engine-pro`) | *Por medir tras verificación* |
| `storage-pro.mjs` | Recuperación tras cierre abrupto + integridad SHA/FNV + búsqueda | Pendiente (`ink-engine-pro`) | *Por medir tras verificación* |
| `math-neural-experimental.mjs` | `benchmarkNeuralVsBaseline` (precisión held-out, latencia y memoria) | Pendiente (`math-lab-ai`) | *Por medir tras verificación* |
| **Hardware Android + Huion Note X10** | Latencia real lápiz→pantalla (Hz), reconexión BLE y escritura humana real | **Pendiente físico** | *Requiere dispositivo físico* |
