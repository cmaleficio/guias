# Fase 2: Frontend Vue 3 SPA

**Fecha:** 2026-07-30
**Stack:** Vue 3 + Vite + vue-router (history mode) + vanilla CSS
**Ubicación:** Todo dentro de `fpatria_v2/` — el frontend vive en `fpatria_v2/frontend/`, el backend sirve el build desde `fpatria_v2/backend/app/static/`
**Proxy:** Vite dev server `/api/*` → `http://localhost:5000`
**Producción:** Flask sirve build desde `fpatria_v2/backend/app/static/`

## Estructura de archivos (dentro de `fpatria_v2/`)

```
frontend/
├── index.html
├── package.json
├── vite.config.js
└── src/
    ├── main.js
    ├── App.vue
    ├── router/index.js
    ├── views/
    │   ├── GeneracionRapida.vue
    │   └── Dashboard.vue
    ├── components/
    │   ├── FacturasTable.vue
    │   ├── StatsCards.vue
    │   ├── ConfigPanel.vue
    │   ├── ProgressLog.vue
    │   └── PollingToggle.vue
    └── composables/
        ├── useApi.js
        └── useSSE.js
```

## Rutas (vue-router history mode)

| Ruta | Componente | Descripción |
|------|-----------|-------------|
| `/` | Redirect a `/dashboard` | Raíz |
| `/dashboard` | `Dashboard.vue` | Vista principal con polling toggle, stats, tabla, combinar |
| `/rapida` | `GeneracionRapida.vue` | Generación manual con SSE en vivo |

## Componentes

### GeneracionRapida.vue
- Textarea para pegar facturas (formato `SERIE-NUMERO`, separadas por coma o salto de línea)
- Select de modo: "Generar + Aprobar" / "Solo generar"
- Checkbox "Combinar en PDF"
- Botón "Iniciar" → `POST /api/rapida/job`
- `useSSE` suscribe a `/api/rapida/job/<id>/events`
- `ProgressLog.vue` muestra barra de progreso y log en vivo
- Al completar: botón descargar PDF combinado (si aplica)
- Navegación al dashboard via link

### Dashboard.vue
- `PollingToggle.vue` en la cabecera
- Ícono de engranaje → `ConfigPanel.vue` (modal/accordion)
- `StatsCards.vue` con 6 tarjetas (total, pendientes, en generación, con guía, errores guía, PDFs listos, PDFs pendientes)
- `FacturasTable.vue` con:
  - Checkbox por fila (selección múltiple)
  - Filtro por estado (dropdown) y búsqueda (text input)
  - Columnas: Key, Cliente, Estado Guía (badge), PDF (badge/link), Intentos, Acciones
  - Paginación (50 por página, controles abajo)
  - Badges de estado (mismo estilo visual que el frontend actual)
- `useSSE` suscribe a `/api/dashboard/events` para actualizaciones en vivo
- Botones de acción en lote:
  - "Reintentar seleccionados" → `POST /api/dashboard/reintentar`
  - "Reintentar todos los errores" → `POST /api/dashboard/reintentar-todos`
  - "Descargar PDFs seleccionados"
  - "Combinar seleccionados en PDF" → `POST /api/dashboard/combinar`

### FacturasTable.vue
- Props: `facturas: Factura[]`, `loading: boolean`
- Emits: `select(keys: string[])`, `reintentar(key, tipo)`
- Badges por estatus:
  - `pendiente`: gris "Pendiente"
  - `generando`: azul animado "N/10"
  - `generada`: verde "Gen."
  - `aprobada`: verde oscuro "Apr."
  - `error_guia`: rojo con tooltip
  - `anulada`: gris "Anulada"
- PDF column:
  - `pdf_listo=1`: enlace al PDF (verde)
  - `pdf_listo=0`: "En cola" o "Error" según intentos
- Checkbox select-all en header

### StatsCards.vue
- Props: `stats: object`
- 7 tarjetas: Total, Pendientes, Generando, Con Guía, Errores Guía, PDFs Listos, PDFs Pendientes
- Mismo estilo de cards que el dashboard actual

### ConfigPanel.vue
- Pestañas: "Rendimiento" y "Apariencia"
- Pestaña Rendimiento:
  - Campos: max_concurrent_guias, max_concurrent_pdfs, poll_interval_ms, delay_between_guias_ms
  - Slider o input numérico con validación (mismos bounds que backend)
  - Botón "Guardar" → `POST /api/config`
  - Feedback de éxito/error
- Pestaña Apariencia:
  - Toggle claro/oscuro (persistido en localStorage)
  - Selector de color primario (theme accent): 6-8 colores predefinidos (azul, verde, naranja, rojo, púrpura, gris)
  - Preview en vivo del color seleccionado
  - Los colores se aplican via CSS custom properties en :root
- Persistencia: tema y color guardados en localStorage, no en backend

### ProgressLog.vue
- Props: `events: SSEEvent[]`, `total: number`, `completed: number`
- Barra de progreso con porcentaje
- Log en tiempo real (scroll automático)
- Cada entrada: ref, status (ok/error en verde/rojo), detalle

### PollingToggle.vue
- Props: `enabled: boolean`
- Emits: `toggle(enabled: boolean)`
- Botón toggle verde/rojo con label "Activo"/"Pausado"
- Indicador animado de actividad (pulso verde cuando hay ciclo activo)

## Composables

### useApi.js
- `useApi()` → `{ get, post }`
- Wrapper sobre `fetch` con manejo de errores, JSON automático
- Inyecta `baseUrl` según entorno (proxy Vite en dev, misma origen en prod)

### useSSE.js
- `useSSE(url, handlers)` → `{ close }`
- Wrapper sobre `EventSource`
- `handlers`: objeto `{ eventName: callback }`
- Reconexión automática (3s delay, sin límite)
- Heartbeat detecta conexión caída
- Cleanup en `onUnmounted`

## Build y deploy

**Desarrollo:**
```bash
cd fpatria_v2/frontend
npm install
npm run dev   # :5173 con proxy /api/* → localhost:5000
```

**Producción:**
```bash
cd fpatria_v2/frontend
npm run build   # → frontend/dist/
```
Archivos copiados a `fpatria_v2/backend/app/static/`. Flask sirve con ruta catch-all para history mode:

```python
from flask import send_from_directory

@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def serve_spa(path):
    if path and os.path.exists(os.path.join(static_dir, path)):
        return send_from_directory(static_dir, path)
    return send_from_directory(static_dir, "index.html")
```

## Dependencias

```json
{
  "dependencies": {
    "vue": "^3.5",
    "vue-router": "^4.5"
  },
  "devDependencies": {
    "@vitejs/plugin-vue": "^5",
    "vite": "^6"
  }
}
```

Sin Pinia (estado local en cada vista), sin Tailwind (CSS vanilla, mismo estilo visual del frontend actual), sin librerías de UI.

## Temas por resolver

- Ruta catch-all en Flask para history mode
- Script de copia de build de frontend a static de backend
- Archivo `.gitignore` para `node_modules/` y `dist/`
