# Farma Patria — Generación de Guías SICM

Sistema de integración entre ICG (ERP distribuidor farmacéutico) y el sistema SICM del gobierno venezolano. Genera guías de despacho, las aprueba en SICM y descarga PDFs de forma automática o manual.

---

## Arquitectura

```
┌─────────────────────────────────────────────────────────┐
│  servicio-guias.mjs  (Puerto 9001)                     │
│                                                         │
│  ┌──────────────┐   ┌──────────────────────────────┐   │
│  │  /           │   │  /dashboard                   │   │
│  │  Generación  │   │  Auto-polling ZAVF            │   │
│  │  Rápida      │   │  + Toggle pausar/activar      │   │
│  │  (manual)    │   │  + PDFs cacheados             │   │
│  └──────────────┘   └──────────────────────────────┘   │
│                                                         │
│  SQLite (data/facturas.db) ← persistencia de estado     │
│  Browser pool (2x Chromium) ← PDFs eficientes          │
│  output/pdfs/ ← PDFs generados                         │
└──────────────────────┬──────────────────────────────────┘
                       │ HTTP
                       ▼
  API ICG externa (192.168.0.14:3020)
  Express 5 + MSSQL + SOAP → sicm.gob.ve
```

---

## Instalación

```bash
npm install
```

Requiere Node.js 18+ y Chrome instalado para generación de PDFs.

### Dependencias del sistema

- **better-sqlite3** — persistencia de estado SQLite
- **puppeteer** — Chromium para generación de PDF
- **pdf-lib** — combinación de PDFs

---

## Iniciar el servicio

```bash
node servicio-guias.mjs
```

Disponible en:
- **http://localhost:9001/** — Generación Rápida (manual)
- **http://localhost:9001/dashboard** — Dashboard automático

Desde otros equipos de la red:
- **http://192.168.0.30:9001/**

---

## Modo 1: Generación Rápida (`/`)

Para generar guías de forma manual y puntual.

### Pasos

1. Abrir **http://localhost:9001/**
2. Pegar las facturas en el textarea (una por línea, formato `SERIE-NUMERO`)
   ```
   ZAVF-217001
   ZAVF-217002
   ZAVF-217003
   ```
3. Configurar:
   - **Concurrencia**: guías a procesar en paralelo (1-6, default 2)
   - **Modo**: "Generar + Aprobar" (default) o "Solo generar"
   - **Abrir enlaces**: abre cada guía en el navegador al finalizar
   - **Combinar en PDF**: descarga todas las guías y las combina en un solo PDF
4. Hacer clic en **Iniciar**
5. Monitorear el progreso en la barra y el log en tiempo real

### Resultado

- Cada factura pasa por: Pendiente → Generando → Generada → **Verificada** → Aprobada
- Antes de aprobar, se compara el RIF/nombre del cliente de la guía SICM contra la factura (ver `verificar-guia.mjs`). Si hay discrepancia, no se aprueba y se intenta anular la guía.
- Si está habilitado "Combinar en PDF", se genera un PDF combinado al final
- Si "Abrir enlaces" está marcado, se abren las guías en el navegador
- Todo el ciclo generar → verificar → aprobar se serializa con un lock global SQLite compartido con el dashboard y el CLI (ver `lock-guia.mjs`)

---

## Modo 2: Dashboard Automático (`/dashboard`)

Monitoreo y generación automática de guías para facturas ZAVF. Polling cada 10 segundos a la API de ICG.

### Navegación

- Desde **/**: hacer clic en "📊 Dashboard automático"
- Desde **/dashboard**: hacer clic en "⚙ Generación rápida"

### Panel de control

En la parte superior del dashboard:

| Elemento | Descripción |
|----------|-------------|
| **Polling: ACTIVO** (verde) | El sistema está buscando y procesando facturas automáticamente |
| **Polling: INACTIVO** (rojo) | El sistema está pausado, no despacha nuevas guías/PDFs |
| Botón **Pausar/Activar** | Alterna el estado del polling (persiste reinicios) |
| **Procesando:** | Muestra guías y PDFs en proceso actual |

### Filtros

- **Todas / Pendientes / Generando / Con guía / Error guía / Error PDF**: filtra por estatus
- **Buscar**: filtra por serie, número o nombre de cliente
- **🔄 Refrescar**: actualiza los datos manualmente

### Tabla de facturas

| Columna | Descripción |
|---------|-------------|
| ☐ | Checkbox para selección múltiple |
| **Doc** | Serie-Número de la factura (ej: ZAVF-217001) |
| **Fecha** | Fecha de la factura |
| **Cliente** | Razón social del cliente |
| **Guía** | Badge de estatus de la guía SICM |
| **PDF** | Icono de PDF o estado de generación |
| **Acciones** | Botones de acción disponibles |

### Badges de estatus

| Badge | Significado |
|-------|-------------|
| ⏳ Pend. | Factura sin procesar |
| 🔄 Gen. N/10 | Generando guía (intento N de 10) |
| ✅ Gen. | Guía generada en SICM |
| ✅ Apr. | Guía aprobada en SICM |
| ❌ Error | Error generando guía (ver tooltip) |
| 🚫 Anul. | Guía anulada |

