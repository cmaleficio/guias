# Plan de Implementación: Dashboard Automático con Persistencia SQLite

**Fecha:** 2026-07-15
**Objetivo:** Agregar a `servicio-guias.mjs` un dashboard con polling automático a la API (192.168.0.14:3020), persistencia en SQLite, reintentos separados para guía (×10) y PDF (×10), y PDF caching en disco, sin modificar `API_FarmaPatria-ICG/`.

---

## Fase 0: Preparación

### Paso 0.1 — Instalar `better-sqlite3`

```bash
cd C:\Users\cmarffisis\code\fpatria
npm install better-sqlite3
```

Verificar compilación correcta. Agregar a `package.json` dependencies.

### Paso 0.2 — Actualizar `Dockerfile`

Agregar `python3 make g++` al `apt-get install` para compilar `better-sqlite3` en Linux:

```dockerfile
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libc6 \
    libcairo2 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libexpat1 \
    libfontconfig1 \
    libgcc-s1 \
    libgbm1 \
    libglib2.0-0 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libstdc++6 \
    libx11-6 \
    libx11-xcb1 \
    libxcb1 \
    libxcb-shm0 \
    libxcomposite1 \
    libxcursor1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxi6 \
    libxkbcommon0 \
    libxrandr2 \
    libxrender1 \
    libxshmfence1 \
    libxss1 \
    libxtst6 \
    python3 \
    make \
    g++ \
    xdg-utils \
    && rm -rf /var/lib/apt/lists/*
```

Reconstruir imagen.

### Paso 0.3 — Actualizar `AGENTS.md`

Agregar al final:

```
## Reglas

- **No modificar `API_FarmaPatria-ICG/` para nuevos desarrollos.** Todo nuevo feature va en `servicio-guias.mjs`, `pdf-utils.mjs` o nuevos archivos en la raíz. El API Express es de solo lectura.
```

---

## Fase 1: SQLite + persistencia (servicio-guias.mjs)

### Paso 1.1 — Inicializar SQLite al arrancar

```js
import Database from 'better-sqlite3';

const DB_DIR = path.join(__dirname, 'data');
const dbPath = path.join(DB_DIR, 'facturas.db');

await mkdir(DB_DIR, { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS facturas (
    key             TEXT PRIMARY KEY,
    serie           TEXT NOT NULL,
    numero          INTEGER NOT NULL,
    fecha           TEXT,
    cliente         TEXT,
    rif             TEXT,
    guia_id         INTEGER,
    link_sicm       TEXT,
    estatus_guia    TEXT DEFAULT 'pendiente',
    intentos_guia   INTEGER DEFAULT 0,
    max_intentos_guia INTEGER DEFAULT 10,
    ultimo_error_guia TEXT,
    pdf_path        TEXT,
    pdf_listo       INTEGER DEFAULT 0,
    intentos_pdf    INTEGER DEFAULT 0,
    max_intentos_pdf INTEGER DEFAULT 10,
    ultimo_error_pdf TEXT,
    creada          TEXT,
    actualizada     TEXT
  )
`);
```

### Paso 1.2 — Funciones helper SQLite

- `dbUpsertFactura(key, data)` — INSERT OR REPLACE
- `dbGetFactura(key)` — SELECT por key
- `dbGetFacturasPendientesGuia()` — WHERE estatus_guia = 'pendiente' AND intentos_guia < max_intentos_guia
- `dbGetFacturasPendientesPdf()` — WHERE estatus_guia IN ('generada','aprobada') AND pdf_listo = 0 AND intentos_pdf < max_intentos_pdf
- `dbGetAllFacturas(filtros)` — SELECT * con filtros opcionales (estado, búsqueda)
- `dbGetStats()` — SELECT COUNT, GROUP BY estatus_guia
- `dbUpdateEstadoGuia(key, estado, intentos, error)` — UPDATE estatus_guia
- `dbUpdateGuiaCreada(key, guiaId, link)` — SET guia_id, link_sicm, estatus_guia = 'generada', intentos_guia = 0
- `dbUpdatePdfListo(key, pdfPath)` — SET pdf_listo = 1, pdf_path, intentos_pdf = 0
- `dbUpdateErrorPdf(key, error, intentos)` — SET ultimo_error_pdf, intentos_pdf
- `dbResetearIntentos(key, tipo)` — SET intentos_guia = 0, estatus_guia = 'pendiente' (o intentos_pdf = 0)

---

## Fase 2: Polling loop (servicio-guias.mjs)

### Paso 2.1 — Intervalo de polling

```js
const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL) || 10000;

