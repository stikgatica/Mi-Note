# Auditoría Fase 0 — Mi Note X10 Upgrade v2 (`SWARM_AUDIT.md`)

> **Fecha de auditoría:** 2026-12-04  
> **Commit base auditado (HEAD):** `0884614` (`Merge origin/fix/math-calibration-x10 into main: entrenamiento masivo por casillas + prototipos calibrados + 397/397 tests`)  
> **Entorno de ejecución:** Windows + Node.js portable `v22.11.0`  
> **Responsable:** `audit-v2` (Fase 0 / Etapa A + Documentación + Simulador BLE)

---

## 1. Verificación del Merge `fix/math-calibration-x10` (`0884614`)

Se verificó el historial de `git log` y `git show --stat 0884614`. La rama `fix/math-calibration-x10` se encuentra **correctamente integrada** en `0884614`, consolidando:
- **`a4320ee`**: uso de prototipos calibrados al clasificar símbolos, ampliación del límite de tamaño para S Pen a `320px` y autoguardado de calibración.
- **`c9e46a4`**: conexión de ejes *Números* y *Automático* + candidatos ML Kit al pipeline 2D (`math-controller.js`).
- **`5c96fd6`**: pruebas de casillas independientes, trazos cruzados y orientación X10 (`math-batch-calibration.test.mjs`).
- **`67d16a9` / `8a85de9`**: entrenamiento masivo por símbolo desde hoja Huion, vista previa y confirmación (`math-batch-calibration.mjs`, `math-lab.js`).

---

## 2. Inventario del Repositorio Auditado

| Directorio | Conteo | Hallazgos Clave |
| :--- | :---: | :--- |
| `android-native/src/` (total recursivo) | **76 archivos** | App Capacitor 8.3.4 (`cl.stikgatica.minote.x10`), Vite 7.1.12, esquema local `mi-note-v1`, lienzo A5 `1000 × 1400`. |
| `android-native/src/math/` | **22 archivos** | Pipeline unificado (`math-pipeline.mjs`, `math-worker.js`, `math-dsp.mjs`, `math-structural.mjs`, `math-geometry-contextual.mjs`, `math-data-charts.mjs`, `math-personalization.mjs`, `math-batch-calibration.mjs`, `math-replay-harness.mjs`, `math-lab.js/.css`). |
| `android-native/native-backup/` | **7 archivos** | Plugins Java nativos (`DiagnosticExportPlugin.java`, `MiNoteCalendarPlugin.java`, `MiNoteFileExportPlugin.java`, `MiNoteShareProvider.java`, `PrivateBackupPlugin.java`) + scripts `setup.mjs`, `share-provider.mjs`. |
| `android-native/tests/` | **70 archivos** | 69 suites sin dependencias externas + 1 suite (`huion-archive.test.mjs`) que requiere `jszip`. |
| `docs/swarm/` | **12 archivos** | Documentación completa de Mi Note Professional v1 (Olas 1–3, benchmarks simulados, problemas conocidos `KI-001`–`KI-103`). |

---

## 3. Línea Base Real de Pruebas (`0884614`)

Ejecutado con Node.js portable `v22.11.0`:
- **Comando:** todos los archivos `android-native/tests/*.test.mjs` excluyendo `huion-archive.test.mjs` (`jszip` no instalado en `node_modules` local).
- **Resultado observado:** **397 / 397 pruebas aprobadas (`0` fallos, `0` omitidas)** en **`1855.16 ms`** (69 archivos de prueba).
- **Suite excluida conocida (`KI-001`):** `android-native/tests/huion-archive.test.mjs` requiere `npm install` (instalación de `jszip`), ejecutada en CI (`android-release.yml`).

---

## 4. Auditoría de Seguridad, Privacidad e Integridad BLE

| Invariante | Estado en `0884614` | Evidencia |
| :--- | :---: | :--- |
| **Protocolo BLE Modo Agenda (LED azul)** | Cumplido | `x10-ble.js` usa exclusivamente `0x95`, `0x96`, `0x91`, `0x8D`, `0x81`/`0x82`; `tabletCommandsSent === false`. |
| **Prohibición de `0x8B` / `0x8C` en lectura/importación** | Cumplido | `offline-x10.js` y `x10-vendor-status.mjs` son estrictamente de solo lectura; `x10-clear-physical-cache-v052.test.mjs` exige doble confirmación explícita fuera del flujo automático. |
| **Compatibilidad `mi-note-v1` y respaldo cifrado** | Cumplido | `capacitor.config.json` (`allowMixedContent: false`), `storage-preservation-v080.test.mjs` y `signing-permanent-v080.test.mjs` en verde. |
| **Ausencia de secretos/API keys hardcodeadas** | Cumplido | Ninguna clave de Gemini ni credencial hardcodeada en `android-native/src/`. |
| **Permisos silenciosos de red (`INTERNET`)** | Cumplido | No se añaden permisos silenciosos; cualquier futura función IA debe exigir opt-in explícito y Feature Flag en `false`. |

---

## 5. Limitaciones Honestas y Riesgos Detectados

1. **0 pruebas físicas con hardware Huion Note X10 (`source: 'huion-x10-hardware'` = 0):** Todas las validaciones automatizadas hasta `0884614` son unitarias o simuladas. Es obligatorio completar [`X10_PHYSICAL_TESTS.md`](./X10_PHYSICAL_TESTS.md) en dispositivo Android real.
2. **Primer cambio a Modo Agenda puede vencer por timeout:** En `x10-ble.js`, `enableNoteLive()` envía 6 tramas con `pause(60)` sin cola FIFO ni máquina de estados explícita ni watchdog de desconexión silenciosa (objetivo de `ble-pro`).
3. **Sin `node_modules` local ni Android SDK en este entorno:** `huion-archive.test.mjs` y la compilación/firma de APK requieren CI o entorno Android con keystore permanente.
4. **Simulación vs Hardware:** El nuevo simulador `android-native/src/ble-replay-simulator.mjs` permite reproducir de forma determinista fallos BLE (`drop`, `silent_disconnect`, `out-of-order`, `latency`), pero **nunca sustituye** la validación física con la Huion Note X10.
