# Integridad de Guías SICM — Implementación Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminar el riesgo de guías SICM con datos de cliente mezclados (bug SOAP del backend) serializando la generación a nivel global y verificando el cliente antes de aprobar, y reusar guías con PDF local en `batch-guias.mjs` sirviendo siempre un PDF combinado.

**Architecture:** Un lock cross-process en SQLite (`lock-guia.mjs`) envuelve cada flujo `generar→verificar→aprobar` tanto en el servicio (`servicio-guias.mjs`: polling + batch manual) como en el CLI (`batch-guias.mjs`). La verificación extrae el RIF/cliente de la página SICM con el pool de Chromium existente (`extraerClienteDeGuia`) y lo compara contra el esperado; mismatch ⇒ no se aprueba. El CLI reusa PDFs locales ya generados y produce el combinado con `combinarPdfs` sin re-descargar.

**Tech Stack:** Node.js (ESM), `better-sqlite3`, `puppeteer`, `pdf-lib`. Sin framework de tests (verificación manual + `node --check`).

## Global Constraints

- No hay linter/formatter/typechecker: validar cada cambio con `node --check <archivo>.mjs`.
- Consola: timeout máximo 60s por ejecución (AGENTS.md).
- No modificar el backend en `http://192.168.0.14:3020` ni su cliente SOAP.
- `data/` está en `.gitignore`: los scripts de verificación temporales van en `data/`.
- Los PDFs individuales viven en `output/pdfs/<KEY>.pdf`; el combinado en `output/guias-<ts>-<n>.pdf`. `combinarPdfs` no borra los PDFs fuente.
- `conLockGuia` cubre solo `generar→verificar→aprobar` (SOAP); la generación de PDFs (HTTP a páginas SICM, no SOAP) queda FUERA del lock.
- Commits frecuentes en español descriptivo, estilo del repo (`feat:`, `chore:`, `docs:`).
- Lock TTL 180s / heartbeat 30s / timeout de adquisición 10 min / reintento 250ms (constantes del spec).

---

### Task 1: `lock-guia.mjs` — lock cross-process en SQLite

**Files:**
- Create: `lock-guia.mjs`

**Interfaces:**
- Produces: `conLockGuia(db, fn) → Promise<any>` (ejecuta `fn()` con el lock `'generacion_guia'` tomado; lanza Error si el lock fue robado durante `fn()`); `asegurarTablaLocks(db)`; constantes `LOCK_KEY`, `LOCK_TTL_MS`, `HEARTBEAT_MS`, `ACQUIRE_TIMEOUT_MS`, `ACQUIRE_RETRY_MS`. `db` es una instancia `better-sqlite3` del MISMO archivo `data/facturas.db` en todos los procesos.

- [ ] **Step 1: Crear `lock-guia.mjs`**

```js
// lock-guia.mjs
// Lock cross-process para serializar la generación de guías SICM entre
// todos los flujos de fpatria (servicio polling, batch manual y CLI).
// Motivo: el backend SOAP compartido puede cruzar respuestas si recibe
// llamadas concurrentes; forzamos UNA guía en vuelo a la vez.

export const LOCK_KEY = 'generacion_guia';
export const LOCK_TTL_MS = 180000;
export const HEARTBEAT_MS = 30000;
export const ACQUIRE_TIMEOUT_MS = 600000;
export const ACQUIRE_RETRY_MS = 250;

export function asegurarTablaLocks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS locks (
      key           TEXT PRIMARY KEY,
      owner         TEXT NOT NULL,
      heartbeat_at  INTEGER NOT NULL
    )
  `);
}

function refrescarHeartbeat(db, owner) {
  const res = db
    .prepare('UPDATE locks SET heartbeat_at = ? WHERE key = ? AND owner = ?')
    .run(Date.now(), LOCK_KEY, owner);
  return res.changes > 0;
}

async function adquirirLock(db) {
  asegurarTablaLocks(db);
  const owner = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const fin = Date.now() + ACQUIRE_TIMEOUT_MS;
  while (Date.now() < fin) {
    try {
      db.prepare('BEGIN IMMEDIATE').run();
      const fila = db.prepare('SELECT owner, heartbeat_at FROM locks WHERE key = ?').get(LOCK_KEY);
      if (!fila) {
        db.prepare('INSERT INTO locks (key, owner, heartbeat_at) VALUES (?, ?, ?)').run(LOCK_KEY, owner, Date.now());
        db.prepare('COMMIT').run();
        return owner;
      }
      if (Date.now() - fila.heartbeat_at > LOCK_TTL_MS) {
        db.prepare('UPDATE locks SET owner = ?, heartbeat_at = ? WHERE key = ?').run(owner, Date.now(), LOCK_KEY);
        db.prepare('COMMIT').run();
        return owner;
      }
      db.prepare('ROLLBACK').run();
    } catch {
      try { db.prepare('ROLLBACK').run(); } catch { }
    }
    await new Promise((r) => setTimeout(r, ACQUIRE_RETRY_MS));
  }
  throw new Error(`No se pudo adquirir el lock '${LOCK_KEY}' en ${ACQUIRE_TIMEOUT_MS}ms`);
}

export async function conLockGuia(db, fn) {
  const owner = await adquirirLock(db);
  let robado = false;
  const hb = setInterval(() => {
    if (!refrescarHeartbeat(db, owner)) robado = true;
  }, HEARTBEAT_MS);
  try {
    const resultado = await fn();
    if (robado) throw new Error(`Lock '${LOCK_KEY}' fue robado (dueño anterior no hizo heartbeat)`);
    return resultado;
  } finally {
    clearInterval(hb);
    try {
      db.prepare('DELETE FROM locks WHERE key = ? AND owner = ?').run(LOCK_KEY, owner);
    } catch { }
  }
}
```

- [ ] **Step 2: Verificar sintaxis**

Run: `node --check lock-guia.mjs`
Expected: sin salida, exit 0.

- [ ] **Step 3: Crear script de verificación `data/verificar-lock.mjs`**

```js
// Verificación temporal del lock (data/ está gitignored)
import Database from 'better-sqlite3';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { conLockGuia } from '../lock-guia.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const db = new Database(join(__dirname, 'facturas.db'));
db.pragma('journal_mode = WAL');

