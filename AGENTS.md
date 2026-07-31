# fpatria — agent instructions

## OBLIGATORY: Graphify Knowledge Graph

Always read the Graphify index before executing any coding tasks. Do not use shell commands to search for files. If the `graphify-out/` directory does not exist, install graphify (`pip install graphifyy`) and run it to map the entire project. This ensures you have a complete understanding of the project structure, communities, and relationships before making changes.

## What this is

Integration between ICG (pharma distributor ERP) and Farma Patria (Venezuelan government SICM system). The project consists of root-level Node.js services that call an external API at `http://192.168.0.14:3020` for guide generation.

## Codebase

| File | Purpose |
|------|---------|
| `servicio-guias.mjs` | Web UI on port 9001 — two views: `/` (manual batch SSE via `procesarJob`), `/dashboard` (auto-polling ZAVF via `pollFacturas`) |
| `batch-guias.mjs` | CLI batch processor; `--combine-pdf` generates combined PDF via Puppeteer |
| `pdf-utils.mjs` | PDF utilities — browser pool, PDF combine, HTML-to-PDF |

### Dependencies (installed)

- `better-sqlite3` — SQLite state persistence (`data/facturas.db`)
- `puppeteer` — Chromium for PDF generation
- `pdf-lib` — PDF merging

## Commands

| Command | Purpose |
|---------|---------|
| `node servicio-guias.mjs` | Web UI on port 9001 |
| `node batch-guias.mjs [--combine-pdf] ...` | CLI batch processor |
| `node --check pdf-utils.mjs` | Validate the PDF utility module |

No linter, formatter, typechecker, or CI configured.

## Key quirks

- **No auth** on the web UI — any network client can hit it.
- **API is external** at `http://192.168.0.14:3020` — `servicio-guias.mjs` and `batch-guias.mjs` call it via HTTP. If the API is down, guide generation fails.
- **Guide generation is not transactional** — failure mid-way tries to cancel the guide on SICM as best-effort cleanup.
- **PDF combining** via Puppeteer + `pdf-lib` (`pdf-utils.mjs`). Chromium viene con Puppeteer.
- **Browser pool**: `pdf-utils.mjs` uses a pool of 2 reusable Chromium browsers (no browser launched per PDF). Pool live in `BrowserPool` class.
- **Retry**: `batch-guias.mjs` and `servicio-guias.mjs` have `withRetry()` with backoff exponencial (3 intentos, 2s/4s/8s) for transient API errors.
- **Delay between guides**: 500ms default delay in both services to avoid saturating SICM/API.
- **Chrome HTTPS flag**: `lanzarBrowser()` en `pdf-utils.mjs` requiere `--disable-features=...` porque Chrome bloquea `http://sicm.gob.ve` con `ERR_BLOCKED_BY_CLIENT`.
- **SQLite** (`data/facturas.db`): better-sqlite3 para persistencia de estado en dashboard automático. Schema: tabla `facturas` con `key` (ZAVF-NNNNNN) como PK, tabla `config` con `polling_enabled` y settings clave-valor.
- **Polling toggle**: persistido en SQLite (`config.polling_enabled`). Al pausar, el merge de facturas sigue corriendo pero no se despachan guías/PDFs nuevas.
- **Startup reconciliation**: `reconciliarPdfs()` al iniciar verifica que todo `pdf_listo=1` tenga archivo en disco. Si falta, resetea a `pdf_listo=0` para regeneración vía polling.
- **Combinar no destruye PDFs**: `combinarPdfs()` en `pdf-utils.mjs` no borra los PDFs fuente.
- **Config panel**: dashboard UI has a gear icon that opens a config panel. Settings (`max_concurrent_guias`, `max_concurrent_pdfs`, `poll_interval_ms`, `delay_between_guias_ms`) are persisted in SQLite `config` table and loaded at startup via `cargarConfiguracion()`.
- **Dedup queues**: `guiasEnCola` / `pdfsEnCola` Sets prevent the same key from being enqueued twice. `proseguirSiguienteGuia()` / `proseguirSiguientePdf()` skip duplicates when draining queues.
- **PDF existence check**: `procesarPdf()` checks `fs.existsSync(pdfPath)` before re-downloading. If PDF exists, marks `pdf_listo=1` immediately.
- **Runtime reconfig**: `MAX_CONCURRENT_GUIAS`, `MAX_CONCURRENT_PDFS`, `DELAY_BETWEEN_GUIAS_MS`, `POLL_INTERVAL` are `let` variables, modifiable at runtime via `POST /api/dashboard/config` without server restart.

## API endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/dashboard/config` | Current runtime config values |
| `POST` | `/api/dashboard/config` | Update config `{ max_concurrent_guias, max_concurrent_pdfs, poll_interval_ms, delay_between_guias_ms }` |

## Rules

- **Consola: timeout máximo de 60s por ejecución.** Al ejecutar cualquier comando de consola (node server, npm scripts, etc.), usar un timeout máximo de 60000ms. Si el proceso no termina, detenerlo, evaluar la salida, y continuar.
