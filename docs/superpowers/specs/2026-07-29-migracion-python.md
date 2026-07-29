# Migración a Python — Farma Patria Guías SICM

## Meta

Migrar el monolito Node.js (`servicio-guias.mjs` ×1928 líneas, `batch-guias.mjs`, `pdf-utils.mjs`) a una arquitectura Python modular con Vue 3 + Flask + Playwright, manteniendo la misma base de datos SQLite y permitiendo convivencia durante la transición.

**Stack:** Python 3.11+ / Flask / Vue 3 (Vite) / Playwright / pytest / SQLite3

## Estrategia (Enfoque #2 — Por Capas)

| Fase | Contenido | Entregable |
|------|-----------|------------|
| **1** | Backend Python completo: API Flask, servicios, repositorios SQLite, CLI batch, Playwright pool | APIs funcionales + tests; servidor Node.js sigue vivo |
| **2** | Frontend Vue 3: SPA con router, vistas Generación Rápida y Dashboard | UI moderna reemplaza HTML embebido |
| **3** | Descomisionar servicios Node.js, cleanup | `servicio-guias.mjs` y `batch-guias.mjs` eliminados |

## Directorio

```
fpatria/
├── backend/
│   ├── app/
│   │   ├── __init__.py
│   │   ├── main.py              # Flask app factory
│   │   ├── config.py            # Settings (DB path, API URL, defaults)
│   │   ├── models/
│   │   │   ├── __init__.py
│   │   │   └── factura.py       # Dataclasses (Factura, ConfigRow)
│   │   ├── repositories/
│   │   │   ├── __init__.py
│   │   │   ├── database.py      # SQLite connection manager (WAL mode)
│   │   │   ├── facturas_db.py   # CRUD facturas table
│   │   │   └── config_db.py     # CRUD config table
│   │   ├── services/
│   │   │   ├── __init__.py
│   │   │   ├── guia_service.py  # API externa + retry + delay + dedup
│   │   │   ├── pdf_service.py   # Playwright pool + combinar PDFs
│   │   │   └── polling_service.py  # Auto-polling loop + queues
│   │   ├── routes/
│   │   │   ├── __init__.py
│   │   │   ├── rapida.py        # Endpoints generación rápida + SSE
│   │   │   ├── dashboard.py     # Endpoints dashboard + SSE
│   │   │   └── config.py        # GET/POST /api/config
│   │   └── utils/
│   │       ├── __init__.py
│   │       ├── retry.py         # withRetry → Python async
│   │       └── sse.py           # SSE helper for Flask
│   ├── cli/
│   │   ├── __init__.py
│   │   └── batch.py             # batch-guias.mjs migrado
│   └── tests/
│       ├── conftest.py          # Fixtures: test DB, mock API, test client
│       ├── test_facturas_db.py  # CRUD, upsert, queries
│       ├── test_guia_service.py # Retry, mock HTTP, dedup
│       ├── test_pdf_service.py  # Pool, combine (mock files)
│       ├── test_routes.py       # Flask test client, SSE
│       └── test_batch.py        # CLI batch con stdio mock
├── frontend/
│   ├── src/
│   │   ├── main.js
│   │   ├── router/index.js
│   │   ├── views/
│   │   │   ├── GeneracionRapida.vue
│   │   │   └── Dashboard.vue
│   │   ├── components/
│   │   │   ├── FacturasTable.vue
│   │   │   ├── ConfigPanel.vue
│   │   │   ├── StatsCards.vue
│   │   │   ├── ProgressLog.vue
│   │   │   └── PollingToggle.vue
│   │   └── composables/
│   │       ├── useSSE.js
│   │       └── useApi.js
│   ├── index.html
│   ├── vite.config.js
│   └── package.json
├── requirements.txt
├── pyproject.toml
└── README.md
```

## Arquitectura

```
┌────────────┐     ┌──────────────────────────────────────┐
│ Vue 3 SPA  │────▶│  Flask REST API + SSE                │
│ (Vite)     │◀────│                                      │
│ :5173      │     │  /api/rapidas/*  (Gen. rápida)       │
│            │     │  /api/dashboard/* (Dashboard)         │
└────────────┘     │  /api/config/*     (Config panel)    │
                   │  /api/status       (Health check)    │
                   └──────┬───────────────────────────────┘
                          │
                   ┌──────▼───────────────────────────────┐
                   │  Services Layer                      │
                   │  ┌──────────┐  ┌──────────┐  ┌────┐ │
                   │  │ Guía     │  │ PDF      │  │Poll│ │
                   │  │ Service  │  │ Service  │  │Svc │ │
                   │  └────┬─────┘  └────┬─────┘  └──┬──┘ │
                   │       │             │           │     │
                   │  ┌────▼─────────────▼───────────▼──┐  │
                   │  │ Repositories (SQLite)           │  │
                   │  │ facturas_db  ┆  config_db       │  │
                   │  └─────────────────────────────────┘  │
                   └───────────────────────────────────────┘
                              │
         HTTP to              │      Playwright pool (2 browsers)
   ┌──192.168.0.14:3020───────┘      reusable, headless Chrome
   ▼
┌─────────────────────┐
│ API ICG (Express 5) │
│ + SOAP → sicm.gob.ve│
└─────────────────────┘
```

