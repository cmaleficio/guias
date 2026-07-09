# Task 3: Frontend — Show combine progress in the UI

**Files:**
- Modify: `servicio-guias.mjs` (inline HTML/JS, lines 19-232)

**Interfaces:**
- Consumes: SSE events `{ type: 'combine-progress', ... }` from Task 2 — these emit subtypes: `fetch-start`, `fetch-attempt`, `fetch-ok`, `fetch-skip`, `merge-start`, `merge-done`, `error`
- Integrates with: existing `evt.onmessage` handler (line 154) and `iniciar()` function (line 120)

## Steps

### Step 1: Add combine progress DOM elements

After the closing `</div>` of `.log` (line 115), before `</div>` that closes `.progress` (line 116), add:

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

### Step 2: Add combine progress event handler

In the `evt.onmessage` handler, after the existing `if (msg.type === 'complete')` block (ends around line 206), add:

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
      addLog('info', '\u{1F4C4} [' + msg.index + '/' + msg.total + '] ' + msg.ref + ': descargando...');
      break;
    case 'fetch-attempt':
      document.getElementById('combineAttempt').textContent = '(intento ' + msg.attempt + '/' + msg.maxAttempts + ')';
      if (!msg.ok) {
        addLog('warn', '   \u21B3 intento ' + msg.attempt + '/' + msg.maxAttempts + ' \u2014 ' + msg.error);
      }
      break;
    case 'fetch-ok':
      bar.style.width = (msg.index / msg.total * 100) + '%';
      document.getElementById('combineAttempt').textContent = '\u2713';
      addLog('ok', '   \u2713 descargado (intento ' + msg.attempt + ')');
      break;
    case 'fetch-skip':
      bar.style.width = (msg.index / msg.total * 100) + '%';
      document.getElementById('combineAttempt').textContent = '\u2717';
      addLog('err', '   \u2717 omitido tras 5 intentos \u2014 ' + msg.error);
      break;
    case 'merge-start':
      document.getElementById('combineAttempt').textContent = 'Combinando PDFs...';
      bar.style.width = '90%';
      addLog('info', '\u{1F4E6} Combinando ' + msg.totalPages + ' PDFs' + (msg.failures > 0 ? ' (' + msg.failures + ' omitidos)' : '') + '...');
      break;
    case 'merge-done':
      bar.style.width = '100%';
      document.getElementById('combineAttempt').textContent = '\u2713 Listo';
      if (msg.path) {
        addLog('ok', '\u{1F4E6} PDF combinado: ' + msg.path.split('/').pop());
      } else if (msg.total > 0) {
        addLog('err', '\u{1F4E6} No se pudo generar ning\u00FAn PDF');
      }
      if (msg.failed > 0) {
        var errDiv = document.getElementById('combineErrors');
        errDiv.textContent = msg.failed + ' gu\u00EDa(s) omitida(s) por error de descarga';
        errDiv.style.display = 'block';
      }
      break;
    case 'error':
      addLog('err', '\u{1F4E6} Error: ' + msg.message);
      break;
  }
}
```

### Step 3: Reset combine section on new job start

In the `iniciar()` function, after the existing resets (after line 133), add:

```js
document.getElementById('combineSection').style.display = 'none';
document.getElementById('combineBar').style.width = '0%';
document.getElementById('combineCurrent').textContent = '0';
document.getElementById('combineTotal').textContent = '0';
document.getElementById('combineAttempt').textContent = '';
document.getElementById('combineErrors').style.display = 'none';
```

### Step 4: Verify

Run: `node --check servicio-guias.mjs`
Expected: No output (exit code 0)

## Global Constraints
- No new npm dependencies
- ES modules
- No comments in code
