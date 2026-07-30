# Fase 2: Frontend Vue 3 SPA Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Vue 3 SPA to replace the inline HTML/JS frontend of the Node.js project

**Architecture:** Vue 3 + Vite dev server proxies `/api/*` to Flask on `localhost:5000`. In production, Flask serves the built SPA from `backend/app/static/`. vue-router in history mode for clean URLs. Two views (Dashboard, GeneracionRapida) with 5 reusable components. SSE replaces polling. Theme system with light/dark toggle and accent color selector.

**Tech Stack:** Vue 3.5, Vite 6, vue-router 4.5, vanilla CSS with custom properties

## Global Constraints

- All paths: `fpatria_v2/` is the project root
- Frontend code: `fpatria_v2/frontend/`
- Backend serves built assets: `fpatria_v2/backend/app/static/`
- No Pinia, no Tailwind, no external UI libraries
- Same visual style as current dashboard (dark cards, colored badges)
- CSS custom properties for theming (light/dark + accent color)

## File Structure

```
fpatria_v2/
├── frontend/
│   ├── index.html
│   ├── package.json
│   ├── vite.config.js
│   └── src/
│       ├── main.js
│       ├── App.vue
│       ├── router/index.js
│       ├── views/
│       │   ├── GeneracionRapida.vue
│       │   └── Dashboard.vue
│       ├── components/
│       │   ├── FacturasTable.vue
│       │   ├── StatsCards.vue
│       │   ├── ConfigPanel.vue
│       │   ├── ProgressLog.vue
│       │   └── PollingToggle.vue
│       └── composables/
│           ├── useApi.js
│           └── useSSE.js
```

---
### Task 1: Scaffold Vue 3 project with Vite + vue-router

**Files:**
- Create: `fpatria_v2/frontend/package.json`
- Create: `fpatria_v2/frontend/vite.config.js`
- Create: `fpatria_v2/frontend/index.html`

**Interfaces:**
- Produces: Vite dev server on port 5173 with proxy `/api/*` → `http://localhost:5000`

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "fpatria-frontend",
  "private": true,
  "version": "1.0.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "vue": "^3.5.0",
    "vue-router": "^4.5.0"
  },
  "devDependencies": {
    "@vitejs/plugin-vue": "^5.2.0",
    "vite": "^6.0.0"
  }
}
```

- [ ] **Step 2: Create `vite.config.js`**

```js
import { defineConfig } from "vite"
import vue from "@vitejs/plugin-vue"

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:5000",
        changeOrigin: true,
      },
    },
  },
})
```

- [ ] **Step 3: Create `index.html`**

```html
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Farma Patria — Guías SICM</title>
</head>
<body>
  <div id="app"></div>
  <script type="module" src="/src/main.js"></script>
</body>
</html>
```

- [ ] **Step 4: Install dependencies**

Run: `cd fpatria_v2/frontend && npm install`
Expected: `node_modules/` created, `package-lock.json` created

- [ ] **Step 5: Commit**

```bash
git add frontend/package.json frontend/vite.config.js frontend/index.html frontend/package-lock.json
git commit -m "feat(frontend): scaffold Vite + Vue 3 project"
```

---
### Task 2: Create composables (useApi + useSSE)

**Files:**
- Create: `fpatria_v2/frontend/src/composables/useApi.js`
- Create: `fpatria_v2/frontend/src/composables/useSSE.js`

**Interfaces:**
- Produces: `useApi()` → `{ get(url, opts?), post(url, body?) }`
- Produces: `useSSE(url, handlers)` → `{ close }` where handlers is `{ "event-name": callback }`

- [ ] **Step 1: Create `useApi.js`**

```js
export function useApi() {
  async function get(url, opts = {}) {
    const res = await fetch(url, opts)
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(err.error || `HTTP ${res.status}`)
    }
    return res.json()
  }

  async function post(url, body) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(err.error || `HTTP ${res.status}`)
    }
    return res.json()
  }

  return { get, post }
}
```

- [ ] **Step 2: Create `useSSE.js`**

```js
export function useSSE(url, handlers = {}) {
  let eventSource = null
  let closed = false

  function connect() {
    if (closed) return
    eventSource = new EventSource(url)

    eventSource.addEventListener("message", (e) => {
      try {
        const data = JSON.parse(e.data)
        if (handlers.message) handlers.message(data)
      } catch {}
    })

    const defaultHandler = (eventName) => (e) => {
      try {
        const data = JSON.parse(e.data)
        if (handlers[eventName]) handlers[eventName](data)
      } catch {}
    }

    const knownEvents = Object.keys(handlers)
    knownEvents.forEach((name) => {
      if (name !== "message") {
        eventSource.addEventListener(name, defaultHandler(name))
      }
    })

    eventSource.onerror = () => {
      if (closed) return
      eventSource.close()
      setTimeout(connect, 3000)
    }
  }

  connect()

  function close() {
    closed = true
    if (eventSource) {
      eventSource.close()
      eventSource = null
    }
  }

  return { close }
}
```

- [ ] **Step 3: Verify imports work (syntax check)**

Run: `cd fpatria_v2/frontend && node -e "import('./src/composables/useApi.js').then(m => console.log('OK'))"`
Expected: `OK`

- [ ] **Step 4: Commit**

```bash
git add frontend/src/composables/useApi.js frontend/src/composables/useSSE.js
git commit -m "feat(frontend): add useApi and useSSE composables"
```

---
### Task 3: Create global styles and theme system

**Files:**
- Create: `fpatria_v2/frontend/src/assets/styles.css`

**Interfaces:**
- Consumes: CSS custom property naming convention from spec
- Produces: CSS variables for light/dark + accent colors, base styles

- [ ] **Step 1: Create `src/assets/styles.css`**

```css
:root {
  --accent: #2196f3;
  --accent-hover: #1976d2;
  --accent-light: #bbdefb;
  --bg-primary: #1a1a2e;
  --bg-secondary: #16213e;
  --bg-card: #0f3460;
  --bg-input: #1a1a3e;
  --text-primary: #e0e0e0;
  --text-secondary: #a0a0b0;
  --text-muted: #6c6c80;
  --border: #2a2a4a;
  --success: #4caf50;
  --warning: #ff9800;
  --error: #f44336;
  --info: #2196f3;
  --body-font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --radius: 6px;
  --shadow: 0 2px 8px rgba(0,0,0,.3);
}