const inicio = Date.now();
let traslapados = 0;
let vivos = 0;
async function trabajo(nombre, ms) {
  return conLockGuia(db, async () => {
    vivos++;
    if (vivos > 1) traslapados++;
    await new Promise((r) => setTimeout(r, ms));
    vivos--;
    return `${nombre} OK`;
  });
}
const [a, b, c] = await Promise.all([trabajo('A', 400), trabajo('B', 400), trabajo('C', 400)]);
console.log('resultados:', a, '|', b, '|', c);
console.log('traslapados:', traslapados, '(debe ser 0)');
console.log('duración ms:', Date.now() - inicio, '(debe ser >= 1200)');
if (traslapados !== 0) { console.error('FALLO: hubo solapamiento'); process.exit(1); }
db.close();
console.log('OK: el lock serializa correctamente');
```

- [ ] **Step 4: Ejecutar la verificación**

Run: `node data/verificar-lock.mjs`
Expected: `traslapados: 0`, `duración ms >= 1200`, `OK: el lock serializa correctamente`.

- [ ] **Step 5: Borrar el script temporal y commitear**

Run: `Remove-Item data/verificar-lock.mjs`

```bash
git add lock-guia.mjs
git commit -m "feat: add cross-process SQLite lock for guide generation (lock-guia.mjs)"
```

---

### Task 2: `pdf-utils.mjs` — extraerClienteDeGuia y generarCombinadoLocal

**Files:**
- Modify: `pdf-utils.mjs` (línea 1: imports; append funciones al final del archivo)

**Interfaces:**
- Consumes: `BrowserPool`/`conPagina`/`sicmHtmlToPdfFromHtml`/`generarListaHtml`/`combinarPdfs` (ya existen en el archivo).
- Produces: `parsearClienteDeTexto(texto) → { rif, nombre } | null` (exportado, testeable puro); `extraerClienteDeGuia(url) → Promise<{ rif, nombre } | null>`; `generarCombinadoLocal(items, outputDir) → Promise<{ path, total, succeeded, failed, failures }>` donde `items = [{ pdfPath, link, ref }]` (usa PDFs locales EXISTENTES, no descarga).

- [ ] **Step 1: Cambiar el import de la línea 1 para incluir `existsSync`**

```js
import fs, { writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { PDFDocument } from 'pdf-lib';
```

- [ ] **Step 2: Añadir `parsearClienteDeTexto` y `extraerClienteDeGuia` al final del archivo**

```js
export function parsearClienteDeTexto(texto) {
  if (!texto || typeof texto !== 'string') return null;
  const t = texto.toUpperCase();
  const conEtiqueta = t.match(/(?:RIF|R\.I\.F)\s*[:\-]?\s*([JVEGP])\s*-?\s*(\d{7,8})\s*-?\s*(\d)/);
  let rif = null;
  if (conEtiqueta) {
    rif = `${conEtiqueta[1]}${conEtiqueta[2]}${conEtiqueta[3]}`;
  } else {
    const general = t.match(/([JVEGP])\s*-?\s*(\d{7,8})\s*-?\s*(\d)/);
    if (general) rif = `${general[1]}${general[2]}${general[3]}`;
  }
  if (!rif) return null;
  let nombre = null;
  const etiqueta =
    t.match(/(?:RAZ[ÓO]N\s+SOCIAL|RAZON\s+SOCIAL)\s*[:\-]?\s*([^\n\r]{2,80})/) ||
    t.match(/(?:CLIENTE|DESTINATARIO|CONSUMIDOR)\s*[:\-]?\s*([^\n\r]{2,80})/);
  if (etiqueta) nombre = etiqueta[1].trim();
  return { rif, nombre };
}

export async function extraerClienteDeGuia(url) {
  const browser = await pdfPool.acquire();
  let page;
  try {
    page = await conPagina(browser);
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 20000 });
    const texto = await page.evaluate(() => document.body.innerText);
    return parsearClienteDeTexto(texto);
  } catch {
    return null;
  } finally {
    if (page) await page.close().catch(() => {});
    pdfPool.release(browser);
  }
}
```

- [ ] **Step 3: Añadir `generarCombinadoLocal` al final del archivo**

```js
export async function generarCombinadoLocal(items, outputDir) {
  await mkdir(outputDir, { recursive: true });
  const total = items.length;
  const timestamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 14);
  const pdfs = [];
  const failures = [];
  for (let i = 0; i < total; i++) {
    const item = items[i];
    if (item && item.pdfPath && existsSync(item.pdfPath)) {
      pdfs.push(item.pdfPath);
    } else {
      failures.push({ index: i, url: (item && item.link) || '', ref: (item && (item.label || item.ref)) || `Guía ${i + 1}`, error: 'PDF local no disponible' });
    }
  }
  const result = { path: null, total, succeeded: pdfs.length, failed: failures.length, failures };
  if (total === 0) return result;

  const listaHtml = await generarListaHtml(items, failures);
  const tmpDir = join(outputDir, `temp-${timestamp}`);
  await mkdir(tmpDir, { recursive: true });
  const listaPath = join(tmpDir, '00-indice.pdf');
  try {
    await sicmHtmlToPdfFromHtml(listaHtml, listaPath);
    pdfs.unshift(listaPath);
  } catch (err) {
    console.error('Error generando índice PDF:', err.message);
  }

  if (pdfs.length <= 1 && failures.length === total) {
    try { await fs.rm(tmpDir, { recursive: true, force: true }); } catch { }
    return result;
  }

  const outputPath = join(outputDir, `guias-${timestamp}-${pdfs.length - 1}.pdf`);
  await combinarPdfs(pdfs, outputPath);
  try { await fs.rm(tmpDir, { recursive: true, force: true }); } catch { }
  return { ...result, path: outputPath };
}
```

- [ ] **Step 4: Verificar sintaxis**

Run: `node --check pdf-utils.mjs`
Expected: sin salida, exit 0.

- [ ] **Step 5: Commit**

```bash
git add pdf-utils.mjs
git commit -m "feat: add extraerClienteDeGuia and generarCombinadoLocal to pdf-utils"
```

---

### Task 3: `verificar-guia.mjs` — verificación pre-aprobación

**Files:**
- Create: `verificar-guia.mjs`

**Interfaces:**
- Consumes: `extraerClienteDeGuia(url)` de `./pdf-utils.mjs`.
- Produces: `normalizarRif(rif) → string`; `normalizarNombre(nombre) → string`; `verificarGuiaEnSicm({ link, rifEsperado, nombreEsperado }) → Promise<{ resultado: 'coincide' } | { resultado: 'mismatch', motivo } | { resultado: 'no_verificable', motivo }>`.

- [ ] **Step 1: Crear `verificar-guia.mjs`**

```js
// verificar-guia.mjs
// Verifica que la guía SICM pertenezca al cliente esperado antes de aprobarla.
// Protege contra el bug de cruce de respuestas del cliente SOAP del backend
// (192.168.0.14:3020), que puede generar guías con el cliente equivocado.

import { extraerClienteDeGuia } from './pdf-utils.mjs';

