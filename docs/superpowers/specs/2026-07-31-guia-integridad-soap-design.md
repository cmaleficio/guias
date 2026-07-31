# Diseño: Integridad de guías SICM — lock global, verificación pre-aprobación y reuso inteligente en batch

Fecha: 2026-07-31
Estado: Aprobado (pendiente de revisión escrita)

## 1. Contexto y problema

El backend externo en `http://192.168.0.14:3020` genera guías SICM vía un cliente SOAP único y compartido (`getSicmClient`). El propio código del backend documenta un bug confirmado con datos reales: dos llamadas concurrentes a `check_rifAsync` sobre el mismo cliente pueden **cruzar sus respuestas** (un cliente termina con el RIF/SICM/nombre de otro), generando guías con datos de cliente incorrectos.

El backend mitiga el bug con una cola serializadora (`encolarLlamadaSicm`) **dentro de un solo proceso Node**. El riesgo persiste si:

1. Cualquier llamada SOAP del backend no pasa por la cola.
2. El backend corre en múltiples procesos/instancias (PM2 cluster, réplicas).
3. fpatria dispara flujos de generación en paralelo (hoy `MAX_CONCURRENT_GUIAS=3`, batch manual con `concurrency`, y `batch-guias.mjs` como proceso separado con su propia concurrencia).

**No se puede modificar el código del backend.** Las mitigaciones deben implementarse íntegramente en fpatria.

## 2. Objetivos

- **O1 — Serializar la generación de guías** a nivel global (una sola guía en vuelo a la vez) entre todos los flujos de fpatria: polling del dashboard, batch manual (web) y `batch-guias.mjs` (CLI), incluso si corren simultáneamente.
- **O2 — Verificar el cliente de la guía en SICM antes de aprobarla**: si el RIF/razón social de la guía no coincide con el de la factura, no aprobar y marcar error.
- **O3 — Reuso inteligente en batch**: si una factura ya tiene guía generada y PDF local, reusar el PDF sin llamar al API ni re-verificar.
- **O4 — PDF combinado por defecto** en `batch-guias.mjs`, construido con los PDFs locales (los reusados no se re-descargan), con flag `--no-combine` para desactivarlo.

Fuera de alcance: modificar el backend, cambiar el formato del PDF, re-verificación de guías reusadas, reconciliación preventiva (descartada: un cliente puede tener hasta 10 facturas).

## 3. Arquitectura

### 3.1 Módulo nuevo `lock-guia.mjs` — lock cross-process en SQLite

- Tabla SQLite:

  ```sql
  CREATE TABLE IF NOT EXISTS locks (
    key TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    heartbeat_at INTEGER NOT NULL
  );
  ```

- Export principal: `conLockGuia(db, fn)` — ejecuta `fn()` con el lock `'generacion_guia'` tomado.

- Adquisición (`acquire`, síncrono con `BEGIN IMMEDIATE` + reintento asíncrono):
  1. `BEGIN IMMEDIATE`.
  2. `SELECT heartbeat_at FROM locks WHERE key = 'generacion_guia'`.
  3. Sin fila → `INSERT` (owner = PID + random, heartbeat = ahora) → `COMMIT` → lock tomado.
  4. Fila con `heartbeat_at` vencido (más de `LOCK_TTL_MS = 180000` atrás) → robar: `UPDATE owner/heartbeat` → `COMMIT` → lock tomado.
  5. Fila vigente → `ROLLBACK`, esperar `250ms`, reintentar hasta `ACQUIRE_TIMEOUT_MS = 600000` (10 min), luego lanzar error.

- Heartbeat: `setInterval` cada `HEARTBEAT_MS = 30000` refrescando `heartbeat_at` mientras dure `fn()`. Se limpia y se libera (DELETE) siempre en `finally`.

- Parámetros exportados como constantes para tests.

- El servicio pasa su instancia `db` existente; `batch-guias.mjs` abre su propia conexión al mismo `data/facturas.db` (mejor-sqlite3 soporta múltiples procesos sobre el mismo archivo).

### 3.2 `pdf-utils.mjs` — helper `extraerClienteDeGuia(url)`

