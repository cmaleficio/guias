# Bugfixes + Consola Embebida — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix two bugs (reintentar PDF + combinar con faltantes) and add a real-time resizable console panel to the dashboard.

**Architecture:** All changes in `servicio-guias.mjs`. Bug fixes modify existing endpoint handlers. Console feature adds: (1) in-memory log buffer with `console.*` interception, (2) SSE endpoint, (3) resizable side panel in the dashboard HTML template.

**Tech Stack:** Node.js HTTP (server), vanilla JS (client), SSE for real-time logs, CSS flexbox + resize drag handle.

## Global Constraints

- Single file: `servicio-guias.mjs` (no new files)
- No new npm dependencies
- ES Modules (`"type": "module"`)
- Node.js 18+ built-in APIs only (http, fs, path, etc.)
- `better-sqlite3` already installed
- Server runs on port 9001
- Do NOT modify anything inside `API_FarmaPatria-ICG/`

---

## Task 1: Fix Reintentar PDF/Guía — Dispatch processing immediately

**Files:**
- Modify: `servicio-guias.mjs:1374-1388` (POST /api/dashboard/reintentar endpoint)

**Interfaces:**
- Consumes: `dbResetearIntentos()` (line 132), `dbGetFactura()` (line 62), `programarProcesamientoGuia()` (line 170), `programarProcesamientoPdf()` (line 182)
- Produces: Nothing new — reuses existing functions

- [ ] **Step 1: Replace the reintentar endpoint handler**

Find the endpoint at line ~1374:
```js
if (method === 'POST' && url.pathname === '/api/dashboard/reintentar') {
```

Replace the entire block (from `if (method === 'POST'...` through the closing `return;`) with:

```js
  if (method === 'POST' && url.pathname === '/api/dashboard/reintentar') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { key, tipo } = JSON.parse(body);
        dbResetearIntentos(key, tipo);
        const updated = dbGetFactura(key);
        if (updated) {
          if (tipo === 'guia') {
            db.prepare("UPDATE facturas SET estatus_guia = 'generando', intentos_guia = intentos_guia + 1, actualizada = ? WHERE key = ?").run(new Date().toISOString(), key);
            updated.estatus_guia = 'generando';
            updated.intentos_guia = (updated.intentos_guia || 0) + 1;
            programarProcesamientoGuia(updated);
          } else if (tipo === 'pdf') {
            db.prepare('UPDATE facturas SET intentos_pdf = intentos_pdf + 1, actualizada = ? WHERE key = ?').run(new Date().toISOString(), key);
            updated.intentos_pdf = (updated.intentos_pdf || 0) + 1;
            programarProcesamientoPdf(updated);
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
```

- [ ] **Step 2: Verify syntax**

Run: `node --check servicio-guias.mjs`
Expected: No output (success)

- [ ] **Step 3: Restart server and test reintentar**

```bash
# Kill existing node process
Get-Process -Name node -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
# Start fresh
Start-Process -FilePath "node" -ArgumentList "servicio-guias.mjs" -WorkingDirectory "C:\Users\cmarffisis\code\fpatria" -WindowStyle Hidden
Start-Sleep -Seconds 3
# Verify server is up
Invoke-WebRequest -Uri "http://localhost:9001/dashboard" -UseBasicParsing -TimeoutSec 5 | Select-Object StatusCode
```

Expected: StatusCode 200

---

## Task 2: Fix Combinar — Auto-regenerate missing PDFs

**Files:**
- Modify: `servicio-guias.mjs:1436-1468` (POST /api/dashboard/combinar endpoint)

**Interfaces:**
- Consumes: `dbGetFactura()` (line 62), `procesarPdf()` (line 266), `OUTPUT_DIR` constant
- Produces: Same JSON response as before, but with auto-regeneration

- [ ] **Step 1: Replace the combinar endpoint handler**

Find the endpoint at line ~1436:
```js
if (method === 'POST' && url.pathname === '/api/dashboard/combinar') {
```

Replace the entire block with:

```js
  if (method === 'POST' && url.pathname === '/api/dashboard/combinar') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const { keys } = JSON.parse(body);
        if (!keys || !Array.isArray(keys) || keys.length < 2) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Se necesitan al menos 2 keys' }));
          return;
        }
        const pdfPaths = [];
        for (const key of keys) {
          let p = path.join(OUTPUT_DIR, 'pdfs', `${key}.pdf`);
          if (!fs.existsSync(p)) {
            const factura = dbGetFactura(key);
            if (!factura || !factura.link_sicm) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: `PDF no encontrado y sin link SICM: ${key}`, key }));
              return;
            }
            try {
              console.log(`[combinar] Regenerando PDF para ${key}...`);
              const entry = { ...factura, intentos_pdf: 0, max_intentos_pdf: factura.max_intentos_pdf || 10 };
              await procesarPdf(entry);
            } catch (e) { /* check file below */ }
            if (!fs.existsSync(p)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: `No se pudo regenerar PDF: ${key}`, key }));
              return;
            }
            console.log(`[combinar] PDF regenerado: ${key}`);
          }
          pdfPaths.push(p);
        }
        const { combinarPdfs } = await import('./pdf-utils.mjs');
        const timestamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 14);
        const outputPath = path.join(OUTPUT_DIR, `guias-${timestamp}-${pdfPaths.length}.pdf`);
        await combinarPdfs(pdfPaths, outputPath);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ path: `/output/${path.basename(outputPath)}` }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }
```

- [ ] **Step 2: Verify syntax**

Run: `node --check servicio-guias.mjs`
Expected: No output (success)

---

## Task3: Log Buffer + SSE Endpoint (Server-Side)

**Files:**
- Modify: `servicio-guias.mjs:1-20` (add log buffer after constants)
- Modify: `servicio-guias.mjs:~1436` (add SSE endpoint before combinar endpoint)
- Modify: All `console.log`, `console.warn`, `console.error` calls (wrap to push to buffer)

**Interfaces:**
- Consumes: `ts()` function (already exists)
- Produces: `logBuffer` array, `pushLog(level, ...args)` function, `GET /api/dashboard/logs` SSE endpoint

- [ ] **Step 1: Add log buffer after line 20 (after MAX_CONCURRENT_PDFS)**

Insert after the constants section:

```js
// ─── Log Buffer ──────────────────────────────────────────
const LOG_BUFFER_MAX = 500;
const logBuffer = [];
const logSSEClients = new Set();

function pushLog(level, ...args) {
  const message = args.map(a => (typeof a === 'string') ? a : JSON.stringify(a)).join(' ');
  const entry = { timestamp: new Date().toISOString(), level, message };
  logBuffer.push(entry);
  if (logBuffer.length > LOG_BUFFER_MAX) logBuffer.shift();
  for (const send of logSSEClients) {
    try { send(entry); } catch { logSSEClients.delete(send); }
  }
}

const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origError = console.error.bind(console);
console.log = (...args) => { origLog(...args); pushLog('info', ...args); };
console.warn = (...args) => { origWarn(...args); pushLog('warn', ...args); };
console.error = (...args) => { origError(...args); pushLog('error', ...args); };
```

- [ ] **Step 2: Add SSE endpoint**

Insert this endpoint BEFORE the combinar endpoint (before line ~1436):

```js
  if (method === 'GET' && url.pathname === '/api/dashboard/logs') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });
    // Backfill: send last 100 logs
    const backfill = logBuffer.slice(-100);
    for (const entry of backfill) {
      try { res.write(`data: ${JSON.stringify(entry)}\n\n`); } catch {}
    }
    // Stream new logs
    const send = (entry) => {
      try { res.write(`data: ${JSON.stringify(entry)}\n\n`); } catch {}
    };
    logSSEClients.add(send);
    req.on('close', () => logSSEClients.delete(send));
    return;
  }
```

- [ ] **Step 3: Verify syntax**

Run: `node --check servicio-guias.mjs`
Expected: No output (success)

---

## Task4: Console Panel — CSS

**Files:**
- Modify: `servicio-guias.mjs` (inside `servirDashboard()` template literal, `<style>` block)

**Interfaces:**
- Consumes: None
- Produces: CSS classes for `.dashboard-wrap`, `.console-panel`, `.console-resize-handle`, `.console-header`, `.console-body`, responsive media query

- [ ] **Step 1: Add console panel CSS**

Inside the `<style>` block in `servirDashboard()`, add at the end (before `</style>`):