### Capas

- **Routes** — solo manejan HTTP, validan input con `request.json`, llaman servicios, serializan respuesta
- **Services** — orquestación: guia_service llama API ICG con retry, pdf_service gestiona pool Playwright, polling_service corre loop en background thread
- **Repositories** — acceso SQLite: `facturas_db.py` y `config_db.py`, cada método es una transacción atómica

## Base de datos

Misma DB, mismo schema que el Node.js actual (`data/facturas.db`). WAL mode para convivencia con el servidor viejo.

### Tabla `facturas`

| Columna | Tipo | Notas |
|---------|------|-------|
| key | TEXT PK | `ZAVF-NNNNNN` |
| serie | TEXT | |
| numero | TEXT | |
| cliente | TEXT | |
| estatus_guia | TEXT | `pendiente`, `generando`, `generada`, `aprobada`, `error_guia`, `anulada` |
| link_sicm | TEXT | |
| pdf_listo | INTEGER | 0/1 |
| pdf_path | TEXT | |
| intentos_guia | INTEGER | |
| intentos_pdf | INTEGER | |
| max_intentos_guia | INTEGER | default 10 |
| max_intentos_pdf | INTEGER | default 10 |
| ultimo_error_guia | TEXT | |
| ultimo_error_pdf | TEXT | |
| creada | TEXT | ISO datetime |
| actualizada | TEXT | ISO datetime |

### Tabla `config`

| Columna | Tipo | Notas |
|---------|------|-------|
| key | TEXT PK | `polling_enabled`, `max_concurrent_guias`, etc. |
| value | TEXT | JSON-serialized value |

## Endpoints API

| Método | Ruta | Descripción |
|--------|------|-------------|
| `GET` | `/` | Sirve el SPA Vue 3 (index.html) |
| `POST` | `/api/rapida/job` | Crea job `{ facturas, modo, combinar_pdf }` |
| `GET` | `/api/rapida/job/<id>/events` | SSE progreso del job |
| `GET` | `/api/dashboard/facturas` | JSON facturas filtradas (`?estado=&q=`) |
| `GET` | `/api/dashboard/stats` | JSON estadísticas |
| `GET` | `/api/dashboard/polling` | Estado polling + métricas colas |
| `POST` | `/api/dashboard/polling` | Toggle `{ enabled }` |
| `POST` | `/api/dashboard/reintentar` | Resetear error `{ key, tipo }` |
| `POST` | `/api/dashboard/reintentar-todos` | Resetear todos los errores |
| `POST` | `/api/dashboard/generar-manual` | Insertar facturas |
| `GET` | `/api/dashboard/pdf/<key>.pdf` | Descargar PDF individual |
| `POST` | `/api/dashboard/combinar` | Combinar PDFs `{ keys }` |
| `GET` | `/api/config` | Valores actuales del sistema |
| `POST` | `/api/config` | Actualizar settings |
| `GET` | `/api/status` | Health check + conectividad API externa |

## SSE (Server-Sent Events)

Reemplaza el polling JS del frontend actual:

- `GET /api/rapida/job/<id>/events` — emite `progress`, `log`, `done`, `error`
- `GET /api/dashboard/events` — emite `facturas-updated`, `stats-updated`, `polling-status` cada ciclo de polling

El dashboard Vue se suscribe via `EventSource` y reacciona sin polling manual.

## Playwright Pool

Clase `BrowserPool` replica el `BrowserPool` de `pdf-utils.mjs`:

- Máximo 2 browsers Chromium headless persistentes
- `acquire()` / `release()` con cola de espera
- `replace()` si un browser crashea
- Mismos flags `--disable-features=...` para evitar bloqueo HTTPS de `http://sicm.gob.ve`

```python
class BrowserPool:
    def __init__(self, max_size=2):
        self.max_size = max_size
        self._active = set()
        self._idle = []
        self._waiters = []

    async def acquire(self) -> playwright.async_api.Browser: ...
    def release(self, browser): ...
    async def replace(self, browser): ...
```

