# Changelog

## 2026-07-31 — Integridad de guías: lock global + verificación pre-aprobación

### Added
- **Lock global cross-process** (`lock-guia.mjs`): tabla `locks` en SQLite serializa el ciclo completo generar → verificar → aprobar entre el dashboard, la generación manual y el CLI. TTL 180s con heartbeat cada 30s; el lock se roba si expira. Todo se ejecuta via `conLockGuia(db, fn)`.
- **Verificación pre-aprobación** (`verificar-guia.mjs` + `extraerClienteDeGuia` en `pdf-utils.mjs`): antes de aprobar, se parsea la página de la guía SICM y se compara RIF/nombre del cliente contra la factura. Mitiga el bug SOAP del backend que mezcla datos de clientes en llamadas concurrentes.
  - Coincide → aprobar; no coincide → `estatus_guia='error_guia'` con `[VERIFICACIÓN] ...` y anulación best-effort (`POST /api/guia/anular?idGuia=`); página ilegible → fail-open (aprobar con advertencia).
- **Setting `verificar_guia_en_sicm`** (default `true`): checkbox en el panel ⚙ del dashboard, persistido en SQLite y expuesto en `GET/POST /api/dashboard/config`.
- **Batch reusa PDFs locales** (`batch-guias.mjs`): facturas con `guia_id` + `pdf_listo=1` + archivo existente se reportan `REUSADA` sin tocar la API. Las guías nuevas se descargan a `output/pdfs/<key>.pdf` fuera del lock y se registran en la base via `registrarPdfLocal`.
- **PDF combinado por defecto en batch**: `batch-guias.mjs` combina las guías generadas en `output/combinado_<fecha>.pdf` via `generarCombinadoLocal`; nuevo flag `--no-combine` lo desactiva (`--combine-pdf` queda como alias obsoleto).

### Changed
- **Guías serializadas globalmente**: `MAX_CONCURRENT_GUIAS` solo acota los workers del polling; la generación real se serializa en el lock compartido. `procesarGuia()` refactorizado a `generarYAprobarGuia()` y el batch manual a `procesarFacturaManual()`, ambos bajo el lock.
- **Verificación de "Guía ya existe"**: en el polling también se verifica el cliente cuando el API responde que la guía ya existía y aún no estaba aprobada.
- **Batch abre `data/facturas.db`** directamente (misma base del dashboard) para decidir reuso y registrar PDFs; `OUTPUT_DIR` ahora es relativo a `__dirname` del proyecto.
- **Errores de lock tratados como transitorios**: se reintentan en vez de marcarse como error definitivo.

### Fixed
- Guías del dashboard y del batch ya no se generan de forma concurrente entre procesos, eliminando el riesgo de que el backend SOAP mezcle datos de clientes en guías nuevas.
- Facturas ya procesadas por el batch no se regeneran ni se vuelven a aprobar al correr otro batch (reuso por PDF local).

## 2026-07-29 — Inicio migración a Python (fpatria_v2)

### Added
- **Nuevo proyecto Python** (`fpatria_v2/`): migración del backend Node.js a Flask + Playwright + Vue 3.
  - `backend/app/config.py` — settings vía dataclass + env vars
  - `backend/app/models/factura.py` — Factura y ConfigRow dataclasses
  - `backend/app/repositories/database.py` — conexión SQLite con `flask.g`
  - `backend/app/repositories/facturas_db.py` — CRUD de facturas, stats, manejo de estados
  - `backend/app/repositories/config_db.py` — CRUD de configuración (valores JSON)
  - `backend/app/utils/retry.py` — reintento con backoff exponencial (async)
  - `backend/app/utils/sse.py` — helper SSE
  - `backend/app/services/guia_service.py` — llamadas externas a API ICG con httpx + retry
  - `backend/tests/` — 25 tests (retry 5, facturas_db 14, config_db 6, guia_service pending)

