# Plan: Bug fixes + Consola embebida

**Fecha:** 2026-07-20
**Archivo:** `servicio-guias.mjs` (único archivo a modificar)

---

## Bug 1: Botón Reintentar PDF no funciona

### Root Cause
`dbResetearIntentos(key, 'pdf')` en línea 136 solo resetea `intentos_pdf = 0` en DB. El endpoint `POST /api/dashboard/reintentar` (línea 1374) ejecuta este reset y devuelve `{ ok: true }`, pero **NO dispara `procesarPdf()`**. El PDF solo se regenera en el próximo ciclo de `pollFacturas()` (cada 10s), y solo si `pollingEnabled` es true.

### Fix
En el endpoint `POST /api/dashboard/reintentar` (línea 1374), después de `dbResetearIntentos(key, tipo)`:
- Si `tipo === 'guia'`: resetear y **disparar `programarProcesamientoGuia()`** inmediatamente (ya que el polling hace esto, pero el reintentar manual no)
- Si `tipo === 'pdf'`: resetear y **disparar `procesarPdf()`** inmediatamente con los datos actualizados de la DB

**Cambios en el endpoint (línea ~1374):**
```js
// Después de dbResetearIntentos(key, tipo):
const updated = dbGetFactura(key);
if (tipo === 'guia' && updated) {
  db.prepare('UPDATE facturas SET estatus_guia = ?, intentos_guia = intentos_guia + 1 WHERE key = ?').run('generando', key);
  updated.intentos_guia += 1;
  programarProcesamientoGuia(updated);
} else if (tipo === 'pdf' && updated) {
  db.prepare('UPDATE facturas SET intentos_pdf = intentos_pdf + 1 WHERE key = ?').run(key);
  updated.intentos_pdf += 1;
  programarProcesamientoPdf(updated);
}
```

**Nota:** `dbGetFactura` y `programarProcesamientoGuia/Pdf` ya están definidos en el archivo — no hay que crear nada nuevo.

---

## Bug 2: Combinar debe regenerar PDFs faltantes automáticamente

### Root Cause
Endpoint `POST /api/dashboard/combinar` (línea 1436): si `fs.existsSync(p)` es false para algún key, retorna 400 inmediatamente sin intentar regenerar.

### Fix
Reemplazar la verificación `fs.existsSync` con lógica que:
1. Para cada key, verifica si el archivo existe en disco
2. Si **no existe**, busca la factura en DB
3. Si tiene `link_sicm`, llama `procesarPdf()` y **espera** a que termine
4. Si el PDF se generó exitosamente, agrega el path
5. Si no tiene `link_sicm` o la regeneración falla, retorna error para ese key
6. Una vez resueltos todos los faltantes, procede a combinar

**Lógica reemplazada (líneas ~1447-1456):**
```js
const pdfPaths = [];
for (const key of keys) {
  let p = path.join(OUTPUT_DIR, 'pdfs', `${key}.pdf`);
  if (!fs.existsSync(p)) {
    // Intentar regenerar
    const factura = dbGetFactura(key);
    if (!factura || !factura.link_sicm) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `PDF no encontrado y sin link SICM: ${key}`, key }));
      return;
    }
    try {
      const entry = { ...factura, intentos_pdf: 0 };
      await procesarPdf(entry);
    } catch (e) { /* ignore — check if file exists below */ }
    // Re-verificar después de regenerar
    if (!fs.existsSync(p)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `No se pudo regenerar PDF: ${key}`, key }));
      return;
    }
  }
  pdfPaths.push(p);
}
```

---

## Feature: Consola embebida en el dashboard

### Diseño
Panel lateral derecho resizable con logs en tiempo real del sistema.

**Componentes:**

#### 1. Log buffer (servidor)
- Array circular en memoria (máx 500 entradas)
- Interceptar `console.log`, `console.warn`, `console.error` para capturar mensajes
- Cada entrada: `{ timestamp, level, message }`

#### 2. SSE endpoint
- `GET /api/dashboard/logs` — stream de eventos SSE con los logs del buffer
- Al conectar, enviar los últimos 100 logs como backfill
- Nuevo log → `data: { timestamp, level, message }\n\n`

#### 3. UI Panel
- Panel fijo al lado derecho, resizable con drag handle
- Header con toggle para mostrar/ocultar
- Contenido: scroll automático, cada línea coloreada por level (info=azul, warn=amber, error=rojo)
- **Responsive:** en pantallas < 768px, el panel se convierte en overlay flotante
- **Resizable:** handle de 6px a la izquierda del panel, drag para redimensionar (mín 250px, máximo 50% viewport)
- Indicadores de estado del sistema en el header del panel: facturas pendientes, activas, polling on/off

**Layout modificado:**
```
┌──────────────────────────────────────┬─────────────┐
│          Tabla de facturas           │   Consola   │
│  (actualmente ocupa 100% width)      │   (300px)   │
│                                      │             │
│                                      │  logs...    │
│                                      │             │
├──────────────────────────────────────┴─────────────┤
│              Sticky bottom bar                      │
└─────────────────────────────────────────────────────┘
```

**CSS nuevo:**
- `.dashboard-wrap` — flexbox container (tabla + consola)
- `.tabla-wrap` — flex: 1, min-width: 0
- `.console-panel` — width: 300px, border-left, flex-shrink: 0
- `.console-resize-handle` — width: 6px, cursor: col-resize, position absolute left
- `.console-header` — sticky top, muestra estado
- `.console-body` — overflow-y: auto, font monospace, font-size 12px
- Media query `@media (max-width: 768px)` — panel como overlay flotante

**JS nuevo:**
- `initConsole()` — conectar SSE a `/api/dashboard/logs`, renderizar entradas
- `toggleConsole()` — mostrar/ocultar panel
- Resize handler con mousedown/mousemove/mouseup
- `addLogEntry(entry)` — insertar línea en el panel, auto-scroll

### Cambios en el HTML template
1. Envolver `.tabla-wrap` + nuevo `.console-panel` en un `.dashboard-wrap` flexbox
2. Agregar CSS para panel, resize handle, responsive
3. Agregar JS para SSE connection, resize logic, toggle
4. Mover los indicadores de estado del header al panel header

### Datos del sistema en el panel
- Fetch `GET /api/dashboard/stats` cada 5s (ya existe)
- Mostrar en el header del panel: "Pendientes: X | Generando: X | Polling: ON/OFF"

---

## Archivos a modificar

| Archivo | Cambios |
|---------|---------|
| `servicio-guias.mjs` | Bug1 fix (endpoint reintentar), Bug2 fix (endpoint combinar), log buffer + SSE endpoint, dashboard HTML/CSS/JS (panel consola) |

## Orden de ejecución

1. Bug 1 — reintentar endpoint
2. Bug 2 — combinar endpoint
3. Feature — log buffer + SSE (servidor)
4. Feature — consola UI (HTML/CSS/JS)
5. Verificar todo junto