[data-theme="light"] {
  --bg-primary: #f5f5f5;
  --bg-secondary: #ffffff;
  --bg-card: #ffffff;
  --bg-input: #ffffff;
  --text-primary: #212121;
  --text-secondary: #616161;
  --text-muted: #9e9e9e;
  --border: #e0e0e0;
  --shadow: 0 2px 8px rgba(0,0,0,.1);
}

[data-theme="dark"] {
  --bg-primary: #1a1a2e;
  --bg-secondary: #16213e;
  --bg-card: #0f3460;
  --bg-input: #1a1a3e;
  --text-primary: #e0e0e0;
  --text-secondary: #a0a0b0;
  --text-muted: #6c6c80;
  --border: #2a2a4a;
  --shadow: 0 2px 8px rgba(0,0,0,.3);
}

*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

body {
  font-family: var(--body-font);
  background: var(--bg-primary);
  color: var(--text-primary);
  line-height: 1.5;
  min-height: 100vh;
}

a { color: var(--accent); text-decoration: none; }
a:hover { color: var(--accent-hover); }

input, select, textarea, button {
  font-family: inherit;
  font-size: inherit;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border: none;
  border-radius: var(--radius);
  cursor: pointer;
  font-size: 14px;
  font-weight: 500;
  transition: background .2s, opacity .2s;
}

.btn:disabled { opacity: .5; cursor: not-allowed; }

