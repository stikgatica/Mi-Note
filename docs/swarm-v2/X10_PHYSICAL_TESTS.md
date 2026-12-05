# Guía de Pruebas Físicas Obligatorias — Huion Note X10 (`X10_PHYSICAL_TESTS.md`)

> **Importante:** Las pruebas automatizadas con `ble-replay-simulator.mjs` (`isPhysicalHardware: false`) y `math-replay-harness.mjs` (`source: 'simulated'`) **no reemplazan** estas pruebas físicas. Ninguna función experimental debe marcarse como estable en aula sin completar esta guía en un teléfono Android real con la **Huion Note X10 física**.

---

## 1. Requisitos Previos y Seguridad de Datos

1. **Respaldo obligatorio antes de actualizar el APK:**
   - En Mi Note X10 abrir **Más opciones → Exportar y respaldar → Respaldo JSON** y confirmar guardado fuera de la app.
   - Verificar que la **Copia privada cifrada en Google Drive** esté actualizada.
2. **Instalación in-place:** Instalar el APK firmado con el certificado permanente (`cl.stikgatica.minote.x10`) **sin desinstalar** la versión anterior para preservar IndexedDB (`MiNotePrivate`).
3. **Estado inicial de Feature Flags:** Confirmar que tras instalar, todos los flags experimentales (`bleTechPanel`, `neuralExperimental`, `geminiAssistant`, `teacherTools`, `inkLassoPro`, `storageTrashPro`) inician en **`false`**.

---

## 2. Protocolo de Pruebas BLE y Hardware Huion Note X10

| ID | Prueba Física | Procedimiento | Criterio de Aprobación | Resultado (`Pass/Fail`) |
| :---: | :--- | :--- | :--- | :---: |
| **HW-01** | **Primer enlace Modo Agenda (LED azul)** | Encender X10 en frío, conectar desde Mi Note sin abrir la app oficial. Medir si el primer cambio a Modo Agenda completa sin timeout. | LED azul estable, `tabletCommandsSent === false`, trazos `0x8D` visibles en < 5 s. | `[ ]` |
| **HW-02** | **Escritura en vivo A5 y presión** | Escribir 3 líneas continuas + trazos rápidos y lentos sobre papel A5 real. | Trazo fluido sin cortes, márgenes físicos A5 centrados, `originalInk` intacto. | `[ ]` |
| **HW-03** | **Desconexión silenciosa y reconexión** | Alejar la X10 o apagar brevemente Bluetooth durante escritura y volver a acercar. | Detección limpia sin quedarse en "buscando" perpetuo; sin pérdida de notas locales. | `[ ]` |
| **HW-04** | **Importación offline no destructiva (`0x85`–`0x88`)** | Escribir 1 página con la X10 desconectada, luego reconectar e importar memoria offline. | Página importada íntegra; **memoria interna de la X10 intacta** (cero envío de `0x8B`/`0x8C`). | `[ ]` |
| **HW-05** | **Cotejo Batería (`0x8E`) y Memoria (`0x8F`)** | Consultar estado en Mi Note y contrastar inmediatamente con la app oficial Huion Note. | Porcentaje `0x8E` y hojas libres `0x8F` coinciden con la lectura oficial sin inventar valores. | `[ ]` |
| **HW-06** | **Botón físico de nueva página (`0x8A`)** | Presionar el botón físico de la X10 durante sesión en vivo. | Cambia/crea página una sola vez (anti-rebote 350 ms) sin duplicar páginas. | `[ ]` |

---

## 3. Protocolo de Pruebas de Caligrafía Matemática, Tinta y Modo Docente

| ID | Prueba Física | Procedimiento | Criterio de Aprobación | Resultado (`Pass/Fail`) |
| :---: | :--- | :--- | :--- | :---: |
| **HW-07** | **Calibración por casillas en papel real** | Completar un bloque de 5–10 muestras para pares confusables (`1/7`, `0/6`, `2/Z`, `5/S`, `x/×`) usando el lápiz X10 y guardar. | Muestras independientes correctamente segmentadas, autoguardadas y persistentes tras reiniciar la app. | `[ ]` |
| **HW-08** | **Reconocimiento matemático sin autocorrección** | Escribir `2+2=5`, `\frac{3}{4}`, `x+5=12` y un círculo/rectángulo a mano alzada en papel. | `2+2=5` NO se autocorrige; rectángulo mantiene proporciones; capa matemática 100% reversible en 1 clic. | `[ ]` |
| **HW-09** | **Proyección en TV / Modo Docente (`teacherTools`)** | Activar `teacherTools` manualmente, abrir Modo Presentación en pantalla horizontal/TV, probar láser, cortina y temporizador. | Oculta nombres privados de cuadernos, mantiene coordenadas A5 sin deformación. | `[ ]` |
| **HW-10** | **Privacidad Gemini (`geminiAssistant`)** | Verificar con flag `false` (cero tráfico). Luego activar flag, abrir vista previa y cancelar. | Ningún envío sin confirmación explícita; al cancelar no sale ningún dato; otros cuadernos excluidos. | `[ ]` |

---

## 4. Registro de Firma de Validación Física

- **Dispositivo Android:** *(modelo y versión Android)*
- **Firmware Huion Note X10:** *(ej. `230819`)*
- **Versión APK / Commit:** *(hash y tag)*
- **Fecha y Observaciones:** *(completar tras pruebas en mano)*