- Nuevo export async: adquiere browser del `BrowserPool` existente, `goto(url)` con los mismos parámetros que `sicmHtmlToPdf`, extrae `document.body.innerText` (o HTML) y localiza el RIF y la razón social de la guía.
- RIF: patrón venezolano normalizado (`[JVE]-\d{7,8}-\d` principalmente, aceptar sin guiones).
- Retorna `{ rif, nombre }` normalizados (mayúsculas, sin guiones) o `null` si la página no se puede leer o no se encuentra el RIF.
- Libera el browser en `finally` (misma disciplina que las funciones existentes).

### 3.3 `servicio-guias.mjs` — lock + verificación

- Envolver con `conLockGuia(db, ...)` el flujo completo por factura en:
  - `procesarGuia` (polling, línea ~296): todo el cuerpo de generación+aprobación.
  - `procesarJob` → `procesarUna` (batch manual, línea ~1584): el bloque `generar→verificar→aprobar` de cada factura.
  - El camino "Guia ya existe" también pasa por la verificación cuando hay datos esperados disponibles.
- Efecto: máx. 1 guía en vuelo global, dentro y entre procesos. `MAX_CONCURRENT_GUIAS`/`concurrency` siguen controlando la cola de espera pero la generación efectiva es serial.
- **Verificación antes de aprobar** (nueva función `verificarGuiaEnSicm(guiaId, link, esperado)`):
  1. Datos esperados:
     - Polling: columnas locales `rif` y `cliente` de la tabla `facturas` (pobladas por `pollFacturas` desde `obtenerFacturasVentas`).
     - Batch manual: al iniciar el job, un único fetch a `/api/facturas/obtenerFacturasVentas?limit=2000` → mapa `SERIE-NUMERO → { rif, razonSocial }`. Si la factura no está en el mapa **o el fetch falla**, se omite la verificación con warning (fail-open, mismo criterio que página ilegible).
  2. `extraerClienteDeGuia(link)` → `{ rif, nombre }` de la guía.
  3. Comparación: RIF normalizado primero; si el RIF no se pudo extraer pero sí el nombre, comparar nombre (case/accent-insensitive).
  4. **Coincide** → aprobar (flujo normal).
  5. **No coincide** → NO aprobar; `estatus_guia = 'error_guia'` con mensaje `[VERIFICACIÓN] RIF en SICM (X) no coincide con factura (Y)`; intento best-effort `POST /api/guia/anular?idGuia=...` en try/catch; log en rojo.
  6. **Página ilegible** (`null`) → aprobar con warning (fail-open).
- Nuevo setting `verificar_guia_en_sicm` (default `true`) en la tabla `config`; cargado en `cargarConfiguracion()` y editable en el panel gear del dashboard (misma mecánica que los settings existentes).

### 3.4 `batch-guias.mjs` — reuso, verificación y combinado

- Abre `data/facturas.db` (mismo path que el servicio: `join(__dirname, 'data', 'facturas.db')`); crea la tabla `locks` si no existe.
- `OUTPUT_DIR` pasa de `join(process.cwd(), 'output')` a `join(__dirname, 'output')` para rutas consistentes con el servicio.
- Flujo por factura:
  1. Consulta local: `SELECT guia_id, link_sicm, pdf_path, pdf_listo FROM facturas WHERE key = ?`.
  2. **Reuso** (O3): si `guia_id` y `pdf_listo = 1` y `fs.existsSync(pdf_path)` → usar el PDF local; contar como "ya existía"; cero llamadas al API; sin lock; sin re-verificar (decisión confirmada).
  3. Si no → **bajo `conLockGuia`**: generar (`/api/guia/generar`) → verificar (si habilitado) → aprobar (`/api/guia/aprobar`). El lock cubre solo estas llamadas (SOAP por detrás). **Fuera del lock** (tras liberar): generar PDF local `sicmHtmlToPdf(link, output/pdfs/<key>.pdf)` y registrar en `facturas` (`guia_id`, `link_sicm`, `pdf_path`, `pdf_listo=1`) para que el reuso funcione en corridas futuras.
- Manejo "Guia ya existe" (HTTP 400): si hay datos esperados, verificar antes de aprobar.
- **Combinado (O4)**: al final, **siempre** (salvo `--no-combine`):
  1. Página índice con `generarListaHtml` (link + ref de cada guía) renderizada con `sicmHtmlToPdfFromHtml`.
  2. `combinarPdfs([índice, ...pdfsLocales], output/guias-<timestamp>-<n>.pdf)`.
  3. Abrir el PDF combinado (`abrirUrl`).
