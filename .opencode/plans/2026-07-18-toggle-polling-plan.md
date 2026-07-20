# Toggle de Polling Automático — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a persistent on/off toggle for the automatic guide+PDF generation pipeline, controllable from the dashboard UI.

**Architecture:** SQLite `config` table stores the `polling_enabled` flag. The `pollFacturas()` function checks this flag at each cycle — when disabled, it still fetches and merges facturas from the API (so the DB stays up to date) but skips dispatching new guías and PDFs. In-flight work finishes naturally. A `GET`/`POST` endpoint pair exposes the state, and a toggle button in the dashboard header reflects and controls it in real time.

**Tech Stack:** Node.js, `better-sqlite3`, vanilla JS in the dashboard HTML template.

**File:** `servicio-guias.mjs` — all changes are in this single file.

---

## Task 1: SQLite config table + helpers

**Files:**
- Modify: `servicio-guias.mjs` (lines ~28-50, DB init section)

**What changes:**
- After the existing `CREATE TABLE IF NOT EXISTS facturas` block, create a `config` table if it doesn't exist.
- Add helper functions to get/set the `polling_enabled` flag.
- Initialize the default value (`true`) if no row exists.

- [ ] **Step 1: Add the config table creation**

After the `facturas` table DDL (line 50), add:

```js
db.exec(`
  CREATE TABLE IF NOT EXISTS config (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )
`);

db.prepare("INSERT OR IGNORE INTO config (key, value) VALUES ('polling_enabled', 'true')").run();
```

- [ ] **Step 2: Add helper functions**

After the `dbInsertFacturaPendiente` function (line ~143), add:

```js
const dbGetPollingEnabled = () => {
  const row = db.prepare("SELECT value FROM config WHERE key = 'polling_enabled'").get();
  return row ? row.value === 'true' : true;
};

const dbSetPollingEnabled = (enabled) => {
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('polling_enabled', ?)").run(enabled ? 'true' : 'false');
};
```

---

## Task 2: Guard in pollFacturas

**Files:**
- Modify: `servicio-guias.mjs` (`pollFacturas` function, line ~274)

**What changes:**
- The fetch+merge of facturas from the API always runs (DB stays current).
- The dispatch of guías and PDFs is skipped when polling is disabled.

- [ ] **Step 1: Add the guard before dispatch**

Inside `pollFacturas()`, after the merge loop ends (after the `for (const f of facturas)` block, around line 311) and before the guía dispatch (line 313), change:

```js
    const pendientesGuia = dbGetFacturasPendientesGuia();
```

to:

```js
    const pollingEnabled = dbGetPollingEnabled();

    const pendientesGuia = pollingEnabled ? dbGetFacturasPendientesGuia() : [];
```

And change (line 320):

```js
    const pendientesPdf = dbGetFacturasPendientesPdf();
```

to:

```js
    const pendientesPdf = pollingEnabled ? dbGetFacturasPendientesPdf() : [];
```

The merge loop runs unconditionally, but no new work is dispatched when disabled. In-flight work in the queues and active counters finishes naturally.

---

## Task 3: API endpoints for polling status

**Files:**
- Modify: `servicio-guias.mjs` (server request handler, line ~1194)

**What changes:**
- Add `GET /api/dashboard/polling` — returns `{ enabled, activeGuias, activePdfs, queueGuia: N, queuePdf: N }`.
- Add `POST /api/dashboard/polling` with `{ enabled: true/false }` — toggles and returns new state.

- [ ] **Step 1: Add GET endpoint**

After the `GET /api/dashboard/stats` block (line ~1209), add:

```js
  if (method === 'GET' && url.pathname === '/api/dashboard/polling') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({
      enabled: dbGetPollingEnabled(),
      activeGuias,
      activePdfs,
      queueGuia: guiaQueue.length,
      queuePdf: pdfQueue.length
    }));
    return;
  }
```

- [ ] **Step 2: Add POST endpoint**

After the GET endpoint above, add:

```js
  if (method === 'POST' && url.pathname === '/api/dashboard/polling') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { enabled } = JSON.parse(body);
        if (typeof enabled !== 'boolean') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'enabled must be boolean' }));
          return;
        }
        dbSetPollingEnabled(enabled);
        console.log(`[${ts()}] [poll] Polling ${enabled ? 'ACTIVADO' : 'DESACTIVADO'}`);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ enabled, activeGuias, activePdfs, queueGuia: guiaQueue.length, queuePdf: pdfQueue.length }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
```

---

## Task 4: Dashboard UI toggle button

**Files:**
- Modify: `servicio-guias.mjs` (`servirDashboard` function, HTML template)

