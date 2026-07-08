import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const API_URL = 'http://192.168.0.14:3020';
const PUERTO = 9001;
const CONCURRENCY_DEFAULT = 2;
const TIMEOUT_PDF = 10000;
const jobs = new Map();
let jobCounter = 0;

let puppeteer, pdfLib;
try {
  puppeteer = await import('puppeteer');
  pdfLib = await import('pdf-lib');
} catch {
  console.log('puppeteer/pdf-lib no instalado — modo sin captura PDF');
}

const OUTPUT_DIR = path.resolve(__dirname, 'output');
if (!existsSync(OUTPUT_DIR)) mkdirSync(OUTPUT_DIR, { recursive: true });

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
    <input type="checkbox" id="pdf" checked ${puppeteer ? '' : 'disabled'}>
    <label for="pdf">Combinar en PDF</label>
    ${puppeteer ? '<div class="hint">Descarga única con todas las guías</div>' : '<div class="hint" style="color:#f59e0b">No disponible: puppeteer no instalado</div>'}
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
  </div>
</div>

<script>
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

  const payload = {
    facturas,
    concurrency: parseInt(document.getElementById('concurrency').value) || 2,
    generateOnly: document.getElementById('mode').value === 'generate-only',
    combinarPDF: document.getElementById('pdf').checked,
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
        else if (msg.status === 'capturando') txt += 'Capturando PDF... (' + msg.currentPDF + '/' + msg.totalPDF + ')';
        else txt += msg.status;
        div.textContent = txt;
        document.getElementById('log').appendChild(div);
        document.getElementById('log').scrollTop = document.getElementById('log').scrollHeight;

        document.getElementById('okCount').textContent = msg.okCount;
        document.getElementById('errCount').textContent = msg.errCount;
        document.getElementById('tiempo').textContent = msg.elapsed + 's';
      }

      if (msg.type === 'capture-progress') {
        document.getElementById('bar').style.width = (msg.current / msg.total * 100) + '%';
        document.getElementById('procesadas').textContent = msg.total;
        document.getElementById('okCount').textContent = msg.okCount;
        document.getElementById('errCount').textContent = msg.errCount;
        document.getElementById('tiempo').textContent = msg.elapsed + 's';

        const div = document.createElement('div');
        div.className = msg.status === 'ok' ? 'ok' : msg.status === 'error' ? 'err' : 'info';
        div.textContent = msg.status === 'ok' ? 'PDF capturado (' + msg.current + '/' + msg.total + ')' : 'Error captura: ' + msg.error;
        document.getElementById('log').appendChild(div);
        document.getElementById('log').scrollTop = document.getElementById('log').scrollHeight;
      }

      if (msg.type === 'merging') {
        document.getElementById('bar').style.width = '100%';
        const div = document.createElement('div');
        div.className = 'info';
        div.textContent = 'Combinando PDFs...';
        document.getElementById('log').appendChild(div);
        document.getElementById('log').scrollTop = document.getElementById('log').scrollHeight;
      }

      if (msg.type === 'complete') {
        evt.close();
        document.getElementById('btn').disabled = false;
        document.getElementById('bar').style.width = '100%';

        const resOk = document.getElementById('resultOk');
        let html = '<strong>Listo.</strong> ' + msg.stats.aprobadas + ' guías aprobadas de ' + msg.stats.total + ' facturas.';
        if (msg.stats.capturadas > 0) html += '<br>' + msg.stats.capturadas + ' PDFs capturados, ' + msg.stats.falloCaptura + ' fallos.';
        if (msg.downloadUrl) {
          const nom = msg.filename || 'guias-combinadas.pdf';
          html += '<br><a href="' + msg.downloadUrl + '" download="' + nom + '">📄 Descargar ' + nom + '</a>';
        }
        if (msg.stats.links && msg.stats.links.length > 0 && !msg.downloadUrl) {
          html += '<br><br><strong>Links SICM:</strong><br>';
          for (const link of msg.stats.links.slice(0, 20)) {
            html += '<a href="' + link + '" target="_blank" rel="noopener" style="display:inline;background:none;color:#2563eb;padding:2px 0;font-size:.78rem">' + link + '</a><br>';
          }
          if (msg.stats.links.length > 20) html += '... y ' + (msg.stats.links.length - 20) + ' más';
        }
        resOk.innerHTML = html;
        resOk.classList.add('show');

        if (msg.stats.errores > 0) {
          document.getElementById('resultErr').textContent = msg.stats.errores + ' error(es). Revisá el log.';
          document.getElementById('resultErr').classList.add('show');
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

async function capturarPDFs(links, enviar, stats) {
  if (!puppeteer || links.length === 0) return [];

  const browser = await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const buffers = [];
  let capturadas = 0;
  let fallos = 0;
  let idx = 0;

  async function worker() {
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT_PDF);
    page.on('dialog', (d) => d.dismiss());

    while (idx < links.length) {
      const link = links[idx++];
      try {
        await page.goto(link, { waitUntil: 'networkidle0', timeout: TIMEOUT_PDF });
        const pdf = await page.pdf({ format: 'A4', printBackground: true });
        buffers.push(pdf);
        capturadas++;
        enviar({ type: 'capture-progress', status: 'ok', current: capturadas, total: links.length, okCount: capturadas, errCount: fallos, elapsed: '...' });
      } catch (e) {
        fallos++;
        enviar({ type: 'capture-progress', status: 'error', current: capturadas, total: links.length, okCount: capturadas, errCount: fallos, error: e.message, elapsed: '...' });
      }
    }

    await page.close();
  }

  const concurrency = Math.min(3, links.length);
  const workers = Array.from({ length: concurrency }, () => worker());
  await Promise.all(workers);
  await browser.close();

  return buffers;
}

async function combinarPDFs(buffers) {
  if (!pdfLib || buffers.length === 0) return null;

  const mergedPdf = await pdfLib.PDFDocument.create();

  for (const buffer of buffers) {
    try {
      const pdf = await pdfLib.PDFDocument.load(buffer);
      const pages = await mergedPdf.copyPages(pdf, pdf.getPageIndices());
      for (const page of pages) mergedPdf.addPage(page);
    } catch {}
  }

  const date = new Date();
  const ts = `${date.getFullYear()}${String(date.getMonth()+1).padStart(2,'0')}${String(date.getDate()).padStart(2,'0')}-${String(date.getHours()).padStart(2,'0')}${String(date.getMinutes()).padStart(2,'0')}${String(date.getSeconds()).padStart(2,'0')}`;
  const filename = `guias-${ts}-${buffers.length}.pdf`;
  const filepath = path.join(OUTPUT_DIR, filename);

  writeFileSync(filepath, await mergedPdf.save());
  return { filename, filepath };
}

async function procesarJob(job) {
  const facturas = extraerPares(job.facturas);
  const total = facturas.length;
  if (total === 0) {
    job.enviar({ type: 'error', message: 'No se encontraron facturas válidas' });
    return;
  }

  const stats = { total, generadas: 0, yaExistian: 0, aprobadas: 0, errores: 0, links: [], capturadas: 0, falloCaptura: 0 };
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
        const genRes = await apiPost(
          `/api/guia/generar?serie=${encodeURIComponent(serie)}&numero=${encodeURIComponent(numero)}&tipoDoc=F`,
        );

        if (genRes.ok) {
          const guiaId = genRes.data.guia;
          const link = genRes.data.link;
          stats.generadas++;

          if (job.generateOnly) {
            stats.links.push(link);
            job.enviar({ type: 'progress', status: 'ok', docRef, guiaId });
            emitir();
            continue;
          }

          const aprRes = await apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`);
          if (aprRes.ok) {
            stats.aprobadas++;
            stats.links.push(link);
            job.enviar({ type: 'progress', status: 'ok', docRef, guiaId });
          } else {
            stats.errores++;
            job.enviar({ type: 'progress', status: 'error', docRef, error: `Aprobación: ${aprRes.data?.msg || aprRes.data?.error || ''}` });
          }
          emitir();
          continue;
        }

        if (genRes.status === 400 && genRes.data.msg === 'Guia ya existe') {
          const guiaExistente = genRes.data.guia?.guiaObtenida;
          if (!guiaExistente) {
            stats.errores++;
            job.enviar({ type: 'progress', status: 'error', docRef, error: 'Guia ya existe (sin datos)' });
            emitir();
            continue;
          }

          const guiaId = guiaExistente.NUMGUIASICM;
          const link = guiaExistente.RESPUESTASICM || `http://sicm.gob.ve/g_4cguia.php?id_guia=${guiaId}`;
          stats.yaExistian++;

          if (guiaExistente.ESTATUS === 'Aprobada') {
            stats.aprobadas++;
            stats.links.push(link);
            job.enviar({ type: 'progress', status: 'existe-aprobada', docRef, guiaId });
            emitir();
            continue;
          }

          if (job.generateOnly) {
            stats.links.push(link);
            job.enviar({ type: 'progress', status: 'existe', docRef, guiaId });
            emitir();
            continue;
          }

          const aprRes = await apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`);
          if (aprRes.ok) {
            stats.aprobadas++;
            stats.links.push(link);
            job.enviar({ type: 'progress', status: 'existe', docRef, guiaId });
          } else {
            stats.errores++;
            job.enviar({ type: 'progress', status: 'error', docRef, error: `Aprobación: ${aprRes.data?.msg || aprRes.data?.error || ''}` });
          }
          emitir();
          continue;
        }

        stats.errores++;
        const errMsg = genRes.data?.msg || genRes.data?.error || `HTTP ${genRes.status}`;
        job.enviar({ type: 'progress', status: 'error', docRef, error: errMsg });
        emitir();
      } catch (e) {
        stats.errores++;
        job.enviar({ type: 'progress', status: 'error', docRef, error: e.message });
        emitir();
      }
    }
  }

  const workers = Array.from({ length: Math.min(job.concurrency, total) }, () => procesarUna());
  await Promise.all(workers);

  let downloadUrl = null;
  let filename = null;

  if (job.combinarPDF && stats.links.length > 0 && puppeteer) {
    job.enviar({ type: 'merging' });

    const buffers = await capturarPDFs(stats.links, job.enviar, stats);
    stats.capturadas = buffers.length;
    stats.falloCaptura = stats.links.length - buffers.length;

    if (buffers.length > 0) {
      const resultado = await combinarPDFs(buffers);
      if (resultado) {
        downloadUrl = `/download/${job.id}`;
        filename = resultado.filename;
        job.outputPath = resultado.filepath;
      }
    }
  }

  job.enviar({
    type: 'complete',
    stats: { ...stats, elapsed: ((Date.now() - inicioMs) / 1000).toFixed(1) },
    downloadUrl,
    filename,
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const method = req.method;

  if (method === 'GET' && url.pathname === '/') {
    servirHtml(res);
    return;
  }

  if (method === 'GET' && url.pathname.startsWith('/download/')) {
    const jobId = url.pathname.slice('/download/'.length);
    const job = jobs.get(jobId);
    if (!job || !job.outputPath) {
      res.writeHead(404); res.end('Archivo no encontrado');
      return;
    }
    const filename = path.basename(job.outputPath);
    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    res.end(readFileSync(job.outputPath));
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
          combinarPDF: !!data.combinarPDF,
          res: null,
          enviar: () => {},
          pending: [],
          done: false,
          outputPath: null,
        };
        jobs.set(jobId, job);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jobId }));

        procesarJob(job).finally(() => {
          job.done = true;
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
  if (puppeteer) console.log('Captura PDF: ACTIVADA (puppeteer + pdf-lib disponibles)');
  else console.log('Captura PDF: DESACTIVADA (npm install puppeteer pdf-lib para activar)');
});
