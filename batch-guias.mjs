import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { conLockGuia } from './lock-guia.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

const args = parseArgs({
  options: {
    'api-url': { type: 'string', default: 'http://192.168.0.14:3020' },
    'concurrency': { type: 'string', default: '2' },
    'generate-only': { type: 'boolean', default: false },
    'no-open': { type: 'boolean', default: false },
    'no-combine': { type: 'boolean', default: false },
    'file': { type: 'string' },
    'combine-pdf': { type: 'boolean', default: false },
    'output-dir': { type: 'string' },
    'delay': { type: 'string', default: '500' },
  },
  allowPositionals: true,
});

const API_URL = args.values['api-url'].replace(/\/$/, '');
const CONCURRENCY = parseInt(args.values['concurrency']) || 2;
const GENERATE_ONLY = args.values['generate-only'];
const NO_OPEN = args.values['no-open'];
const NO_COMBINE = args.values['no-combine'];
const OUTPUT_DIR = args.values['output-dir'] ? join(process.cwd(), args.values['output-dir']) : join(__dirname, 'output');
const DELAY_MS = parseInt(args.values['delay']) || 500;

const DB_DIR = join(__dirname, 'data');
const DB_PATH = join(DB_DIR, 'facturas.db');
mkdirSync(DB_DIR, { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

const withRetry = async (fn, { maxAttempts = 3, baseDelay = 2000, isRetryable = () => true } = {}) => {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxAttempts || !isRetryable(err)) throw err;
      const delay = baseDelay * Math.pow(2, attempt - 1);
      process.stdout.write(`\n  (retry ${attempt}/${maxAttempts} in ${delay}ms — ${err.message})\n`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
};

function extraerPares(lista) {
  const pares = [];
  for (const token of lista) {
    const partes = token.split(/[,\s;]+/).filter(Boolean);
    for (const p of partes) {
      const m = p.match(/^([A-Za-z0-9]+)-(\d+)$/);
      if (m) pares.push({ serie: m[1].toUpperCase(), numero: m[2] });
    }
  }
  return pares;
}

function leerStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
  });
}