### Changed
- **CHANGELOG movido a fpatria/**: el nuevo proyecto en `fpatria_v2/` tiene su propio progreso documentado.

## 2026-07-29

### Added
- **Panel de configuración en dashboard** (`servicio-guias.mjs`): nuevo icono de engranaje ⚙ que abre un panel con campos para `max_concurrent_guias`, `max_concurrent_pdfs`, `poll_interval_ms`, `delay_between_guias_ms`. Persistido en SQLite (`config` table) y cargado al startup via `cargarConfiguracion()`.
- **Deduplicación de colas**: nuevos Sets `guiasEnCola` y `pdfsEnCola` evitan que la misma factura se encole dos veces. `proseguirSiguienteGuia()` / `proseguirSiguientePdf()` reemplazan `shift()` directo y skipean duplicados.
- **Verificación de PDF existente** (`servicio-guias.mjs`): `procesarPdf()` ahora chequea `fs.existsSync(pdfPath)` antes de descargar. Si el PDF ya existe, marca `pdf_listo=1` inmediatamente.
- **Endpoints de configuración**: `GET /api/dashboard/config` (valores actuales) y `POST /api/dashboard/config` (actualizar uno o más settings). El intervalo de polling se reinicia en caliente sin reiniciar el servidor.

### Changed
- **Variables mutables**: `MAX_CONCURRENT_GUIAS`, `MAX_CONCURRENT_PDFS`, `DELAY_BETWEEN_GUIAS_MS` y `POLL_INTERVAL` cambiaron de `const` a `let` para permitir reconfiguración en caliente.
- **Manejo de colas**: las colas de guías y PDFs ahora se drenan via `proseguirSiguiente*()` que skipea keys ya en proceso, garantizando que no se procese la misma factura dos veces simultáneamente.

## 2026-07-27

### Removed
- **API_FarmaPatria-ICG eliminado**: el proyecto ahora consta solo de los servicios raíz (`servicio-guias.mjs`, `batch-guias.mjs`, `pdf-utils.mjs`). El API Express externa corre en `192.168.0.14:3020` como servicio independiente.

### Added
- **Browser pool reutilizable** (`pdf-utils.mjs`): nueva clase `BrowserPool` con 2 browsers Chromium persistentes. Reemplaza la creación de un browser nuevo por cada PDF. Impacto: ~2 lanzamientos en vez de ~200 para 100 guías.
- **Retry con backoff exponencial** (`batch-guias.mjs`, `servicio-guias.mjs`): nueva función `withRetry()` con 3 intentos y delays 2s/4s/8s. Envuelve llamadas API a generar/aprobar guías.
- **Delay configurable entre guías**: `--delay` (default 500ms) en `batch-guias.mjs` y `DELAY_BETWEEN_GUIAS_MS` en `servicio-guias.mjs` para no saturar SICM/API.

### Fixed
- **Delay saltado por `continue`**: el delay entre guías en `procesarJob()` no se ejecutaba en guías exitosas porque los `continue` saltaban el código. Corregido moviendo el delay al inicio del loop con flag de primera iteración.

## 2026-07-20

### Fixed
- **PDFs individuales ya no se borran al combinar** (`pdf-utils.mjs`): eliminado `fs.unlink` en `combinarPdfs()` que destruía los PDFs fuente después de cada combinación. Causaba que combinaciones futuras regeneraran todo desde SICM.
- **Reconciliación BD/disco al startup** (`servicio-guias.mjs`): nueva función `reconciliarPdfs()` que verifica que todos los registros con `pdf_listo=1` tengan su archivo en disco. Si falta, resetea a `pdf_listo=0` para regeneración vía polling. Corrigió 119 facturas inconsistentes al implementarse.
- **Validación temprana en `/api/dashboard/combinar`**: ahora chequea TODOS los archivos antes de procesar. Si faltan, responde con error claro listando los keys faltantes, en vez de regenerar silenciosamente.

## 2026-07-18

### Added
- **Dashboard automático** (`servicio-guias.mjs`): nueva vista en `/dashboard` con auto-polling de facturas ZAVF desde la API ICG (cada 10 s configurable via `POLL_INTERVAL`). Genera guías SICM y descarga PDFs automáticamente con reintentos separados (guía ×10, PDF ×10).
- **SQLite persistente** (`data/facturas.db`): estado de facturas se guarda en disco y sobrevive reinicios. Schema `facturas` con columns `key`, `serie`, `numero`, `estatus_guia`, `link_sicm`, `pdf_listo`, `intentos_guia`, `intentos_pdf`, `ultimo_error_guia`, `ultimo_error_pdf`, `creada`, `actualizada`.
- **Dashboard UI**: tabla con selección por checkbox, filtros por estatus, badges de estado, botones de acción (Generar, Reintentar, Descargar PDFs, Combinar en PDF), contadores de stats en tiempo real.
- **Endpoints dashboard**: `GET /api/dashboard/facturas`, `GET /api/dashboard/stats`, `POST /api/dashboard/reintentar`, `POST /api/dashboard/reintentar-todos`, `POST /api/dashboard/generar-manual`, `GET /api/dashboard/pdf/:key.pdf`, `POST /api/dashboard/combinar`.
- **Cola de concurrencia**: MAX_CONCURRENT_GUIAS=3, MAX_CONCURRENT_PDFS=2 con semáforo para evitar saturar SICM.
- **Toggle de polling**: botón "Pausar"/"Activar" en el dashboard para detener/reanudar la generación automática. Estado persistido en SQLite (`config` table). Endpoint `GET/POST /api/dashboard/polling`.
- **Navegación entre vistas**: link "Dashboard automático" en la página `/` y link "Generación rápida" en el dashboard.

### Fixed
- **Case sensitivity** en merge loop: status de SICM (`"Aprobada"`) se normaliza a lowercase al hacer upsert en DB. Previo a esto, 112 entradas quedaban con status incorrecto.
- **DB parameter binding**: todas las llamadas `db.exec(sql, [...params])` migradas a `db.prepare(sql).run(...params)` — `better-sqlite3` no acepta params como segundo argumento de `exec()`.
- **Error handler incompleto**: `catch` de `procesarGuia` no tenía `else` para errores no-transientes ni max-retries, dejando entradas en status `generando` indefinidamente.
- **Guard en merge loop**: se omite upsert de guía si la entrada está en `generando` o `error_guia` para no sobrescribir progreso activo.

### Changed
- **`package.json`**: agregado `better-sqlite3` como dependencia.
- **`Dockerfile`**: agregado `python3 make g++` para compilación nativa de `better-sqlite3`.

## 2026-07-08

### Added
- **PDF combinado con wkhtmltopdf** (`pdf-utils.mjs`): nuevo módulo que descarga el HTML de cada guía de SICM, lo convierte a PDF con wkhtmltopdf y combina múltiples PDFs en uno solo usando `pdf-lib`.
- **`batch-guias.mjs --combine-pdf`**: nueva flag que activa la generación de un PDF combinado al final del proceso batch.
- **`servicio-guias.mjs`**: checkbox "Combinar en PDF" en la interfaz web. Al activarlo, después de procesar todas las guías se genera un PDF combinado y se muestra enlace de descarga.
- **wkhtmltopdf 0.12.6** instalado en `C:\Program Files\wkhtmltopdf\bin\wkhtmltopdf.exe`.
