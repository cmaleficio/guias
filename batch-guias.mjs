import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const args = parseArgs({
  options: {
    'api-url': { type: 'string', default: 'http://192.168.0.14:3020' },
    'concurrency': { type: 'string', default: '2' },
    'generate-only': { type: 'boolean', default: false },
    'no-open': { type: 'boolean', default: false },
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
const COMBINE_PDF = args.values['combine-pdf'];
const OUTPUT_DIR = args.values['output-dir'] || join(__dirname, 'output');
const DELAY_MS = parseInt(args.values['delay']) || 500;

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

async function procesarFactura({ serie, numero }, stats) {
  const docRef = `${serie}-${numero}`;

  process.stdout.write(`  → ${docRef}: generando... `);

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

    process.stdout.write(`    → ${docRef}: aprobando... `);
    const aprRes = await withRetry(() =>
      apiPost(`/api/guia/aprobar?idGuia=${encodeURIComponent(guiaId)}`),
      { maxAttempts: 3, baseDelay: 2000, isRetryable: (err) => err.message?.includes('fetch') || err.message?.includes('timeout') }
    );
    if (aprRes.ok) {
      stats.aprobadas++;
      stats.links.push(link);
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
      return;
    }

    if (GENERATE_ONLY) {
      stats.links.push(link);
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
}

async function processQueue(facturas, concurrency) {
  const stats = { generadas: 0, yaExistian: 0, aprobadas: 0, errores: [], links: [] };
  let idx = 0;

  async function worker() {
    let primera = true;
    while (idx < facturas.length) {
      if (!primera && DELAY_MS > 0) {
        await new Promise(r => setTimeout(r, DELAY_MS));
      }
      primera = false;
      const factura = facturas[idx++];
      await procesarFactura(factura, stats);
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
    console.error('    --concurrency <n>      Guías en paralelo (default: 2)');
    console.error('    --generate-only        Solo generar, no aprobar');
    console.error('    --no-open              No abrir navegador al final');
    console.error('    --file <path>          Leer facturas de un archivo');
    console.error('    --combine-pdf          Combinar guías en un solo PDF (requiere wkhtmltopdf)');
    console.error('    --output-dir <path>    Directorio para PDFs (default: ./output)');
    console.error('    --delay <ms>           Delay entre guías en ms (default: 500)');
    process.exit(1);
  }

  console.log(`Procesando ${facturas.length} facturas (concurrencia: ${CONCURRENCY})`);
  console.log(`API: ${API_URL}`);
  console.log('');

  const inicioMs = Date.now();
  const stats = await processQueue(facturas, CONCURRENCY);

  let pdfPath = null;

  if (COMBINE_PDF && stats.links.length > 0) {
    console.log('');
    console.log('Generando PDF combinado...');
    try {
      const { generarCombinado } = await import('./pdf-utils.mjs');
      const result = await generarCombinado(stats.links, OUTPUT_DIR);
      pdfPath = result.path;
      if (result.failed > 0) {
        console.warn(`  ${result.failed} guía(s) omitida(s) por error de descarga`);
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
