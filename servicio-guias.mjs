import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const API_URL = 'http://192.168.0.14:3020';
const PUERTO = 9001;
const CONCURRENCY_DEFAULT = 2;
const OUTPUT_DIR = path.join(__dirname, 'output');

const jobs = new Map();
let jobCounter = 0;

const MAX_CONCURRENT_GUIAS = 3;
const MAX_CONCURRENT_PDFS = 2;

// ─── SQLite ────────────────────────────────────────────────
const DB_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DB_DIR, 'facturas.db');
fs.mkdirSync(DB_DIR, { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS facturas (
    key               TEXT PRIMARY KEY,
    serie             TEXT NOT NULL,
    numero            INTEGER NOT NULL,
    fecha             TEXT,
    cliente           TEXT,
    rif               TEXT,
    guia_id           INTEGER,
    link_sicm         TEXT,
    estatus_guia      TEXT DEFAULT 'pendiente',
    intentos_guia     INTEGER DEFAULT 0,
    max_intentos_guia INTEGER DEFAULT 10,
    ultimo_error_guia TEXT,
    pdf_path          TEXT,
    pdf_listo         INTEGER DEFAULT 0,
    intentos_pdf      INTEGER DEFAULT 0,
    max_intentos_pdf  INTEGER DEFAULT 10,
    ultimo_error_pdf  TEXT,
    creada            TEXT,
    actualizada       TEXT
  )
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS config (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )
`);

db.prepare("INSERT OR IGNORE INTO config (key, value) VALUES ('polling_enabled', 'true')").run();

const dbUpsertFactura = (key, data) => {
  const stmt = db.prepare(`
    INSERT OR REPLACE INTO facturas (key, serie, numero, fecha, cliente, rif, guia_id, link_sicm, estatus_guia, creada, actualizada)
    VALUES (@key, @serie, @numero, @fecha, @cliente, @rif, @guia_id, @link_sicm, @estatus_guia, @creada, @actualizada)
  `);
  stmt.run(data);
};

const dbGetFactura = (key) => {
  return db.prepare('SELECT * FROM facturas WHERE key = ?').get(key) || null;
};

const dbGetFacturasPendientesGuia = () => {
  return db.prepare("SELECT * FROM facturas WHERE serie = 'ZAVF' AND estatus_guia = 'pendiente' AND intentos_guia < max_intentos_guia").all();
};

const dbGetFacturasPendientesPdf = () => {
  return db.prepare("SELECT * FROM facturas WHERE serie = 'ZAVF' AND estatus_guia IN ('generada','aprobada') AND pdf_listo = 0 AND intentos_pdf < max_intentos_pdf").all();
};

const dbGetAllFacturas = (estado = '', q = '') => {
  let sql = 'SELECT * FROM facturas';
  const params = [];
  const wheres = [];
  if (estado) {
    const estados = estado.split(',');
    const placeholders = estados.map(() => '?').join(',');
    wheres.push(`estatus_guia IN (${placeholders})`);
    params.push(...estados);
  }
  if (q) {
    wheres.push("(key LIKE ? OR cliente LIKE ?)");
    params.push(`%${q}%`, `%${q}%`);
  }
  if (wheres.length > 0) sql += ' WHERE ' + wheres.join(' AND ');
  sql += ' ORDER BY actualizada DESC LIMIT 500';
  return db.prepare(sql).all(...params);
};

const dbGetStats = () => {
  const rows = db.prepare('SELECT estatus_guia, COUNT(*) as count FROM facturas GROUP BY estatus_guia').all();
  const stats = { total: 0, pendiente: 0, generando: 0, generada: 0, aprobada: 0, error_guia: 0, error_pdf: 0 };
  for (const r of rows) {
    stats[r.estatus_guia] = r.count;
    stats.total += r.count;
  }
  stats.pdfs = db.prepare('SELECT COUNT(*) as c FROM facturas WHERE pdf_listo = 1').get().c;
  stats.pdfsPendientes = db.prepare("SELECT COUNT(*) as c FROM facturas WHERE pdf_listo = 0 AND estatus_guia IN ('generada','aprobada')").get().c;
  return stats;
};

const dbUpdateEstadoGuia = (key, estado, intentos, error = null) => {
  db.prepare('UPDATE facturas SET estatus_guia = ?, intentos_guia = ?, ultimo_error_guia = ?, actualizada = ? WHERE key = ?').run(estado, intentos, error, new Date().toISOString(), key);
};

const dbUpdateGuiaCreada = (key, guiaId, link) => {
  db.prepare('UPDATE facturas SET guia_id = ?, link_sicm = ?, estatus_guia = ?, intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE key = ?').run(guiaId, link, link ? 'generada' : 'error_guia', new Date().toISOString(), key);
};

const dbUpdatePdfListo = (key, pdfPath) => {
  db.prepare('UPDATE facturas SET pdf_path = ?, pdf_listo = 1, intentos_pdf = 0, ultimo_error_pdf = NULL, actualizada = ? WHERE key = ?').run(pdfPath, new Date().toISOString(), key);
};

const dbUpdateErrorPdf = (key, error, intentos) => {
  db.prepare('UPDATE facturas SET ultimo_error_pdf = ?, intentos_pdf = ?, actualizada = ? WHERE key = ?').run(error, intentos, new Date().toISOString(), key);
};

const dbUpdateErrorGuia = (key, error, intentos) => {
  db.prepare('UPDATE facturas SET ultimo_error_guia = ?, intentos_guia = ?, actualizada = ? WHERE key = ?').run(error, intentos, new Date().toISOString(), key);
};

const dbResetearIntentos = (key, tipo) => {
  if (tipo === 'guia') {
    db.prepare("UPDATE facturas SET estatus_guia = 'pendiente', intentos_guia = 0, ultimo_error_guia = NULL WHERE key = ?").run(key);
  } else if (tipo === 'pdf') {
    db.prepare('UPDATE facturas SET intentos_pdf = 0, ultimo_error_pdf = NULL WHERE key = ?').run(key);
  }
};

const dbResetearTodosErrores = () => {
  db.prepare("UPDATE facturas SET estatus_guia = 'pendiente', intentos_guia = 0, ultimo_error_guia = NULL WHERE estatus_guia = 'error_guia'").run();
  db.prepare('UPDATE facturas SET intentos_pdf = 0, ultimo_error_pdf = NULL WHERE pdf_listo = 0 AND intentos_pdf >= max_intentos_pdf').run();
};

const dbInsertFacturaPendiente = (key, serie, numero) => {
  const existing = dbGetFactura(key);
  if (!existing) {
    db.prepare('INSERT INTO facturas (key, serie, numero, estatus_guia, creada, actualizada) VALUES (?, ?, ?, ?, ?, ?)').run(key, serie, parseInt(numero), 'pendiente', new Date().toISOString(), new Date().toISOString());
  } else if (existing.estatus_guia === 'error_guia') {
    dbResetearIntentos(key, 'guia');
  }
};

const dbGetPollingEnabled = () => {
  const row = db.prepare("SELECT value FROM config WHERE key = 'polling_enabled'").get();
  return row ? row.value === 'true' : true;
};

const dbSetPollingEnabled = (enabled) => {
  db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('polling_enabled', ?)").run(enabled ? 'true' : 'false');
};

// ─── Polling ──────────────────────────────────────────────
const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL) || 10000;
let activeGuias = 0;
let activePdfs = 0;
const guiaQueue = [];
const pdfQueue = [];

function programarProcesamientoGuia(entry) {
  if (activeGuias < MAX_CONCURRENT_GUIAS) {
    activeGuias++;
    procesarGuia(entry).finally(() => {
      activeGuias--;
      if (guiaQueue.length > 0) programarProcesamientoGuia(guiaQueue.shift());
    });
  } else {
    guiaQueue.push(entry);
  }
}

function programarProcesamientoPdf(entry) {
  if (activePdfs < MAX_CONCURRENT_PDFS) {
    activePdfs++;
    procesarPdf(entry).finally(() => {
      activePdfs--;
      if (pdfQueue.length > 0) programarProcesamientoPdf(pdfQueue.shift());
    });
  } else {
    pdfQueue.push(entry);
  }
}

async function procesarGuia(entry) {
  const key = entry.key;
  const intentoActual = entry.intentos_guia;
  const maxIntentos = entry.max_intentos_guia || 10;

  console.log(`[${ts()}] [auto-guia] ${key}: Intento ${intentoActual}/${maxIntentos}`);

  try {
    const res = await fetch(`${API_URL}/api/guia/generar?serie=${encodeURIComponent(entry.serie)}&numero=${encodeURIComponent(entry.numero)}&tipoDoc=F`, {
      method: 'POST', signal: AbortSignal.timeout(30000),
    });
    const data = await res.json();

    if (res.ok) {
      const guiaId = data.guia;
      const link = data.link;
      db.prepare('UPDATE facturas SET guia_id = ?, link_sicm = ?, estatus_guia = ?, intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE key = ?').run(guiaId, link, 'generada', new Date().toISOString(), key);
      console.log(`[${ts()}] [auto-guia] ${key}: Creada ID=${guiaId}`);

      try {
        await fetch(`${API_URL}/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
        db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('aprobada', key);
        console.log(`[${ts()}] [auto-guia] ${key}: Aprobada`);
      } catch (aprErr) {
        console.warn(`[${ts()}] [auto-guia] ${key}: Aprobación falló — ${aprErr.message}`);
      }

      const updated = dbGetFactura(key);
      programarProcesamientoPdf(updated);
      return;
    }

    if (res.status === 400 && data.msg === 'Guia ya existe') {
      const existente = data.guia?.guiaObtenida;
      if (existente) {
        const estado = existente.ESTATUS === 'Aprobada' ? 'aprobada' : 'generada';
        db.prepare('UPDATE facturas SET guia_id = ?, link_sicm = ?, estatus_guia = ?, intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE key = ?').run(existente.NUMGUIASICM, existente.RESPUESTASICM, estado, new Date().toISOString(), key);
        console.log(`[${ts()}] [auto-guia] ${key}: Ya existe ID=${existente.NUMGUIASICM} estado=${existente.ESTATUS}`);
        const updated = dbGetFactura(key);
        programarProcesamientoPdf(updated);
        return;
      }
      throw new Error('Guia ya existe (sin datos)');
    }

    const errMsg = data.msg || data.error || `HTTP ${res.status}`;

    // Permanent errors — no tiene sentido reintentar
    if (errMsg.includes('SICM del cliente no encontrado') || errMsg.includes('no encontrado')) {
      db.prepare('UPDATE facturas SET estatus_guia = ?, ultimo_error_guia = ?, actualizada = ? WHERE key = ?').run('error_guia', errMsg, new Date().toISOString(), key);
      console.error(`[${ts()}] [auto-guia] ${key}: PERMANENTE — ${errMsg}`);
      return;
    }

    throw new Error(errMsg);
  } catch (err) {
    db.prepare('UPDATE facturas SET ultimo_error_guia = ?, actualizada = ? WHERE key = ?').run(err.message, new Date().toISOString(), key);
    console.error(`[${ts()}] [auto-guia] ${key}: ${err.message} (${intentoActual}/${maxIntentos})`);

    const isTransient = err.name === 'AbortError' || err.message.includes('fetch') || err.message.includes('network') || err.message.includes('timeout');
    if (intentoActual >= maxIntentos) {
      db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('error_guia', key);
      console.error(`[${ts()}] [auto-guia] ${key}: ERROR DEFINITIVO — ${err.message}`);
    } else if (isTransient) {
      db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('pendiente', key);
    } else {
      db.prepare('UPDATE facturas SET estatus_guia = ? WHERE key = ?').run('error_guia', key);
      console.error(`[${ts()}] [auto-guia] ${key}: ERROR NO TRANSIENTE — ${err.message}`);
    }
  }
}