async function pollFacturas() {
  try {
    // 1. FETCH facturas del API
    const facturasRes = await fetch(
      `${API_URL}/api/facturas/obtenerFacturasVentas?limit=200`
    );
    const facturasData = await facturasRes.json();
    const facturas = facturasData.facturas || [];

    // 2. FETCH guías del API
    const guiasRes = await fetch(`${API_URL}/api/guia/listar?limit=500`);
    const guiasData = await guiasRes.json();
    const guias = guiasData.guias || [];

    // 3. Mergear cada factura contra guías
    for (const f of facturas) {
      const key = `${f.numSerie}-${f.numFactura}`;
      const guiaMatch = guias.find(g =>
        g.SERIEFAC === f.numSerie && String(g.NUMFAC) === String(f.numFactura)
      );

      const existing = dbGetFactura(key);
      if (!existing) {
        // Nueva factura → insertar
        dbUpsertFactura(key, {
          serie: f.numSerie,
          numero: f.numFactura,
          fecha: f.fecha,
          cliente: f.cliente?.razonSocial || '',
          rif: f.cliente?.rifCliente || '',
          guia_id: guiaMatch?.NUMGUIASICM || null,
          link_sicm: guiaMatch?.RESPUESTASICM || null,
          estatus_guia: guiaMatch?.ESTATUS || 'pendiente',
          creada: new Date().toISOString(),
          actualizada: new Date().toISOString(),
        });
      } else if (guiaMatch && !existing.guia_id) {
        // Ya existía en DB pero sin guía → actualizar si ahora apareció
        dbUpdateGuiaCreada(key, guiaMatch.NUMGUIASICM, guiaMatch.RESPUESTASICM);
        if (guiaMatch.ESTATUS === 'Aprobada') {
          db.exec(`UPDATE facturas SET estatus_guia = 'aprobada' WHERE key = ?`, [key]);
        }
      }
    }

    // 4. Procesar pendientes de guía (concurrencia limitada)
    const pendientesGuia = dbGetFacturasPendientesGuia();
    for (const f of pendientesGuia) {
      programarProcesamientoGuia(f);
    }

    // 5. Procesar pendientes de PDF (concurrencia limitada)
    const pendientesPdf = dbGetFacturasPendientesPdf();
    for (const f of pendientesPdf) {
      programarProcesamientoPdf(f);
    }

  } catch (err) {
    console.error(`[${ts()}] [poll] Error: ${err.message}`);
  }
}

setInterval(pollFacturas, POLL_INTERVAL);
pollFacturas(); // Primer tick inmediato
```

### Paso 2.2 — Semáforo de concurrencia

```js
const MAX_CONCURRENT_GUIAS = 3;
const MAX_CONCURRENT_PDFS = 2;
let activeGuias = 0;
let activePdfs = 0;
const guiaQueue = [];
const pdfQueue = [];

function programarProcesamientoGuia(entry) {
  if (activeGuias < MAX_CONCURRENT_GUIAS) {
    activeGuias++;
    procesarGuia(entry).finally(() => {
      activeGuias--;
      if (guiaQueue.length > 0) programarProcesamientoGuia(guiaQueue.shift());
    });
  } else {
    guiaQueue.push(entry);
  }
}