```css
  /* ─── Console Panel ─────────────────────────────── */
  .dashboard-wrap { display: flex; gap: 0; min-height: calc(100vh - 120px); }
  .dashboard-wrap > .tabla-wrap { flex: 1; min-width: 0; overflow-x: auto; }
  .console-panel { width: 340px; min-width: 250px; max-width: 50vw; border-left: 1px solid #e2e8f0; display: flex; flex-direction: column; background: #fff; position: relative; flex-shrink: 0; }
  .console-resize-handle { position: absolute; left: -4px; top: 0; bottom: 0; width: 8px; cursor: col-resize; z-index: 10; }
  .console-resize-handle:hover, .console-resize-handle.active { background: #3b82f6; opacity: .5; }
  .console-header { padding: 10px 14px; border-bottom: 1px solid #e2e8f0; font-size: .78rem; font-weight: 600; color: #475569; display: flex; align-items: center; gap: 8px; flex-shrink: 0; background: #f8fafc; }
  .console-header .sys-stats { font-weight: 400; color: #94a3b8; font-size: .72rem; margin-left: auto; }
  .console-header .close-btn { cursor: pointer; color: #94a3b8; font-size: 1rem; padding: 2px 6px; border-radius: 4px; }
  .console-header .close-btn:hover { background: #fee2e2; color: #dc2626; }
  .console-body { flex: 1; overflow-y: auto; overflow-x: hidden; font-family: 'Cascadia Code', 'Fira Code', 'Consolas', monospace; font-size: 11.5px; line-height: 1.5; padding: 8px 12px; background: #1e293b; color: #e2e8f0; }
  .console-body .log-line { white-space: pre-wrap; word-break: break-all; }
  .console-body .log-line.info { color: #94a3b8; }
  .console-body .log-line.warn { color: #fbbf24; }
  .console-body .log-line.error { color: #f87171; }
  .console-body .log-time { color: #475569; margin-right: 6px; }
  .console-toggle { position: fixed; right: 12px; bottom: 70px; z-index: 200; background: #1e293b; color: #e2e8f0; border: none; border-radius: 8px; padding: 8px 12px; cursor: pointer; font-size: 1.1rem; box-shadow: 0 2px 12px rgba(0,0,0,.15); }
  .console-toggle:hover { background: #334155; }
  @media (max-width: 768px) {
    .dashboard-wrap { flex-direction: column; }
    .console-panel { width: 100% !important; max-width: 100% !important; height: 40vh; border-left: none; border-top: 1px solid #e2e8f0; }
    .console-resize-handle { display: none; }
  }
```

- [ ] **Step 2: Verify syntax**

Run: `node --check servicio-guias.mjs`
Expected: No output (success)

---

## Task5: Console Panel — HTML Structure

**Files:**
- Modify: `servicio-guias.mjs` (dashboard HTML template in `servirDashboard()`)

**Interfaces:**
- Consumes: CSS from Task4
- Produces: DOM elements: `#consolePanel`, `#consoleBody`, `#consoleToggle`, `.sys-stats`

- [ ] **Step 1: Wrap existing content in .dashboard-wrap**

The current dashboard content structure is:
```html
<div class="dashboard">
  <div class="header">...</div>
  <div class="counters">...</div>
  <div class="tabla-wrap">...</div>
  <div id="resultBox">...</div>
  <div class="log">...</div>
</div>
<div class="sticky-bar">...</div>
```

Change it to:
```html
<div class="dashboard">
  <div class="header">...</div>
  <div class="counters">...</div>
  <div class="dashboard-wrap">
    <div class="tabla-wrap">
      <table>...</table>
    </div>
    <div class="console-panel" id="consolePanel">
      <div class="console-resize-handle" id="consoleResize"></div>
      <div class="console-header">
        <span>&#x1F4AC; Consola</span>
        <span class="sys-stats" id="sysStats">—</span>
        <span class="close-btn" onclick="toggleConsole()" title="Ocultar">&times;</span>
      </div>
      <div class="console-body" id="consoleBody"></div>
    </div>
  </div>
  <div id="resultBox">...</div>
  <div class="log">...</div>
</div>
<div class="sticky-bar">...</div>
<button class="console-toggle" id="consoleToggle" onclick="toggleConsole()" title="Mostrar consola">&#x1F4AC;</button>
```

**Implementation:** In the template literal, find the line `<div class="tabla-wrap">` and wrap the tabla-wrap, resultBox, and log divs inside the new `.dashboard-wrap` div. Add the console panel HTML after `.tabla-wrap` closing tag. Add the toggle button after the sticky-bar.

- [ ] **Step 2: Verify syntax**

Run: `node --check servicio-guias.mjs`
Expected: No output (success)

---

## Task6: Console Panel — JavaScript (SSE + Resize + Toggle)

**Files:**
- Modify: `servicio-guias.mjs` (inline `<script>` block in dashboard)

**Interfaces:**
- Consumes: `GET /api/dashboard/logs` SSE endpoint (Task3), `GET /api/dashboard/stats` (existing)
- Produces: `initConsole()`, `toggleConsole()`, `updateSysStats()`, resize handler

- [ ] **Step 1: Add console JS functions**

Inside the `<script>` block, add after the existing variable declarations but before `cargar()`:

```js
// ─── Console Panel ─────────────────────────────────────
let consoleVisible = true;
let consoleSSE = null;

function initConsole() {
  const body = document.getElementById('consoleBody');
  if (!body) return;
  consoleSSE = new EventSource('/api/dashboard/logs');
  consoleSSE.onmessage = (e) => {
    try {
      const entry = JSON.parse(e.data);
      const div = document.createElement('div');
      div.className = 'log-line ' + entry.level;
      const time = new Date(entry.timestamp).toLocaleTimeString('es-VE');
      div.innerHTML = '<span class="log-time">' + time + '</span>' + escapeHtml(entry.message);
      body.appendChild(div);
      // Keep max 500 lines
      while (body.children.length > 500) body.removeChild(body.firstChild);
      // Auto-scroll if near bottom
      if (body.scrollHeight - body.scrollTop - body.clientHeight < 100) {
        body.scrollTop = body.scrollHeight;
      }
    } catch {}
  };
  consoleSSE.onerror = () => { /* will auto-reconnect */ };
}

function escapeHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function toggleConsole() {
  const panel = document.getElementById('consolePanel');
  const toggle = document.getElementById('consoleToggle');
  consoleVisible = !consoleVisible;
  if (panel) panel.style.display = consoleVisible ? 'flex' : 'none';
  if (toggle) toggle.style.display = consoleVisible ? 'none' : 'block';
}

// System stats (poll every 5s)
let sysStatsTimer = null;
async function updateSysStats() {
  try {
    const res = await fetch('/api/dashboard/stats');
    const data = await res.json();
    const el = document.getElementById('sysStats');
    if (el) el.textContent = 'Pend: ' + (data.pendientes || 0) + ' | Gen: ' + (data.generando || 0) + ' | Poll: ' + (data.polling ? 'ON' : 'OFF');
  } catch {}
}
```

- [ ] **Step 2: Add resize handle logic**

Add this right after the console JS:

```js
// ─── Resize Handle ─────────────────────────────────────
(function() {
  const handle = document.getElementById('consoleResize');
  const panel = document.getElementById('consolePanel');
  if (!handle || !panel) return;
  let startX, startW;
  handle.addEventListener('mousedown', (e) => {
    startX = e.clientX;
    startW = panel.offsetWidth;
    handle.classList.add('active');
    const onMove = (e) => {
      const dx = startX - e.clientX;
      const newW = Math.max(250, Math.min(window.innerWidth * 0.5, startW + dx));
      panel.style.width = newW + 'px';
    };
    const onUp = () => {
      handle.classList.remove('active');
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
})();
```

- [ ] **Step 3: Call initConsole and updateSysStats from cargar()**

In the existing `cargar()` function, add these calls at the end:

```js
// After the existing render() call:
if (!consoleSSE) initConsole();
updateSysStats();
if (!sysStatsTimer) sysStatsTimer = setInterval(updateSysStats, 5000);
```

- [ ] **Step 4: Verify syntax**

Run: `node --check servicio-guias.mjs`
Expected: No output (success)

---

## Task7: Final Verification

- [ ] **Step 1: Full server restart and smoke test**

```bash
Get-Process -Name node -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
Start-Process -FilePath "node" -ArgumentList "servicio-guias.mjs" -WorkingDirectory "C:\Users\cmarffisis\code\fpatria" -WindowStyle Hidden
Start-Sleep -Seconds 3
```

- [ ] **Step 2: Check dashboard loads**

```powershell
$r = Invoke-WebRequest -Uri "http://localhost:9001/dashboard" -UseBasicParsing -TimeoutSec 5
Write-Output "Status: $($r.StatusCode)"
```

Expected: 200

- [ ] **Step 3: Check all key elements exist**

```powershell
$html = $r.Content
@("dashboard-wrap", "console-panel", "console-body", "consoleToggle", "consoleResize", "initConsole", "toggleConsole", "sysStats") | ForEach-Object {
  if ($html -match $_) { "OK: $_" } else { "MISSING: $_" }
}
```

Expected: All OK

- [ ] **Step 4: Check SSE endpoint works**

```powershell
# Quick SSE test (grab first few lines)
$wc = New-Object System.Net.WebClient
$wc.Headers.Add("Accept", "text/event-stream")
$task = $wc.DownloadStringTaskAsync("http://localhost:9001/api/dashboard/logs")
Start-Sleep -Seconds 2
$task | Select-Object -First 5
```

Expected: Lines starting with `data: {...}`

- [ ] **Step 5: Check main page still works**

```powershell
$r2 = Invoke-WebRequest -Uri "http://localhost:9001/" -UseBasicParsing -TimeoutSec 5
Write-Output "Main page: $($r2.StatusCode)"
```

Expected: 200
