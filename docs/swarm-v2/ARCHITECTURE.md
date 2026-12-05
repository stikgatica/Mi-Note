# Arquitectura Técnica — Mi Note X10 Upgrade v2 (`ARCHITECTURE.md`)

> **Base preservada:** Capacitor 8.3.4 (`cl.stikgatica.minote.x10`), Vite 7.1.12, IndexedDB `MiNotePrivate` (esquema `mi-note-v1`), coordenadas A5 `1000 × 1400`, respaldo cifrado en Google Drive y protocolo BLE Huion Note X10 Modo Agenda (LED azul).

---

## 1. Principios Arquitectónicos de Upgrade v2

1. **Separación estricta de 3 capas de tinta:**
   - **`originalInk` (inmutable):** coordenadas crudas X10/táctiles jamás alteradas ni sobrescritas.
   - **`visualInk`:** ancho adaptativo por presión, caché Catmull-Rom/Bézier, índice espacial por celdas, render incremental por *dirty-rect*, zoom/pan y transformaciones afines no destructivas.
   - **`recognitionInk`:** flujo normalizado independiente para DSP, OCR y parser 2D.
2. **Desacoplamiento mediante Feature Flags (`feature-flags.mjs`):**
   - Todos los módulos nuevos o experimentales arrancan en `false` y pueden revertirse con 1 clic sin afectar el núcleo V0.80.
3. **BLE Resiliente y No Destructivo:**
   - Máquina de estados explícita + cola FIFO + watchdog de desconexión silenciosa (`x10-ble-engine.mjs`), validable de forma determinista con `ble-replay-simulator.mjs` (0 emisiones de `0x8B`/`0x8C`).
4. **Privacidad Local-First:**
   - Todo el procesamiento de tinta, matemática, calibración y almacenamiento corre 100% offline.
   - El módulo opcional `gemini-consent.mjs` exige flag activo + vista previa explícita del recorte seleccionado + token de confirmación manual por cada envío.

---

## 2. Diagrama de Arquitectura Objetivo (Upgrade v2)

```mermaid
flowchart TD
  HW["Huion Note X10 (BLE GATT FFE0/FFE1/FFE2)"] --> BLE["x10-ble.js + x10-ble-engine.mjs (FSM + Cola FIFO + Watchdog)"]
  SIM["ble-replay-simulator.mjs (QA determinista, isPhysicalHardware: false)"] -.-> BLE
  BLE --> Flags["feature-flags.mjs (todo experimental = false por defecto)"]
  BLE --> InkOrig["Capa 1: originalInk (inmutable, raw X10/touch)"]
  InkOrig --> InkVis["Capa 2: visualInk (ink-engine-pro.mjs: Bézier, índice espacial, lazo)"]
  InkOrig --> InkRec["Capa 3: recognitionInk (normalizado independiente)"]
  InkVis --> Storage["storage-pro.mjs (journal autosave, Papelera, versión, mi-note-v1)"]
  InkVis --> Teacher["teacher-board.js (Modo Docente, flag: teacherTools)"]
  InkRec --> MathPipe["math-pipeline.mjs + math-advanced-syntax.mjs (Nivel 4)"]
  MathPipe --> Calib["math-calibration-pro.mjs (bloques 5-20, split train/eval)"]
  MathPipe --> Neural["math-neural-experimental.mjs (flag: neuralExperimental)"]
  Storage --> Gemini["gemini-consent.mjs (opt-in manual, flag: geminiAssistant)"]
```

---

## 3. Contratos de Compatibilidad y Cero Regresiones

- **Esquema `mi-note-v1`:** `storage-pro.mjs` mantiene lectura/escritura 100% compatible con cuadernos existentes y jamás altera el cifrado de Google Drive (`personal-backup.js`).
- **Coordenadas A5 (`1000 × 1400`):** `teacher-board.js` (modo presentación) y `ink-engine-pro.mjs` (zoom/pan y transformaciones de lazo) proyectan la vista sin distorsionar ni mutar las coordenadas base.
- **Protocolo BLE Huion X10:** Solo se permiten comandos validados (`0x81`, `0x82`, `0x85`, `0x86`, `0x87`, `0x88`, `0x8D`, `0x8E`, `0x8F`, `0x95`, `0x96`). `0x8B` y `0x8C` están estrictamente bloqueados en el simulador y en los motores de lectura/sincronización.
- **Módulos ESM Puros (0 deps):** Todos los módulos `.mjs` nuevos corren tanto en WebView Android como en Node.js 22 sin dependencias externas adicionales.