function programarProcesamientoPdf(entry) {
  if (activePdfs < MAX_CONCURRENT_PDFS) {
    activePdfs++;
    procesarPdf(entry).finally(() => {
      activePdfs--;
      if (pdfQueue.length > 0) programarProcesamientoPdf(pdfQueue.shift());
    });
  } else {
    pdfQueue.push(entry);
  }
}
```

---

## Fase 3: Procesamiento con reintentos (servicio-guias.mjs)

### Paso 3.1 — `procesarGuia(entry)`

```js
async function procesarGuia(entry) {
  const key = entry.key;
  const intentoActual = entry.intentos_guia + 1;

  console.log(`[${ts()}] [auto] ${key}: Generando guía (intento ${intentoActual}/${entry.max_intentos_guia})...`);
  db.exec(`UPDATE facturas SET estatus_guia = 'generando', intentos_guia = ?, actualizada = ? WHERE key = ?`, [
    intentoActual, new Date().toISOString(), key
  ]);

  try {
    const res = await fetch(
      `${API_URL}/api/guia/generar?serie=${encodeURIComponent(entry.serie)}&numero=${encodeURIComponent(entry.numero)}&tipoDoc=F`,
      { method: 'POST', signal: AbortSignal.timeout(30000) }
    );
    const data = await res.json();

    if (res.ok) {
      // Guía creada exitosamente
      const guiaId = data.guia;
      const link = data.link;
      db.exec(`UPDATE facturas SET guia_id = ?, link_sicm = ?, estatus_guia = 'generada', intentos_guia = 0, ultimo_error_guia = NULL WHERE key = ?`, [
        guiaId, link, key
      ]);
      console.log(`[${ts()}] [auto] ${key}: Guía creada ID=${guiaId}`);

      // Auto-aprobar
      try {
        await fetch(`${API_URL}/api/guia/aprobar?idGuia=${guiaId}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
        db.exec(`UPDATE facturas SET estatus_guia = 'aprobada' WHERE key = ?`, [key]);
        console.log(`[${ts()}] [auto] ${key}: Guía aprobada`);
      } catch (aprErr) {
        console.warn(`[${ts()}] [auto] ${key}: Aprobación falló — ${aprErr.message}`);
        // La guía queda como 'generada', el link_sicm ya se guardó
      }

      // Programar generación de PDF
      const entryActualizado = dbGetFactura(key);
      programarProcesamientoPdf(entryActualizado);
    }
    else if (res.status === 400 && data.msg === 'Guia ya existe') {
      const existente = data.guia?.guiaObtenida;
      if (existente) {
        db.exec(`UPDATE facturas SET guia_id = ?, link_sicm = ?, estatus_guia = ?, intentos_guia = 0, ultimo_error_guia = NULL WHERE key = ?`, [
          existente.NUMGUIASICM, existente.RESPUESTASICM,
          existente.ESTATUS === 'Aprobada' ? 'aprobada' : 'generada', key
        ]);
        console.log(`[${ts()}] [auto] ${key}: Ya existe ID=${existente.NUMGUIASICM} estado=${existente.ESTATUS}`);
        const entryActualizado = dbGetFactura(key);
        programarProcesamientoPdf(entryActualizado);
      } else {
        throw new Error('Guia ya existe (sin datos)');
      }
    }
    else {
      // Error controlable
      const errMsg = data.msg || data.error || `HTTP ${res.status}`;
      throw new Error(errMsg);
    }
  } catch (err) {
    db.exec(`UPDATE facturas SET ultimo_error_guia = ?, actualizada = ? WHERE key = ?`, [
      err.message, new Date().toISOString(), key
    ]);
    console.error(`[${ts()}] [auto] ${key}: ${err.message} (intento ${intentoActual}/${entry.max_intentos_guia})`);

    if (intentoActual >= entry.max_intentos_guia) {
      db.exec(`UPDATE facturas SET estatus_guia = 'error_guia' WHERE key = ?`, [key]);
      console.error(`[${ts()}] [auto] ${key}: ERROR DEFINITIVO — ${err.message}`);
    }
    // Si no, queda 'pendiente' → el próximo ciclo lo retoma
  }
}
```

### Paso 3.2 — `procesarPdf(entry)`

```js
async function procesarPdf(entry) {
  const key = entry.key;
  if (!entry.link_sicm) return;

  const intentoActual = entry.intentos_pdf + 1;
  console.log(`[${ts()}] [auto] ${key}: Generando PDF (intento ${intentoActual}/${entry.max_intentos_pdf})...`);

  const pdfDir = path.join(OUTPUT_DIR, 'pdfs');
  await mkdir(pdfDir, { recursive: true });
  const pdfPath = path.join(pdfDir, `${key}.pdf`);

  try {
    const { sicmHtmlToPdf } = await import('./pdf-utils.mjs');
    await sicmHtmlToPdf(entry.link_sicm, pdfPath);
    db.exec(`UPDATE facturas SET pdf_path = ?, pdf_listo = 1, intentos_pdf = 0, ultimo_error_pdf = NULL WHERE key = ?`, [
      pdfPath, key
    ]);
    console.log(`[${ts()}] [auto] ${key}: PDF generado: ${pdfPath}`);
  } catch (err) {
    db.exec(`UPDATE facturas SET ultimo_error_pdf = ?, intentos_pdf = ?, actualizada = ? WHERE key = ?`, [
      err.message, intentoActual, new Date().toISOString(), key
    ]);
    console.warn(`[${ts()}] [auto] ${key}: PDF intento ${intentoActual}/${entry.max_intentos_pdf} falló — ${err.message}`);

    if (intentoActual >= entry.max_intentos_pdf) {
      console.warn(`[${ts()}] [auto] ${key}: PDF ERROR DEFINITIVO — link SICM disponible manualmente`);
    }
    // Si no, el próximo ciclo lo retoma
  }
}
```

---

## Fase 4: Nuevos endpoints HTTP (servicio-guias.mjs)

Agregar al `createServer` antes del bloque 404:

| Método | Ruta | Handler | Descripción |
|--------|------|---------|-------------|
| GET | `/dashboard` | `servirDashboard(res)` | HTML del dashboard |
| GET | `/api/dashboard/facturas` | `handleGetFacturas(res, url)` | JSON con todas las facturas (filtros por query params) |
| GET | `/api/dashboard/stats` | `handleGetStats(res)` | JSON con counts por estado |
| POST | `/api/dashboard/reintentar` | `handleReintentar(req, res)` | Recibe `{ key, tipo }`, resetea intentos |
| POST | `/api/dashboard/reintentar-todos` | `handleReintentarTodos(res)` | Resetea todas en estado error |
| POST | `/api/dashboard/generar-manual` | `handleGenerarManual(req, res)` | Recibe `{ facturas: ["A-1", ...] }`, inserta/actualiza como pendiente |
| GET | `/api/dashboard/pdf/:key.pdf` | `handleGetPdf(res, key)` | Sirve `output/pdfs/:key.pdf` |
| POST | `/api/dashboard/combinar` | `handleCombinar(req, res)` | Recibe `{ keys: ["A-1", ...] }`, combina PDFs con pdf-lib |

### Paso 4.1 — `servirDashboard(res)`

Responde con HTML embebido que contiene:
- Misma barra SICM (reusa css)
- Selector de filtro de estado (Todas, Pendientes, Con guía, Error guía, Error PDF)
- Input de búsqueda
- Tabla con polling cada 5s a `/api/dashboard/facturas`
- Botones de acción

### Paso 4.2 — `handleGetFacturas(res, url)`

Lee query params `estado`, `q` y devuelve JSON con las facturas filtradas desde SQLite.

Respuesta:
```json
{
  "total": 120,
  "stats": {
    "pendiente": 8,
    "generando": 2,
    "generada": 5,
    "aprobada": 100,
    "error_guia": 3,
    "error_pdf": 2
  },
  "facturas": [
    {
      "key": "A-12345",
      "serie": "A",
      "numero": 12345,
      "fecha": "2026-07-14T00:00:00.000Z",
      "cliente": "FARMACIA X",
      "rif": "J-12345678-9",
      "guia_id": 98765,
      "link_sicm": "http://sicm.gob.ve/g_4cguia.php?id_guia=98765",
      "estatus_guia": "aprobada",
      "intentos_guia": 0,
      "max_intentos_guia": 10,
      "ultimo_error_guia": null,
      "pdf_path": "output/pdfs/A-12345.pdf",
      "pdf_listo": 1,
      "intentos_pdf": 0,
      "max_intentos_pdf": 10,
      "ultimo_error_pdf": null,
      "creada": "...",
      "actualizada": "..."
    }
  ]
}
```

### Paso 4.3 — Handlers de acción

**`handleReintentar(req, res)`**
```js
const { key, tipo } = JSON.parse(body);
if (tipo === 'guia') {
  db.exec(`UPDATE facturas SET estatus_guia = 'pendiente', intentos_guia = 0, ultimo_error_guia = NULL WHERE key = ?`, [key]);
} else if (tipo === 'pdf') {
  db.exec(`UPDATE facturas SET intentos_pdf = 0, ultimo_error_pdf = NULL WHERE key = ?`, [key]);
}
res.end(JSON.stringify({ ok: true }));
```

**`handleReintentarTodos(res)`**
```js
db.exec(`UPDATE facturas SET estatus_guia = 'pendiente', intentos_guia = 0, ultimo_error_guia = NULL WHERE estatus_guia = 'error_guia'`);
db.exec(`UPDATE facturas SET intentos_pdf = 0, ultimo_error_pdf = NULL WHERE pdf_listo = 0 AND intentos_pdf >= max_intentos_pdf`);
res.end(JSON.stringify({ ok: true }));
```

**`handleGenerarManual(req, res)`**
```js
const { facturas } = JSON.parse(body);
for (const key of facturas) {
  const [serie, numero] = key.split('-');
  db.exec(`INSERT OR IGNORE INTO facturas (key, serie, numero, estatus_guia, creada, actualizada) VALUES (?, ?, ?, 'pendiente', ?, ?)`, [
    key, serie, parseInt(numero), new Date().toISOString(), new Date().toISOString()
  ]);
}
res.end(JSON.stringify({ ok: true }));
```

**`handleCombinar(req, res)`**
```js
const { keys } = JSON.parse(body);
const pdfPaths = [];
for (const key of keys) {
  const pdfPath = path.join(OUTPUT_DIR, 'pdfs', `${key}.pdf`);
  if (fs.existsSync(pdfPath)) {
    pdfPaths.push(pdfPath);
  } else {
    res.writeHead(400);
    res.end(JSON.stringify({ error: `PDF no encontrado: ${key}`, key }));
    return;
  }
}
const { combinarPdfs } = await import('./pdf-utils.mjs');
const timestamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 14);
const outputPath = path.join(OUTPUT_DIR, `guias-${timestamp}-${pdfPaths.length}.pdf`);
await combinarPdfs(pdfs, outputPath);
res.end(JSON.stringify({ path: `/output/${path.basename(outputPath)}` }));
```

---

## Fase 5: Dashboard HTML/JS (servicio-guias.mjs)

### Paso 5.1 — `servirDashboard(res)`

HTML embebido (Vanilla JS + CSS embebido, sin CDN). Incluye:

```html
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Dashboard — Guías SICM</title>
  <style>
    /* Reutilizar los mismos estilos base de servirHtml,
       más estilos específicos para tabla, filtros, etc. */
  </style>
</head>
<body>
  <div class="card" style="max-width:1200px">
    <h1>Dashboard de Guías SICM</h1>

    <!-- Barra SICM -->
    <div class="sicm-bar">...</div>

    <!-- Filtros -->
    <div class="filtros">
      <select id="filtroEstado">
        <option value="">Todas</option>
        <option value="pendiente">Pendientes</option>
        <option value="generando">Generando</option>
        <option value="generada,aprobada">Con guía</option>
        <option value="error_guia">Error guía</option>
        <option value="error_pdf">Error PDF</option>
      </select>
      <input type="text" id="busqueda" placeholder="Buscar serie, número o cliente...">
    </div>

    <!-- Contadores -->
    <div class="counters" id="counters">
      Total: <span id="totalCount">0</span> ·
      Pendientes: <span id="pendienteCount">0</span> ·
      Errores guía: <span id="errorGuiaCount">0</span> ·
      PDFs: <span id="pdfCount">0</span>
    </div>

    <!-- Tabla -->
    <table id="tablaFacturas">
      <thead>
        <tr>
          <th><input type="checkbox" id="selectAll"></th>
          <th>Doc</th>
          <th>Fecha</th>
          <th>Cliente</th>
          <th>Guía</th>
          <th>PDF</th>
          <th>Acción</th>
        </tr>
      </thead>
      <tbody id="tbody"></tbody>
    </table>

    <!-- Botones de acción -->
    <div class="acciones">
      <button id="btnGenerar">⚡ Generar N pendientes</button>
      <button id="btnReintentarTodos">↻ Reintentar todos los errores</button>
      <button id="btnDescargarPDFs" disabled>📥 Descargar PDFs (0)</button>
      <button id="btnCombinar" disabled>📦 Combinar seleccionados en PDF</button>
    </div>

    <!-- Log -->
    <div class="log" id="log" style="display:none"></div>
  </div>

  <script>
    // Lógica del frontend
  </script>
</body>
</html>
```

### Paso 5.2 — Estados visuales en la tabla

| `estatus_guia` | `pdf_listo` | Badge guía | Badge PDF |
|---|---|---|---|
| `pendiente` | 0 | `⏳ Pendiente` (gris) | `─` |
| `generando` | 0 | `🔄 N/10` (azul) | `─` |
| `generada` | 0 | `✅ Gen` (verde) | `⏳ PDF` |
| `generada` | 1 | `✅ Gen` (verde) | `📄` (link) |
| `aprobada` | 0 | `✅ Apr` (verde oscuro) | `⏳ PDF` |
| `aprobada` | 1 | `✅ Apr` (verde oscuro) | `📄` (link) |
| `error_guia` | 0 | `❌ Error` (rojo, tooltip con mensaje) | `─` |
| `generada`/`aprobada` | 0 (intentos_pdf = 10) | `✅ Apr` | `❌ PDF` (rojo) |
| `anulada` | * | `🚫 Anulada` | `─` |

### Paso 5.3 — Botón de reintento manual

Por fila:
- Si `estatus_guia === 'error_guia'`: botón `[↻ Reintentar guía]`
- Si `estatus_guia !== 'pendiente'` y `estatus_guia !== 'generando'` y `pdf_listo === 0` y `intentos_pdf >= max_intentos_pdf`: botón `[↻ Reintentar PDF]`

Botón global `#btnReintentarTodos`:
- Resetea todas las facturas en estado `error_guia` a `pendiente`
- Resetea `intentos_pdf = 0` para todas con PDF fallido

### Paso 5.4 — Link SICM clickeable

- Si `link_sicm` existe: mostrar `🔗` como `<a href={link_sicm} target="_blank" rel="noopener">`
- Funciona siempre, incluso si PDF falló

### Paso 5.5 — Lógica JS del frontend

```js
// Polling cada 5s
async function cargarFacturas() {
  const params = new URLSearchParams();
  const estado = document.getElementById('filtroEstado').value;
  const q = document.getElementById('busqueda').value.trim();
  if (estado) params.set('estado', estado);
  if (q) params.set('q', q);

  const res = await fetch(`/api/dashboard/facturas?${params}`);
  const data = await res.json();
  renderizarTabla(data);
}

// Renderizar tabla
function renderizarTabla(data) {
  // Actualizar contadores
  // Vaciar tbody
  // Por cada factura, crear fila con:
  //   - checkbox
  //   - doc (link si guía existe)
  //   - fecha formateada
  //   - cliente
  //   - badge de guía con color
  //   - badge de PDF o link
  //   - botón de acción si aplica
}

// Checkboxes: seleccionar/deseleccionar
// Botones: POST a /api/dashboard/...
// Actualizar contadores de selección

setInterval(cargarFacturas, 5000);
cargarFacturas();
// Poll rápido inicial
```

---

## Fase 6: PDF caching y combine

### Paso 6.1 — Directorio de PDFs cacheados

```
output/
  pdfs/
    A-12345.pdf
    B-67890.pdf
```

Cada PDF individual se genera una vez y se reusa. El combine solo lee del disco.

### Paso 6.2 — Endpoint `POST /api/dashboard/combinar`

Recibe `{ keys: ["A-12345", "B-67890"] }`:
1. Verifica que todos los PDFs existan en `output/pdfs/`
2. Si falta alguno, devuelve 400 con los keys faltantes
3. Llama a `combinarPdfs()` de `pdf-utils.mjs`
4. Devuelve `{ path: "/output/guias-20260714-123456-2.pdf" }`

No usa Puppeteer en el combine — solo `pdf-lib`.

### Paso 6.3 — Endpoint `GET /api/dashboard/pdf/:key.pdf`

Sirve el archivo `output/pdfs/:key.pdf`. Si no existe, 404.

---

## Fase 7: Prueba y validación

### Paso 7.1 — Probar localmente

```bash
cd C:\Users\cmarffisis\code\fpatria
node servicio-guias.mjs
```

Abrir en browser:
- `http://localhost:9001/` → Generación Rápida (funciona como antes)
- `http://localhost:9001/dashboard` → Nuevo dashboard
- Verificar que aparecen facturas del API (si el API Express está corriendo en 192.168.0.14:3020)
- Verificar polling y estados en la tabla
- Verificar botones de acción y reintentos
- Verificar descarga de PDFs individuales y combinados

### Paso 7.2 — Reconstruir Docker

```bash
docker build -t fpatria-servicio-guias:latest .
docker stop fpatria-servicio-guias
docker rm fpatria-servicio-guias
docker run -d --name fpatria-servicio-guias --network host fpatria-servicio-guias:latest
```

### Paso 7.3 — Verificar compatibilidad

Verificar que todo lo existente sigue funcionando:
- `GET /` → Generación Rápida (HTML con textarea, botón Iniciar)
- `POST /start` + SSE → batch manual con eventos de progreso
- `GET /api/scim/status` → JSON con estado de SICM
- `GET /output/*` → servir archivos estáticos
- `GET /events?jobId=...` → SSE de jobs manuales
- `batch-guias.mjs` → CLI sigue funcionando

---

## Resumen de cambios por archivo

| Archivo | Cambio |
|---------|--------|
| `servicio-guias.mjs` | +SQLite init, +helpers DB, +polling loop, +procesarGuia, +procesarPdf, +8 endpoints nuevos, +dashboard HTML embebido (total ~500-600 líneas nuevas) |
| `pdf-utils.mjs` | Sin cambios |
| `package.json` | +`"better-sqlite3": "^11.x"` |
| `Dockerfile` | +`python3 make g++` en apt-get |
| `AGENTS.md` | +Regla: no tocar API_FarmaPatria-ICG |
| `API_FarmaPatria-ICG/` | Sin cambios |

---

## Orden de implementación

```
Paso 0.1: npm install better-sqlite3
Paso 0.2: Dockerfile + python3/make/g++
Paso 0.3: AGENTS.md
Paso 1.1: SQLite init + schema
Paso 1.2: Helpers DB (funciones)
Paso 2.1: Polling loop
Paso 2.2: Semáforo de concurrencia
Paso 3.1: procesarGuia con reintentos
Paso 3.2: procesarPdf con reintentos
Paso 4.1: servirDashboard HTML
Paso 4.2: handleGetFacturas
Paso 4.3: handleGetStats
Paso 4.4: handleReintentar + handleReintentarTodos
Paso 4.5: handleGenerarManual
Paso 4.6: handleCombinar + handleGetPdf
Paso 5.1: Dashboard HTML completo
Paso 5.2-5.5: Dashboard JS (frontend lógico)
Paso 7.1: Probar localmente
Paso 7.2: Reconstruir Docker
Paso 7.3: Verificar compatibilidad
```