### Acciones por fila

| Botón | Cuándo aparece | Acción |
|-------|---------------|--------|
| 🔗 | Si hay `link_sicm` | Abre la guía en SICM |
| ↻ Guía | Si estatus es `error_guia` | Resetea intentos y reintenta |
| ↻ PDF | Si guía OK pero PDF falló (10/10) | Resetea intentos PDF y reintenta |

### Panel de configuración (⚙)

Junto al botón de Pausar/Activar hay un icono de engranaje que abre el panel de configuración:

| Campo | Default | Rango | Descripción |
|-------|---------|-------|-------------|
| **Guías simultáneas** | 3 | 1-10 | Cuántas guías SICM se encolan en paralelo (igual se serializan en el lock global) |
| **PDFs simultáneos** | 2 | 1-6 | Cuántos PDFs se generan al mismo tiempo |
| **Intervalo de polling (ms)** | 10000 | 2000-60000 | Cada cuántos ms el dashboard revisa nuevas facturas |
| **Retardo entre guías (ms)** | 500 | 0-5000 | Pausa entre cada guía para no saturar SICM/API |
| **Verificar cliente en SICM** | ✔ | on/off | Compara el RIF del cliente en la guía SICM antes de aprobarla (desactivar solo para depurar) |

Los cambios se persisten en SQLite y se cargan automáticamente al iniciar el servidor. El intervalo de polling se reinicia en caliente.

### Acciones en lote (botones inferiores)

| Botón | Acción |
|-------|--------|
| **⚡ Generar** | Inserta las facturas seleccionadas como pendientes para generación |
| **↻ Reintentar** | Resetea errores de las facturas seleccionadas |
| **↻ Reintentar todos** | Resetea TODOS los errores (guía y PDF) en el sistema |
| **📥 Descargar PDFs** | Descarga el PDF combinado de las facturas seleccionadas con PDF listo |
| **📦 Combinar en PDF** | Combina los PDFs seleccionados en un solo archivo (no borra los individuales) |

> **Nota:** Combinar PDF **no elimina** los PDFs individuales. Se conservan en `output/pdfs/` para futuras combinaciones. Si faltan archivos en disco, el endpoint responde con error listando los keys faltantes — usa "Reintentar" para regenerarlos.

### Estadísticas (counters)

| Counter | Descripción |
|---------|-------------|
| Total | Total de facturas ZAVF en la base |
| Pendientes | Facturas sin procesar |
| Generando | Guías en proceso |
| Con guía | Guías generadas + aprobadas |
| Errores guía | Facturas con error definitivo |
| PDFs listos | PDFs generados exitosamente |
| PDFs pend. | Facturas con guía OK pero sin PDF |

---

## Modo 3: Batch CLI (`batch-guias.mjs`)

Procesa un lote de facturas desde la terminal. Comparte la base SQLite con el dashboard (misma `data/facturas.db`), así que reutiliza guías y PDFs ya generados.

```bash
node batch-guias.mjs <facturas.txt> [opciones]
```

| Flag | Descripción |
|------|-------------|
| `--api-url` | URL de la API ICG (default `http://192.168.0.14:3020`) |
| `--delay` | Pausa entre guías en ms (default 500) |
| `--concurrency` | Workers de generación (default 3; igual se serializan en el lock global) |
| `--generate-only` | Genera sin aprobar |
| `--no-combine` | No genera el PDF combinado (por defecto sí se combina en `output/combinado_<fecha>.pdf`) |
| `--no-open` | No abre el PDF combinado al final |
| `--output-dir` | Directorio de salida (default `output/` relativo al proyecto) |

### Comportamiento

- **Reuso**: las facturas con `guia_id` + `pdf_listo` + archivo PDF existente se reportan como `REUSADA` sin tocar la API.
- **Verificación**: las guías nuevas se verifican contra el cliente de la factura antes de aprobar (igual que el dashboard).
- **Lock global**: el ciclo generar → verificar → aprobar se ejecuta bajo el mismo lock SQLite que el servicio; si el dashboard está generando, el CLI espera su turno (y viceversa).
- **PDF local**: las guías nuevas se descargan a `output/pdfs/<key>.pdf` y se registran en la base, por lo que el dashboard las reutiliza.
- `--combine-pdf` sigue aceptado como alias obsoleto de `--no-combine` (invertido).

---

## Comportamiento del sistema

### Flujo automático (polling activo)

```
Cada 10 segundos:
  1. Fetch facturas ZAVF de la API ICG
  2. Merge/actualizar estados en SQLite
  3. Despachar guías pendientes (colas; generación serializada por lock global)
  4. Despachar PDFs pendientes (hasta 2 en paralelo)
```

### Flujo de una guía (generar → verificar → aprobar)

```
  1. Generar guía en SICM (POST /api/guia/generar, reintentos con backoff)
  2. Verificar cliente: extraer RIF/nombre de la página SICM y comparar con la factura
     - Coincide        → aprobar (POST /api/guia/aprobar)
     - No coincide     → NO aprobar; marcar error_guia [VERIFICACIÓN]; anular guía (best-effort)
     - Página ilegible → aprobar con advertencia (fail-open)
  3. Todo lo anterior bajo conLockGuia() — un solo proceso a la vez
```