export function normalizarRif(rif) {
  if (!rif) return '';
  return String(rif).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function normalizarNombre(nombre) {
  if (!nombre) return '';
  return String(nombre)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function verificarGuiaEnSicm({ link, rifEsperado, nombreEsperado }) {
  if (!link) return { resultado: 'no_verificable', motivo: 'Sin link SICM' };
  const extraido = await extraerClienteDeGuia(link);
  if (!extraido || !extraido.rif) {
    return { resultado: 'no_verificable', motivo: 'No se pudo leer el RIF en la página SICM' };
  }
  const rifGuia = normalizarRif(extraido.rif);
  const rifEsp = normalizarRif(rifEsperado);
  if (rifEsp && rifGuia !== rifEsp) {
    return { resultado: 'mismatch', motivo: `RIF en SICM (${extraido.rif}) no coincide con factura (${rifEsperado})` };
  }
  if (!rifEsp && nombreEsperado) {
    const nomGuia = normalizarNombre(extraido.nombre || '');
    const nomEsp = normalizarNombre(nombreEsperado);
    if (nomGuia && nomEsp && nomGuia !== nomEsp) {
      return { resultado: 'mismatch', motivo: `Cliente en SICM (${extraido.nombre}) no coincide con factura (${nombreEsperado})` };
    }
  }
  return { resultado: 'coincide' };
}
```

- [ ] **Step 2: Verificar sintaxis**

Run: `node --check verificar-guia.mjs`
Expected: sin salida, exit 0.

- [ ] **Step 3: Verificar `parsearClienteDeTexto` con un caso puro**

Run: `node -e "import('./pdf-utils.mjs').then(m => { const r = m.parsearClienteDeTexto('RIF: J-12345678-9\nRAZON SOCIAL: FARMACIA PRUEBA C.A.'); console.log(JSON.stringify(r)); })"`
Expected: `{"rif":"J123456789","nombre":"FARMACIA PRUEBA C.A."}`

- [ ] **Step 4: Commit**

```bash
git add verificar-guia.mjs
git commit -m "feat: add pre-approval guide verification module (verificar-guia.mjs)"
```

---

### Task 4: `servicio-guias.mjs` — lock + verificación en polling + setting de config

**Files:**
- Modify: `servicio-guias.mjs` (imports línea 6; `let` línea 18-20; `cargarConfiguracion` línea 200-208; `procesarGuia` líneas 296-366; endpoints config líneas 1738-1781; HTML panel línea 961-982; JS `fetchConfig`/`saveConfig` líneas 1155-1172)

**Interfaces:**
- Consumes: `conLockGuia` de `./lock-guia.mjs` (Task 1); `verificarGuiaEnSicm` de `./verificar-guia.mjs` (Task 3, import dinámico para no cargar puppeteer al arrancar).
- Produces: `VERIFICAR_GUIA_EN_SICM` (let, default `true`, persistido en `config`); helpers `verificarGuiaSiAplica(link, rifEsperado, nombreEsperado)` y `anularGuiaBestEffort(guiaId)`; `generarYAprobarGuia(entry)` (usado por Task 5 en el batch manual).

- [ ] **Step 1: Añadir el import del lock (después de la línea 6)**

```js
import Database from 'better-sqlite3';
import { conLockGuia } from './lock-guia.mjs';
```

- [ ] **Step 2: Añadir la variable de configuración (después de la línea 20)**

```js
let MAX_CONCURRENT_GUIAS = 3;
let MAX_CONCURRENT_PDFS = 2;
let DELAY_BETWEEN_GUIAS_MS = 500;
let VERIFICAR_GUIA_EN_SICM = true;
```

- [ ] **Step 3: Cargar el setting en `cargarConfiguracion` (líneas 200-208)**

```js
function cargarConfiguracion() {
  MAX_CONCURRENT_GUIAS = Number(dbGetConfig('max_concurrent_guias', 3));
  MAX_CONCURRENT_PDFS = Number(dbGetConfig('max_concurrent_pdfs', 2));
  DELAY_BETWEEN_GUIAS_MS = Number(dbGetConfig('delay_between_guias_ms', 500));
  VERIFICAR_GUIA_EN_SICM = dbGetConfig('verificar_guia_en_sicm', true) !== false;
  if (!process.env.POLL_INTERVAL) {
    POLL_INTERVAL = Number(dbGetConfig('poll_interval_ms', 10000));
  }
  console.log(`[config] Cargada: guias=${MAX_CONCURRENT_GUIAS} pdfs=${MAX_CONCURRENT_PDFS} delay=${DELAY_BETWEEN_GUIAS_MS}ms poll=${POLL_INTERVAL}ms verificar=${VERIFICAR_GUIA_EN_SICM}`);
}
```

- [ ] **Step 4: Añadir los helpers de verificación (justo antes de `procesarGuia`, línea 296)**

```js
const obtenerVerificador = async () => {
  const mod = await import('./verificar-guia.mjs');
  return mod.verificarGuiaEnSicm;
};

async function verificarGuiaSiAplica(link, rifEsperado, nombreEsperado) {
  if (!VERIFICAR_GUIA_EN_SICM) return null;
  try {
    const verificar = await obtenerVerificador();
    return await verificar({ link, rifEsperado, nombreEsperado });
  } catch (err) {
    console.warn(`[${ts()}] Verificación no disponible: ${err.message}`);
    return { resultado: 'no_verificable', motivo: err.message };
  }
}

async function anularGuiaBestEffort(guiaId) {
  try {
    const r = await fetch(`${API_URL}/api/guia/anular?idGuia=${encodeURIComponent(guiaId)}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
    if (r.ok) console.log(`[${ts()}] Guía ${guiaId} anulada (verificación fallida)`);
    else console.warn(`[${ts()}] Anulación best-effort: HTTP ${r.status}`);
  } catch (e) {
    console.warn(`[${ts()}] Anulación best-effort falló: ${e.message}`);
  }
}
```

- [ ] **Step 5: Reemplazar `procesarGuia` (líneas 296-366) — flujo completo bajo el lock**

```js
async function generarYAprobarGuia(entry) {
  const key = entry.key;
  const res = await fetch(`${API_URL}/api/guia/generar?serie=${encodeURIComponent(entry.serie)}&numero=${encodeURIComponent(entry.numero)}&tipoDoc=F`, {
    method: 'POST', signal: AbortSignal.timeout(30000),
  });
  const data = await res.json();

  if (res.ok) {
    const guiaId = data.guia;
    const link = data.link;
    db.prepare('UPDATE facturas SET guia_id = ?, link_sicm = ?, estatus_guia = ?, intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE key = ?').run(guiaId, link, 'generada', new Date().toISOString(), key);
    console.log(`[${ts()}] [auto-guia] ${key}: Creada ID=${guiaId}`);

    const verificacion = await verificarGuiaSiAplica(link, entry.rif, entry.cliente);
    if (verificacion && verificacion.resultado === 'mismatch') {
      console.error(`[${ts()}] [auto-guia] ${key}: VERIFICACIÓN FALLÓ — ${verificacion.motivo}`);
      await anularGuiaBestEffort(guiaId);
      db.prepare('UPDATE facturas SET estatus_guia = ?, ultimo_error_guia = ?, actualizada = ? WHERE key = ?').run('error_guia', `[VERIFICACIÓN] ${verificacion.motivo}`, new Date().toISOString(), key);
      return { tipo: 'error', key };
    }

    try {
      await fetch(`${API_URL}/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
      db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('aprobada', key);
      console.log(`[${ts()}] [auto-guia] ${key}: Aprobada`);
    } catch (aprErr) {
      console.warn(`[${ts()}] [auto-guia] ${key}: Aprobación falló — ${aprErr.message}`);
    }
    return { tipo: 'ok', key };
  }

  if (res.status === 400 && data.msg === 'Guia ya existe') {
    const existente = data.guia?.guiaObtenida;
    if (existente) {
      const estado = existente.ESTATUS === 'Aprobada' ? 'aprobada' : 'generada';
      db.prepare('UPDATE facturas SET guia_id = ?, link_sicm = ?, estatus_guia = ?, intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE key = ?').run(existente.NUMGUIASICM, existente.RESPUESTASICM, estado, new Date().toISOString(), key);
      console.log(`[${ts()}] [auto-guia] ${key}: Ya existe ID=${existente.NUMGUIASICM} estado=${existente.ESTATUS}`);
      if (estado !== 'aprobada') {
        const verificacion = await verificarGuiaSiAplica(existente.RESPUESTASICM, entry.rif, entry.cliente);
        if (verificacion && verificacion.resultado === 'mismatch') {
          console.error(`[${ts()}] [auto-guia] ${key}: VERIFICACIÓN FALLÓ — ${verificacion.motivo}`);
          await anularGuiaBestEffort(existente.NUMGUIASICM);
          db.prepare('UPDATE facturas SET estatus_guia = ?, ultimo_error_guia = ?, actualizada = ? WHERE key = ?').run('error_guia', `[VERIFICACIÓN] ${verificacion.motivo}`, new Date().toISOString(), key);
          return { tipo: 'error', key };
        }
        try {
          await fetch(`${API_URL}/api/guia/aprobar?idGuia=${encodeURIComponent(existente.NUMGUIASICM)}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
          db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('aprobada', key);
          console.log(`[${ts()}] [auto-guia] ${key}: Aprobada (existente)`);
        } catch (aprErr) {
          console.warn(`[${ts()}] [auto-guia] ${key}: Aprobación falló — ${aprErr.message}`);
        }
      }
      return { tipo: 'ok', key };
    }
    throw new Error('Guia ya existe (sin datos)');
  }

  const errMsg = data.msg || data.error || `HTTP ${res.status}`;
  if (errMsg.includes('SICM del cliente no encontrado') || errMsg.includes('no encontrado')) {
    db.prepare('UPDATE facturas SET estatus_guia = ?, ultimo_error_guia = ?, actualizada = ? WHERE key = ?').run('error_guia', errMsg, new Date().toISOString(), key);
    console.error(`[${ts()}] [auto-guia] ${key}: PERMANENTE — ${errMsg}`);
    return { tipo: 'error', key };
  }
  throw new Error(errMsg);
}

async function procesarGuia(entry) {
  const key = entry.key;
  const intentoActual = entry.intentos_guia;
  const maxIntentos = entry.max_intentos_guia || 10;

  console.log(`[${ts()}] [auto-guia] ${key}: Intento ${intentoActual}/${maxIntentos}`);

  try {
    const resultado = await conLockGuia(db, () => generarYAprobarGuia(entry));
    if (resultado && resultado.tipo === 'ok') {
      const updated = dbGetFactura(key);
      programarProcesamientoPdf(updated);
    }
  } catch (err) {
    db.prepare('UPDATE facturas SET ultimo_error_guia = ?, actualizada = ? WHERE key = ?').run(err.message, new Date().toISOString(), key);
    console.error(`[${ts()}] [auto-guia] ${key}: ${err.message} (${intentoActual}/${maxIntentos})`);

    const esErrorLock = err.message.includes('lock');
    const isTransient = err.name === 'AbortError' || err.message.includes('fetch') || err.message.includes('network') || err.message.includes('timeout') || esErrorLock;
    if (intentoActual >= maxIntentos) {
      db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('error_guia', key);
      console.error(`[${ts()}] [auto-guia] ${key}: ERROR DEFINITIVO — ${err.message}`);
    } else if (isTransient) {
      db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('pendiente', key);
    } else {
      db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('error_guia', key);
      console.error(`[${ts()}] [auto-guia] ${key}: ERROR NO TRANSIENTE — ${err.message}`);
    }
  }
}
```

- [ ] **Step 6: Endpoint GET `/api/dashboard/config` (línea 1740-1745) — añadir el setting**

```js
    res.end(JSON.stringify({
      max_concurrent_guias: MAX_CONCURRENT_GUIAS,
      max_concurrent_pdfs: MAX_CONCURRENT_PDFS,
      poll_interval_ms: POLL_INTERVAL,
      delay_between_guias_ms: DELAY_BETWEEN_GUIAS_MS,
      verificar_guia_en_sicm: VERIFICAR_GUIA_EN_SICM,
    }));
```

- [ ] **Step 7: Endpoint POST `/api/dashboard/config` (después del bloque `delay_between_guias_ms`, línea 1766)**

```js
        if (data.verificar_guia_en_sicm !== undefined) {
          VERIFICAR_GUIA_EN_SICM = Boolean(data.verificar_guia_en_sicm);
          dbSetConfig('verificar_guia_en_sicm', VERIFICAR_GUIA_EN_SICM);
        }
```

- [ ] **Step 8: HTML del panel de configuración (después del campo `cfgDelay`, línea 981)**

```html
      <div class="field">
        <label for="cfgVerificar">Verificar cliente en SICM</label>
        <input type="checkbox" id="cfgVerificar" style="width:auto;height:18px;margin-top:6px">
        <div class="hint">Compara el RIF del cliente en la gu&iacute;a antes de aprobarla</div>
      </div>
```

- [ ] **Step 9: JS `fetchConfig` (línea 1162) — cargar el checkbox**

```js
    document.getElementById('cfgDelay').value = data.delay_between_guias_ms;
    document.getElementById('cfgVerificar').checked = !!data.verificar_guia_en_sicm;
```

- [ ] **Step 10: JS `saveConfig` payload (línea 1172) — enviar el checkbox**

```js
    delay_between_guias_ms: Math.max(0, Math.min(5000, parseInt(document.getElementById('cfgDelay').value) || 500)),
    verificar_guia_en_sicm: document.getElementById('cfgVerificar').checked,
  };
```

- [ ] **Step 11: Verificar sintaxis**

Run: `node --check servicio-guias.mjs`
Expected: sin salida, exit 0.

- [ ] **Step 12: Commit**

```bash
git add servicio-guias.mjs lock-guia.mjs
git commit -m "feat: serialize guide generation with SQLite lock and verify client before approve (polling)"
```

---

### Task 5: `servicio-guias.mjs` — lock + verificación en batch manual (`procesarJob`)

**Files:**
- Modify: `servicio-guias.mjs` (`procesarJob` líneas 1559-1705)

**Interfaces:**
- Consumes: `conLockGuia` (Task 1), `verificarGuiaSiAplica`/`anularGuiaBestEffort` (Task 4).
- Produces: helper `obtenerEsperadoManual(mapaClientes, serie, numero) → { rif, nombre } | null`; refactor de `procesarJob` que usa `procesarFacturaManual(job, stats, docRef, serie, numero, esperado)` bajo `conLockGuia`.

- [ ] **Step 1: Añadir helper de mapa de clientes y función por-factura (reemplazando `procesarJob` completo, líneas 1559-1705)**

```js
const obtenerEsperadoManual = (mapaClientes, serie, numero) => {
  return mapaClientes.get(`${serie}-${numero}`) || null;
};

async function procesarFacturaManual(job, stats, docRef, serie, numero, esperado) {
  try {
    console.log(`[${ts()}] [${job.id}] ${docRef}: Generando guía...`);
    const genRes = await withRetry(() =>
      apiPost(`/api/guia/generar?serie=${encodeURIComponent(serie)}&numero=${encodeURIComponent(numero)}&tipoDoc=F`),
      { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') || err.message?.includes('502') }
    );

    if (genRes.ok) {
      const guiaId = genRes.data.guia;
      const link = genRes.data.link;
      stats.generadas++;
      console.log(`[${ts()}] [${job.id}] ${docRef}: Guía creada ID=${guiaId}`);

      if (job.generateOnly) {
        stats.links.push({ link, serie, numero, guiaId });
        job.enviar({ type: 'progress', status: 'ok', docRef, guiaId });
        emitir();
        return;
      }

      const verificacion = await verificarGuiaSiAplica(link, esperado?.rif, esperado?.nombre);
      if (verificacion && verificacion.resultado === 'mismatch') {
        stats.errores++;
        const errMsg = `[VERIFICACIÓN] ${verificacion.motivo}`;
        await anularGuiaBestEffort(guiaId);
        job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
        console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${errMsg}`);
        emitir();
        return;
      }

      console.log(`[${ts()}] [${job.id}] ${docRef}: Aprobando guía ID=${guiaId}...`);
      const aprRes = await withRetry(() =>
        apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`),
        { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') }
      );
      if (aprRes.ok) {
        stats.aprobadas++;
        stats.links.push({ link, serie, numero, guiaId });
        job.enviar({ type: 'progress', status: 'ok', docRef, guiaId });
        console.log(`[${ts()}] [${job.id}] ${docRef}: Guía aprobada`);
      } else {
        stats.errores++;
        const errMsg = `Aprobación: ${aprRes.data?.msg || aprRes.data?.error || ''}`;
        job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
        console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${errMsg}`);
      }
      emitir();
      return;
    }

    if (genRes.status === 400 && genRes.data.msg === 'Guia ya existe') {
      const guiaExistente = genRes.data.guia?.guiaObtenida;
      if (!guiaExistente) {
        stats.errores++;
        job.enviar({ type: 'progress', status: 'error', docRef, error: 'Guia ya existe (sin datos)' });
        console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — Guia ya existe (sin datos)`);
        emitir();
        return;
      }

      const guiaId = guiaExistente.NUMGUIASICM;
      const link = guiaExistente.RESPUESTASICM || `http://sicm.gob.ve/g_4cguia.php?id_guia=${guiaId}`;
      stats.yaExistian++;
      console.log(`[${ts()}] [${job.id}] ${docRef}: Ya existe ID=${guiaId} estado=${guiaExistente.ESTATUS}`);

      if (guiaExistente.ESTATUS === 'Aprobada') {
        stats.aprobadas++;
        stats.links.push({ link, serie, numero, guiaId });
        job.enviar({ type: 'progress', status: 'existe-aprobada', docRef, guiaId });
        emitir();
        return;
      }

      if (job.generateOnly) {
        stats.links.push({ link, serie, numero, guiaId });
        job.enviar({ type: 'progress', status: 'existe', docRef, guiaId });
        emitir();
        return;
      }

      const verificacion = await verificarGuiaSiAplica(link, esperado?.rif, esperado?.nombre);
      if (verificacion && verificacion.resultado === 'mismatch') {
        stats.errores++;
        const errMsg = `[VERIFICACIÓN] ${verificacion.motivo}`;
        await anularGuiaBestEffort(guiaId);
        job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
        console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${errMsg}`);
        emitir();
        return;
      }

      console.log(`[${ts()}] [${job.id}] ${docRef}: Aprobando guía existente ID=${guiaId}...`);
      const aprRes = await withRetry(() =>
        apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`),
        { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') }
      );
      if (aprRes.ok) {
        stats.aprobadas++;
        stats.links.push({ link, serie, numero, guiaId });
        job.enviar({ type: 'progress', status: 'existe', docRef, guiaId });
        console.log(`[${ts()}] [${job.id}] ${docRef}: Guía aprobada`);
      } else {
        stats.errores++;
        const errMsg = `Aprobación: ${aprRes.data?.msg || aprRes.data?.error || ''}`;
        job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
        console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${errMsg}`);
      }
      emitir();
      return;
    }

    stats.errores++;
    const errMsg = genRes.data?.msg || genRes.data?.error || `HTTP ${genRes.status}`;
    job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
    console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${errMsg}`);
    emitir();
  } catch (e) {
    stats.errores++;
    job.enviar({ type: 'progress', status: 'error', docRef, error: e.message });
    console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${e.message}`);
    emitir();
  }
}

async function procesarJob(job) {
  const facturas = extraerPares(job.facturas);
  const total = facturas.length;
  if (total === 0) {
    job.enviar({ type: 'error', message: 'No se encontraron facturas válidas' });
    return;
  }

  console.log(`[${ts()}] [${job.id}] Iniciando ${total} facturas (concurrencia: ${job.concurrency}, serializada por lock)`);
  const stats = { total, generadas: 0, yaExistian: 0, aprobadas: 0, errores: 0, links: [] };
  let current = 0;
  let idx = 0;
  const inicioMs = Date.now();

  const emitir = () => {
    job.enviar({
      type: 'progress',
      current,
      total,
      okCount: stats.generadas + stats.yaExistian,
      errCount: stats.errores,
      elapsed: ((Date.now() - inicioMs) / 1000).toFixed(1),
    });
  };

  let mapaClientes = new Map();
  if (VERIFICAR_GUIA_EN_SICM) {
    try {
      const fr = await fetch(`${API_URL}/api/facturas/obtenerFacturasVentas?limit=2000`, { signal: AbortSignal.timeout(30000) });
      if (fr.ok) {
        const fd = await fr.json();
        for (const f of (fd.facturas || [])) {
          mapaClientes.set(`${f.numSerie}-${f.numFactura}`, { rif: f.cliente?.rifCliente || '', nombre: f.cliente?.razonSocial || '' });
        }
        console.log(`[${ts()}] [${job.id}] Mapa de clientes: ${mapaClientes.size} facturas`);
      }
    } catch (err) {
      console.warn(`[${ts()}] [${job.id}] Mapa de clientes no disponible: ${err.message} — verificación omitida (fail-open)`);
    }
  }

  async function procesarUna() {
    let primerIteracion = true;
    while (idx < total) {
      if (!primerIteracion && DELAY_BETWEEN_GUIAS_MS > 0) {
        await new Promise(r => setTimeout(r, DELAY_BETWEEN_GUIAS_MS));
      }
      primerIteracion = false;

      const { serie, numero } = facturas[idx++];
      const docRef = `${serie}-${numero}`;
      current++;

      await conLockGuia(db, () =>
        procesarFacturaManual(job, stats, docRef, serie, numero, obtenerEsperadoManual(mapaClientes, serie, numero))
      );
    }
  }

  const workers = Array.from({ length: Math.min(job.concurrency, total) }, () => procesarUna());
  await Promise.all(workers);

  job.links = stats.links;
  job._stats = { ...stats, elapsed: ((Date.now() - inicioMs) / 1000).toFixed(1) };
}
```

- [ ] **Step 2: Verificar sintaxis**

Run: `node --check servicio-guias.mjs`
Expected: sin salida, exit 0.

- [ ] **Step 3: Commit**

```bash
git add servicio-guias.mjs
git commit -m "feat: serialize manual batch guide generation with lock and verify before approve"
```

---

### Task 6: `batch-guias.mjs` — reuso de PDF local, verificación, PDF combinado por defecto

**Files:**
- Modify: `batch-guias.mjs` (archivo completo — reemplazo total)

**Interfaces:**
- Consumes: `conLockGuia` (Task 1), `verificarGuiaEnSicm` (Task 3), `sicmHtmlToPdf`/`generarCombinadoLocal` (Task 2).
- Produces: comportamiento — reusa facturas con `guia_id`+`pdf_listo=1`+archivo existente; genera+verifica+aprueba bajo lock; registra PDF local en DB; combinado siempre (salvo `--no-combine`).

- [ ] **Step 1: Reemplazar `batch-guias.mjs` completo**

```js
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { conLockGuia } from './lock-guia.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

const args = parseArgs({
  options: {
    'api-url': { type: 'string', default: 'http://192.168.0.14:3020' },
    'concurrency': { type: 'string', default: '2' },
    'generate-only': { type: 'boolean', default: false },
    'no-open': { type: 'boolean', default: false },
    'no-combine': { type: 'boolean', default: false },
    'file': { type: 'string' },
    'combine-pdf': { type: 'boolean', default: false },
    'output-dir': { type: 'string' },
    'delay': { type: 'string', default: '500' },
  },
  allowPositionals: true,
});

const API_URL = args.values['api-url'].replace(/\/$/, '');
const CONCURRENCY = parseInt(args.values['concurrency']) || 2;
const GENERATE_ONLY = args.values['generate-only'];
const NO_OPEN = args.values['no-open'];
const NO_COMBINE = args.values['no-combine'];
const OUTPUT_DIR = args.values['output-dir'] ? join(process.cwd(), args.values['output-dir']) : join(__dirname, 'output');
const DELAY_MS = parseInt(args.values['delay']) || 500;

const DB_DIR = join(__dirname, 'data');
const DB_PATH = join(DB_DIR, 'facturas.db');
mkdirSync(DB_DIR, { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

const withRetry = async (fn, { maxAttempts = 3, baseDelay = 2000, isRetryable = () => true } = {}) => {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxAttempts || !isRetryable(err)) throw err;
      const delay = baseDelay * Math.pow(2, attempt - 1);
      process.stdout.write(`\n  (retry ${attempt}/${maxAttempts} in ${delay}ms — ${err.message})\n`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
};

function extraerPares(lista) {
  const pares = [];
  for (const token of lista) {
    const partes = token.split(/[,\s;]+/).filter(Boolean);
    for (const p of partes) {
      const m = p.match(/^([A-Za-z0-9]+)-(\d+)$/);
      if (m) pares.push({ serie: m[1].toUpperCase(), numero: m[2] });
    }
  }
  return pares;
}

function leerStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
  });
}

async function parsearFacturas() {
  let pares = [];

  if (args.positionals.length > 0) {
    pares.push(...extraerPares(args.positionals));
  }

  if (args.values['file']) {
    const content = readFileSync(args.values['file'], 'utf-8');
    pares.push(...extraerPares(content.split(/\r?\n/)));
  }

  const stdinData = await leerStdin();
  if (stdinData) {
    pares.push(...extraerPares(stdinData.split(/\r?\n/)));
  }

  const seen = new Set();
  return pares.filter((p) => {
    const key = `${p.serie}-${p.numero}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function apiPost(path) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await res.json();
  return { ok: res.ok, status: res.status, data };
}

function abrirUrl(url) {
  const cmd = process.platform === 'win32' ? 'powershell' : 'xdg-open';
  const argsArr = process.platform === 'win32' ? ['Start-Process', url] : [url];
  spawn(cmd, argsArr, { detached: true, stdio: 'ignore' }).unref();
}

async function verificarGuiaSiAplica(link, esperado) {
  if (!esperado || !esperado.rif) {
    return { resultado: 'no_verificable', motivo: 'Sin datos esperados de la factura' };
  }
  try {
    const { verificarGuiaEnSicm } = await import('./verificar-guia.mjs');
    return await verificarGuiaEnSicm({ link, rifEsperado: esperado.rif, nombreEsperado: esperado.nombre });
  } catch (err) {
    return { resultado: 'no_verificable', motivo: err.message };
  }
}

async function anularGuiaBestEffort(guiaId) {
  try {
    const r = await fetch(`${API_URL}/api/guia/anular?idGuia=${encodeURIComponent(guiaId)}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
    if (!r.ok) process.stdout.write(`\n  (anulación best-effort: HTTP ${r.status})\n`);
  } catch (e) {
    process.stdout.write(`\n  (anulación best-effort falló: ${e.message})\n`);
  }
}

async function registrarPdfLocal({ key, guiaId, link, docRef }, stats) {
  const [serie, numero] = key.split('-');
  const pdfPath = join(OUTPUT_DIR, 'pdfs', `${key}.pdf`);
  try {
    const { sicmHtmlToPdf } = await import('./pdf-utils.mjs');
    await sicmHtmlToPdf(link, pdfPath);
    db.prepare(`
      INSERT OR REPLACE INTO facturas (key, serie, numero, fecha, cliente, rif, guia_id, link_sicm, estatus_guia, pdf_path, pdf_listo, creada, actualizada)
      VALUES (@key, @serie, @numero, @fecha, @cliente, @rif, @guia_id, @link_sicm, 'aprobada', @pdf_path, 1, @creada, @actualizada)
    `).run({
      key, serie, numero, fecha: null, cliente: null, rif: null,
      guia_id: guiaId, link_sicm: link, pdf_path: pdfPath,
      creada: new Date().toISOString(), actualizada: new Date().toISOString(),
    });
    stats.pdfs.push({ pdfPath, link, ref: docRef });
    console.log(`      PDF local: ${pdfPath}`);
  } catch (err) {
    stats.errores.push({ docRef, error: `PDF local: ${err.message}` });
    console.warn(`      PDF local fallido: ${err.message}`);
  }
}

async function procesarFactura({ serie, numero }, stats, mapaClientes) {
  const docRef = `${serie}-${numero}`;
  const key = docRef;

  const fila = db.prepare('SELECT guia_id, link_sicm, pdf_path, pdf_listo FROM facturas WHERE key = ?').get(key);
  if (fila && fila.guia_id && fila.pdf_listo === 1 && fila.pdf_path && existsSync(fila.pdf_path)) {
    stats.yaExistian++;
    stats.pdfs.push({ pdfPath: fila.pdf_path, link: fila.link_sicm, label: docRef });
    console.log(`  → ${docRef}: REUSADA (guía ${fila.guia_id} + PDF local)`);
    return;
  }

  process.stdout.write(`  → ${docRef}: generando... `);
  const esperado = mapaClientes.get(key) || null;
  let resultado = null;

  await conLockGuia(db, async () => {
    const genRes = await withRetry(() =>
      apiPost(`/api/guia/generar?serie=${encodeURIComponent(serie)}&numero=${encodeURIComponent(numero)}&tipoDoc=F`),
      { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') || err.message?.includes('502') }
    );

    if (genRes.ok) {
      const guiaId = genRes.data.guia;
      const link = genRes.data.link;
      stats.generadas++;
      console.log(`OK  ID=${guiaId}`);

      if (GENERATE_ONLY) {
        stats.links.push(link);
        return;
      }

      const verificacion = await verificarGuiaSiAplica(link, esperado);
      if (verificacion.resultado === 'mismatch') {
        stats.errores.push({ docRef, error: `[VERIFICACIÓN] ${verificacion.motivo}` });
        console.log(`ERR VERIFICACIÓN: ${verificacion.motivo}`);
        await anularGuiaBestEffort(guiaId);
        return;
      }

      process.stdout.write(`    → ${docRef}: aprobando... `);
      const aprRes = await withRetry(() =>
        apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`),
        { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') }
      );
      if (aprRes.ok) {
        stats.aprobadas++;
        stats.links.push(link);
        resultado = { guiaId, link };
        console.log('OK');
      } else {
        const errMsg = aprRes.data?.msg || aprRes.data?.error || `HTTP ${aprRes.status}`;
        stats.errores.push({ docRef, error: `Aprobación: ${errMsg}` });
        console.log(`ERR ${errMsg}`);
      }
      return;
    }

    if (genRes.status === 400 && genRes.data.msg === 'Guia ya existe') {
      const guiaExistente = genRes.data.guia?.guiaObtenida;
      if (!guiaExistente) {
        stats.errores.push({ docRef, error: 'Guia ya existe (sin datos)' });
        console.log('ERR sin datos');
        return;
      }

      const guiaId = guiaExistente.NUMGUIASICM;
      const link = guiaExistente.RESPUESTASICM || `http://sicm.gob.ve/g_4cguia.php?id_guia=${guiaId}`;
      stats.yaExistian++;
      const estado = guiaExistente.ESTATUS;
      console.log(`EXISTE ID=${guiaId} estado=${estado}`);

      if (estado === 'Aprobada') {
        stats.aprobadas++;
        stats.links.push(link);
        resultado = { guiaId, link };
        return;
      }

      if (GENERATE_ONLY) {
        stats.links.push(link);
        return;
      }

      const verificacion = await verificarGuiaSiAplica(link, esperado);
      if (verificacion.resultado === 'mismatch') {
        stats.errores.push({ docRef, error: `[VERIFICACIÓN] ${verificacion.motivo}` });
        console.log(`ERR VERIFICACIÓN: ${verificacion.motivo}`);
        await anularGuiaBestEffort(guiaId);
        return;
      }

      process.stdout.write(`    → ${docRef}: aprobando... `);
      const aprRes = await withRetry(() =>
        apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`),
        { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') }
      );
      if (aprRes.ok) {
        stats.aprobadas++;
        stats.links.push(link);
        resultado = { guiaId, link };
        console.log('OK');
      } else {
        const errMsg = aprRes.data?.msg || aprRes.data?.error || `HTTP ${aprRes.status}`;
        stats.errores.push({ docRef, error: `Aprobación: ${errMsg}` });
        console.log(`ERR ${errMsg}`);
      }
      return;
    }

    const errMsg = genRes.data?.msg || genRes.data?.error || `HTTP ${genRes.status}`;
    stats.errores.push({ docRef, error: errMsg });
    console.log(`ERR ${errMsg}`);
  });

  if (resultado) {
    await registrarPdfLocal({ key, guiaId: resultado.guiaId, link: resultado.link, docRef }, stats);
  }
}

async function processQueue(facturas, concurrency, mapaClientes) {
  const stats = { generadas: 0, yaExistian: 0, aprobadas: 0, errores: [], links: [], pdfs: [] };
  let idx = 0;

  async function worker() {
    let primera = true;
    while (idx < facturas.length) {
      if (!primera && DELAY_MS > 0) {
        await new Promise(r => setTimeout(r, DELAY_MS));
      }
      primera = false;
      const factura = facturas[idx++];
      await procesarFactura(factura, stats, mapaClientes);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, facturas.length) }, () => worker());
  await Promise.all(workers);

  return stats;
}

function mostrarResumen(stats, inicioMs, pdfPath) {
  const elapsed = ((Date.now() - inicioMs) / 1000).toFixed(1);
  console.log('');
  console.log('═══════════════════════════════════════');
  console.log('  RESUMEN');
  console.log(`  ${stats.generadas} guías generadas`);
  if (stats.yaExistian > 0) console.log(`  ${stats.yaExistian} ya existían`);
  console.log(`  ${stats.aprobadas} guías aprobadas`);
  if (stats.errores.length > 0) {
    console.log(`  ${stats.errores.length} errores:`);
    for (const e of stats.errores) {
      console.log(`    ${e.docRef}: ${e.error}`);
    }
  }
  console.log(`  Tiempo: ${elapsed}s`);
  console.log(`  ${stats.links.length} guías generadas`);
  if (pdfPath) {
    console.log(`  PDF combinado: ${pdfPath}`);
  }
  if (stats.links.length > 0 && !pdfPath) {
    console.log('');
    console.log('  ENLACES SICM:');
    for (const l of stats.links) {
      const url = typeof l === 'string' ? l : l.link;
      console.log(`    ${url}`);
    }
  }
  console.log('═══════════════════════════════════════');
}

async function main() {
  const facturas = await parsearFacturas();

  if (facturas.length === 0) {
    console.error('Uso: node batch-guias.mjs SERIE-NUMERO [SERIE-NUMERO...]');
    console.error('       echo "A-12345,B-67890" | node batch-guias.mjs');
    console.error('       node batch-guias.mjs --file lista.txt');
    console.error('');
    console.error('  Opciones:');
    console.error('    --api-url <url>        URL del API (default: http://192.168.0.14:3020)');
    console.error('    --concurrency <n>      Workers (la generación es serial por lock)');
    console.error('    --generate-only        Solo generar, no aprobar');
    console.error('    --no-open              No abrir navegador al final');
    console.error('    --no-combine           No generar el PDF combinado');
    console.error('    --file <path>          Leer facturas de un archivo');
    console.error('    --combine-pdf          Obsoleto: el combinado ahora es por defecto');
    console.error('    --output-dir <path>    Directorio para PDFs (default: ./output junto al script)');
    console.error('    --delay <ms>           Delay entre facturas en ms (default: 500)');
    process.exit(1);
  }

  console.log(`Procesando ${facturas.length} facturas (workers: ${CONCURRENCY}, generación serial)`);
  console.log(`API: ${API_URL}`);
  console.log('');

  let mapaClientes = new Map();
  try {
    const fr = await fetch(`${API_URL}/api/facturas/obtenerFacturasVentas?limit=2000`, { signal: AbortSignal.timeout(30000) });
    if (fr.ok) {
      const fd = await fr.json();
      for (const f of (fd.facturas || [])) {
        mapaClientes.set(`${f.numSerie}-${f.numFactura}`, { rif: f.cliente?.rifCliente || '', nombre: f.cliente?.razonSocial || '' });
      }
      console.log(`Mapa de clientes: ${mapaClientes.size} facturas`);
    }
  } catch (err) {
    console.warn(`Mapa de clientes no disponible: ${err.message} — verificación omitida (fail-open)`);
  }

  const inicioMs = Date.now();
  const stats = await processQueue(facturas, CONCURRENCY, mapaClientes);

  let pdfPath = null;

  if (!NO_COMBINE && stats.pdfs.length > 0) {
    console.log('');
    console.log('Generando PDF combinado...');
    try {
      const { generarCombinadoLocal } = await import('./pdf-utils.mjs');
      const result = await generarCombinadoLocal(stats.pdfs, OUTPUT_DIR);
      pdfPath = result.path;
      if (result.failed > 0) {
        console.warn(`  ${result.failed} guía(s) omitida(s) por PDF no disponible`);
      }
    } catch (err) {
      console.error(`Error generando PDF combinado: ${err.message}`);
    }
  }

  mostrarResumen(stats, inicioMs, pdfPath);

  if (pdfPath) {
    if (!NO_OPEN) {
      console.log(`Abriendo PDF combinado...`);
      abrirUrl(pdfPath);
    }
  } else if (stats.links.length > 0 && !NO_OPEN) {
    console.log('Abriendo PDFs en el navegador...');
    for (const link of stats.links) {
      abrirUrl(link);
    }
  }

  if (stats.errores.length > 0) process.exit(1);
}

main();
```

- [ ] **Step 2: Verificar sintaxis**

Run: `node --check batch-guias.mjs`
Expected: sin salida, exit 0.

- [ ] **Step 3: Commit**

```bash
git add batch-guias.mjs
git commit -m "feat: reuse local guide PDFs, verify before approve, combined PDF by default in batch CLI"
```

---

### Task 7: Verificación final e integración

**Files:**
- N/A (solo verificación)

- [ ] **Step 1: Sintaxis de todos los archivos**

Run: `node --check lock-guia.mjs; node --check pdf-utils.mjs; node --check verificar-guia.mjs; node --check servicio-guias.mjs; node --check batch-guias.mjs`
Expected: todas exit 0 sin salida.

- [ ] **Step 2: Probar el lock de nuevo tras la integración**

Run: `node -e "import('./lock-guia.mjs').then(async m => { const Database = (await import('better-sqlite3')).default; const db = new Database('data/facturas.db'); db.pragma('journal_mode = WAL'); const t0 = Date.now(); await Promise.all([1,2,3].map(i => m.conLockGuia(db, () => new Promise(r => setTimeout(r, 300))))); console.log('duración ms:', Date.now() - t0, '(>= 900)'); db.close(); })"`
Expected: `duración ms >= 900` (serialización demostrada contra el mismo `data/facturas.db` del servicio).

- [ ] **Step 3: Arrancar el servicio y verificar arranque limpio**

Run: `node servicio-guias.mjs` con timeout 15s (se matará por timeout; evaluar la salida)
Expected: logs de arranque sin errores: `[config] Cargada: ... verificar=true`, `Servidor en http://localhost:9001` (o similar), sin excepciones de `lock-guia`.

- [ ] **Step 4: QA manual del usuario (documentado en AGENTS.md no — en el resumen final)**

Pasos para el usuario (requieren red con acceso a `192.168.0.14:3020` y `sicm.gob.ve`):
1. **Lock contencioso**: arrancar servicio en polling y correr `node batch-guias.mjs ZAVF-XXXXXX` con 3 facturas pendientes a la vez → verificar en logs que nunca hay 2 guías en vuelo simultáneas (línea `[auto-guia]` no se solapa con `generando...` del CLI).
2. **Verificación**: generar 1 factura conocida → debe aprobarse (`Guía aprobada`). Una factura cuyo RIF esperado no exista en el mapa → `no_verificable` + aprobar con warning (fail-open).
3. **Reuso**: correr `batch-guias.mjs` dos veces con la misma factura → la segunda imprime `REUSADA` y NO llama al API.
4. **Combinado**: con mezcla de reusadas y nuevas → `output/guias-<ts>-<n>.pdf` con índice; `--no-combine` no genera PDF.
5. **Dashboard**: panel gear → toggle "Verificar cliente en SICM" persiste tras reinicio.

- [ ] **Step 5: Commit final del plan y estado**

```bash
git add docs/superpowers/plans/2026-07-31-guia-integridad-soap.md
git commit -m "docs: implementation plan for guide integrity (lock, verification, batch reuse)"
```

---
