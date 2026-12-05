# Reporte de Regresiones — Mi Note X10 Upgrade v2 (`REGRESSION_REPORT.md`)

> **Rama auditada:** `swarm-audit-v2-9807e607` (sobre HEAD `0884614`)  
> **Runtime:** Node.js portable `v22.11.0` (Windows)

---

## 1. Resumen de Ejecución de Regresiones (Etapa A)

| Conjunto de Pruebas | Archivos | Pass | Fail | Skipped | Duración | Notas |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Línea base existente (`0884614`)** | 69 | **397** | **0** | 0 | `1855.16 ms` | Excluye `huion-archive.test.mjs` (`jszip` ausente localmente, `KI-001`). |
| **Nuevo Simulador BLE (`ble-replay-simulator.test.mjs`)** | 1 | **8** | **0** | 0 | `513.54 ms` | Valida 11 opcodes, bloqueo `0x8B`/`0x8C`, fallos deterministas e integración con `x10-ble.js`, `offline-x10.js` y `x10-vendor-status.mjs`. |
| **Total Etapa A (`audit-v2`)** | **70** | **405** | **0** | **0** | **`1720.27 ms`** | **0 regresiones** sobre código existente. |

---

## 2. Invariantes de No-Regresión Verificados

1. **Cero modificaciones a archivos existentes:** `audit-v2` solo creó archivos nuevos (`ble-replay-simulator.mjs`, `ble-replay-simulator.test.mjs` y `docs/swarm-v2/*.md`), dejando intactos `main`, `app.js`, `x10-ble.js`, `offline-x10.js`, `personal-backup.js` y toda la suite existente.
2. **Seguridad BLE (`0x8B`/`0x8C`):** Verificado en pruebas unitarias que `buildCommandFrame`, `BleReplaySimulator.enqueue` y `createMockX10Connection.send` bloquean ambos opcodes destructivos y que una descarga completa con `offline-x10.js` sobre el simulador emite `0` comandos destructivos.
3. **Inmutabilidad de tramas:** Mutar los buffers entregados por el simulador no altera los buffers de entrada ni futuras reproducciones deterministas.
4. **Honestidad de origen:** Todas las salidas del simulador incluyen `source: 'ble-replay-simulator'`, `isPhysicalHardware: false`, `hardwareValidationRequired: true`.

---

## 3. Compuertas de Regresión para las Ramas Entrantes (`qa-verifier-v2`)

Antes de fusionar cada rama de Upgrade v2 (`ble-pro`, `ink-engine-pro`, `math-lab-ai`, `teacher-ux-ai`), `@qa-verifier-v2` validará:
- Diff restringido únicamente a archivos asignados (cero colisiones y cero edición directa en `main`).
- 0 fallos en las pruebas nuevas + 0 regresiones en la suite existente.
- Cero secretos/API keys hardcodeadas, cero permisos `INTERNET` silenciosos, cero emisiones `0x8B`/`0x8C`.
- Todos los Feature Flags experimentales en `false` por defecto.
- Trazos originales (`originalInk`) estrictamente inmutables.