### Flujo con polling pausado

```
Cada 10 segundos:
  1. Fetch facturas ZAVF de la API ICG
  2. Merge/actualizar estados en SQLite
  3. ✗ NO despacha guías nuevas
  4. ✗ NO despacha PDFs nuevos
  5. ✓ Lo que está en cola SE TERMINA
```

### Reintentos

- **Guías**: hasta 10 intentos en auto-polling. En modo manual (job), 3 intentos con backoff exponencial (2s/4s/8s) usando `withRetry()`. Errores "SICM del cliente no encontrado" son permanentes (no reintentan).
- **PDFs**: hasta 10 intentos en auto-polling. En modo combinado, `fetchPdfWithRetry()` con 5 intentos y 1s entre intentos. Los browsers Chromium se reutilizan via pool (máx 2 concurrentes).
- **Delay entre guías**: 500ms default para no saturar SICM/API. Configurable via `--delay` en batch.
- **Lock busy**: si el lock global está ocupado por el otro proceso, se espera hasta 10 minutos (robo tras 180s sin heartbeat) antes de fallar.
- Los contadores se resetean al hacer clic en "Reintentar" o "Reintentar todos".

### Persistencia

Todo el estado se guarda en SQLite (`data/facturas.db`):
- Facturas, estatus, intentos, errores, links SICM
- Estado del polling (activo/pausado)
- Sobrevive reinicios del servidor

---

## Endpoints API

| Método | Ruta | Descripción |
|--------|------|-------------|
| `GET` | `/` | Página de Generación Rápida |
| `GET` | `/dashboard` | Dashboard automático |
| `GET` | `/api/dashboard/config` | Configuración actual del sistema |
| `POST` | `/api/dashboard/config` | Actualizar configuración `{ max_concurrent_guias, max_concurrent_pdfs, poll_interval_ms, delay_between_guias_ms, verificar_guia_en_sicm }` |
| `GET` | `/api/dashboard/facturas?estado=&q=` | JSON con facturas filtradas |
| `GET` | `/api/dashboard/stats` | JSON con estadísticas |
| `GET` | `/api/dashboard/polling` | Estado del polling + métricas colas |
| `POST` | `/api/dashboard/polling` | Toggle polling `{ enabled: true/false }` |
| `POST` | `/api/dashboard/reintentar` | Resetear error `{ key, tipo }` |
| `POST` | `/api/dashboard/reintentar-todos` | Resetear todos los errores |
| `POST` | `/api/dashboard/generar-manual` | Insertar facturas `{ facturas: ["ZAVF-1", ...] }` |
| `GET` | `/api/dashboard/pdf/:key.pdf` | Descargar PDF individual |
| `POST` | `/api/dashboard/combinar` | Combinar PDFs `{ keys: [...] }` |
| `GET` | `/api/scim/status` | Estado de SICM |

---

## Variables de entorno

| Variable | Default | Descripción |
|----------|---------|-------------|
| `POLL_INTERVAL` | `10000` | Intervalo de polling en ms |

---

## Archivos importantes

| Archivo | Descripción |
|---------|-------------|
| `servicio-guias.mjs` | Servidor principal (todo el sistema) — web UI en puerto 9001 |
| `batch-guias.mjs` | CLI batch processor con retry, delay, reuso de PDFs y combinado por defecto |
| `pdf-utils.mjs` | Generación de PDFs con pool de browsers Chromium |
| `lock-guia.mjs` | Lock global cross-process (SQLite `locks`) que serializa generar→verificar→aprobar |
| `verificar-guia.mjs` | Verificación pre-aprobación del cliente en la guía SICM |
| `data/facturas.db` | Base de datos SQLite (estado persistente) |
| `output/pdfs/` | PDFs individuales generados |
| `output/` | PDFs combinados |

---

## Solución de problemas

### El dashboard no carga facturas
1. Verificar que la API ICG esté corriendo en `192.168.0.14:3020`
2. Verificar el indicador SICM Web/API en la barra superior

### Las guías no se generan
1. Verificar que el polling esté en "ACTIVO" (no pausado)
2. Verificar que haya facturas "Pendientes"
3. Verificar logs en la consola del servidor

### Los PDFs no se generan
1. Verificar que Chrome esté instalado
2. Verificar que la guía esté aprobada en SICM
3. Verificar el `link_sicm` de la factura

### Error "SICM del cliente no encontrado"
El cliente no tiene registro en SICM. Es un error permanente, no se reintentará. Verificar el RIF del cliente en el sistema.

### El servidor no inicia
1. Verificar Node.js 18+: `node --version`
2. Verificar dependencias: `npm install`
3. Verificar que el puerto 9001 no esté en uso

---

## Desarrollo

```bash
# Iniciar en modo desarrollo
node servicio-guias.mjs

# Verificar PDF utils
node --check pdf-utils.mjs
```

No hay linter, formatter, typechecker ni CI configurado.