async function procesarPdf(entry) {
  const key = entry.key;
  if (!entry.link_sicm) return;
  const intentoActual = entry.intentos_pdf + 1;
  const maxIntentos = entry.max_intentos_pdf || 10;

  console.log(`[${ts()}] [auto-pdf] ${key}: Intento ${intentoActual}/${maxIntentos}`);

  const pdfDir = path.join(OUTPUT_DIR, 'pdfs');
  fs.mkdirSync(pdfDir, { recursive: true });
  const pdfPath = path.join(pdfDir, `${key}.pdf`);

  try {
    const { sicmHtmlToPdf } = await import('./pdf-utils.mjs');
    await sicmHtmlToPdf(entry.link_sicm, pdfPath);
    db.prepare('UPDATE facturas SET pdf_path = ?, pdf_listo = 1, intentos_pdf = 0, ultimo_error_pdf = NULL, actualizada = ? WHERE key = ?').run(pdfPath, new Date().toISOString(), key);
    console.log(`[${ts()}] [auto-pdf] ${key}: OK`);
  } catch (err) {
    db.prepare('UPDATE facturas SET ultimo_error_pdf = ?, intentos_pdf = ?, actualizada = ? WHERE key = ?').run(err.message, intentoActual, new Date().toISOString(), key);
    console.warn(`[${ts()}] [auto-pdf] ${key}: Intento ${intentoActual}/${maxIntentos} — ${err.message}`);
    if (intentoActual >= maxIntentos) {
      console.warn(`[${ts()}] [auto-pdf] ${key}: ERROR DEFINITIVO — link SICM disponible manualmente`);
    }
  }
}

async function pollFacturas() {
  try {
    const facturasRes = await fetch(`${API_URL}/api/facturas/obtenerFacturasVentas?limit=200`, { signal: AbortSignal.timeout(15000) });
    if (!facturasRes.ok) return;
    const facturasData = await facturasRes.json();
    const facturas = facturasData.facturas || [];

    const guiasRes = await fetch(`${API_URL}/api/guia/listar?limit=500`, { signal: AbortSignal.timeout(15000) });
    if (!guiasRes.ok) return;
    const guiasData = await guiasRes.json();
    const guias = guiasData.guias || [];

    for (const f of facturas) {
      // Solo procesar ZAVF
      if (f.numSerie !== 'ZAVF') continue;

      const key = `${f.numSerie}-${f.numFactura}`;
      const guiaMatch = guias.find(g => g.SERIEFAC === f.numSerie && String(g.NUMFAC) === String(f.numFactura));
      const existing = dbGetFactura(key);
      if (!existing) {
        dbUpsertFactura(key, {
          key,
          serie: f.numSerie,
          numero: f.numFactura,
          fecha: f.fecha,
          cliente: f.cliente?.razonSocial || '',
          rif: f.cliente?.rifCliente || '',
          guia_id: guiaMatch?.NUMGUIASICM || null,
          link_sicm: guiaMatch?.RESPUESTASICM || null,
          estatus_guia: guiaMatch?.ESTATUS?.toLowerCase() || 'pendiente',
          creada: new Date().toISOString(),
          actualizada: new Date().toISOString(),
        });
      } else if (guiaMatch && !existing.guia_id && existing.estatus_guia !== 'generada' && existing.estatus_guia !== 'aprobada' && existing.estatus_guia !== 'generando' && existing.estatus_guia !== 'error_guia') {
        const estado = guiaMatch.ESTATUS === 'Aprobada' ? 'aprobada' : 'generada';
        db.prepare('UPDATE facturas SET guia_id = ?, link_sicm = ?, estatus_guia = ?, intentos_guia = 0, ultimo_error_guia = NULL, actualizada = ? WHERE key = ?').run(guiaMatch.NUMGUIASICM, guiaMatch.RESPUESTASICM, estado, new Date().toISOString(), key);
      }
    }

    const pollingEnabled = dbGetPollingEnabled();

    const pendientesGuia = pollingEnabled ? dbGetFacturasPendientesGuia() : [];
    for (const f of pendientesGuia) {
      db.prepare('UPDATE facturas SET estatus_guia = ?, intentos_guia = intentos_guia + 1, actualizada = ? WHERE key = ?').run('generando', new Date().toISOString(), f.key);
      f.intentos_guia += 1;
      programarProcesamientoGuia(f);
    }

    const pendientesPdf = pollingEnabled ? dbGetFacturasPendientesPdf() : [];
    for (const f of pendientesPdf) {
      db.prepare('UPDATE facturas SET intentos_pdf = intentos_pdf + 1, actualizada = ? WHERE key = ?').run(new Date().toISOString(), f.key);
      f.intentos_pdf += 1;
      programarProcesamientoPdf(f);
    }

  } catch (err) {
    if (err.name !== 'AbortError') console.error(`[${ts()}] [poll] Error: ${err.message}`);
  }
}

setInterval(pollFacturas, POLL_INTERVAL);
pollFacturas();

