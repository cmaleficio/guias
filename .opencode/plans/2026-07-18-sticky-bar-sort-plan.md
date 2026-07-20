# Sticky Bottom Action Bar + Table Sort — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make dashboard actions always visible (sticky bottom bar) and add client-side sort by Doc/Fecha columns.

**Architecture:** All changes inline in `servirDashboard()` template literal in `servicio-guias.mjs` — CSS, HTML, and JS embedded in the Node.js function. No backend changes needed. Sort is client-side on `facturasCache`.

**Tech Stack:** Vanilla JS, CSS `position: fixed`, CSS `backdrop-filter`

## Global Constraints

- No modifications to `API_FarmaPatria-ICG/`
- All dashboard code lives inside the `servirDashboard()` template literal in `servicio-guias.mjs` (lines 713-1114)
- No test framework — verification is manual via browser at `http://192.168.0.30:9001/dashboard`
- No backslash-quote issues in template literals (use `\\''` for escaped quotes in onclick)

---

## File Map

| File | Section | What changes |
|------|---------|--------------|
| `servicio-guias.mjs:760-761` | CSS `.acciones` | Remove old `.acciones` styles, add `.sticky-bar` styles |
| `servicio-guias.mjs:723` | CSS `body` | Add `padding-bottom: 80px` |
| `servicio-guias.mjs:743` | CSS `th` | Add `cursor: pointer`, sort arrow styles |
| `servicio-guias.mjs:844-851` | HTML `.acciones` | Remove `.acciones` div, add sticky bar HTML |
| `servicio-guias.mjs:831-838` | HTML `<thead>` | Make Doc and Fecha headers clickable |
| `servicio-guias.mjs:858-1110` | JS `<script>` | Add sort globals, `toggleSort()`, modify `render()`, update `actualizarSeleccion()` and combinar/descargar functions |

---

### Task 1: Add CSS for sticky bottom bar and sort headers

**Files:**
- Modify: `servicio-guias.mjs:721-783` (CSS block in `<style>`)

**What to do:**

1. Add `padding-bottom: 80px` to the `body` rule (line 723) so content isn't hidden behind the sticky bar:

```css
body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f1f5f9; color: #1e293b; min-height: 100vh; padding: 20px; padding-bottom: 80px; }
```

2. Replace the `.acciones` CSS rules (lines 760-761) with sticky bar styles:

```css
  .sticky-bar { position: fixed; bottom: 0; left: 0; right: 0; z-index: 100; display: flex; align-items: center; gap: 10px; padding: 12px 24px; background: rgba(255,255,255,.92); backdrop-filter: blur(12px); border-top: 1px solid #e2e8f0; box-shadow: 0 -4px 20px rgba(0,0,0,.08); font-size: .82rem; flex-wrap: wrap; }
  .sticky-bar .sep { flex: 1; }
  .sticky-bar .sel-info { font-weight: 600; color: #475569; }
```

3. Add sortable header styles after the existing `th` rule (after line 743):

```css
  th.sortable { cursor: pointer; user-select: none; }
  th.sortable:hover { background: #e2e8f0; }
  th.sortable .arrow { font-size: .65rem; margin-left: 4px; color: #2563eb; }
```