.btn-primary { background: var(--accent); color: #fff; }
.btn-primary:hover:not(:disabled) { background: var(--accent-hover); }

.btn-success { background: var(--success); color: #fff; }
.btn-warning { background: var(--warning); color: #fff; }
.btn-error { background: var(--error); color: #fff; }

.btn-outline {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-primary);
}
.btn-outline:hover:not(:disabled) { background: var(--bg-secondary); }

.card {
  background: var(--bg-card);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 16px;
}

.badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 12px;
  font-size: 12px;
  font-weight: 600;
}

.badge-pendiente { background: #607d8b; color: #fff; }
.badge-generando { background: #2196f3; color: #fff; }
.badge-generada { background: #4caf50; color: #fff; }
.badge-aprobada { background: #2e7d32; color: #fff; }
.badge-error_guia { background: #f44336; color: #fff; }
.badge-anulada { background: #9e9e9e; color: #fff; }
```

- [ ] **Step 2: Commit**

```bash
git add frontend/src/assets/styles.css
git commit -m "feat(frontend): add global styles and theme system"
```

---
### Task 4: Create FacturasTable component

**Files:**
- Create: `fpatria_v2/frontend/src/components/FacturasTable.vue`

**Interfaces:**
- Props: `facturas: Array`, `loading: Boolean`
- Emits: `select(keys)`, `reintentar(key, tipo)`

- [ ] **Step 1: Create `FacturasTable.vue`**

```vue
<template>
  <div class="table-container">
    <table v-if="!loading">
      <thead>
        <tr>
          <th>
            <input type="checkbox" :checked="allSelected" @change="toggleAll" />
          </th>
          <th>Factura</th>
          <th>Cliente</th>
          <th>Estado Guía</th>
          <th>PDF</th>
          <th>Intentos</th>
          <th>Acciones</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="f in facturas" :key="f.key">
          <td>
            <input type="checkbox" :checked="selected.has(f.key)" @change="toggle(f.key)" />
          </td>
          <td>{{ f.key }}</td>
          <td>{{ f.cliente || "-" }}</td>
          <td>
            <span :class="'badge badge-' + f.estatus_guia">
              {{ estatusLabel(f) }}
            </span>
          </td>
          <td>
            <a v-if="f.pdf_listo && f.pdf_path" :href="'/api/dashboard/pdf/' + f.key + '.pdf'" target="_blank" class="pdf-link">PDF</a>
            <span v-else-if="f.estatus_guia === 'generada' || f.estatus_guia === 'aprobada'" class="text-muted">En cola</span>
            <span v-else class="text-muted">-</span>
          </td>
          <td>
            <span :title="'Guía: ' + f.intentos_guia + '/' + f.max_intentos_guia + ' | PDF: ' + f.intentos_pdf + '/' + f.max_intentos_pdf">
              {{ f.intentos_guia }}/{{ f.max_intentos_guia }}
            </span>
          </td>
          <td class="actions">
            <button v-if="f.estatus_guia === 'error_guia'" class="btn btn-warning btn-sm" @click="$emit('reintentar', f.key, 'guia')" title="Reintentar guía">↻</button>
            <button v-if="f.estatus_guia === 'error_guia'" class="btn btn-error btn-sm" @click="$emit('reintentar', f.key, 'pdf')" title="Reintentar PDF">↻PDF</button>
          </td>
        </tr>
        <tr v-if="facturas.length === 0">
          <td colspan="7" class="text-center text-muted">No hay facturas</td>
        </tr>
      </tbody>
    </table>
    <div v-else class="loading">Cargando...</div>
  </div>
</template>

<script>
export default {
  name: "FacturasTable",
  props: {
    facturas: { type: Array, default: () => [] },
    loading: { type: Boolean, default: false },
  },
  emits: ["select", "reintentar"],
  data() {
    return { selected: new Set() }
  },
  computed: {
    allSelected() {
      return this.facturas.length > 0 && this.selected.size === this.facturas.length
    },
  },
  methods: {
    toggle(key) {
      if (this.selected.has(key)) this.selected.delete(key)
      else this.selected.add(key)
      this.$emit("select", [...this.selected])
    },
    toggleAll() {
      if (this.allSelected) this.selected.clear()
      else this.facturas.forEach((f) => this.selected.add(f.key))
      this.$emit("select", [...this.selected])
    },
    estatusLabel(f) {
      const labels = { pendiente: "Pendiente", generando: f.intentos_guia + "/" + f.max_intentos_guia, generada: "Gen.", aprobada: "Apr.", error_guia: "Error", anulada: "Anulada" }
      return labels[f.estatus_guia] || f.estatus_guia
    },
  },
}
</script>

<style scoped>
.table-container { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); }
th { background: var(--bg-secondary); font-weight: 600; font-size: 13px; color: var(--text-secondary); }
tr:hover { background: var(--bg-secondary); }
.actions { white-space: nowrap; }
.btn-sm { padding: 4px 8px; font-size: 12px; }
.pdf-link { color: var(--success); font-weight: 600; }
.loading { padding: 40px; text-align: center; color: var(--text-muted); }
.text-center { text-align: center; }
</style>
```

- [ ] **Step 2: Commit**

```bash
git add frontend/src/components/FacturasTable.vue
git commit -m "feat(frontend): add FacturasTable component"
```

---
### Task 5: Create StatsCards component

**Files:**
- Create: `fpatria_v2/frontend/src/components/StatsCards.vue`

**Interfaces:**
- Props: `stats: Object`

- [ ] **Step 1: Create `StatsCards.vue`**

```vue
<template>
  <div class="stats-grid">
    <div class="card stat-card" v-for="s in items" :key="s.key">
      <div class="stat-value" :style="{ color: s.color }">{{ stats[s.key] ?? 0 }}</div>
      <div class="stat-label">{{ s.label }}</div>
    </div>
  </div>
</template>

<script>
export default {
  name: "StatsCards",
  props: {
    stats: { type: Object, default: () => ({}) },
  },
  data() {
    return {
      items: [
        { key: "total", label: "Total", color: "var(--text-primary)" },
        { key: "pendientes", label: "Pendientes", color: "#607d8b" },
        { key: "generando", label: "Generando", color: "var(--info)" },
        { key: "con_guia", label: "Con Guía", color: "var(--success)" },
        { key: "errores_guia", label: "Errores Guía", color: "var(--error)" },
        { key: "pdfs_listos", label: "PDFs Listos", color: "var(--success)" },
        { key: "pdfs_pendientes", label: "PDFs Pend.", color: "var(--warning)" },
      ],
    }
  },
}
</script>

<style scoped>
.stats-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 12px; }
.stat-card { text-align: center; padding: 16px 12px; }
.stat-value { font-size: 28px; font-weight: 700; line-height: 1.2; }
.stat-label { font-size: 12px; color: var(--text-secondary); margin-top: 4px; text-transform: uppercase; letter-spacing: .5px; }
</style>
```

- [ ] **Step 2: Commit**

```bash
git add frontend/src/components/StatsCards.vue
git commit -m "feat(frontend): add StatsCards component"
```

---
### Task 6: Create ConfigPanel component (with tabs)

**Files:**
- Create: `fpatria_v2/frontend/src/components/ConfigPanel.vue`

**Interfaces:**
- Props: `show: Boolean`
- Emits: `close`

- [ ] **Step 1: Create `ConfigPanel.vue`**

```vue
<template>
  <div v-if="show" class="overlay" @click.self="$emit('close')">
    <div class="panel card">
      <div class="panel-header">
        <h3>Configuración</h3>
        <button class="btn btn-outline btn-sm" @click="$emit('close')">✕</button>
      </div>
      <div class="tabs">
        <button :class="['tab', { active: tab === 'rendimiento' }]" @click="tab = 'rendimiento'">Rendimiento</button>
        <button :class="['tab', { active: tab === 'apariencia' }]" @click="tab = 'apariencia'">Apariencia</button>
      </div>
      <div v-if="tab === 'rendimiento'" class="tab-content">
        <div class="field" v-for="field in rendimientoFields" :key="field.key">
          <label>{{ field.label }}</label>
          <input type="range" :min="field.min" :max="field.max" :value="config[field.key] ?? field.default" @input="config[field.key] = Number($event.target.value)" />
          <span class="field-value">{{ config[field.key] ?? field.default }}</span>
        </div>
        <button class="btn btn-primary" @click="guardarRendimiento" :disabled="saving">Guardar</button>
        <span v-if="saved" class="saved-msg">✓ Guardado</span>
      </div>
      <div v-if="tab === 'apariencia'" class="tab-content">
        <div class="field">
          <label>Tema</label>
          <button :class="['btn', theme === 'dark' ? 'btn-primary' : 'btn-outline']" @click="setTheme('dark')">Oscuro</button>
          <button :class="['btn', theme === 'light' ? 'btn-primary' : 'btn-outline']" @click="setTheme('light')">Claro</button>
        </div>
        <div class="field">
          <label>Color principal</label>
          <div class="color-options">
            <button v-for="c in colors" :key="c.name" :style="{ background: c.value }" :class="['color-swatch', { active: accent === c.value }]" @click="setAccent(c.value)" :title="c.name"></button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script>
import { useApi } from "../composables/useApi.js"

const ACCENTS = [
  { name: "Azul", value: "#2196f3" },
  { name: "Verde", value: "#4caf50" },
  { name: "Naranja", value: "#ff9800" },
  { name: "Rojo", value: "#f44336" },
  { name: "Púrpura", value: "#9c27b0" },
  { name: "Gris", value: "#607d8b" },
]

export default {
  name: "ConfigPanel",
  props: { show: Boolean },
  emits: ["close"],
  data() {
    return {
      tab: "rendimiento",
      config: {},
      saving: false,
      saved: false,
      theme: localStorage.getItem("fpatria-theme") || "dark",
      accent: localStorage.getItem("fpatria-accent") || "#2196f3",
      colors: ACCENTS,
      rendimientoFields: [
        { key: "max_concurrent_guias", label: "Guías simultáneas", min: 1, max: 10, default: 3 },
        { key: "max_concurrent_pdfs", label: "PDFs simultáneos", min: 1, max: 6, default: 2 },
        { key: "poll_interval_ms", label: "Intervalo polling (ms)", min: 2000, max: 60000, default: 10000 },
        { key: "delay_between_guias_ms", label: "Delay entre guías (ms)", min: 0, max: 5000, default: 500 },
      ],
    }
  },
  async mounted() {
    try {
      this.config = await useApi().get("/api/config")
    } catch {}
    this.applyTheme()
    this.applyAccent()
  },
  methods: {
    async guardarRendimiento() {
      this.saving = true
      try {
        await useApi().post("/api/config", this.config)
        this.saved = true
        setTimeout(() => { this.saved = false }, 2000)
      } catch (e) { alert("Error: " + e.message) }
      finally { this.saving = false }
    },
    setTheme(t) {
      this.theme = t
      localStorage.setItem("fpatria-theme", t)
      this.applyTheme()
    },
    setAccent(c) {
      this.accent = c
      localStorage.setItem("fpatria-accent", c)
      this.applyAccent()
    },
    applyTheme() {
      document.documentElement.setAttribute("data-theme", this.theme)
    },
    applyAccent() {
      document.documentElement.style.setProperty("--accent", this.accent)
      document.documentElement.style.setProperty("--accent-hover", this.accent + "cc")
    },
  },
}
</script>

<style scoped>
.overlay { position: fixed; inset: 0; background: rgba(0,0,0,.5); display: flex; align-items: center; justify-content: center; z-index: 100; }
.panel { width: 480px; max-width: 90vw; max-height: 80vh; overflow-y: auto; }
.panel-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; }
.panel-header h3 { font-size: 18px; }
.tabs { display: flex; gap: 0; margin-bottom: 16px; border-bottom: 2px solid var(--border); }
.tab { flex: 1; padding: 10px; border: none; background: none; cursor: pointer; font-size: 14px; color: var(--text-secondary); border-bottom: 2px solid transparent; margin-bottom: -2px; }
.tab.active { color: var(--accent); border-bottom-color: var(--accent); }
.tab-content { padding: 8px 0; }
.field { margin-bottom: 16px; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.field label { min-width: 140px; font-size: 13px; color: var(--text-secondary); }
.field input[type="range"] { flex: 1; min-width: 100px; }
.field-value { min-width: 40px; text-align: right; font-size: 14px; }
.color-options { display: flex; gap: 8px; }
.color-swatch { width: 32px; height: 32px; border-radius: 50%; border: 2px solid transparent; cursor: pointer; }
.color-swatch.active { border-color: var(--text-primary); }
.saved-msg { margin-left: 12px; color: var(--success); font-size: 13px; }
</style>
```

- [ ] **Step 2: Commit**

```bash
git add frontend/src/components/ConfigPanel.vue
git commit -m "feat(frontend): add ConfigPanel component with rendimiento/apariencia tabs"
```

---
### Task 7: Create ProgressLog and PollingToggle components

**Files:**
- Create: `fpatria_v2/frontend/src/components/ProgressLog.vue`
- Create: `fpatria_v2/frontend/src/components/PollingToggle.vue`

- [ ] **Step 1: Create `ProgressLog.vue`**

```vue
<template>
  <div class="progress-section" v-if="total > 0">
    <div class="progress-bar">
      <div class="progress-fill" :style="{ width: percent + '%' }"></div>
    </div>
    <div class="progress-info">
      <span>{{ completed }}/{{ total }} facturas</span>
      <span>{{ percent }}%</span>
    </div>
    <div class="log" ref="logEl">
      <div v-for="(entry, i) in log" :key="i" :class="['log-entry', entry.status]">
        <span class="log-ref">{{ entry.ref }}</span>
        <span class="log-status">{{ entry.message }}</span>
      </div>
    </div>
  </div>
</template>

<script>
export default {
  name: "ProgressLog",
  props: {
    total: { type: Number, default: 0 },
    completed: { type: Number, default: 0 },
    log: { type: Array, default: () => [] },
  },
  computed: {
    percent() {
      return this.total > 0 ? Math.round((this.completed / this.total) * 100) : 0
    },
  },
  watch: {
    log() { this.$nextTick(() => { const el = this.$refs.logEl; if (el) el.scrollTop = el.scrollHeight }) },
  },
}
</script>

<style scoped>
.progress-section { margin-top: 16px; }
.progress-bar { height: 8px; background: var(--border); border-radius: 4px; overflow: hidden; }
.progress-fill { height: 100%; background: var(--accent); transition: width .3s ease; border-radius: 4px; }
.progress-info { display: flex; justify-content: space-between; font-size: 13px; color: var(--text-secondary); margin: 6px 0 12px; }
.log { max-height: 300px; overflow-y: auto; background: var(--bg-primary); border-radius: var(--radius); padding: 8px; font-size: 13px; }
.log-entry { padding: 4px 8px; border-bottom: 1px solid var(--border); }
.log-entry:last-child { border-bottom: none; }
.log-entry.ok .log-status { color: var(--success); }
.log-entry.error .log-status { color: var(--error); }
.log-ref { font-weight: 600; margin-right: 8px; }
</style>
```

- [ ] **Step 2: Create `PollingToggle.vue`**

```vue
<template>
  <button :class="['btn', enabled ? 'btn-success' : 'btn-outline']" @click="$emit('toggle', !enabled)">
    <span class="indicator" :class="{ active: enabled }"></span>
    {{ enabled ? 'Activo' : 'Pausado' }}
  </button>
</template>

<script>
export default {
  name: "PollingToggle",
  props: { enabled: Boolean },
  emits: ["toggle"],
}
</script>

<style scoped>
.indicator { display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: var(--text-muted); }
.indicator.active { background: var(--success); animation: pulse 2s infinite; }
@keyframes pulse {
  0%, 100% { box-shadow: 0 0 0 0 var(--success); }
  50% { box-shadow: 0 0 0 6px transparent; }
}
</style>
```

- [ ] **Step 3: Commit**

```bash
git add frontend/src/components/ProgressLog.vue frontend/src/components/PollingToggle.vue
git commit -m "feat(frontend): add ProgressLog and PollingToggle components"
```

---
### Task 8: Create GeneracionRapida view

**Files:**
- Create: `fpatria_v2/frontend/src/views/GeneracionRapida.vue`

**Interfaces:**
- Consumes: `useApi`, `useSSE`
- Consumes: `ProgressLog` component

- [ ] **Step 1: Create `GeneracionRapida.vue`**

```vue
<template>
  <div class="view">
    <h2>Generación Rápida</h2>
    <div class="card form-card">
      <div class="field">
        <label>Facturas</label>
        <textarea v-model="input" rows="6" placeholder="Ej: ZAVF-210001, ZAVF-210002" :disabled="running"></textarea>
      </div>
      <div class="field">
        <label>Modo</label>
        <select v-model="modo" :disabled="running">
          <option value="generar+aprobar">Generar + Aprobar</option>
          <option value="solo_generar">Solo generar</option>
        </select>
      </div>
      <div class="field">
        <label></label>
        <label class="checkbox-label">
          <input type="checkbox" v-model="combinarPdf" :disabled="running" />
          Combinar en PDF
        </label>
      </div>
      <button class="btn btn-primary" @click="iniciar" :disabled="running || !input.trim()">
        {{ running ? 'Procesando...' : 'Iniciar' }}
      </button>
      <button v-if="jobId" class="btn btn-outline" @click="navegarDashboard" style="margin-left:8px">Dashboard</button>
    </div>

    <ProgressLog :total="total" :completed="completadas" :log="log" />
  </div>
</template>

<script>
import { useApi } from "../composables/useApi.js"
import { useSSE } from "../composables/useSSE.js"
import ProgressLog from "../components/ProgressLog.vue"

export default {
  name: "GeneracionRapida",
  components: { ProgressLog },
  data() {
    return {
      input: "",
      modo: "generar+aprobar",
      combinarPdf: false,
      running: false,
      jobId: null,
      total: 0,
      completadas: 0,
      log: [],
      sse: null,
    }
  },
  beforeUnmount() { if (this.sse) this.sse.close() },
  methods: {
    async iniciar() {
      const facturas = this.input.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean)
      if (!facturas.length) return

      this.running = true
      this.log = []
      this.completadas = 0

      try {
        const { job_id, total } = await useApi().post("/api/rapida/job", {
          facturas, modo: this.modo, combinar_pdf: this.combinarPdf,
        })
        this.jobId = job_id
        this.total = total

        this.sse = useSSE(`/api/rapida/job/${job_id}/events`, {
          start: (d) => { this.total = d.total },
          progress: (d) => {
            this.completadas = d.current
            this.log.push({
              ref: d.ref,
              status: d.status === "ok" ? "ok" : "error",
              message: d.status === "ok" ? (d.aprobada ? "Aprobada" : "Generada") : (d.error || "Error"),
            })
          },
          done: (d) => {
            this.running = false
            this.total = d.total
            this.completadas = d.completadas
          },
        })
      } catch (e) {
        this.running = false
        this.log.push({ ref: "", status: "error", message: e.message })
      }
    },
    navegarDashboard() { this.$router.push("/dashboard") },
  },
}
</script>

<style scoped>
.view { max-width: 800px; margin: 0 auto; padding: 24px; }
h2 { margin-bottom: 20px; }
.form-card { padding: 20px; }
.field { margin-bottom: 14px; display: flex; align-items: flex-start; gap: 12px; }
.field label { min-width: 100px; font-size: 14px; color: var(--text-secondary); padding-top: 6px; }
textarea, select { flex: 1; padding: 8px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg-input); color: var(--text-primary); }
textarea:focus, select:focus { outline: none; border-color: var(--accent); }
.checkbox-label { display: flex; align-items: center; gap: 6px; cursor: pointer; padding-top: 0; }
</style>
```

- [ ] **Step 2: Commit**

```bash
git add frontend/src/views/GeneracionRapida.vue
git commit -m "feat(frontend): add GeneracionRapida view"
```

---
### Task 9: Create Dashboard view

**Files:**
- Create: `fpatria_v2/frontend/src/views/Dashboard.vue`

**Interfaces:**
- Consumes: `FacturasTable`, `StatsCards`, `ConfigPanel`, `PollingToggle`
- Consumes: `useApi`, `useSSE`

- [ ] **Step 1: Create `Dashboard.vue`**

```vue
<template>
  <div class="view">
    <div class="header">
      <h2>Dashboard</h2>
      <div class="header-actions">
        <PollingToggle :enabled="pollingEnabled" @toggle="togglePolling" />
        <button class="btn btn-outline" @click="showConfig = true">⚙</button>
        <router-link to="/rapida" class="btn btn-outline">Generación rápida</router-link>
      </div>
    </div>

    <StatsCards :stats="stats" />

    <div class="toolbar">
      <div class="filters">
        <select v-model="filtroEstado" @change="cargar">
          <option value="">Todos</option>
          <option value="pendiente">Pendientes</option>
          <option value="generada">Generadas</option>
          <option value="aprobada">Aprobadas</option>
          <option value="error_guia">Errores</option>
        </select>
        <input v-model="busqueda" @input="cargar" placeholder="Buscar..." class="search-input" />
      </div>
      <div class="bulk-actions">
        <button class="btn btn-warning btn-sm" @click="reintentarSeleccionados" :disabled="!selectedKeys.length">Reintentar</button>
        <button class="btn btn-warning btn-sm" @click="reintentarTodos">Reintentar todos</button>
        <button class="btn btn-primary btn-sm" @click="combinarSeleccionados" :disabled="!selectedKeys.length">Combinar PDFs</button>
      </div>
    </div>

    <FacturasTable :facturas="facturas" :loading="loading" @select="selectedKeys = $event" @reintentar="reintentarUno" />

    <ConfigPanel :show="showConfig" @close="showConfig = false" />
  </div>
</template>

<script>
import { useApi } from "../composables/useApi.js"
import { useSSE } from "../composables/useSSE.js"
import FacturasTable from "../components/FacturasTable.vue"
import StatsCards from "../components/StatsCards.vue"
import ConfigPanel from "../components/ConfigPanel.vue"
import PollingToggle from "../components/PollingToggle.vue"

export default {
  name: "DashboardView",
  components: { FacturasTable, StatsCards, ConfigPanel, PollingToggle },
  data() {
    return {
      facturas: [],
      stats: {},
      loading: true,
      pollingEnabled: false,
      showConfig: false,
      filtroEstado: "",
      busqueda: "",
      selectedKeys: [],
      sse: null,
    }
  },
  mounted() {
    this.cargar()
    this.cargarStats()
    this.cargarPollingStatus()
    this.sse = useSSE("/api/dashboard/events", {
      "factura-updated": () => { this.cargar(); this.cargarStats() },
      "poll-cycle": () => { this.cargarStats() },
    })
  },
  beforeUnmount() { if (this.sse) this.sse.close() },
  methods: {
    async cargar() {
      this.loading = true
      try {
        const params = new URLSearchParams()
        if (this.filtroEstado) params.set("estado", this.filtroEstado)
        if (this.busqueda) params.set("q", this.busqueda)
        this.facturas = await useApi().get("/api/dashboard/facturas?" + params)
      } catch {} finally { this.loading = false }
    },
    async cargarStats() {
      try { this.stats = await useApi().get("/api/dashboard/stats") } catch {}
    },
    async cargarPollingStatus() {
      try {
        const r = await useApi().get("/api/dashboard/polling")
        this.pollingEnabled = r.enabled
      } catch {}
    },
    async togglePolling(v) {
      try {
        const r = await useApi().post("/api/dashboard/polling", { enabled: v })
        this.pollingEnabled = r.enabled
      } catch {}
    },
    async reintentarUno(key, tipo) {
      try { await useApi().post("/api/dashboard/reintentar", { key, tipo }); this.cargar() } catch {}
    },
    async reintentarSeleccionados() {
      for (const key of this.selectedKeys) {
        await this.reintentarUno(key, "guia")
      }
    },
    async reintentarTodos() {
      try { await useApi().post("/api/dashboard/reintentar-todos"); this.cargar() } catch {}
    },
    async combinarSeleccionados() {
      try {
        const r = await useApi().post("/api/dashboard/combinar", { keys: this.selectedKeys })
        if (r.ok) window.open(r.path, "_blank")
      } catch (e) { alert("Error: " + e.message) }
    },
  },
}
</script>

<style scoped>
.view { padding: 24px; }
.header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; flex-wrap: wrap; gap: 12px; }
.header h2 { margin: 0; }
.header-actions { display: flex; gap: 8px; align-items: center; }
.toolbar { display: flex; justify-content: space-between; align-items: center; margin: 16px 0; gap: 12px; flex-wrap: wrap; }
.filters { display: flex; gap: 8px; }
.filters select, .search-input { padding: 8px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg-input); color: var(--text-primary); }
.bulk-actions { display: flex; gap: 6px; }
</style>
```

- [ ] **Step 2: Commit**

```bash
git add frontend/src/views/Dashboard.vue
git commit -m "feat(frontend): add Dashboard view"
```

---
### Task 10: Create router, App.vue, and main.js

**Files:**
- Create: `fpatria_v2/frontend/src/router/index.js`
- Create: `fpatria_v2/frontend/src/App.vue`
- Create: `fpatria_v2/frontend/src/main.js`

- [ ] **Step 1: Create `src/router/index.js`**

```js
import { createRouter, createWebHistory } from "vue-router"
import Dashboard from "../views/Dashboard.vue"
import GeneracionRapida from "../views/GeneracionRapida.vue"

const routes = [
  { path: "/", redirect: "/dashboard" },
  { path: "/dashboard", name: "Dashboard", component: Dashboard },
  { path: "/rapida", name: "Rapida", component: GeneracionRapida },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
})

export default router
```

- [ ] **Step 2: Create `src/App.vue`**

```vue
<template>
  <div id="app-root">
    <router-view />
  </div>
</template>

<script>
import "./assets/styles.css"

export default {
  name: "App",
  mounted() {
    const theme = localStorage.getItem("fpatria-theme") || "dark"
    const accent = localStorage.getItem("fpatria-accent") || "#2196f3"
    document.documentElement.setAttribute("data-theme", theme)
    document.documentElement.style.setProperty("--accent", accent)
    document.documentElement.style.setProperty("--accent-hover", accent + "cc")
  },
}
</script>

<style>
#app-root { min-height: 100vh; }
</style>
```

- [ ] **Step 3: Create `src/main.js`**

```js
import { createApp } from "vue"
import App from "./App.vue"
import router from "./router/index.js"

const app = createApp(App)
app.use(router)
app.mount("#app")
```

- [ ] **Step 4: Start dev server to verify it works**

Run: `cd fpatria_v2/frontend && npm run dev`
Expected: Vite starts on port 5173, open browser to see the app (will show blank/redirect until Flask is also running for API)

- [ ] **Step 5: Commit**

```bash
git add frontend/src/router/index.js frontend/src/App.vue frontend/src/main.js
git commit -m "feat(frontend): add router, App.vue, and main.js entry point"
```

---
### Task 11: Configure Flask to serve the SPA (history mode)

**Files:**
- Modify: `fpatria_v2/backend/app/__init__.py`
- Create: `fpatria_v2/.gitignore` frontend entries (if not present)

**Interfaces:**
- Consumes: `create_app()` from existing code
- Produces: Flask route `/*` that serves Vue SPA for non-API paths

- [ ] **Step 1: Add SPA serving route to `backend/app/__init__.py`**

Add to `create_app()`, after the existing routes:

```python
import os
from flask import send_from_directory

static_dir = os.path.join(os.path.dirname(__file__), "static")


@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def serve_spa(path):
    if path and path.startswith("api/"):
        from flask import jsonify
        return jsonify({"error": "Not found"}), 404
    if path and os.path.exists(os.path.join(static_dir, path)):
        return send_from_directory(static_dir, path)
    index_path = os.path.join(static_dir, "index.html")
    if os.path.exists(index_path):
        return send_from_directory(static_dir, "index.html")
    from flask import jsonify
    return jsonify({"status": "ok", "message": "Frontend not built. Run 'npm run build' in frontend/."}), 200
```

Insert this before the `@app.errorhandler(404)` block.

- [ ] **Step 2: Update `.gitignore`**

Add to `fpatria_v2/.gitignore`:
```
frontend/node_modules/
frontend/dist/
```

- [ ] **Step 3: Commit**

```bash
git add backend/app/__init__.py .gitignore
git commit -m "feat(backend): serve Vue SPA with catch-all route for history mode"
```

---
### Task 12: Build frontend and verify integration

**Files:**
- Modify: `fpatria_v2/frontend/package.json` — add build-copy script

- [ ] **Step 1: Create build directory and add copy script**

Add to `package.json` scripts:
```json
"build:copy": "npm run build && copy /Y dist\\index.html ..\\backend\\app\\static\\ && xcopy /Y /E /I dist\\assets ..\\backend\\app\\static\\assets\\"
```

- [ ] **Step 2: Build the frontend**

Run: `cd fpatria_v2/frontend && npm run build`
Expected: `dist/` directory created with `index.html` and `assets/`

- [ ] **Step 3: Copy built files to Flask static**

Run: `cd fpatria_v2/frontend && mkdir ..\backend\app\static 2>nul && copy /Y dist\index.html ..\backend\app\static\ && if exist dist\assets (xcopy /Y /E /I dist\assets ..\backend\app\static\assets\)`
Expected: files copied to `backend/app/static/`

- [ ] **Step 4: Start Flask and verify SPA serves**

Run: `cd fpatria_v2 && $env:PYTHONPATH = "backend"; .venv\Scripts\python.exe -c "from app import create_app; app = create_app(); print('SPA route ready')"`
Expected: `SPA route ready`

- [ ] **Step 5: Run full test suite**

Run: `cd fpatria_v2 && $env:PYTHONPATH = "backend"; .venv\Scripts\python.exe -m pytest backend/tests/ -v`
Expected: all 64 tests PASS

- [ ] **Step 6: Commit**

```bash
git add frontend/package.json backend/app/static/ -A
git commit -m "feat(frontend): build SPA and integrate with Flask static serving"
```

---
### Task 13: Fase 3 — Decommission Node.js (post-Fase-2)

**Note:** Execute this task ONLY after Fase 2 frontend is verified working in production.

**Files:**
- Delete: `fpatria/servicio-guias.mjs`
- Delete: `fpatria/batch-guias.mjs`
- Delete: `fpatria/pdf-utils.mjs`
- Modify: `fpatria/CHANGELOG.md`
- Modify: `fpatria/AGENTS.md`

- [ ] **Step 1: Remove Node.js services and update docs**

- [ ] **Step 2: Commit**

```bash
cd fpatria
git rm servicio-guias.mjs batch-guias.mjs pdf-utils.mjs
git add CHANGELOG.md AGENTS.md
git commit -m "chore: decommission Node.js services (Fase 3)"
```
