# Plan Maestro de Ejecución — Mi Note X10 Upgrade v2 (`SWARM_PLAN.md`)

> **Base:** `0884614` (`main` con `fix/math-calibration-x10` integrado)  
> **Principio rector:** Evolución modular por worktrees aislados, cero colisiones de archivos, cero cambios destructivos en `main`, toda funcionalidad experimental apagada por defecto (`false`) detrás de Feature Flags.

---

## 1. Mapa de Agentes y Propiedad Exclusiva de Archivos

| Trabajador | Rol | Archivos Exclusivos (Nuevos) | Dependencias / Reglas |
| :--- | :--- | :--- | :--- |
| **`audit-v2`** | Fase 0 Auditor, Documentación y Simulador BLE | `docs/swarm-v2/*.md` (9 docs), `android-native/src/ble-replay-simulator.mjs`, `android-native/tests/ble-replay-simulator.test.mjs` | Solo archivos nuevos; bloquea `0x8B`/`0x8C`; sin métricas inventadas. |
| **`ble-pro`** | Agente 2 — Ingeniería BLE Huion X10 | `android-native/src/x10-ble-engine.mjs`, `x10-tech-panel.js/.css`, `tests/x10-ble-engine.test.mjs` | Máquina de estados, cola FIFO, watchdog de desconexión silenciosa, ring-buffer no destructivo, panel bajo `bleTechPanel: false`. |
| **`ink-engine-pro`** | Agentes 3 y 9 — Motor de Tinta Pro y Almacenamiento Pro | `android-native/src/ink-engine-pro.mjs`, `storage-pro.mjs`, `tests/ink-engine-pro.test.mjs`, `tests/storage-pro.test.mjs` | Separación estricta 3 capas (`originalInk` inmutable, `visualInk`, `recognitionInk`), lazo, borrador por segmento, journal transaccional, Papelera, compatibilidad `mi-note-v1`. |
| **`math-lab-ai`** | Agentes 4, 5 y 6 — Nivel 4 Math, Calibración Pro, Neuronal Experimental | `android-native/src/math/math-calibration-pro.mjs`, `math-neural-experimental.mjs`, `math-advanced-syntax.mjs` + sus 3 tests | Split train/eval estricto, matriz de confusión real, neuronal bajo `neuralExperimental: false`, cero autocorrección silenciosa. |
| **`teacher-ux-ai`** | Agentes 7, 8 y 10 — Feature Flags, Modo Docente y Consentimiento Gemini | `android-native/src/feature-flags.mjs`, `teacher-board.js/.css`, `gemini-consent.mjs` + sus 3 tests | Todos los flags en `false` por defecto; Gemini 100% manual/opt-in sin telemetría ni claves hardcodeadas. |
| **`qa-verifier-v2`** | Agente 12 — QA, Seguridad y Regresiones | Solo lectura / verificación de ramas | Verifica alcance de diff, invariantes de seguridad, 0 fallos en Node.js v22.11.0 antes de autorizar integración. |

---

## 2. Política de Feature Flags (Seguridad por Defecto)

Todos los módulos nuevos o experimentales deben permanecer **apagados por defecto (`false`)** en `android-native/src/feature-flags.mjs`:

| Flag | Default | Módulo Controlado | Riesgo Mitigado |
| :--- | :---: | :--- | :--- |
| `bleTechPanel` | `false` | `x10-tech-panel.js` | Evitar recargar la UI de escritura con telemetría técnica. |
| `neuralExperimental` | `false` | `math-neural-experimental.mjs` | Nunca reemplazar el motor estable sin superioridad empírica validada. |
| `geminiAssistant` | `false` | `gemini-consent.mjs` | Privacidad estricta: cero envíos automáticos ni permisos silenciosos. |
| `teacherTools` | `false` | `teacher-board.js` | Mantener el lienzo principal limpio cuando no se proyecta en aula. |
| `inkLassoPro` | `false` | `ink-engine-pro.mjs` | Aislamiento progresivo de transformaciones afines no destructivas. |
| `storageTrashPro` | `false` | `storage-pro.mjs` | Protección extra antes de activar la Papelera/versionado en UI. |

---

## 3. Fases y Criterios de Aceptación (Definition of Done)

1. **Etapa A — Auditoría, Plan, Simulador BLE y Documentación (`audit-v2`):**
   - Línea base verificada (`397/397` pass en `0884614`).
   - `ble-replay-simulator.mjs` + tests pasando `100%` en Node.js v22.11.0.
   - 9 documentos en `docs/swarm-v2/` completos, honestos y trazables.
2. **Etapa B — Implementación Paralela de Módulos v2 (`ble-pro`, `ink-engine-pro`, `math-lab-ai`, `teacher-ux-ai`):**
   - Cada módulo es ESM puro sin dependencias externas y con suite unitaria propia.
   - Cero edición directa sobre `main` ni sobre archivos de otros agentes.
3. **Etapa C — Verificación Independiente (`qa-verifier-v2`):**
   - Auditoría de diff, invariantes de seguridad (`0x8B`/`0x8C`, secretos, inmutabilidad, flags `false`) y ejecución real de tests.
4. **Etapa D — Validación Física Obligatoria (Usuario + Huion Note X10):**
   - Ejecución del protocolo [`X10_PHYSICAL_TESTS.md`](./X10_PHYSICAL_TESTS.md) antes de promover cualquier módulo experimental a estable.
