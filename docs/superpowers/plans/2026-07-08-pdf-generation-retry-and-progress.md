# PDF Generation — Retry Logic & Progress Visualization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add retry logic with progress reporting to PDF combination, reducing timeout to 9s with 5 attempts per URL, showing progress in the frontend.

**Architecture:** Add a `fetchPdfWithRetry` wrapper in `pdf-utils.mjs` that retries Puppeteer page.goto up to 5 times (9s each). Modify `generarCombinado` to accept a progress callback. Wire it to SSE events in `servicio-guias.mjs`. Frontend renders a secondary progress bar and per-attempt log entries.

**Tech Stack:** Node.js 18+, Puppeteer, pdf-lib, SSE (plain HTTP)

**Global Constraints:**
- `.env` credentials must never be committed
- Follow existing code style: ES modules, no comments
- No new npm dependencies
- Backward compatible: `batch-guias.mjs` must work without changes

---

### Task 1: `pdf-utils.mjs` — Retry wrapper + progress callback

**Files:**
- Modify: `C:\Users\cmarffisis\code\fpatria\pdf-utils.mjs`

**Interfaces:**
- Consumes: existing `lanzarBrowser()`, `sicmHtmlToPdf` helpers (refactored internally)
- Produces: `generarCombinado(urls, outputDir, onProgress?)` with new signature and events

- [ ] **Step 1: Add `fetchPdfWithRetry` helper function**

Add between `sicmHtmlToPdfFromHtml` (line 54) and `combinarPdfs` (line 56):

```js
const RETRY_DELAY_MS = 1000;

async function fetchPdfWithRetry(url, outputPath, maxAttempts = 5, timeout = 9000, onAttempt = null) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let browser;
    try {
      browser = await lanzarBrowser();
      const page = await browser.newPage();
      await page.setUserAgent(UA);
      await page.goto(url, { waitUntil: 'networkidle0', timeout });
      await page.pdf({
        path: outputPath,
        format: 'A4',
        printBackground: true,
        margin: { top: 0, right: 0, bottom: 0, left: 0 },
      });
      if (onAttempt) onAttempt(attempt, maxAttempts, null);
      return outputPath;
    } catch (err) {
      if (onAttempt) onAttempt(attempt, maxAttempts, err);
      if (attempt < maxAttempts) {
        await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
      } else {
        throw err;
      }
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
  }
}
```

- [ ] **Step 2: Reduce timeouts**

Line 24: change `timeout: 30000` to `timeout: 9000`
Line 43: change `timeout: 15000` to `timeout: 9000`

- [ ] **Step 3: Replace `sicmHtmlToPdf` usage with `fetchPdfWithRetry` in `generarCombinado`**