**What changes:**
- Add a toggle button + status indicator in the dashboard header area (between `sicm-bar` and `counters`).
- Button shows green "Polling: ACTIVO" or red "Polling: INACTIVO".
- Clicking it calls `POST /api/dashboard/polling` and updates the UI.
- On page load, fetches `GET /api/dashboard/polling` to set initial state.

- [ ] **Step 1: Add CSS for the toggle**

In the `<style>` block of `servirDashboard` (around line 749, before `</style>`), add:

```css
  .polling-bar { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; padding: 10px 14px; background: #f8fafc; border-radius: 10px; border: 1px solid #e2e8f0; font-size: .8rem; }
  .polling-bar .status { font-weight: 600; }
  .polling-bar .status.on { color: #16a34a; }
  .polling-bar .status.off { color: #dc2626; }
  .polling-bar .queues { color: #64748b; margin-left: auto; font-size: .75rem; }
  .btn-toggle { padding: 5px 14px; border-radius: 99px; font-size: .75rem; font-weight: 600; border: 1.5px solid; cursor: pointer; transition: all .15s; }
  .btn-toggle.on { background: #dcfce7; color: #16a34a; border-color: #86efac; }
  .btn-toggle.on:hover { background: #bbf7d0; }
  .btn-toggle.off { background: #fef2f2; color: #dc2626; border-color: #fca5a5; }
  .btn-toggle.off:hover { background: #fecaca; }
```

- [ ] **Step 2: Add the HTML element**

After the `sicm-bar` div (line ~762, before `<p class="sub" id="lastUpdate">`), add:

```html
  <div class="polling-bar">
    <span class="status" id="pollingStatus">Verificando...</span>
    <button class="btn-toggle" id="btnPolling" onclick="togglePolling()">...</button>
    <span class="queues" id="pollingQueues"></span>
  </div>
```

- [ ] **Step 3: Add the JavaScript functions**

In the `<script>` block (after `checkSicmStatus` section, around line 845), add:

```js
let pollingEnabled = true;

async function fetchPollingStatus() {
  try {
    const res = await fetch('/api/dashboard/polling');
    const data = await res.json();
    pollingEnabled = data.enabled;
    actualizarPollingUI(data);
  } catch {}
}

function actualizarPollingUI(data) {
  const status = document.getElementById('pollingStatus');
  const btn = document.getElementById('btnPolling');
  const queues = document.getElementById('pollingQueues');
  if (data.enabled) {
    status.className = 'status on';
    status.textContent = '\u25CF Polling: ACTIVO';
    btn.className = 'btn-toggle on';
    btn.textContent = '\u23F8 Pausar';
  } else {
    status.className = 'status off';
    status.textContent = '\u25CF Polling: INACTIVO';
    btn.className = 'btn-toggle off';
    btn.textContent = '\u25B6 Activar';
  }
  const parts = [];
  if (data.activeGuias > 0) parts.push(data.activeGuias + ' gu\u00EDas');
  if (data.activePdfs > 0) parts.push(data.activePdfs + ' PDFs');
  if (data.queueGuia > 0) parts.push(data.queueGuia + ' en cola gu\u00EDa');
  if (data.queuePdf > 0) parts.push(data.queuePdf + ' en cola PDF');
  queues.textContent = parts.length ? 'Procesando: ' + parts.join(', ') : '';
}

async function togglePolling() {
  const nuevoEstado = !pollingEnabled;
  try {
    const res = await fetch('/api/dashboard/polling', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: nuevoEstado })
    });
    const data = await res.json();
    pollingEnabled = data.enabled;
    actualizarPollingUI(data);
  } catch {}
}
```

- [ ] **Step 4: Call on page load and during refresh cycle**

At the end of the script (before `cargar(); setInterval(cargar, 10000);` on line ~1018), add:

```js
fetchPollingStatus();
```

And inside the `cargar()` function, after `render();` (line ~927), add:

```js
    fetchPollingStatus();
```

This ensures the polling status (including queue counts) refreshes every 10 seconds alongside the table.

---

## Verification

- [ ] Start server: `node servicio-guias.mjs`
- [ ] Open `http://localhost:9001/dashboard`
- [ ] Verify polling bar shows green "Polling: ACTIVO" with queue info
- [ ] Click "Pausar" → bar turns red "Polling: INACTIVO"
- [ ] Wait 20s → no new guías dispatched, but table still updates with new facturas from API
- [ ] Click "Activar" → bar turns green, new guías start dispatching
- [ ] Restart server → polling state persists (check SQLite: `SELECT * FROM config`)
- [ ] Verify manual buttons (Generar, Reintentar) still work regardless of polling state
