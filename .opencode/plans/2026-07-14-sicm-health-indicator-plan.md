# Plan: SICM Health Indicator + Console Logging

## Overview

Dos cambios en paralelo:

1. **Indicador de salud SICM** en navbar del dashboard (frontend check + backend check, polling c/15s)
2. **Console logging** detallado en `servicio-guias.mjs` y `pdf-utils.mjs`

---

## Task 1: Backend — endpoint `GET /api/scim/status`

### 1a. Agregar método `verificarConexion()` en `src/services/scim-service.js`

```js
async verificarConexion() {
  const start = Date.now();
  try {
    const client = await this._getClient();
    // Timeout total 10s — no esperar más
    await Promise.race([
      client.check_rifAsync({ RIF: 'J-00000000-0' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 10000)),
    ]);
    return { sicmBack: 'up', error: null, ms: Date.now() - start };
  } catch (err) {
    return { sicmBack: 'down', error: err.message, ms: Date.now() - start };
  }
}
```

### 1b. Crear `src/routes/scimStatus.js`

```js
import { Router } from 'express';
import { getScimService } from '../services/scim-service.js';

const router = Router();
router.get('/status', async (req, res) => {
  const result = await getScimService().verificarConexion();
  res.json(result);
});
export default router;
```

### 1c. Registrar ruta en `src/index.js`

```js
import scimStatusRoutes from './routes/scimStatus.js';
app.use('/api/scim', scimStatusRoutes);
```

---

## Task 2: Frontend — indicador en navbar

### En `public/index.html`:

**2a. Agregar reactive vars** (en `data()`):
```js
sicmFrontStatus: 'checking', // 'checking' | 'up' | 'down'
sicmBackStatus: 'checking',
_sicmFrontPrev: 'checking',  // para detectar cambios
_sicmBackPrev: 'checking',
```

**2b. Agregar métodos:**
```js
async checkSicmFront() {
  try {
    await fetch('http://sicm.gob.ve/sicm.php?wsdl', {
      mode: 'no-cors',
      signal: AbortSignal.timeout(5000),
    });
    this.sicmFrontStatus = 'up';
  } catch {
    this.sicmFrontStatus = 'down';
  }
  this.notifyChange('front');
},
async checkSicmBack() {
  try {
    const r = await fetch('/api/scim/status', { signal: AbortSignal.timeout(10000) });
    const d = await r.json();
    this.sicmBackStatus = d.sicmBack === 'up' ? 'up' : 'down';
  } catch {
    this.sicmBackStatus = 'down';
  }
  this.notifyChange('back');
},
notifyChange(which) {
  const curr = this[`sicm${which === 'front' ? 'Front' : 'Back'}Status`];
  const prev = this[`_sicm${which === 'front' ? 'Front' : 'Back'}Prev`];
  if (prev === 'up' && curr === 'down') {
    this.mostrarToast(`SICM ${which === 'front' ? 'Web' : 'API'} está offline`, 'error');
  }
  this[`_sicm${which === 'front' ? 'Front' : 'Back'}Prev`] = curr;
},
dotClass(status) {
  return status === 'up' ? 'text-green-600' : status === 'down' ? 'text-red-600' : 'text-gray-400';
},
label(status) {
  return status === 'up' ? 'Online' : status === 'down' ? 'Offline' : 'Verificando...';
},
```

**2c. Agregar polling en `mounted()`:**
```js
this.checkSicmFront();
this.checkSicmBack();
setInterval(() => {
  this.checkSicmFront();
  this.checkSicmBack();
}, 15000);
```

**2d. Agregar HTML en `<nav>`** (junto al título, lado izquierdo):
```html
<div class="flex items-center gap-3 ml-6 text-xs font-medium">
  <span :class="'flex items-center gap-1.5 ' + dotClass(sicmFrontStatus)">
    <span class="w-2 h-2 rounded-full inline-block"
          :class="sicmFrontStatus === 'up' ? 'bg-green-500' : sicmFrontStatus === 'down' ? 'bg-red-500' : 'bg-gray-400'"></span>
    Web: {{ label(sicmFrontStatus) }}
  </span>
  <span :class="'flex items-center gap-1.5 ' + dotClass(sicmBackStatus)">
    <span class="w-2 h-2 rounded-full inline-block"
          :class="sicmBackStatus === 'up' ? 'bg-green-500' : sicmBackStatus === 'down' ? 'bg-red-500' : 'bg-gray-400'"></span>
    API: {{ label(sicmBackStatus) }}
  </span>
</div>
```

---

## Task 3: Console logging en `servicio-guias.mjs`

Agregar `console.log` con timestamp en las funciones `procesarJob`, `apiPost` y `procesarUna`:

| Línea | Código |
|-------|--------|
| Inicio de `procesarJob` | `console.log(\`[${jobId}] Iniciando ${total} facturas (concurrencia: ${job.concurrency})\`);` |
| Antes de generar | `console.log(\`[${jobId}] ${docRef}: Generando guía...\`);` |
| Generación exitosa | `console.log(\`[${jobId}] ${docRef}: Guía creada ID=${guiaId}\`);` |
| Antes de aprobar | `console.log(\`[${jobId}] ${docRef}: Aprobando guía ID=${guiaId}...\`);` |
| Aprobación exitosa | `console.log(\`[${jobId}] ${docRef}: Guía aprobada\`);` |
| Error | `console.error(\`[${jobId}] ${docRef}: ERROR — ${errMsg}\`);` |
| Guía ya existe | `console.log(\`[${jobId}] ${docRef}: Ya existe ID=${guiaId} estado=${estado}\`);` |
| Inicio combinar PDF | `console.log(\`[${jobId}] Iniciando combinación PDF (${job.links.length} guías)...\`);` |
| PDF combinado OK | `console.log(\`[${jobId}] PDF combinado: ${result.path}\`);` |
| Error PDF combinado | `console.error(\`[${jobId}] Error PDF combinado: ${e.message}\`);` |

Para timestamp: `new Date().toISOString().slice(11,19)`.

---

## Task 4: Console logging en `pdf-utils.mjs`

En `generarCombinado()`, `fetchPdfWithRetry()`, `sicmHtmlToPdfFromHtml()`:

| Ubicación | Mensaje |
|-----------|---------|
| `fetchPdfWithRetry` — cada intento | `console.log(\`[PDF] ${path.basename(outputPath)}: Intento ${attempt}/${maxAttempts}\`);` |
| `fetchPdfWithRetry` — éxito | `console.log(\`[PDF] ${path.basename(outputPath)}: OK\`);` |
| `fetchPdfWithRetry` — falla | `console.warn(\`[PDF] ${path.basename(outputPath)}: falló tras ${maxAttempts} intentos — ${err.message}\`);` |
| `sicmHtmlToPdfFromHtml` — inicio | `console.log(\`[PDF] Generando índice desde HTML...\`);` |
| `sicmHtmlToPdfFromHtml` — éxito | `console.log(\`[PDF] Índice generado: ${path.basename(outputPath)}\`);` |
| `sicmHtmlToPdfFromHtml` — error | `console.error(\`[PDF] Error índice: ${err.message}\`);` |
| `generarCombinado` — inicio loop | `console.log(\`[PDF] Procesando ${total} URLs...\`);` |

---

## Commands to verify

```bash
# Test backend endpoint
curl http://localhost:3020/api/scim/status
# Expected: {"sicmBack":"down","error":"...","ms":...} o {"sicmBack":"up","error":null,"ms":...}
```

```bash
# Lint / syntax check
node --check API_FarmaPatria-ICG/src/routes/scimStatus.js
```