Modify `generarCombinado` (lines 113-161) to:
- Accept 3rd parameter `onProgress = null`
- Replace `await sicmHtmlToPdf(url, pdfPath)` with retry logic that calls `onProgress`
- Collect successes and failures
- Change return to `{ path, total, succeeded, failed, failures }`
- On total failure, still generate index PDF and return (don't throw)

Replace the entire function:

```js
export async function generarCombinado(urls, outputDir, onProgress = null) {
  await mkdir(outputDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 14);
  const individualDir = join(outputDir, `temp-${timestamp}`);
  await mkdir(individualDir, { recursive: true });

  const pdfs = [];
  const failures = [];
  const total = urls.length;

  for (let i = 0; i < total; i++) {
    const url = typeof urls[i] === 'string' ? urls[i] : urls[i].link || urls[i].url;
    const pdfPath = join(individualDir, `guia-${i + 1}.pdf`);
    const ref = extraerRef(urls[i]) || `Guía ${i + 1}`;

    if (onProgress) onProgress({ type: 'fetch-start', url, index: i + 1, total, ref });

    try {
      await fetchPdfWithRetry(url, pdfPath, 5, 9000, (attempt, maxAttempts, err) => {
        if (onProgress) {
          onProgress({
            type: 'fetch-attempt',
            url,
            index: i + 1,
            total,
            ref,
            attempt,
            maxAttempts,
            ok: !err,
            error: err ? err.message : null,
          });
        }
      });
      pdfs.push(pdfPath);
      if (onProgress) onProgress({ type: 'fetch-ok', url, index: i + 1, total, ref });
    } catch (err) {
      failures.push({ url, ref, error: err.message });
      if (onProgress) onProgress({ type: 'fetch-skip', url, index: i + 1, total, ref, error: err.message });
    }
  }

  if (onProgress) onProgress({ type: 'merge-start', totalPages: pdfs.length, total, failures: failures.length });

  const listaHtml = await generarListaHtml(urls, failures);
  const listaPath = join(individualDir, '00-indice.pdf');
  try {
    await sicmHtmlToPdfFromHtml(listaHtml, listaPath);
    pdfs.unshift(listaPath);
  } catch (err) {
    console.error('Error generando índice PDF:', err.message);
  }

  if (pdfs.length <= 1 && failures.length === total) {
    try { await fs.rm(individualDir, { recursive: true, force: true }); } catch { }
    const result = { path: null, total, succeeded: 0, failed: total, failures: failures.map(f => f.ref) };
    if (onProgress) onProgress({ type: 'merge-done', ...result });
    return result;
  }

  const outputName = `guias-${timestamp}-${pdfs.length - 1}.pdf`;
  const outputPath = join(outputDir, outputName);
  await combinarPdfs(pdfs, outputPath);

  try { await fs.rm(individualDir, { recursive: true, force: true }); } catch { }

  const result = { path: outputPath, total, succeeded: pdfs.length - 1, failed: failures.length, failures: failures.map(f => f.ref) };
  if (onProgress) onProgress({ type: 'merge-done', ...result });
  return result;
}
```

- [ ] **Step 4: Update `generarListaHtml` to accept optional failures array and mark failed entries**

Modify the function signature and body to accept a second parameter:

```js
async function generarListaHtml(urls, failures = []) {
  const failedUrls = new Set(failures.map(f => f.url));
  const items = urls.map((u, i) => {
    const url = typeof u === 'string' ? u : (u.link || u.url || '');
    const ref = extraerRef(u) || url.match(/id_guia=(\d+)/)?.[1] || `Guía ${i + 1}`;
    const isFailed = failedUrls.has(url);
    const rowStyle = isFailed ? 'background:#fef2f2;color:#991b1b' : '';
    const badge = isFailed ? ' <span style="color:#dc2626;font-size:11px">(ERROR)</span>' : '';
    return `<tr style="${rowStyle}">
      <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#334155">${ref}${badge}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0"><a href="${url}" style="color:#2563eb;word-break:break-all">${url}</a></td>
    </tr>`;
  }).join('\n');
  // ... rest unchanged
}
```

- [ ] **Step 5: Verify pdf-utils.mjs loads without errors**

Run: `node --check pdf-utils.mjs`
Expected: No output (exit code 0)

---

### Task 2: `servicio-guias.mjs` — Wire progress callback from `generarCombinado` to SSE

**Files:**
- Modify: `C:\Users\cmarffisis\code\fpatria\servicio-guias.mjs`

**Interfaces:**
- Consumes: `generarCombinado`'s new `onProgress` callback from Task 1
- Produces: SSE events `{ type: 'combine-progress', ... }` via existing `emitir`

- [ ] **Step 1: Replace the `generarCombinado` call with progress wiring**

In `procesarJob`'s `.finally()` handler (lines 468-475), replace:

```js
if (job.combinarPdf && job.links.length > 0) {
  try {
    const { generarCombinado } = await import('./pdf-utils.mjs');
    const absPath = await generarCombinado(job.links, OUTPUT_DIR);
    completeMsg.pdfPath = '/output/' + path.basename(absPath);
  } catch (e) {
    console.error('Error generando PDF combinado:', e.message);
  }
}
```

with:

```js
if (job.combinarPdf && job.links.length > 0) {
  try {
    const { generarCombinado } = await import('./pdf-utils.mjs');
    const result = await generarCombinado(job.links, OUTPUT_DIR, (p) => {
      emitir(jobId, { type: 'combine-progress', ...p });
    });
    if (result.path) {
      completeMsg.pdfPath = '/output/' + path.basename(result.path);
    }
    completeMsg.combineStats = { total: result.total, succeeded: result.succeeded, failed: result.failed, failures: result.failures };
  } catch (e) {
    console.error('Error generando PDF combinado:', e.message);
    emitir(jobId, { type: 'combine-progress', subtype: 'error', message: e.message });
  }
}
```

- [ ] **Step 2: Add `emitir` helper inside the `.finally()` scope**

The `emitir` helper used in `procesarJob` is the local function (line 266). However, inside the `.finally()` callback we're at a different scope. We need to create a local `emitir` there too. Since `procesarJob` is already defined with `emitir` in its scope (line 266), this should already be accessible. Let me verify — yes, the `.finally()` callback is inside `procesarJob`, so it has access to the `emitir` function defined at line 266. So no extra work needed here.

Actually, wait. Looking more carefully at the `.finally()` at line 463-497, it's inside the scope of `procesarJob`, so it has access to `emitir`. But the `emitir` function at line 266 also references `job`, which is in scope. So the code `emitir(jobId, ...)` would need `jobId` to be accessible. Let me check - `jobId` is defined at line 444, inside the `/start` handler. But `emitir` is called from inside `procesarJob` which has access to `job` (passed as parameter). Actually looking at line 266:

```js
const emitir = () => {
    job.enviar({
      type: 'progress',
      ...
    });
  };
```

This `emitir` doesn't take a `jobId` parameter — it uses `job.enviar` directly. But at line 294-295 there's:
```js
job.enviar({ type: 'progress', status: 'ok', docRef, guiaId });
emitir();
```

And later at line 471:
```js
const result = await generarCombinado(job.links, OUTPUT_DIR, (p) => {
  emitir(jobId, { type: 'combine-progress', ...p });
});
```

I see the problem — the `emitir` function at line 266 doesn't accept parameters. So I need to use `job.enviar` directly instead:

```js
const result = await generarCombinado(job.links, OUTPUT_DIR, (p) => {
  job.enviar({ type: 'combine-progress', ...p });
});
```

This is simpler and correct. `job.enviar` is the SSE sender. Good.

---

### Task 3: Frontend — Show combine progress in the UI

**Files:**
- Modify: `C:\Users\cmarffisis\code\fpatria\servicio-guias.mjs` (inline HTML/JS)

**Interfaces:**
- Consumes: SSE events `{ type: 'combine-progress', ... }` from Task 2
- Produces: Visual progress bar + log entries

- [ ] **Step 1: Add combine progress DOM elements**

After line 115 (`<div class="log" id="log"></div>`), before `</div>` (closing `.progress`), add:

```html
<div id="combineSection" style="display:none" class="mt-4">
  <hr style="border:none;border-top:1px solid #e2e8f0;margin:12px 0">
  <div style="font-size:.82rem;color:#475569;margin-bottom:8px">
    <span>📄 Combinando PDF: <strong id="combineCurrent">0</strong>/<strong id="combineTotal">0</strong></span>
    <span id="combineAttempt" style="margin-left:12px;color:#94a3b8"></span>
  </div>
  <div style="background:#e2e8f0;border-radius:99px;height:6px;overflow:hidden;margin-bottom:8px">
    <div id="combineBar" style="height:100%;width:0%;background:linear-gradient(90deg,#a855f7,#7c3aed);border-radius:99px;transition:width .3s"></div>
  </div>
  <div id="combineErrors" style="font-size:.78rem;color:#dc2626;margin-top:4px;display:none"></div>
</div>
```

- [ ] **Step 2: Add combine progress event handler**

In the `evt.onmessage` handler (line 154), after the existing `if (msg.type === 'complete')` block (ending line 207), add:

```js
if (msg.type === 'combine-progress') {
  const section = document.getElementById('combineSection');
  section.style.display = 'block';

  const bar = document.getElementById('combineBar');
  const log = document.getElementById('log');
  const addLog = (cls, txt) => {
    const d = document.createElement('div');
    d.className = cls;
    d.textContent = txt;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
  };

  switch (msg.subtype) {
    case 'fetch-start':
      document.getElementById('combineCurrent').textContent = msg.index;
      document.getElementById('combineTotal').textContent = msg.total;
      document.getElementById('combineAttempt').textContent = '';
      bar.style.width = ((msg.index - 1) / msg.total * 100) + '%';
      addLog('info', '📄 [' + msg.index + '/' + msg.total + '] ' + msg.ref + ': descargando...');
      break;
    case 'fetch-attempt':
      document.getElementById('combineAttempt').textContent = '(intento ' + msg.attempt + '/' + msg.maxAttempts + ')';
      if (!msg.ok) {
        addLog('warn', '   ↳ intento ' + msg.attempt + '/' + msg.maxAttempts + ' — ' + msg.error);
      }
      break;
    case 'fetch-ok':
      bar.style.width = (msg.index / msg.total * 100) + '%';
      document.getElementById('combineAttempt').textContent = '✓';
      addLog('ok', '   ✓ descargado (intento ' + msg.attempt + ')');
      break;
    case 'fetch-skip':
      bar.style.width = (msg.index / msg.total * 100) + '%';
      document.getElementById('combineAttempt').textContent = '✗';
      addLog('err', '   ✗ omitido tras 5 intentos — ' + msg.error);
      break;
    case 'merge-start':
      document.getElementById('combineAttempt').textContent = 'Combinando PDFs...';
      bar.style.width = '90%';
      addLog('info', '📦 Combinando ' + msg.totalPages + ' PDFs' + (msg.failures > 0 ? ' (' + msg.failures + ' omitidos)' : '') + '...');
      break;
    case 'merge-done':
      bar.style.width = '100%';
      document.getElementById('combineAttempt').textContent = '✓ Listo';
      if (msg.path) {
        addLog('ok', '📦 PDF combinado: ' + msg.path.split('/').pop());
      } else if (msg.total > 0) {
        addLog('err', '📦 No se pudo generar ningún PDF');
      }
      if (msg.failed > 0) {
        var errDiv = document.getElementById('combineErrors');
        errDiv.textContent = msg.failed + ' guía(s) omitida(s) por error de descarga';
        errDiv.style.display = 'block';
      }
      break;
    case 'error':
      addLog('err', '📦 Error: ' + msg.message);
      break;
  }
}
```

- [ ] **Step 3: Reset combine section on new job start**

In the `iniciar` function, after the existing resets (after line 133), add:

```js
document.getElementById('combineSection').style.display = 'none';
document.getElementById('combineBar').style.width = '0%';
document.getElementById('combineCurrent').textContent = '0';
document.getElementById('combineTotal').textContent = '0';
document.getElementById('combineAttempt').textContent = '';
document.getElementById('combineErrors').style.display = 'none';
```

- [ ] **Step 4: Verify the file parses correctly**

Run: `node --check pdf-utils.mjs`
Expected: No output (exit code 0)

Run: `node --check servicio-guias.mjs`
Expected: No output (exit code 0)

---

### Verification

- **Manual test 1:** Start `servicio-guias.mjs`, submit job with "Combinar en PDF" checked. Verify secondary purple progress bar appears during combine phase. Verify each fetch attempt is logged.
- **Manual test 2:** Submit a job with a SICM URL that times out. Verify 5 attempts are shown with 9s gaps, then "omitido" message appears. Verify combine continues.
- **Manual test 3:** Run `node batch-guias.mjs ZAVV-7 --combine-pdf` (no `onProgress`). Verify it still works (backward compatible).
- **Manual test 4:** All URLs fail. Verify index-only PDF is still generated.
