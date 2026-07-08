# fpatria — agent instructions

## What this is

Integration between ICG (pharma distributor ERP) and Farma Patria (Venezuelan government SICM system). The modern codebase lives in `API_FarmaPatria-ICG/` — root files (`facguias.php`, `view_facguias.php`) are legacy CodeIgniter.

## Active codebase: `API_FarmaPatria-ICG/`

- **Node.js 18+** with ES Modules (`"type": "module"`)
- **Express 5** (note: Express 5 has native async error handling, no need for `express-async-errors`)
- **MSSQL** via `mssql` package — schema `rip`, tables prefixed with `FACTURASVENTA`, `ALBVENTACAB`, `ARTICULOS`, etc.
- **SOAP** to `sicm.gob.ve` via the `soap` package (cached singleton client, no reconnection)
- **Vue 3 + Tailwind CDN** SPA in `public/index.html` (no build step)

## Commands (run from `API_FarmaPatria-ICG/`)

| Command | Purpose |
|---------|---------|
| `npm run dev` | Dev server on port 3020 (nodemon) |
| `npm start` | Production start |
| `node src/test/test-<name>.js` | Ad-hoc test scripts (no test framework) |

No linter, formatter, typechecker, or CI configured.

## Key quirks

- **`.env` is committed** with real credentials (DB password `Esp4n413..`, SICM token). Do not commit changes to it without confirming with the team.
- **No auth on the API** — any network client can hit any endpoint.
- **Sync operations** (articles, clients) run in-memory via `setInterval` polling — state resets on restart.
- **Guide generation is not transactional** — failure mid-way tries to cancel the guide on SICM as best-effort cleanup.
- **`querysSQL.js` typo**: method `mapearArticulos` (spelled with one `p`). Query names match that spelling.
- **N flag**: most ICG tables filter by `N = 'B'` (valid records).
- **SICM lookup order**: try SICM SOAP → fall back to `CAMPOSLIBRES` tables → mark "NO ENCONTRADO".
- **`PRUEBA=True`** in `.env` — some code paths check this env var.

## Architecture

```
src/index.js                   → Express app bootstrap
src/config/db.js               → MSSQL connection pool
src/routes/*.js                → Express route definitions
src/controllers/*.js           → Request handling
src/services/*.js              → Business logic + SICM SOAP calls
src/models/*.js                → DB query wrappers
src/querys/querysSQL.js        → All raw SQL as a static class
public/index.html              → Single-page Vue 3 app (no build)
```

## Legacy (root directory)

`facguias.php` is a **CodeIgniter controller** (`Facguias` extends `CI_Controller`). It connects to the same MSSQL DB but uses MySQLi-style queries (not the mssql package). This file is not used by the modern API.
