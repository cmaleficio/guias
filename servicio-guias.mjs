import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const API_URL = 'http://192.168.0.14:3020';
const PUERTO = 9001;
const CONCURRENCY_DEFAULT = 2;
const OUTPUT_DIR = path.join(__dirname, 'output');

const jobs = new Map();
let jobCounter = 0;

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