**Verify:** Restart server (`node servicio-guias.mjs`), open `/dashboard`. The old action buttons should disappear from below the table (they'll be in the sticky bar after Task 2). Body should have padding at the bottom.

---

### Task 2: Replace action buttons div with sticky bar HTML

**Files:**
- Modify: `servicio-guias.mjs:844-856` (HTML `.acciones` div and nearby elements)

**What to do:**

1. Delete the entire `<div class="acciones">...</div>` block (lines 844-851).

2. Add the sticky bar HTML after the `</div>` closing of `#app` card and before `<script>`. Find the line with `<div class="log" id="log" style="display:none"></div>` (line 855), then `</div>` (closing `#app`), then place the sticky bar before `<script>`:

```html
<div class="sticky-bar" id="stickyBar">
  <span class="sel-info" id="stickySelInfo">0 seleccionadas</span>
  <span style="color:#94a3b8" id="stickyPdfInfo">0 con PDF</span>
  <span class="sep"></span>
  <button class="btn btn-danger" id="btnReintSticky" onclick="reintentarSeleccionadas()" disabled>&#x21BB; Reintentar</button>
  <button class="btn" id="btnPdfSticky" onclick="descargarPDFs()" disabled>&#x1F4E5; Descargar (<span id="selPdfCount">0</span>)</button>
  <button class="btn" id="btnCombSticky" onclick="combinarPDFs()" disabled>&#x1F4E6; Combinar (<span id="selCombCount">0</span>)</button>
</div>
```

**Verify:** Restart server, open `/dashboard`. The sticky bar should appear at the bottom of the screen with all buttons disabled.

---

### Task 3: Make table headers sortable (Doc and Fecha)

**Files:**
- Modify: `servicio-guias.mjs:831-838` (HTML `<thead>`)

**What to do:**

Replace the table header row:

```html
      <thead><tr>
        <th class="check-col"><input type="checkbox" id="selectAll" onchange="toggleAll()"></th>
        <th class="sortable" onclick="toggleSort('doc')">Doc <span class="arrow" id="arrowDoc"></span></th>
        <th class="sortable" onclick="toggleSort('fecha')">Fecha <span class="arrow" id="arrowFecha"></span></th>
        <th>Cliente</th>
        <th>Gu&iacute;a</th>
        <th>PDF</th>
        <th>Acci&oacute;n</th>
      </tr></thead>
```

**Verify:** Restart server, open `/dashboard`. Doc and Fecha headers should show pointer cursor on hover.

---

### Task 4: Add sort logic and update render() in JavaScript

**Files:**
- Modify: `servicio-guias.mjs:858-1110` (JS `<script>` block)

**What to do:**

1. Add sort globals right after existing globals (find `let facturasCache = [];` and `let selectedKeys = new Set();` around lines 862-863, add after them):

```javascript
let sortField = null;
let sortDir = 'asc';
```

2. Add `toggleSort()` function — place it after `toggleRow()` function (after line 1032):

```javascript
function toggleSort(field) {
  if (sortField === field) {
    if (sortDir === 'asc') sortDir = 'desc';
    else { sortField = null; sortDir = 'asc'; }
  } else {
    sortField = field;
    sortDir = 'asc';
  }
  document.getElementById('arrowDoc').textContent = sortField === 'doc' ? (sortDir === 'asc' ? '\u25B2' : '\u25BC') : '';
  document.getElementById('arrowFecha').textContent = sortField === 'fecha' ? (sortDir === 'asc' ? '\u25B2' : '\u25BC') : '';
  render();
}
```

3. Modify `render()` function (line 945) — add sorting after the filter logic (after line 954, before the `if (filtered.length === 0)` check on line 956). Insert:

```javascript
  if (sortField) {
    filtered = [...filtered].sort((a, b) => {
      let va, vb;
      if (sortField === 'doc') {
        va = parseInt(a.key.split('-')[1]) || 0;
        vb = parseInt(b.key.split('-')[1]) || 0;
      } else {
        va = a.fecha ? new Date(a.fecha).getTime() : 0;
        vb = b.fecha ? new Date(b.fecha).getTime() : 0;
      }
      return sortDir === 'asc' ? va - vb : vb - va;
    });
  }
```

4. Update `actualizarSeleccion()` function (line 1034) to update sticky bar elements instead of old button IDs:

```javascript
function actualizarSeleccion() {
  document.querySelectorAll('.row-check').forEach(cb => {
    if (cb.checked) selectedKeys.add(cb.dataset.key);
    else selectedKeys.delete(cb.dataset.key);
  });
  const sel = selectedKeys.size;
  const selPdf = facturasCache.filter(f => selectedKeys.has(f.key) && f.pdf_listo).length;
  document.getElementById('stickySelInfo').textContent = sel + ' seleccionada' + (sel !== 1 ? 's' : '');
  document.getElementById('stickyPdfInfo').textContent = selPdf + ' con PDF';
  document.getElementById('btnReintSticky').disabled = sel === 0;
  document.getElementById('selPdfCount').textContent = selPdf;
  document.getElementById('btnPdfSticky').disabled = selPdf === 0;
  document.getElementById('selCombCount').textContent = selPdf;
  document.getElementById('btnCombSticky').disabled = selPdf < 2;
}
```

5. Update `combinarPDFs()` function (line 1093) — replace references from `btnCombinar` to `btnCombSticky`:

```javascript
async function combinarPDFs() {
  const keys = facturasCache.filter(f => selectedKeys.has(f.key) && f.pdf_listo).map(f => f.key);
  if (keys.length < 2) return;
  document.getElementById('btnCombSticky').disabled = true;
  document.getElementById('btnCombSticky').innerHTML = 'Combinando...';
  try {
    const res = await fetch('/api/dashboard/combinar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys }) });
    const data = await res.json();
    if (data.path) window.open(data.path, '_blank');
    else alert('Error: ' + (data.error || 'No se pudo combinar'));
  } catch (e) { alert('Error: ' + e.message); }
  document.getElementById('btnCombSticky').disabled = false;
  document.getElementById('btnCombSticky').innerHTML = '&#x1F4E6; Combinar (<span id="selCombCount">' + keys.length + '</span>)';
}
```

6. Update `descargarPDFs()` function similarly — replace `btnDescargarPDFs` with `btnPdfSticky`.

**Verify full flow:**
1. Open `http://192.168.0.30:9001/dashboard`
2. Confirm sticky bar at bottom shows "0 seleccionadas"
3. Check several items → counts update, buttons enable
4. Click "Doc" header → sorts ascending by document number, arrow ▲ appears
5. Click "Doc" again → sorts descending, arrow ▼ appears
6. Click "Doc" again → removes sort, arrow disappears
7. Click "Fecha" header → same cycle with dates
8. With 2+ checked items, click "Combinar" → combined PDF opens
9. Scroll the table → sticky bar remains visible at bottom
10. Verify `/` (manual page) still works unchanged
11. Verify toggle polling still works
