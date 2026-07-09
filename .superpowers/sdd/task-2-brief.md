# Task 2: servicio-guias.mjs — Wire progress callback from generarCombinado to SSE

**Files:**
- Modify: `servicio-guias.mjs`

**Interfaces:**
- Consumes: `generarCombinado(urls, outputDir, onProgress?)` from Task 1 — returns `{ path, total, succeeded, failed, failures }`, calls `onProgress({ type, ... })` during execution
- Produces: SSE events `{ type: 'combine-progress', ... }` via existing `job.enviar()`

## Steps

### Step 1: Replace the `generarCombinado` call with progress wiring

In `procesarJob`'s `.finally()` handler, find the current block (around line 468-475):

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

Replace with:

```js
if (job.combinarPdf && job.links.length > 0) {
  try {
    const { generarCombinado } = await import('./pdf-utils.mjs');
    const result = await generarCombinado(job.links, OUTPUT_DIR, (p) => {
      job.enviar({ type: 'combine-progress', ...p });
    });
    if (result.path) {
      completeMsg.pdfPath = '/output/' + path.basename(result.path);
    }
    completeMsg.combineStats = { total: result.total, succeeded: result.succeeded, failed: result.failed, failures: result.failures };
  } catch (e) {
    console.error('Error generando PDF combinado:', e.message);
    job.enviar({ type: 'combine-progress', subtype: 'error', message: e.message });
  }
}
```

Note: `job.enviar` is the SSE sender function set up in the `/events` handler. It's always available (initialized as no-op at line 454, replaced by the real sender when SSE connects).

### Step 2: Verify

Run: `node --check servicio-guias.mjs`
Expected: No output (exit code 0)

## Global Constraints
- No new npm dependencies
- ES modules
- No comments in code