- Verificación: mismo helper `verificarGuiaEnSicm` y mismo mapa de `obtenerFacturasVentas` (un fetch al inicio de la corrida).
- Nueva flag `--no-combine`; la flag `--combine-pdf` existente queda obsoleta (default on) pero se acepta sin error por compatibilidad.
- Error de verificación en CLI: no aprobar, contabilizar error con motivo, intentar anular best-effort, `process.exitCode = 1`.

## 4. Flujo de datos

```
[Factura pendiente]
    │
    ├─ Reuso (batch): facturas.db tiene guia_id + PDF local?
    │     sí → PDF local al combinado. FIN (sin API, sin lock, sin verificar)
    │
    └─ No → conLockGuia('generacion_guia') {
              POST /api/guia/generar
              → OK: guiaId + link
              → 400 "Guia ya existe": guiaId + link existentes
              → verificarGuiaEnSicm(guiaId, link, esperado)   [si verificar_guia_en_sicm]
                    • coincide          → POST /api/guia/aprobar
                    • no coincide       → NO aprobar; intento POST /api/guia/anular; error
                    • página ilegible   → aprobar + warning (fail-open)
            }  ← fin del lock
            → [batch] sicmHtmlToPdf(link, output/pdfs/<key>.pdf) + registrar en DB
    │
    └─ Combinado (batch, default): índice + PDFs locales → guias-<ts>.pdf → abrir
```

## 5. Manejo de errores

- **Lock no adquirido en 10 min** → error explícito en el log; la factura queda `pendiente`/error según flujo (el reintento del polling la vuelve a intentar en el siguiente ciclo).
- **Robo de lock**: solo ocurre si el dueño no hizo heartbeat en 180s (proceso muerto/colgado); es la red de seguridad anti-deadlock. El dueño real detecta el robo en su próximo heartbeat (UPDATE de 0 filas) y aborta su trabajo con error.
- **Verificación mismatch**: nunca se aprueba; anulación best-effort (si el endpoint no existe, se loguea y continúa); estado visible en dashboard/CLI para revisión manual.
- **Página SICM ilegible**: fail-open con warning (no bloquear la producción); el setting permite endurecer el comportamiento en el futuro.
- **PDF local fallido en batch**: se contabiliza como error de PDF pero la guía ya queda generada/aprobada en SICM; el combinado omite ese PDF y lo reporta (misma disciplina que `generarCombinado`).

## 6. Configuración

| Setting | Default | Dónde |
|---------|---------|-------|
| `verificar_guia_en_sicm` | `true` | tabla `config` + panel gear del dashboard |

Constantes del lock (en `lock-guia.mjs`): `LOCK_TTL_MS = 180000`, `HEARTBEAT_MS = 30000`, `ACQUIRE_TIMEOUT_MS = 600000`, retry `250ms`.

## 7. Pruebas

No hay framework de tests configurado; validación manual + `node --check`:

1. `node --check` en `lock-guia.mjs`, `pdf-utils.mjs`, `servicio-guias.mjs`, `batch-guias.mjs`.
2. **Lock**: arrancar servicio y correr `batch-guias.mjs` con 2 facturas a la vez; verificar en logs que nunca hay 2 guías en vuelo simultáneas.
3. **Verificación**: generar una guía de una factura conocida → debe aprobarse. Simular mismatch (o factura sin datos esperados) → no aprobar + error.
4. **Reuso**: correr batch dos veces con la misma factura; la segunda debe reusar el PDF local sin llamadas al API (verificar en logs).
5. **Combinado**: batch con mezcla de reusadas + nuevas → `guias-<ts>-<n>.pdf` con índice y todas las páginas; `--no-combine` no genera el PDF.
6. **Robo de lock**: simular proceso dueño muerto (matar el proceso a mitad de guía) → el otro adquiere tras el TTL.

## 8. Riesgos y mitigaciones

| Riesgo | Mitigación |
|--------|------------|
| Lock huérfano por crash | TTL + heartbeat + robo |
| Throughput reducido (serial) | Aceptado explícitamente por el usuario; PDFs quedan fuera del lock |
| Página SICM cambia de formato | `extraerClienteDeGuia` devuelve `null` → fail-open con warning; revisar logs |
| batch corriendo desde otra máquina/carpeta | `data/facturas.db` y `output/` relativos a `__dirname`; documentado |
| Endpoint de anulación inexistente en el API | Best-effort en try/catch; no bloquea el flujo |