function servirHtml(res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Generación Masiva de Guías</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f1f5f9; color: #1e293b; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
  .card { background: #fff; border-radius: 16px; box-shadow: 0 4px 24px rgba(0,0,0,.08); width: 100%; max-width: 720px; padding: 32px; }
  h1 { font-size: 1.25rem; font-weight: 700; margin-bottom: 4px; display: flex; align-items: center; gap: 10px; }
  h1 small { font-size: .75rem; font-weight: 400; color: #64748b; display: block; margin-top: 2px; }
  .sub { font-size: .85rem; color: #64748b; margin-bottom: 20px; }
  label { font-weight: 600; font-size: .8rem; color: #475569; display: block; margin-bottom: 6px; }
  textarea { width: 100%; padding: 12px 14px; border: 1.5px solid #e2e8f0; border-radius: 10px; font-size: .85rem; font-family: 'SF Mono', 'Cascadia Code', monospace; resize: vertical; min-height: 160px; outline: none; transition: border-color .15s; }
  textarea:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59,130,246,.15); }
  .row { display: flex; gap: 12px; margin-top: 16px; align-items: end; flex-wrap: wrap; }
  .field { flex: 1; min-width: 120px; }
  .field input, .field select { width: 100%; padding: 8px 10px; border: 1.5px solid #e2e8f0; border-radius: 8px; font-size: .85rem; outline: none; }
  .field input:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59,130,246,.15); }
  .field .hint { font-size: .7rem; color: #94a3b8; margin-top: 3px; }
  .checkbox { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
  .checkbox input { width: 18px; height: 18px; accent-color: #2563eb; cursor: pointer; }
  .checkbox label { margin: 0; cursor: pointer; font-weight: 500; font-size: .85rem; color: #334155; }
  .checkbox .hint { font-size: .7rem; color: #94a3b8; margin-left: 26px; margin-top: 0; }
  button { background: #2563eb; color: #fff; border: none; padding: 10px 28px; border-radius: 10px; font-weight: 600; font-size: .9rem; cursor: pointer; transition: background .15s, transform .1s; white-space: nowrap; }
  button:hover { background: #1d4ed8; }
  button:active { transform: scale(.97); }
  button:disabled { opacity: .5; cursor: not-allowed; }
  .progress { margin-top: 20px; display: none; }
  .progress.show { display: block; }
  .bar-wrap { background: #e2e8f0; border-radius: 99px; height: 8px; overflow: hidden; margin-bottom: 12px; }
  .bar { height: 100%; width: 0%; background: linear-gradient(90deg, #3b82f6, #2563eb); border-radius: 99px; transition: width .3s; }
  .stats { font-size: .82rem; color: #475569; display: flex; gap: 16px; flex-wrap: wrap; }
  .stats span { background: #f8fafc; padding: 4px 10px; border-radius: 6px; border: 1px solid #e2e8f0; }
  .stats .ok { color: #16a34a; } .stats .err { color: #dc2626; }
  .log { margin-top: 12px; max-height: 260px; overflow-y: auto; font-size: .78rem; font-family: 'SF Mono', 'Cascadia Code', monospace; background: #0f172a; color: #e2e8f0; padding: 12px 14px; border-radius: 10px; }
  .log div { padding: 2px 0; }
  .log .ok { color: #4ade80; } .log .err { color: #f87171; } .log .info { color: #94a3b8; } .log .warn { color: #fbbf24; }
  .result-ok { margin-top: 16px; padding: 16px; border-radius: 10px; font-size: .85rem; display: none; }
  .result-ok.show { display: block; background: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; }
  .result-err.show { display: block; background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }
  .result-ok a { display: inline-block; margin-top: 8px; background: #2563eb; color: #fff; padding: 10px 24px; border-radius: 8px; text-decoration: none; font-weight: 600; }
  .result-ok a:hover { background: #1d4ed8; }
  .sicm-bar { display: flex; gap: 16px; margin-bottom: 16px; padding: 10px 14px; background: #f8fafc; border-radius: 10px; border: 1px solid #e2e8f0; font-size: .8rem; font-weight: 500; }
  .sicm-bar .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: 6px; }
  .sicm-bar .dot.up { background: #22c55e; }
  .sicm-bar .dot.down { background: #ef4444; }
  .sicm-bar .dot.checking { background: #94a3b8; animation: pulse 1.2s ease-in-out infinite; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .4; } }
</style>
</head>
<body>
<div class="card">
  <h1>
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
    Generación Masiva de Guías
    <small>Farma Patria — SICM</small>
  </h1>
  <div style="display:flex;gap:8px;margin-bottom:12px">
    <a href="/dashboard" style="display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border:1.5px solid #e2e8f0;border-radius:8px;font-size:.78rem;font-weight:500;color:#334155;text-decoration:none;background:#fff;transition:all .15s">&#x1F4CA; Dashboard autom&aacute;tico</a>
  </div>
  <p class="sub">Pegá las facturas (una por línea) en formato <strong>SERIE-NUMERO</strong></p>

  <div class="sicm-bar" id="sicmBar">
    <span id="sicmWeb"><span class="dot checking"></span>Web: Verificando...</span>
    
  </div>

  <div class="result-ok" id="resultOk"></div>
  <div class="result-err" id="resultErr"></div>

  <label for="lista">Facturas</label>
  <textarea id="lista" placeholder="Ej:&#10;ZAVV-7&#10;AB3T-12345&#10;A-98"></textarea>

  <div class="row">
    <div class="field">
      <label for="concurrency">Concurrencia</label>
      <input type="number" id="concurrency" value="2" min="1" max="6">
      <div class="hint">Guías en paralelo</div>
    </div>
    <div class="field">
      <label for="mode">Modo</label>
      <select id="mode">
        <option value="full">Generar + Aprobar</option>
        <option value="generate-only">Solo generar</option>
      </select>
    </div>
    <button id="btn" onclick="iniciar()">Iniciar</button>
  </div>

  <div class="checkbox">
    <input type="checkbox" id="abrirLinks" checked>
    <label for="abrirLinks">Abrir enlaces</label>
    <div class="hint">Abre cada guía en el navegador al finalizar</div>
  </div>
  <div class="checkbox">
    <input type="checkbox" id="combinarPdf">
    <label for="combinarPdf">Combinar en PDF</label>
    <div class="hint">Descarga las guías y las combina en un solo PDF (requiere wkhtmltopdf)</div>
  </div>

  <div class="progress" id="progress">
    <div class="bar-wrap"><div class="bar" id="bar"></div></div>
    <div class="stats">
      <span>Procesadas: <strong id="procesadas">0</strong></span>
      <span class="ok">✓ <strong id="okCount">0</strong></span>
      <span class="err">✗ <strong id="errCount">0</strong></span>
      <span id="tiempo" style="color:#94a3b8">0s</span>
    </div>
    <div class="log" id="log"></div>
  <div id="combineSection" style="display:none" class="mt-4">
    <hr style="border:none;border-top:1px solid #e2e8f0;margin:12px 0">
    <div style="font-size:.82rem;color:#475569;margin-bottom:8px">
      <span>📄 Combinando PDF: <strong id="combineCurrent">0</strong>/<strong id="combineTotal">0</strong></span>
      <span id="combineAttempt" style="margin-left:12px;color:#94a3b8"></span>
    </div>
    <div style="background:#e2e8f0;border-radius:99px;height:6px;overflow:hidden;margin-bottom:8px">
      <div id="combineBar" style="height:100%;width:0%;background:linear-gradient(90deg,#a855f7,#7c3aed);border-radius:99px;transition:width .3s"></div>
    </div>
    <div id="combineErrors" style="font-size:.78rem;color:#dc2626;margin-top:4px;display:none"></div>
  </div>
  </div>
</div>

<script>
const STATUS = { web: 'checking', api: 'checking', webPrev: 'checking', apiPrev: 'checking' };

function actualizarIndicador(id, status) {
  const el = document.getElementById(id);
  if (!el) return;
  const dot = el.querySelector('.dot');
  dot.className = 'dot ' + status;
  const label = status === 'up' ? 'Online' : status === 'down' ? 'Offline' : 'Verificando...';
  el.innerHTML = '<span class="dot ' + status + '"></span>' + (id === 'sicmWeb' ? 'Web' : 'API') + ': ' + label;
}

async function checkSicmWeb() {
  try {
    await fetch('http://sicm.gob.ve/sicm.php?wsdl', { mode: 'no-cors', signal: AbortSignal.timeout(5000) });
    STATUS.web = 'up';
  } catch {
    STATUS.web = 'down';
  }
  if (STATUS.webPrev === 'up' && STATUS.web === 'down') {
    const el = document.getElementById('sicmWeb');
    if (el) el.style.color = '#dc2626';
  }
  STATUS.webPrev = STATUS.web;
  actualizarIndicador('sicmWeb', STATUS.web);
}

async function checkSicmApi() {
  try {
    const r = await fetch('/api/scim/status', { signal: AbortSignal.timeout(10000) });
    const d = await r.json();
    STATUS.api = d.sicmBack === 'up' ? 'up' : 'down';
  } catch {
    STATUS.api = 'down';
  }
  if (STATUS.apiPrev === 'up' && STATUS.api === 'down') {
    const el = document.getElementById('sicmApi');
    if (el) el.style.color = '#dc2626';
  }
  STATUS.apiPrev = STATUS.api;
  actualizarIndicador('sicmApi', STATUS.api);
}

checkSicmWeb();
checkSicmApi();
setInterval(() => { checkSicmWeb(); checkSicmApi(); }, 15000);

async function iniciar() {
  const lista = document.getElementById('lista').value.trim();
  if (!lista) return alert('Pegá al menos una factura');

  const facturas = lista.split(/[\\r\\n]+/).map(l => l.trim()).filter(l => l);
  if (facturas.length === 0) return alert('No se encontraron facturas');

  document.getElementById('btn').disabled = true;
  document.getElementById('progress').classList.add('show');
  document.getElementById('log').innerHTML = '';
  document.getElementById('bar').style.width = '0%';
  document.getElementById('procesadas').textContent = '0';
  document.getElementById('okCount').textContent = '0';
  document.getElementById('errCount').textContent = '0';
  document.getElementById('resultOk').classList.remove('show');
  document.getElementById('resultErr').classList.remove('show');
  document.getElementById('combineSection').style.display = 'none';
  document.getElementById('combineBar').style.width = '0%';
  document.getElementById('combineCurrent').textContent = '0';
  document.getElementById('combineTotal').textContent = '0';
  document.getElementById('combineAttempt').textContent = '';
  document.getElementById('combineErrors').style.display = 'none';

  const payload = {
    facturas,
    concurrency: parseInt(document.getElementById('concurrency').value) || 2,
    generateOnly: document.getElementById('mode').value === 'generate-only',
    abrirEnlaces: document.getElementById('abrirLinks').checked,
    combinarPdf: document.getElementById('combinarPdf').checked,
  };

  try {
    const res = await fetch('/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const { jobId } = await res.json();
    const evt = new EventSource('/events?jobId=' + jobId);

    evt.onmessage = (e) => {
      const msg = JSON.parse(e.data);

      if (msg.type === 'progress') {
        const p = document.getElementById('procesadas');
        document.getElementById('bar').style.width = (msg.current / msg.total * 100) + '%';
        p.textContent = msg.current;

        const div = document.createElement('div');
        div.className = msg.status === 'ok' || msg.status === 'existe' || msg.status === 'existe-aprobada' ? 'ok' : msg.status === 'error' ? 'err' : 'info';
        let txt = msg.docRef + ': ';
        if (msg.status === 'ok') { txt += 'Generada ID=' + msg.guiaId; if (!payload.generateOnly) txt += ', Aprobada'; }
        else if (msg.status === 'existe') txt += 'Ya existía (ID=' + msg.guiaId + '), Aprobada';
        else if (msg.status === 'existe-aprobada') txt += 'Ya existía y aprobada (ID=' + msg.guiaId + ')';
        else if (msg.status === 'error') txt += msg.error;
        else if (msg.docRef) txt += msg.status;
        div.textContent = txt;
        document.getElementById('log').appendChild(div);
        document.getElementById('log').scrollTop = document.getElementById('log').scrollHeight;

        document.getElementById('okCount').textContent = msg.okCount;
        document.getElementById('errCount').textContent = msg.errCount;
        document.getElementById('tiempo').textContent = msg.elapsed + 's';
      }

      if (msg.type === 'complete') {
        evt.close();
        document.getElementById('btn').disabled = false;
        document.getElementById('bar').style.width = '100%';

        const resOk = document.getElementById('resultOk');
        let html = '<strong>Completado.</strong> ' + msg.stats.aprobadas + ' guías aprobadas de ' + msg.stats.total + ' facturas.';

        if (msg.pdfPath) {
          html += '<br><br><a href="' + msg.pdfPath + '" target="_blank" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 24px;border-radius:8px;text-decoration:none;font-weight:600">Abrir PDF combinado</a>';
        } else if (msg.stats.links.length > 0) {
          html += '<br><br><strong style="font-size:.85rem;color:#334155">Enlaces SICM generados:</strong><br><div style="max-height:360px;overflow-y:auto;margin-top:10px;border:1px solid #e2e8f0;border-radius:8px;padding:8px 12px;background:#fafafa">';
          for (const g of msg.stats.links) {
            const l = typeof g === 'string' ? g : g.link;
            html += '<div style="padding:4px 0;border-bottom:1px solid #f1f5f9;font-size:.8rem">';
            html += '<span style="color:#475569;font-weight:600">' + (g.serie ? g.serie + '-' + g.numero : '') + '</span><br>';
            html += '<a href="' + l + '" target="_blank" rel="noopener" style="color:#2563eb;word-break:break-all;text-decoration:underline">' + l + '</a>';
            html += '</div>';
          }
          html += '</div>';
        }
        resOk.innerHTML = html;
        resOk.classList.add('show');

        if (msg.stats.errores > 0) {
          document.getElementById('resultErr').textContent = msg.stats.errores + ' error(es). Revisá el log.';
          document.getElementById('resultErr').classList.add('show');
        }
      }

      if (msg.type === 'combine-progress') {
        const section = document.getElementById('combineSection');
        section.style.display = 'block';

        const bar = document.getElementById('combineBar');
        const log = document.getElementById('log');
        const addLog = (cls, txt) => {
          const d = document.createElement('div');
          d.className = cls;
          d.textContent = txt;
          log.appendChild(d);
          log.scrollTop = log.scrollHeight;
        };

        switch (msg.subtype) {
          case 'fetch-start':
            document.getElementById('combineCurrent').textContent = msg.index;
            document.getElementById('combineTotal').textContent = msg.total;
            document.getElementById('combineAttempt').textContent = '';
            bar.style.width = ((msg.index - 1) / msg.total * 100) + '%';
            addLog('info', '\u{1F4C4} [' + msg.index + '/' + msg.total + '] ' + msg.ref + ': descargando...');
            break;
          case 'fetch-attempt':
            document.getElementById('combineAttempt').textContent = '(intento ' + msg.attempt + '/' + msg.maxAttempts + ')';
            if (!msg.ok) {
              addLog('warn', '   \u21B3 intento ' + msg.attempt + '/' + msg.maxAttempts + ' \u2014 ' + msg.error);
            }
            break;
          case 'fetch-ok':
            bar.style.width = (msg.index / msg.total * 100) + '%';
            document.getElementById('combineAttempt').textContent = '\u2713';
            addLog('ok', '   \u2713 descargado (intento ' + msg.attempt + ')');
            break;
          case 'fetch-skip':
            bar.style.width = (msg.index / msg.total * 100) + '%';
            document.getElementById('combineAttempt').textContent = '\u2717';
            addLog('err', '   \u2717 omitido tras 5 intentos \u2014 ' + msg.error);
            break;
          case 'merge-start':
            document.getElementById('combineAttempt').textContent = 'Combinando PDFs...';
            bar.style.width = '90%';
            addLog('info', '\u{1F4E6} Combinando ' + msg.totalPages + ' PDFs' + (msg.failures > 0 ? ' (' + msg.failures + ' omitidos)' : '') + '...');
            break;
          case 'merge-done':
            bar.style.width = '100%';
            document.getElementById('combineAttempt').textContent = '\u2713 Listo';
            if (msg.path) {
              addLog('ok', '\u{1F4E6} PDF combinado: ' + msg.path.split('/').pop());
            } else if (msg.total > 0) {
              addLog('err', '\u{1F4E6} No se pudo generar ning\u00FAn PDF');
            }
            if (msg.failed > 0) {
              var errDiv = document.getElementById('combineErrors');
              errDiv.textContent = msg.failed + ' gu\u00EDa(s) omitida(s) por error de descarga';
              errDiv.style.display = 'block';
            }
            break;
          case 'error':
            addLog('err', '\u{1F4E6} Error: ' + msg.message);
            break;
        }
      }

      if (msg.type === 'error') {
        evt.close();
        document.getElementById('btn').disabled = false;
        document.getElementById('resultErr').textContent = msg.message;
        document.getElementById('resultErr').classList.add('show');
      }
    };

    evt.onerror = () => {
      evt.close();
      document.getElementById('btn').disabled = false;
      document.getElementById('resultErr').textContent = 'Conexión perdida con el servidor';
      document.getElementById('resultErr').classList.add('show');
    };

  } catch (e) {
    document.getElementById('btn').disabled = false;
    document.getElementById('resultErr').textContent = 'Error al conectar: ' + e.message;
    document.getElementById('resultErr').classList.add('show');
  }
}
<\/script>
</body>
</html>`);
}

function servirDashboard(res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Dashboard — Guías SICM</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f1f5f9; color: #1e293b; min-height: 100vh; padding: 20px; }
  .card { background: #fff; border-radius: 16px; box-shadow: 0 4px 24px rgba(0,0,0,.08); width: 100%; max-width: 1200px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 1.25rem; font-weight: 700; margin-bottom: 4px; display: flex; align-items: center; gap: 10px; }
  h1 small { font-size: .75rem; font-weight: 400; color: #64748b; }
  .sub { font-size: .85rem; color: #64748b; margin-bottom: 16px; }
  .sicm-bar { display: flex; gap: 16px; margin-bottom: 16px; padding: 10px 14px; background: #f8fafc; border-radius: 10px; border: 1px solid #e2e8f0; font-size: .8rem; font-weight: 500; }
  .sicm-bar .dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; margin-right: 6px; }
  .sicm-bar .dot.up { background: #22c55e; }
  .sicm-bar .dot.down { background: #ef4444; }
  .sicm-bar .dot.checking { background: #94a3b8; animation: pulse 1.2s ease-in-out infinite; }
  @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .4; } }
  .filtros { display: flex; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
  .filtros select, .filtros input { padding: 8px 12px; border: 1.5px solid #e2e8f0; border-radius: 8px; font-size: .85rem; outline: none; }
  .filtros select:focus, .filtros input:focus { border-color: #3b82f6; box-shadow: 0 0 0 3px rgba(59,130,246,.15); }
  .filtros input { flex: 1; min-width: 200px; }
  .counters { font-size: .8rem; color: #475569; margin-bottom: 12px; display: flex; gap: 16px; flex-wrap: wrap; }
  .counters span { background: #f8fafc; padding: 3px 10px; border-radius: 6px; border: 1px solid #e2e8f0; }
  .counters .badge { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
  .tabla-wrap { overflow-x: auto; border: 1px solid #e2e8f0; border-radius: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: .82rem; }
  th { background: #f8fafc; padding: 10px 12px; text-align: left; font-weight: 600; color: #475569; border-bottom: 1px solid #e2e8f0; white-space: nowrap; }
  td { padding: 8px 12px; border-bottom: 1px solid #f1f5f9; vertical-align: middle; }
  tr:hover { background: #f8fafc; }
  .badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 99px; font-size: .75rem; font-weight: 600; }
  .badge-pendiente { background: #f1f5f9; color: #64748b; }
  .badge-generando { background: #dbeafe; color: #1d4ed8; }
  .badge-generada { background: #dcfce7; color: #16a34a; }
  .badge-aprobada { background: #bbf7d0; color: #15803d; }
  .badge-error { background: #fef2f2; color: #dc2626; }
  .btn { display: inline-flex; align-items: center; gap: 4px; padding: 6px 14px; border: 1.5px solid #e2e8f0; border-radius: 8px; font-size: .78rem; font-weight: 500; cursor: pointer; background: #fff; color: #334155; transition: all .15s; text-decoration: none; }
  .btn:hover { border-color: #94a3b8; background: #f8fafc; }
  .btn-primary { background: #2563eb; color: #fff; border-color: #2563eb; }
  .btn-primary:hover { background: #1d4ed8; border-color: #1d4ed8; }
  .btn-danger { background: #dc2626; color: #fff; border-color: #dc2626; }
  .btn-danger:hover { background: #b91c1c; border-color: #b91c1c; }
  .btn:disabled { opacity: .5; cursor: not-allowed; }
  .btn-sm { padding: 3px 8px; font-size: .72rem; }
  .acciones { display: flex; gap: 8px; margin-top: 16px; flex-wrap: wrap; }
  .acciones .sep { flex: 1; }
  .log { margin-top: 12px; max-height: 200px; overflow-y: auto; font-size: .78rem; font-family: 'SF Mono', 'Cascadia Code', monospace; background: #0f172a; color: #e2e8f0; padding: 12px 14px; border-radius: 10px; }
  .log div { padding: 2px 0; }
  .log .ok { color: #4ade80; } .log .err { color: #f87171; } .log .info { color: #94a3b8; }
  .link-icon { color: #2563eb; text-decoration: none; font-size: 1rem; }
  .link-icon:hover { text-decoration: underline; }
  .tooltip { position: relative; cursor: help; }
  .tooltip:hover::after { content: attr(data-tip); position: absolute; bottom: 100%; left: 50%; transform: translateX(-50%); background: #0f172a; color: #e2e8f0; padding: 4px 8px; border-radius: 4px; font-size: .7rem; white-space: nowrap; z-index: 10; pointer-events: none; }
  .refreshing { opacity: .6; transition: opacity .3s; }
  th.check-col { width: 36px; }
  td.center { text-align: center; }
  .empty { text-align: center; padding: 40px; color: #94a3b8; font-size: .9rem; }
  .polling-bar { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; padding: 10px 14px; background: #f8fafc; border-radius: 10px; border: 1px solid #e2e8f0; font-size: .8rem; }
  .polling-bar .status { font-weight: 600; }
  .polling-bar .status.on { color: #16a34a; }
  .polling-bar .status.off { color: #dc2626; }
  .polling-bar .queues { color: #64748b; margin-left: auto; font-size: .75rem; }
  .btn-toggle { padding: 5px 14px; border-radius: 99px; font-size: .75rem; font-weight: 600; border: 1.5px solid; cursor: pointer; transition: all .15s; }
  .btn-toggle.on { background: #dcfce7; color: #16a34a; border-color: #86efac; }
  .btn-toggle.on:hover { background: #bbf7d0; }
  .btn-toggle.off { background: #fef2f2; color: #dc2626; border-color: #fca5a5; }
  .btn-toggle.off:hover { background: #fecaca; }
</style>
</head>
<body>
<div class="card" id="app">
  <h1>
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
    Dashboard de Gu&iacute;as SICM
    <small>Monitor autom&aacute;tico</small>
  </h1>
  <div style="display:flex;gap:8px;margin-bottom:12px">
    <a href="/" style="display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border:1.5px solid #e2e8f0;border-radius:8px;font-size:.78rem;font-weight:500;color:#334155;text-decoration:none;background:#fff;transition:all .15s">&#x2699; Generaci&oacute;n r&aacute;pida</a>
  </div>
  <div class="sicm-bar" id="sicmBar">
    <span id="sicmWeb"><span class="dot checking"></span>Web: Verificando...</span>
    <span id="sicmApi"><span class="dot checking"></span>API: Verificando...</span>
  </div>
  <div class="polling-bar">
    <span class="status" id="pollingStatus">Verificando...</span>
    <button class="btn-toggle" id="btnPolling" onclick="togglePolling()">...</button>
    <span class="queues" id="pollingQueues"></span>
  </div>
  <p class="sub" id="lastUpdate">Actualizando...</p>

  <div class="filtros">
    <select id="filtroEstado" onchange="cargar()">
      <option value="">Todas</option>
      <option value="pendiente">Pendientes</option>
      <option value="generando">Generando</option>
      <option value="generada,aprobada">Con gu&iacute;a</option>
      <option value="error_guia">Error gu&iacute;a</option>
      <option value="error_pdf">Error PDF</option>
    </select>
    <input type="text" id="busqueda" placeholder="Buscar serie, n&uacute;mero o cliente..." oninput="cargar()">
    <button class="btn btn-primary btn-sm" onclick="cargar()" style="padding:8px 16px">&#x1F504; Refrescar</button>
  </div>

  <div class="counters" id="counters">
    <span>Total: <strong id="cTotal">0</strong></span>
    <span><span class="badge" style="background:#f1f5f9"></span> Pendientes: <strong id="cPendiente">0</strong></span>
    <span><span class="badge" style="background:#dbeafe"></span> Generando: <strong id="cGenerando">0</strong></span>
    <span><span class="badge" style="background:#bbf7d0"></span> Con gu&iacute;a: <strong id="cConGuia">0</strong></span>
    <span><span class="badge" style="background:#fef2f2"></span> Errores gu&iacute;a: <strong id="cErrorGuia">0</strong></span>
    <span>PDFs listos: <strong id="cPdfs">0</strong></span>
    <span>PDFs pend.: <strong id="cPdfsPend">0</strong></span>
  </div>

  <div class="tabla-wrap">
    <table>
      <thead><tr>
        <th class="check-col"><input type="checkbox" id="selectAll" onchange="toggleAll()"></th>
        <th>Doc</th>
        <th>Fecha</th>
        <th>Cliente</th>
        <th>Gu&iacute;a</th>
        <th>PDF</th>
        <th>Acci&oacute;n</th>
      </tr></thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>

  <div class="acciones">
    <button class="btn btn-primary" id="btnGenerarSel" onclick="generarSeleccionadas()" disabled>&#x26A1; Generar seleccionadas</button>
    <button class="btn btn-danger" id="btnReintentarSel" onclick="reintentarSeleccionadas()" disabled>&#x21BB; Reintentar seleccionadas</button>
    <button class="btn" onclick="reintentarTodos()" id="btnReintentarTodos">&#x21BB; Reintentar todos los errores</button>
    <span class="sep"></span>
    <button class="btn" id="btnDescargarPDFs" onclick="descargarPDFs()" disabled>&#x1F4E5; Descargar PDFs (<span id="selPdfCount">0</span>)</button>
    <button class="btn" id="btnCombinar" onclick="combinarPDFs()" disabled>&#x1F4E6; Combinar en PDF (<span id="selCombCount">0</span>)</button>
  </div>

  <div id="resultBox" style="margin-top:12px;display:none"></div>

  <div class="log" id="log" style="display:none"></div>
</div>

<script>
const STATUS = { web: 'checking', api: 'checking' };

function actualizarIndicador(id, status) {
  const el = document.getElementById(id);
  if (!el) return;
  const dot = el.querySelector('.dot');
  dot.className = 'dot ' + status;
  const label = status === 'up' ? 'Online' : status === 'down' ? 'Offline' : 'Verificando...';
  el.innerHTML = '<span class=\"dot ' + status + '\"></span>' + (id === 'sicmWeb' ? 'Web' : 'API') + ': ' + label;
}

async function checkSicmStatus() {
  try {
    await fetch('http://sicm.gob.ve/sicm.php?wsdl', { mode: 'no-cors', signal: AbortSignal.timeout(5000) });
    STATUS.web = 'up';
  } catch { STATUS.web = 'down'; }
  actualizarIndicador('sicmWeb', STATUS.web);
  try {
    const r = await fetch('/api/scim/status', { signal: AbortSignal.timeout(10000) });
    const d = await r.json();
    STATUS.api = d.sicmBack === 'up' ? 'up' : 'down';
  } catch { STATUS.api = 'down'; }
  actualizarIndicador('sicmApi', STATUS.api);
}

checkSicmStatus();
setInterval(checkSicmStatus, 15000);

let pollingEnabled = true;

async function fetchPollingStatus() {
  try {
    const res = await fetch('/api/dashboard/polling');
    const data = await res.json();
    pollingEnabled = data.enabled;
    actualizarPollingUI(data);
  } catch {}
}

function actualizarPollingUI(data) {
  const status = document.getElementById('pollingStatus');
  const btn = document.getElementById('btnPolling');
  const queues = document.getElementById('pollingQueues');
  if (data.enabled) {
    status.className = 'status on';
    status.textContent = '\u25CF Polling: ACTIVO';
    btn.className = 'btn-toggle on';
    btn.textContent = '\u23F8 Pausar';
  } else {
    status.className = 'status off';
    status.textContent = '\u25CF Polling: INACTIVO';
    btn.className = 'btn-toggle off';
    btn.textContent = '\u25B6 Activar';
  }
  const parts = [];
  if (data.activeGuias > 0) parts.push(data.activeGuias + ' gu\u00EDas');
  if (data.activePdfs > 0) parts.push(data.activePdfs + ' PDFs');
  if (data.queueGuia > 0) parts.push(data.queueGuia + ' en cola gu\u00EDa');
  if (data.queuePdf > 0) parts.push(data.queuePdf + ' en cola PDF');
  queues.textContent = parts.length ? 'Procesando: ' + parts.join(', ') : '';
}

async function togglePolling() {
  const nuevoEstado = !pollingEnabled;
  try {
    const res = await fetch('/api/dashboard/polling', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: nuevoEstado })
    });
    const data = await res.json();
    pollingEnabled = data.enabled;
    actualizarPollingUI(data);
  } catch {}
}

let facturasCache = [];
let selectedKeys = new Set();
let pollTimer = null;

const estadoBadge = (est) => {
  const map = { pendiente: ['badge-pendiente', '&#x23F3; Pend.'], generando: ['badge-generando', '&#x1F504; Gen.'], generada: ['badge-generada', '&#x2705; Gen.'], aprobada: ['badge-aprobada', '&#x2705; Apr.'], error_guia: ['badge-error', '&#x274C; Error'], anulada: ['badge-error', '&#x1F6AB; Anul.'] };
  const m = map[est] || ['badge-pendiente', est];
  return '<span class="badge ' + m[0] + '">' + m[1] + '</span>';
};

function render() {
  const tbody = document.getElementById('tbody');
  const estado = document.getElementById('filtroEstado').value;
  const q = document.getElementById('busqueda').value.trim().toLowerCase();
  let filtered = facturasCache;
  if (estado) {
    const estados = estado.split(',');
    filtered = filtered.filter(f => estados.includes(f.estatus_guia));
  }
  if (q) filtered = filtered.filter(f => f.key.toLowerCase().includes(q) || (f.cliente || '').toLowerCase().includes(q));

  if (filtered.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty">No hay facturas que coincidan con los filtros</td></tr>';
    return;
  }

  let html = '';
  for (const f of filtered) {
    const checked = selectedKeys.has(f.key) ? 'checked' : '';
    const intentosGuia = f.intentos_guia || 0;
    const maxGuia = f.max_intentos_guia || 10;
    const intentosPdf = f.intentos_pdf || 0;
    const maxPdf = f.max_intentos_pdf || 10;
    const fecha = f.fecha ? new Date(f.fecha).toLocaleDateString('es-VE', { day: '2-digit', month: '2-digit' }) : '';

    let pdfHtml = '<span style="color:#94a3b8">&#x2500;</span>';
    if (f.pdf_listo) pdfHtml = '<a href="/api/dashboard/pdf/' + f.key + '.pdf" target="_blank" class="link-icon" title="Abrir PDF">&#x1F4C4;</a>';
    else if (f.estatus_guia === 'generada' || f.estatus_guia === 'aprobada') {
      if (f.intentos_pdf >= f.max_intentos_pdf) pdfHtml = '<span class="badge badge-error">&#x274C; PDF</span>';
      else pdfHtml = '<span class="badge badge-generando">&#x23F3;</span>';
    }

    let accionesHtml = '';
    if (f.link_sicm) accionesHtml += '<a href="' + f.link_sicm + '" target="_blank" class="btn btn-sm" title="Abrir en SICM">&#x1F517;</a> ';
    if (f.estatus_guia === 'error_guia') accionesHtml += '<button class="btn btn-sm btn-danger" onclick="reintentar(\\'' + f.key + '\\',\\'guia\\')">&#x21BB; Gu&iacute;a</button> ';
    if ((f.estatus_guia === 'generada' || f.estatus_guia === 'aprobada') && !f.pdf_listo && f.intentos_pdf >= f.max_intentos_pdf) {
      accionesHtml += '<button class="btn btn-sm btn-danger" onclick="reintentar(\\'' + f.key + '\\',\\'pdf\\')">&#x21BB; PDF</button>';
    }

    html += '<tr>' +
      '<td class="check-col"><input type="checkbox" class="row-check" data-key="' + f.key + '" ' + checked + ' onchange="toggleRow(this)"></td>' +
      '<td><strong>' + f.key + '</strong></td>' +
      '<td>' + fecha + '</td>' +
      '<td>' + (f.cliente || '') + '</td>' +
      '<td>' + estadoBadge(f.estatus_guia) + (f.estatus_guia === 'generando' ? ' <span style="font-size:.7rem;color:#64748b">' + intentosGuia + '/' + maxGuia + '</span>' : '') + (f.ultimo_error_guia ? ' <span class="tooltip" data-tip="' + f.ultimo_error_guia + '" style="color:#dc2626;font-size:.7rem">&#x26A0;</span>' : '') + '</td>' +
      '<td>' + pdfHtml + '</td>' +
      '<td style="white-space:nowrap">' + accionesHtml + '</td>' +
      '</tr>';
  }
  tbody.innerHTML = html;
  actualizarSeleccion();
}

async function cargar() {
  document.getElementById('lastUpdate').textContent = 'Actualizando...';
  const params = new URLSearchParams();
  const estado = document.getElementById('filtroEstado').value;
  const q = document.getElementById('busqueda').value.trim();
  if (estado) params.set('estado', estado);
  if (q) params.set('q', q);
  try {
    const res = await fetch('/api/dashboard/facturas?' + params.toString());
    const data = await res.json();
    facturasCache = data.facturas || [];
    document.getElementById('cTotal').textContent = data.stats?.total || 0;
    document.getElementById('cPendiente').textContent = data.stats?.pendiente || 0;
    document.getElementById('cGenerando').textContent = data.stats?.generando || 0;
    document.getElementById('cConGuia').textContent = (data.stats?.generada || 0) + (data.stats?.aprobada || 0);
    document.getElementById('cErrorGuia').textContent = data.stats?.error_guia || 0;
    document.getElementById('cPdfs').textContent = data.stats?.pdfs || 0;
    document.getElementById('cPdfsPend').textContent = data.stats?.pdfsPendientes || 0;
    render();
    fetchPollingStatus();
  } catch {}
  document.getElementById('lastUpdate').textContent = 'Actualizado: ' + new Date().toLocaleTimeString('es-VE');
}

function toggleAll() {
  const checked = document.getElementById('selectAll').checked;
  document.querySelectorAll('.row-check').forEach(cb => { cb.checked = checked; });
  actualizarSeleccion();
}

function toggleRow(el) {
  if (el.checked) selectedKeys.add(el.dataset.key);
  else selectedKeys.delete(el.dataset.key);
  actualizarSeleccion();
}

function actualizarSeleccion() {
  document.querySelectorAll('.row-check').forEach(cb => {
    if (cb.checked) selectedKeys.add(cb.dataset.key);
    else selectedKeys.delete(cb.dataset.key);
  });
  const sel = selectedKeys.size;
  const selPdf = facturasCache.filter(f => selectedKeys.has(f.key) && f.pdf_listo).length;
  document.getElementById('btnGenerarSel').disabled = sel === 0;
  document.getElementById('btnReintentarSel').disabled = sel === 0;
  document.getElementById('selPdfCount').textContent = selPdf;
  document.getElementById('btnDescargarPDFs').disabled = selPdf === 0;
  const selComb = facturasCache.filter(f => selectedKeys.has(f.key) && f.pdf_listo).length;
  document.getElementById('selCombCount').textContent = selComb;
  document.getElementById('btnCombinar').disabled = selComb < 2;
}

async function reintentar(key, tipo) {
  await fetch('/api/dashboard/reintentar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, tipo }) });
  cargar();
}

async function reintentarSeleccionadas() {
  for (const key of selectedKeys) {
    const f = facturasCache.find(x => x.key === key);
    if (!f) continue;
    if (f.estatus_guia === 'error_guia') await reintentar(key, 'guia');
    if (!f.pdf_listo && f.intentos_pdf >= f.max_intentos_pdf) await reintentar(key, 'pdf');
  }
  selectedKeys.clear();
  cargar();
}

async function reintentarTodos() {
  await fetch('/api/dashboard/reintentar-todos', { method: 'POST' });
  selectedKeys.clear();
  cargar();
}

async function generarSeleccionadas() {
  const keys = Array.from(selectedKeys).filter(k => {
    const f = facturasCache.find(x => x.key === k);
    return f && (f.estatus_guia === 'pendiente' || f.estatus_guia === 'error_guia');
  });
  if (keys.length === 0) return;
  await fetch('/api/dashboard/generar-manual', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ facturas: keys }) });
  selectedKeys.clear();
  cargar();
}

function descargarPDFs() {
  const keys = facturasCache.filter(f => selectedKeys.has(f.key) && f.pdf_listo).map(f => f.key);
  if (keys.length === 0) return;
  if (keys.length === 1) {
    window.open('/api/dashboard/pdf/' + keys[0] + '.pdf', '_blank');
    return;
  }
  combinarPDFs();
}

async function combinarPDFs() {
  const keys = facturasCache.filter(f => selectedKeys.has(f.key) && f.pdf_listo).map(f => f.key);
  if (keys.length < 2) return;
  document.getElementById('btnCombinar').disabled = true;
  document.getElementById('btnCombinar').textContent = 'Combinando...';
  try {
    const res = await fetch('/api/dashboard/combinar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys }) });
    const data = await res.json();
    if (data.path) window.open(data.path, '_blank');
    else alert('Error: ' + (data.error || 'No se pudo combinar'));
  } catch (e) { alert('Error: ' + e.message); }
  document.getElementById('btnCombinar').disabled = false;
  document.getElementById('btnCombinar').innerHTML = '&#x1F4E6; Combinar en PDF (<span id="selCombCount">' + keys.length + '</span>)';
}

fetchPollingStatus();
cargar();
setInterval(cargar, 10000);
<\/script>
</body>
</html>`);
}

function extraerPares(lista) {
  const pares = [];
  for (const token of lista) {
    const m = token.match(/^([A-Za-z0-9]+)-(\d+)$/);
    if (m) pares.push({ serie: m[1].toUpperCase(), numero: m[2] });
  }
  return pares;
}

async function apiPost(path) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await res.json();
  return { ok: res.ok, status: res.status, data };
}

const ts = () => new Date().toISOString().slice(11, 19);

async function procesarJob(job) {
  const facturas = extraerPares(job.facturas);
  const total = facturas.length;
  if (total === 0) {
    job.enviar({ type: 'error', message: 'No se encontraron facturas válidas' });
    return;
  }

  console.log(`[${ts()}] [${job.id}] Iniciando ${total} facturas (concurrencia: ${job.concurrency})`);
  const stats = { total, generadas: 0, yaExistian: 0, aprobadas: 0, errores: 0, links: [] };
  let current = 0;
  let idx = 0;
  const inicioMs = Date.now();

  const emitir = () => {
    job.enviar({
      type: 'progress',
      current,
      total,
      okCount: stats.generadas + stats.yaExistian,
      errCount: stats.errores,
      elapsed: ((Date.now() - inicioMs) / 1000).toFixed(1),
    });
  };

  async function procesarUna() {
    while (idx < total) {
      const { serie, numero } = facturas[idx++];
      const docRef = `${serie}-${numero}`;
      current++;

      try {
        console.log(`[${ts()}] [${job.id}] ${docRef}: Generando guía...`);
        const genRes = await apiPost(
          `/api/guia/generar?serie=${encodeURIComponent(serie)}&numero=${encodeURIComponent(numero)}&tipoDoc=F`,
        );

        if (genRes.ok) {
          const guiaId = genRes.data.guia;
          const link = genRes.data.link;
          stats.generadas++;
          console.log(`[${ts()}] [${job.id}] ${docRef}: Guía creada ID=${guiaId}`);

          if (job.generateOnly) {
            stats.links.push({ link, serie, numero, guiaId });
            job.enviar({ type: 'progress', status: 'ok', docRef, guiaId });
            emitir();
            continue;
          }

          console.log(`[${ts()}] [${job.id}] ${docRef}: Aprobando guía ID=${guiaId}...`);
          const aprRes = await apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`);
          if (aprRes.ok) {
            stats.aprobadas++;
            stats.links.push({ link, serie, numero, guiaId });
            job.enviar({ type: 'progress', status: 'ok', docRef, guiaId });
            console.log(`[${ts()}] [${job.id}] ${docRef}: Guía aprobada`);
          } else {
            stats.errores++;
            const errMsg = `Aprobación: ${aprRes.data?.msg || aprRes.data?.error || ''}`;
            job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
            console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${errMsg}`);
          }
          emitir();
          continue;
        }

        if (genRes.status === 400 && genRes.data.msg === 'Guia ya existe') {
          const guiaExistente = genRes.data.guia?.guiaObtenida;
          if (!guiaExistente) {
            stats.errores++;
            job.enviar({ type: 'progress', status: 'error', docRef, error: 'Guia ya existe (sin datos)' });
            console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — Guia ya existe (sin datos)`);
            emitir();
            continue;
          }

          const guiaId = guiaExistente.NUMGUIASICM;
          const link = guiaExistente.RESPUESTASICM || `http://sicm.gob.ve/g_4cguia.php?id_guia=${guiaId}`;
          stats.yaExistian++;
          console.log(`[${ts()}] [${job.id}] ${docRef}: Ya existe ID=${guiaId} estado=${guiaExistente.ESTATUS}`);

          if (guiaExistente.ESTATUS === 'Aprobada') {
            stats.aprobadas++;
            stats.links.push({ link, serie, numero, guiaId });
            job.enviar({ type: 'progress', status: 'existe-aprobada', docRef, guiaId });
            emitir();
            continue;
          }

          if (job.generateOnly) {
            stats.links.push({ link, serie, numero, guiaId });
            job.enviar({ type: 'progress', status: 'existe', docRef, guiaId });
            emitir();
            continue;
          }

          console.log(`[${ts()}] [${job.id}] ${docRef}: Aprobando guía existente ID=${guiaId}...`);
          const aprRes = await apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`);
          if (aprRes.ok) {
            stats.aprobadas++;
            stats.links.push({ link, serie, numero, guiaId });
            job.enviar({ type: 'progress', status: 'existe', docRef, guiaId });
            console.log(`[${ts()}] [${job.id}] ${docRef}: Guía aprobada`);
          } else {
            stats.errores++;
            const errMsg = `Aprobación: ${aprRes.data?.msg || aprRes.data?.error || ''}`;
            job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
            console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${errMsg}`);
          }
          emitir();
          continue;
        }

        stats.errores++;
        const errMsg = genRes.data?.msg || genRes.data?.error || `HTTP ${genRes.status}`;
        job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
        console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${errMsg}`);
        emitir();
      } catch (e) {
        stats.errores++;
        job.enviar({ type: 'progress', status: 'error', docRef, error: e.message });
        console.error(`[${ts()}] [${job.id}] ${docRef}: ERROR — ${e.message}`);
        emitir();
      }
    }
  }

  const workers = Array.from({ length: Math.min(job.concurrency, total) }, () => procesarUna());
  await Promise.all(workers);

  job.links = stats.links;
  job._stats = { ...stats, elapsed: ((Date.now() - inicioMs) / 1000).toFixed(1) };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const method = req.method;

  if (method === 'GET' && url.pathname === '/') {
    servirHtml(res);
    return;
  }

  if (method === 'GET' && url.pathname === '/dashboard') {
    servirDashboard(res);
    return;
  }

  if (method === 'GET' && url.pathname === '/api/dashboard/facturas') {
    const estado = url.searchParams.get('estado') || '';
    const q = url.searchParams.get('q') || '';
    const facturas = dbGetAllFacturas(estado, q);
    const stats = dbGetStats();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ total: facturas.length, stats, facturas }));
    return;
  }

  if (method === 'GET' && url.pathname === '/api/dashboard/stats') {
    const stats = dbGetStats();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify(stats));
    return;
  }

  if (method === 'GET' && url.pathname === '/api/dashboard/polling') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({
      enabled: dbGetPollingEnabled(),
      activeGuias,
      activePdfs,
      queueGuia: guiaQueue.length,
      queuePdf: pdfQueue.length
    }));
    return;
  }

  if (method === 'POST' && url.pathname === '/api/dashboard/polling') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { enabled } = JSON.parse(body);
        if (typeof enabled !== 'boolean') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'enabled must be boolean' }));
          return;
        }
        dbSetPollingEnabled(enabled);
        console.log(`[${ts()}] [poll] Polling ${enabled ? 'ACTIVADO' : 'DESACTIVADO'}`);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ enabled, activeGuias, activePdfs, queueGuia: guiaQueue.length, queuePdf: pdfQueue.length }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/dashboard/reintentar') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { key, tipo } = JSON.parse(body);
        dbResetearIntentos(key, tipo);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/dashboard/reintentar-todos') {
    dbResetearTodosErrores();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (method === 'POST' && url.pathname === '/api/dashboard/generar-manual') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const { facturas } = JSON.parse(body);
        if (facturas && Array.isArray(facturas)) {
          for (const key of facturas) {
            const m = key.match(/^([A-Za-z0-9]+)-(\d+)$/);
            if (m) dbInsertFacturaPendiente(key, m[1].toUpperCase(), m[2]);
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (method === 'GET' && url.pathname.startsWith('/api/dashboard/pdf/')) {
    const pdfKey = url.pathname.slice('/api/dashboard/pdf/'.length).replace(/\.pdf$/i, '');
    const pdfPath = path.join(OUTPUT_DIR, 'pdfs', `${pdfKey}.pdf`);
    if (!pdfPath.startsWith(path.join(OUTPUT_DIR, 'pdfs'))) {
      res.writeHead(403); res.end('Forbidden');
      return;
    }
    const stream = fs.createReadStream(pdfPath);
    stream.on('open', () => {
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Access-Control-Allow-Origin': '*' });
      stream.pipe(res);
    });
    stream.on('error', () => { res.writeHead(404); res.end('Not Found'); });
    return;
  }

  if (method === 'POST' && url.pathname === '/api/dashboard/combinar') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', async () => {
      try {
        const { keys } = JSON.parse(body);
        if (!keys || !Array.isArray(keys) || keys.length < 2) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Se necesitan al menos 2 keys' }));
          return;
        }
        const pdfPaths = [];
        for (const key of keys) {
          const p = path.join(OUTPUT_DIR, 'pdfs', `${key}.pdf`);
          if (fs.existsSync(p)) pdfPaths.push(p);
          else {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: `PDF no encontrado: ${key}`, key }));
            return;
          }
        }
        const { combinarPdfs } = await import('./pdf-utils.mjs');
        const timestamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 14);
        const outputPath = path.join(OUTPUT_DIR, `guias-${timestamp}-${pdfPaths.length}.pdf`);
        await combinarPdfs(pdfPaths, outputPath);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ path: `/output/${path.basename(outputPath)}` }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  if (method === 'GET' && url.pathname === '/api/scim/status') {
    const SICM_URL = 'http://sicm.gob.ve/sicm.php?wsdl';
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    const start = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    fetch(SICM_URL, { signal: ctrl.signal }).then(() => {
      clearTimeout(timer);
      res.end(JSON.stringify({ sicmBack: 'up', error: null, ms: Date.now() - start }));
    }).catch((err) => {
      clearTimeout(timer);
      res.end(JSON.stringify({ sicmBack: 'down', error: err.message, ms: Date.now() - start }));
    });
    return;
  }

  if (method === 'GET' && url.pathname === '/events') {
    const jobId = url.searchParams.get('jobId');
    if (!jobId || !jobs.has(jobId)) {
      res.writeHead(404); res.end('Job no encontrado');
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    });

    const job = jobs.get(jobId);
    job.res = res;
    job.enviar = (data) => {
      try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch {}
    };

    req.on('close', () => { job.res = null; job.enviar = () => {}; });

    if (job.done) {
      for (const msg of job.pending) job.enviar(msg);
      job.pending = [];
    }

    return;
  }

  if (method === 'GET' && url.pathname.startsWith('/output/')) {
    const filePath = path.join(OUTPUT_DIR, url.pathname.slice('/output/'.length));
    if (!filePath.startsWith(OUTPUT_DIR)) {
      res.writeHead(403); res.end('Forbidden');
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('open', () => {
      const ext = path.extname(filePath).toLowerCase();
      const mime = ext === '.pdf' ? 'application/pdf' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': mime });
      stream.pipe(res);
    });
    stream.on('error', () => {
      res.writeHead(404); res.end('Not Found');
    });
    return;
  }

  if (method === 'POST' && url.pathname === '/start') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        const facturas = data.facturas || [];
        if (facturas.length === 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Lista vacía' }));
          return;
        }

        const jobId = 'job_' + (++jobCounter);
        const job = {
          id: jobId,
          facturas,
          concurrency: parseInt(data.concurrency) || CONCURRENCY_DEFAULT,
          generateOnly: !!data.generateOnly,
          abrirEnlaces: !!data.abrirEnlaces,
          combinarPdf: !!data.combinarPdf,
          links: [],
          res: null,
          enviar: () => {},
          pending: [],
          done: false,
        };
        jobs.set(jobId, job);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jobId }));

        procesarJob(job).finally(async () => {
          job.done = true;

          const completeMsg = { type: 'complete', stats: job._stats || { total: 0, generadas: 0, yaExistian: 0, aprobadas: 0, errores: 0, links: [] } };

          if (job.combinarPdf && job.links.length > 0) {
            console.log(`[${ts()}] [${job.id}] Iniciando combinación PDF (${job.links.length} guías)...`);
            try {
              const { generarCombinado } = await import('./pdf-utils.mjs');
              const result = await generarCombinado(job.links, OUTPUT_DIR, (p) => {
                job.enviar({ type: 'combine-progress', ...p });
              });
              if (result.path) {
                completeMsg.pdfPath = '/output/' + path.basename(result.path);
                console.log(`[${ts()}] [${job.id}] PDF combinado: ${result.path}`);
              } else {
                console.warn(`[${ts()}] [${job.id}] PDF combinado: sin resultado (${result.succeeded} OK, ${result.failed} fallos)`);
              }
              completeMsg.combineStats = { total: result.total, succeeded: result.succeeded, failed: result.failed, failures: result.failures };
            } catch (e) {
              console.error(`[${ts()}] [${job.id}] Error PDF combinado: ${e.message}`);
              job.enviar({ type: 'combine-progress', subtype: 'error', message: e.message });
            }
          }

          if (job.abrirEnlaces && job.links.length > 0) {
            for (const g of job.links) {
              const url = typeof g === 'string' ? g : g.link;
              const cmd = process.platform === 'win32' ? 'powershell' : 'xdg-open';
              const args = process.platform === 'win32' ? ['Start-Process', url] : [url];
              spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
            }
          }

          if (completeMsg.pdfPath && job.abrirEnlaces) {
            const fullUrl = `http://localhost:${PUERTO}${completeMsg.pdfPath}`;
            const cmd = process.platform === 'win32' ? 'powershell' : 'xdg-open';
            const args = process.platform === 'win32' ? ['Start-Process', fullUrl] : [fullUrl];
            spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
          }

          job.enviar(completeMsg);

          setTimeout(() => jobs.delete(jobId), 300000);
        });
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  res.writeHead(404); res.end('Not Found');
});

server.listen(PUERTO, '0.0.0.0', () => {
  console.log(`Servicio de guías disponible en http://0.0.0.0:${PUERTO}`);
  console.log(`(accesible desde otros equipos como http://192.168.0.30:${PUERTO})`);
});
