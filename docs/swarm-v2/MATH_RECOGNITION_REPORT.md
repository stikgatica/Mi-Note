# Reporte de Reconocimiento Matemático — Mi Note X10 Upgrade v2 (`MATH_RECOGNITION_REPORT.md`)

> **Commit base:** `0884614` (`fix/math-calibration-x10` integrado)  
> **Principio pedagógico inmutable:** El motor **jamás autocorrige errores del estudiante** (ej. `2+2=5` se preserva íntegro) ni resuelve ejercicios automáticamente; ante baja confianza devuelve alternativas ordenadas sin forzar reemplazos.

---

## 1. Estado Verificado en `0884614` (Tras `fix/math-calibration-x10`)

El merge `0884614` consolidó mejoras clave en el reconocimiento y calibración manuscrita:
- **Prototipos calibrados activos en clasificación (`a4320ee`):** los símbolos entrenados localmente participan directamente en la clasificación respetando el límite de tamaño S Pen ampliado a `320px` y con autoguardado de calibración.
- **Entrenamiento masivo por casillas (`math-batch-calibration.mjs`, `math-lab.js`):** captura muestras independientes por casilla desde hoja Huion X10, maneja trazos cruzados y orientación X10, con vista previa y confirmación previa al guardado.
- **Conexión de ejes *Números* y *Automático* + ML Kit (`c9e46a4`):** los candidatos de ML Kit (acotados a `<= 0.82`) se integran al pipeline 2D junto con el perfil personal local (`math-personalization.mjs`).
- **Preservación de fallback (`4a23f7e`):** conserva el fallback como sugerencia y evita entrenar expresiones completas como si fueran un único glifo.

---

## 2. Evaluación Empírica Disponible y Brecha Hardware

| Conjunto de Evaluación | Fuente (`source`) | Muestras | Precisión Observada | Falsas Auto-Transformaciones |
| :--- | :---: | :---: | :---: | :---: |
| Dataset determinista v1 (`seed: 2026`, `evaluation`) | `simulated` | 9 | `9/9 (100.00%)` | `0 (0.00%)` |
| **Escritura humana real en Huion Note X10** | `huion-x10-hardware` | **0** | **Pendiente de prueba física** | **Pendiente de prueba física** |

> **Advertencia honesta:** El `100%` en `simulated` únicamente demuestra que el pipeline no tiene regresiones en el arnés sintético; **no equivale** a precisión en escritura humana real sobre papel A5 con Huion Note X10.

---

## 3. Evolución Planificada en Upgrade v2 (`math-lab-ai`)

1. **Sintaxis Matemática Nivel 4 (`math-advanced-syntax.mjs`):**
   - Análisis espacial 2D y exportación a **LaTeX + MathML + texto plano** para sumatorias (`\sum`), integrales (`\int`), límites (`\lim`), matrices (`\begin{pmatrix}`), notación científica (`a \times 10^b`), símbolos griegos (`\alpha, \beta, \gamma, \theta, \pi, \Delta, \Sigma, \Omega`) y expresiones multilínea.
   - Sin autocorrección de símbolos dudosos: devuelve candidatos rankeados cuando la confianza es baja.
2. **Laboratorio de Calibración Pro (`math-calibration-pro.mjs`):**
   - Bloques de `5 / 10 / 15 / 20` muestras, entrenamiento acumulativo, inspección/eliminación individual, detección de duplicados y *outliers* estadísticos (IQR / z-score).
   - **Separación estricta train vs held-out** y matriz de confusión real orientada a pares confusables (`1/7`, `0/6`, `2/Z`, `5/S`, `8/B`, `x/×`, `-/frac`, `./·`).
   - Perfiles versionados con rollback e import/export JSON local.
3. **Clasificador Neuronal Local Experimental (`math-neural-experimental.mjs`):**
   - Totalmente desacoplado detrás del Feature Flag `neuralExperimental` (**default `false`**).
   - Comparativa honesta (`benchmarkNeuralVsBaseline`) sobre precisión held-out, latencia y memoria; **jamás reemplaza al motor estable** sin superioridad empírica demostrada en pruebas reales.