async function parsearFacturas() {
  let pares = [];

  if (args.positionals.length > 0) {
    pares.push(...extraerPares(args.positionals));
  }

  if (args.values['file']) {
    const content = readFileSync(args.values['file'], 'utf-8');
    pares.push(...extraerPares(content.split(/\r?\n/)));
  }

  const stdinData = await leerStdin();
  if (stdinData) {
    pares.push(...extraerPares(stdinData.split(/\r?\n/)));
  }

  const seen = new Set();
  return pares.filter((p) => {
    const key = `${p.serie}-${p.numero}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function apiPost(path) {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await res.json();
  return { ok: res.ok, status: res.status, data };
}

function abrirUrl(url) {
  const cmd = process.platform === 'win32' ? 'powershell' : 'xdg-open';
  const argsArr = process.platform === 'win32' ? ['Start-Process', url] : [url];
  spawn(cmd, argsArr, { detached: true, stdio: 'ignore' }).unref();
}

async function verificarGuiaSiAplica(link, esperado) {
  if (!esperado || !esperado.rif) {
    return { resultado: 'no_verificable', motivo: 'Sin datos esperados de la factura' };
  }
  try {
    const { verificarGuiaEnSicm } = await import('./verificar-guia.mjs');
    return await verificarGuiaEnSicm({ link, rifEsperado: esperado.rif, nombreEsperado: esperado.nombre });
  } catch (err) {
    return { resultado: 'no_verificable', motivo: err.message };
  }
}

async function anularGuiaBestEffort(guiaId) {
  try {
    const r = await fetch(`${API_URL}/api/guia/anular?idGuia=${encodeURIComponent(guiaId)}`, { method: 'POST', signal: AbortSignal.timeout(30000) });
    if (!r.ok) process.stdout.write(`\n  (anulación best-effort: HTTP ${r.status})\n`);
  } catch (e) {
    process.stdout.write(`\n  (anulación best-effort falló: ${e.message})\n`);
  }
}

async function registrarPdfLocal({ key, guiaId, link, docRef }, stats) {
  const [serie, numero] = key.split('-');
  const pdfPath = join(OUTPUT_DIR, 'pdfs', `${key}.pdf`);
  try {
    const { sicmHtmlToPdf } = await import('./pdf-utils.mjs');
    await sicmHtmlToPdf(link, pdfPath);
    db.prepare(`
      INSERT OR REPLACE INTO facturas (key, serie, numero, fecha, cliente, rif, guia_id, link_sicm, estatus_guia, pdf_path, pdf_listo, creada, actualizada)
      VALUES (@key, @serie, @numero, @fecha, @cliente, @rif, @guia_id, @link_sicm, 'aprobada', @pdf_path, 1, @creada, @actualizada)
    `).run({
      key, serie, numero, fecha: null, cliente: null, rif: null,
      guia_id: guiaId, link_sicm: link, pdf_path: pdfPath,
      creada: new Date().toISOString(), actualizada: new Date().toISOString(),
    });
    stats.pdfs.push({ pdfPath, link, label: docRef });
    console.log(`      PDF local: ${pdfPath}`);
  } catch (err) {
    stats.errores.push({ docRef, error: `PDF local: ${err.message}` });
    console.warn(`      PDF local fallido: ${err.message}`);
  }
}

async function procesarFactura({ serie, numero }, stats, mapaClientes) {
  const docRef = `${serie}-${numero}`;
  const key = docRef;

  const fila = db.prepare('SELECT guia_id, link_sicm, pdf_path, pdf_listo FROM facturas WHERE key = ?').get(key);
  if (fila && fila.guia_id && fila.pdf_listo === 1 && fila.pdf_path && existsSync(fila.pdf_path)) {
    stats.yaExistian++;
    stats.pdfs.push({ pdfPath: fila.pdf_path, link: fila.link_sicm, label: docRef });
    console.log(`  → ${docRef}: REUSADA (guía ${fila.guia_id} + PDF local)`);
    return;
  }

  process.stdout.write(`  → ${docRef}: generando... `);
  const esperado = mapaClientes.get(key) || null;
  let resultado = null;

  await conLockGuia(db, async () => {
    const genRes = await withRetry(() =>
      apiPost(`/api/guia/generar?serie=${encodeURIComponent(serie)}&numero=${encodeURIComponent(numero)}&tipoDoc=F`),
      { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') || err.message?.includes('502') }
    );

    if (genRes.ok) {
      const guiaId = genRes.data.guia;
      const link = genRes.data.link;
      stats.generadas++;
      console.log(`OK  ID=${guiaId}`);

      if (GENERATE_ONLY) {
        stats.links.push(link);
        return;
      }

      const verificacion = await verificarGuiaSiAplica(link, esperado);
      if (verificacion.resultado === 'mismatch') {
        stats.errores.push({ docRef, error: `[VERIFICACIÓN] ${verificacion.motivo}` });
        console.log(`ERR VERIFICACIÓN: ${verificacion.motivo}`);
        await anularGuiaBestEffort(guiaId);
        return;
      }

      process.stdout.write(`    → ${docRef}: aprobando... `);
      const aprRes = await withRetry(() =>
        apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`),
        { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') }
      );
      if (aprRes.ok) {
        stats.aprobadas++;
        stats.links.push(link);
        resultado = { guiaId, link };
        console.log('OK');
      } else {
        const errMsg = aprRes.data?.msg || aprRes.data?.error || `HTTP ${aprRes.status}`;
        stats.errores.push({ docRef, error: `Aprobación: ${errMsg}` });
        console.log(`ERR ${errMsg}`);
      }
      return;
    }

    if (genRes.status === 400 && genRes.data.msg === 'Guia ya existe') {
      const guiaExistente = genRes.data.guia?.guiaObtenida;
      if (!guiaExistente) {
        stats.errores.push({ docRef, error: 'Guia ya existe (sin datos)' });
        console.log('ERR sin datos');
        return;
      }

      const guiaId = guiaExistente.NUMGUIASICM;
      const link = guiaExistente.RESPUESTASICM || `http://sicm.gob.ve/g_4cguia.php?id_guia=${guiaId}`;
      stats.yaExistian++;
      const estado = guiaExistente.ESTATUS;
      console.log(`EXISTE ID=${guiaId} estado=${estado}`);

      if (estado === 'Aprobada') {
        stats.aprobadas++;
        stats.links.push(link);
        resultado = { guiaId, link };
        return;
      }

      if (GENERATE_ONLY) {
        stats.links.push(link);
        return;
      }

      const verificacion = await verificarGuiaSiAplica(link, esperado);
      if (verificacion.resultado === 'mismatch') {
        stats.errores.push({ docRef, error: `[VERIFICACIÓN] ${verificacion.motivo}` });
        console.log(`ERR VERIFICACIÓN: ${verificacion.motivo}`);
        await anularGuiaBestEffort(guiaId);
        return;
      }

      process.stdout.write(`    → ${docRef}: aprobando... `);
      const aprRes = await withRetry(() =>
        apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`),
        { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') }
      );
      if (aprRes.ok) {
        stats.aprobadas++;
        stats.links.push(link);
        resultado = { guiaId, link };
        console.log('OK');
      } else {
        const errMsg = aprRes.data?.msg || aprRes.data?.error || `HTTP ${aprRes.status}`;
        stats.errores.push({ docRef, error: `Aprobación: ${errMsg}` });
        console.log(`ERR ${errMsg}`);
      }
      return;
    }

    const errMsg = genRes.data?.msg || genRes.data?.error || `HTTP ${genRes.status}`;
    stats.errores.push({ docRef, error: errMsg });
    console.log(`ERR ${errMsg}`);
  });

  if (resultado) {
    await registrarPdfLocal({ key, guiaId: resultado.guiaId, link: resultado.link, docRef }, stats);
  }
}

async function processQueue(facturas, concurrency, mapaClientes) {
  const stats = { generadas: 0, yaExistian: 0, aprobadas: 0, errores: [], links: [], pdfs: [] };
  let idx = 0;

  async function worker() {
    let primera = true;
    while (idx < facturas.length) {
      if (!primera && DELAY_MS > 0) {
        await new Promise(r => setTimeout(r, DELAY_MS));
      }
      primera = false;
      const factura = facturas[idx++];
      await procesarFactura(factura, stats, mapaClientes);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, facturas.length) }, () => worker());
  await Promise.all(workers);

  return stats;
}

function mostrarResumen(stats, inicioMs, pdfPath) {
  const elapsed = ((Date.now() - inicioMs) / 1000).toFixed(1);
  console.log('');
  console.log('═══════════════════════════════════════');
  console.log('  RESUMEN');
  console.log(`  ${stats.generadas} guías generadas`);
  if (stats.yaExistian > 0) console.log(`  ${stats.yaExistian} ya existían`);
  console.log(`  ${stats.aprobadas} guías aprobadas`);
  if (stats.errores.length > 0) {
    console.log(`  ${stats.errores.length} errores:`);
    for (const e of stats.errores) {
      console.log(`    ${e.docRef}: ${e.error}`);
    }
  }
  console.log(`  Tiempo: ${elapsed}s`);
  console.log(`  ${stats.links.length} guías generadas`);
  if (pdfPath) {
    console.log(`  PDF combinado: ${pdfPath}`);
  }
  if (stats.links.length > 0 && !pdfPath) {
    console.log('');
    console.log('  ENLACES SICM:');
    for (const l of stats.links) {
      const url = typeof l === 'string' ? l : l.link;
      console.log(`    ${url}`);
    }
  }
  console.log('═══════════════════════════════════════');
}

async function main() {
  const facturas = await parsearFacturas();

  if (facturas.length === 0) {
    console.error('Uso: node batch-guias.mjs SERIE-NUMERO [SERIE-NUMERO...]');
    console.error('       echo "A-12345,B-67890" | node batch-guias.mjs');
    console.error('       node batch-guias.mjs --file lista.txt');
    console.error('');
    console.error('  Opciones:');
    console.error('    --api-url <url>        URL del API (default: http://192.168.0.14:3020)');
    console.error('    --concurrency <n>      Workers (la generación es serial por lock)');
    console.error('    --generate-only        Solo generar, no aprobar');
    console.error('    --no-open              No abrir navegador al final');
    console.error('    --no-combine           No generar el PDF combinado');
    console.error('    --file <path>          Leer facturas de un archivo');
    console.error('    --combine-pdf          Obsoleto: el combinado ahora es por defecto');
    console.error('    --output-dir <path>    Directorio para PDFs (default: ./output junto al script)');
    console.error('    --delay <ms>           Delay entre facturas en ms (default: 500)');
    process.exit(1);
  }

  console.log(`Procesando ${facturas.length} facturas (workers: ${CONCURRENCY}, generación serial)`);
  console.log(`API: ${API_URL}`);
  console.log('');

  let mapaClientes = new Map();
  try {
    const fr = await fetch(`${API_URL}/api/facturas/obtenerFacturasVentas?limit=2000`, { signal: AbortSignal.timeout(30000) });
    if (fr.ok) {
      const fd = await fr.json();
      for (const f of (fd.facturas || [])) {
        mapaClientes.set(`${f.numSerie}-${f.numFactura}`, { rif: f.cliente?.rifCliente || '', nombre: f.cliente?.razonSocial || '' });
      }
      console.log(`Mapa de clientes: ${mapaClientes.size} facturas`);
    }
  } catch (err) {
    console.warn(`Mapa de clientes no disponible: ${err.message} — verificación omitida (fail-open)`);
  }

  const inicioMs = Date.now();
  const stats = await processQueue(facturas, CONCURRENCY, mapaClientes);

  let pdfPath = null;

  if (!NO_COMBINE && stats.pdfs.length > 0) {
    console.log('');
    console.log('Generando PDF combinado...');
    try {
      const { generarCombinadoLocal } = await import('./pdf-utils.mjs');
      const result = await generarCombinadoLocal(stats.pdfs, OUTPUT_DIR);
      pdfPath = result.path;
      if (result.failed > 0) {
        console.warn(`  ${result.failed} guía(s) omitida(s) por PDF no disponible`);
      }
    } catch (err) {
      console.error(`Error generando PDF combinado: ${err.message}`);
    }
  }

  mostrarResumen(stats, inicioMs, pdfPath);

  if (pdfPath) {
    if (!NO_OPEN) {
      console.log(`Abriendo PDF combinado...`);
      abrirUrl(pdfPath);
    }
  } else if (stats.links.length > 0 && !NO_OPEN) {
    console.log('Abriendo PDFs en el navegador...');
    for (const link of stats.links) {
      abrirUrl(link);
    }
  }

  if (stats.errores.length > 0) process.exit(1);
}

main();