## Retry

```python
async def with_retry(fn, max_attempts=3, base_delay=2000, is_retryable=None):
    # Backoff exponencial: 2s, 4s, 8s
    # Errors "SICM del cliente no encontrado" no reintentan
```

## CLI Batch (`cli/batch.py`)

Misma interfaz que `batch-guias.mjs`:

```bash
python -m backend.cli.batch ZAVF-217001 ZAVF-217002
echo "ZAVF-217003" | python -m backend.cli.batch
python -m backend.cli.batch --file lista.txt --combine-pdf
```

| Flag | Default | Descripción |
|------|---------|-------------|
| `--api-url` | `http://192.168.0.14:3020` | API ICG |
| `--concurrency` | `2` | Guías en paralelo |
| `--generate-only` | `false` | Solo generar, no aprobar |
| `--file` | `None` | Archivo con facturas |
| `--combine-pdf` | `false` | Combinar PDFs al final |
| `--delay` | `500` | Delay entre guías (ms) |

## Testing

| Archivo | Cobertura |
|---------|-----------|
| `test_facturas_db.py` | CRUD, upsert, dedup, filtros, polling queries |
| `test_guia_service.py` | Retry logic, mock HTTP calls, error handling |
| `test_pdf_service.py` | Browser pool acquire/release, combine con archivos mock |
| `test_routes.py` | Cada endpoint responde status correcto, SSE emite eventos |
| `test_batch.py` | CLI parsing, stdin, exit codes, mock API |

Framework: `pytest` + `pytest-flask` + `unittest.mock`. Base de datos en memoria para tests.

## Frontend Vue 3

### Vistas

**GeneracionRapida.vue**
- Textarea para pegar facturas
- Checkboxes: concurrencia, modo (generar/solo generar), abrir enlaces, combinar PDF
- Botón Iniciar → POST `/api/rapida/job` → se suscribe a SSE
- Barra de progreso + log en vivo
- Link de descarga al final si combinar PDF

**Dashboard.vue**
- Polling status indicator + toggle
- Gear icon → ConfigPanel modal/accordion
- Stats cards (total, pendientes, con guía, errores, PDFs listos)
- Tabla de facturas con:
  - Checkbox por fila
  - Filtro por estado y búsqueda
  - Badges de estado (igual que hoy)
  - Acciones por fila: 🔗, ↻ Guía, ↻ PDF
- Botones de acción en lote (Generar, Reintentar, Descargar PDFs, Combinar)
- Paginación
- SSE en vivo para actualizaciones

### Comunicación

- `useApi.js` — wrapper fetch para llamadas REST
- `useSSE.js` — wrapper EventSource con reconexión automática
- Vite proxy dev server: `/api/*` → `localhost:5000`

## Orden de Implementación (Fase 1)

1. `pyproject.toml` + `requirements.txt` + venv
2. `repositories/database.py` — conexión SQLite
3. `repositories/facturas_db.py` — CRUD
4. `repositories/config_db.py` — CRUD
5. `models/factura.py` — dataclasses
6. `utils/retry.py` — retry con backoff
7. `utils/sse.py` — SSE helper
8. `services/guia_service.py` — API externa + retry
9. `services/pdf_service.py` — Playwright pool
10. `services/polling_service.py` — loop + queues
11. `routes/rapida.py` + `routes/dashboard.py` + `routes/config.py`
12. `main.py` — app factory
13. `cli/batch.py`
14. Tests

## Self-Review

- [x] ¿La estructura de directorios es clara y escalable? Sí — capas separadas, cada módulo con una responsabilidad.
- [x] ¿La DB mantiene compatibilidad con el sistema Node.js actual? Sí — mismo schema, WAL mode.
- [x] ¿El Playwright pool replica el comportamiento del BrowserPool JS? Sí — acquire/release/replace con cola de espera.
- [x] ¿Los endpoints cubren toda la funcionalidad actual? Sí — misma tabla de endpoints que el README.
- [x] ¿SSE reemplaza correctamente el polling JS del frontend actual? Sí — eventos `facturas-updated`, `stats-updated`, `polling-status`.
- [x] ¿El CLI batch mantiene la misma interfaz? Sí — flags, stdin, exit codes.
- [x] ¿Hay tests para las capas críticas? Sí — repositorios, servicios, routes, CLI.
- [x] ¿La estrategia de fases permite convivencia? Sí — misma DB, el viejo Node.js sigue funcionando.
