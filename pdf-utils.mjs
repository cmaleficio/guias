import fs, { writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { PDFDocument } from 'pdf-lib';

const __dirname = dirname(fileURLToPath(import.meta.url));

const ts = () => new Date().toISOString().slice(11, 19);

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36';

class BrowserPool {
  constructor(maxSize = 2) {
    this.maxSize = maxSize;
    this.active = new Set();
    this.idle = [];
    this.waiters = [];
    this._created = 0;
  }

  async acquire() {
    if (this.idle.length > 0) {
      const b = this.idle.pop();
      this.active.add(b);
      return b;
    }
    if (this.active.size < this.maxSize) {
      const b = await lanzarBrowser();
      this.active.add(b);
      this._created++;
      return b;
    }
    return new Promise(r => this.waiters.push(r));
  }

  release(browser) {
    this.active.delete(browser);
    if (this.waiters.length > 0) {
      const r = this.waiters.shift();
      this.active.add(browser);
      r(browser);
    } else {
      this.idle.push(browser);
    }
  }

  async replace(browser) {
    this.active.delete(browser);
    await browser.close().catch(() => {});
    const nb = await lanzarBrowser();
    this.active.add(nb);
    this._created++;
    if (this.waiters.length > 0) {
      this.waiters.shift()(nb);
    } else {
      this.idle.push(nb);
    }
  }
}

const pdfPool = new BrowserPool(2);

async function lanzarBrowser() {
  return puppeteer.launch({
    headless: true,
    args: [
      '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
      '--disable-features=HttpsFirstModeForVulnerableSites,HttpsFirstBalancedMode,HttpsOnlyMode,HttpsUpgrades',
    ],
  });
}

async function conPagina(browser) {
  const page = await browser.newPage();
  await page.setUserAgent(UA);
  return page;
}

export async function sicmHtmlToPdf(url, outputPath) {
  const browser = await pdfPool.acquire();
  let page;
  try {
    page = await conPagina(browser);
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 9000 });
    await page.pdf({
      path: outputPath,
      format: 'A4',
      printBackground: true,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    });
  } finally {
    if (page) await page.close().catch(() => {});
    pdfPool.release(browser);
  }
}

export async function sicmHtmlToPdfFromHtml(html, outputPath) {
  console.log(`[${ts()}] [PDF] Generando índice desde HTML...`);
  const tmpFile = join(tmpdir(), `sicm-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
  await writeFile(tmpFile, html, 'utf-8');
  const browser = await pdfPool.acquire();
  let page;
  try {
    page = await conPagina(browser);
    await page.goto(`file://${tmpFile}`, { waitUntil: 'networkidle0', timeout: 9000 });
    await page.pdf({
      path: outputPath,
      format: 'A4',
      printBackground: true,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    });
    console.log(`[${ts()}] [PDF] Índice generado: ${outputPath}`);
  } finally {
    if (page) await page.close().catch(() => {});
    pdfPool.release(browser);
    try { await fs.unlink(tmpFile); } catch { }
  }
}

const RETRY_DELAY_MS = 1000;

async function fetchPdfWithRetry(url, outputPath, maxAttempts = 5, timeout = 9000, onAttempt = null) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let browser;
    let page;
    try {
      console.log(`[${ts()}] [PDF] ${outputPath.split(/[/\\]/).pop()}: Intento ${attempt}/${maxAttempts}`);
      browser = await pdfPool.acquire();
      page = await conPagina(browser);
      await page.goto(url, { waitUntil: 'networkidle0', timeout });
      await page.pdf({
        path: outputPath,
        format: 'A4',
        printBackground: true,
        margin: { top: 0, right: 0, bottom: 0, left: 0 },
      });
      if (onAttempt) onAttempt(attempt, maxAttempts, null);
      console.log(`[${ts()}] [PDF] ${outputPath.split(/[/\\]/).pop()}: OK`);
      return outputPath;
    } catch (err) {
      if (onAttempt) onAttempt(attempt, maxAttempts, err);
      console.warn(`[${ts()}] [PDF] ${outputPath.split(/[/\\]/).pop()}: Intento ${attempt}/${maxAttempts} falló — ${err.message}`);
      if (attempt < maxAttempts) {
        await new Promise(r => setTimeout(r, RETRY_DELAY_MS));
      } else {
        throw err;
      }
    } finally {
      if (page) await page.close().catch(() => {});
      if (browser) pdfPool.release(browser);
    }
  }
}

export async function combinarPdfs(pdfPaths, outputPath) {
  const combinedPdf = await PDFDocument.create();

  for (const pdfPath of pdfPaths) {
    const pdfBytes = await fs.readFile(pdfPath);
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const indices = doc.getPageIndices();
    const pages = await combinedPdf.copyPages(doc, indices);
    for (const page of pages) {
      combinedPdf.addPage(page);
    }
  }

  const bytes = await combinedPdf.save();
  await writeFile(outputPath, bytes);

}

function extraerRef(u) {
  if (typeof u === 'object' && u !== null) {
    const serie = u.serie || '';
    const numero = u.numero || '';
    return serie && numero ? `${serie}-${numero}` : (u.label || '');
  }
  return '';
}

async function generarListaHtml(urls, failures = []) {
  const failedIndices = new Set(failures.map(f => f.index));
  const items = urls.map((u, i) => {
    const url = typeof u === 'string' ? u : (u.link || u.url || '');
    const ref = extraerRef(u) || url.match(/id_guia=(\d+)/)?.[1] || `Guía ${i + 1}`;
    const isFailed = failedIndices.has(i);
    const rowStyle = isFailed ? 'background:#fef2f2;color:#991b1b' : '';
    const badge = isFailed ? ' <span style="color:#dc2626;font-size:11px">(ERROR)</span>' : '';
    return `<tr style="${rowStyle}">
      <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#334155">${ref}${badge}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0"><a href="${url}" style="color:#2563eb;word-break:break-all">${url}</a></td>
    </tr>`;
  }).join('\n');

  const html = `<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8"><title>Índice de Guías</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;padding:40px;background:#f8fafc">
  <h1 style="font-size:22px;font-weight:700;color:#0f172a;margin-bottom:4px">Guías de Despacho</h1>
  <p style="color:#64748b;margin-bottom:24px;font-size:14px">${urls.length} guía(s) — ${new Date().toLocaleDateString('es-VE')}</p>
  <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.06)">
    <thead><tr style="background:#f1f5f9;text-align:left">
      <th style="padding:10px 12px;font-size:12px;font-weight:600;color:#64748b;text-transform:uppercase">Referencia</th>
      <th style="padding:10px 12px;font-size:12px;font-weight:600;color:#64748b;text-transform:uppercase">Enlace SICM</th>
    </tr></thead>
    <tbody>${items}</tbody>
  </table>
</body></html>`;
  return html;
}

export async function generarCombinado(urls, outputDir, onProgress) {
  await mkdir(outputDir, { recursive: true });

  const total = urls.length;
  const timestamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 14);
  const individualDir = join(outputDir, `temp-${timestamp}`);
  await mkdir(individualDir, { recursive: true });

  const emit = onProgress && typeof onProgress === 'function' ? onProgress : null;

  if (total === 0) {
    try { await fs.rm(individualDir, { recursive: true, force: true }); } catch { }
    const result = { path: null, total: 0, succeeded: 0, failed: 0, failures: [] };
    if (emit) emit({ type: 'merge-done', ...result });
    return result;
  }
  const pdfs = [];
  const failures = [];
  let urlOkCount = 0;

  console.log(`[${ts()}] [PDF] Procesando ${total} URLs para combinar...`);
  for (let i = 0; i < total; i++) {
    const url = typeof urls[i] === 'string' ? urls[i] : urls[i].link || urls[i].url;
    const pdfPath = join(individualDir, `guia-${i + 1}.pdf`);
    const ref = extraerRef(urls[i]) || url.match(/id_guia=(\d+)/)?.[1] || `Guía ${i + 1}`;

    if (emit) emit({ type: 'fetch-start', url, index: i + 1, total, ref });

    try {
      await fetchPdfWithRetry(url, pdfPath, 5, 9000, (attempt, maxAttempts, err) => {
        if (emit) {
          emit({
            type: 'fetch-attempt',
            url,
            index: i + 1,
            total,
            ref,
            attempt,
            maxAttempts,
            ok: !err,
            error: err ? err.message : null,
          });
        }
      });
      pdfs.push(pdfPath);
      urlOkCount++;
      if (emit) {
        emit({ type: 'fetch-ok', url, index: i + 1, total, ref });
      } else {
        console.log(`  PDF ${i + 1}/${total}: OK`);
      }
    } catch (err) {
      failures.push({ index: i, url, ref, error: err.message });
      if (emit) {
        emit({ type: 'fetch-skip', url, index: i + 1, total, ref, error: err.message });
      } else {
        console.warn(`  PDF ${i + 1}/${total}: omitido tras 5 intentos — ${err.message}`);
      }
    }
  }

  if (emit) emit({ type: 'merge-start', totalPages: pdfs.length, total, failures: failures.length });

  const listaHtml = await generarListaHtml(urls, failures);
  const listaPath = join(individualDir, '00-indice.pdf');
  try {
    await sicmHtmlToPdfFromHtml(listaHtml, listaPath);
    pdfs.unshift(listaPath);
  } catch (err) {
    console.error('Error generando índice PDF:', err.message);
  }

  if (pdfs.length <= 1 && failures.length === total) {
    try { await fs.rm(individualDir, { recursive: true, force: true }); } catch { }
    const result = { path: null, total, succeeded: 0, failed: total, failures: failures.map(f => f.ref) };
    if (emit) emit({ type: 'merge-done', ...result });
    return result;
  }

  const outputName = `guias-${timestamp}-${pdfs.length - 1}.pdf`;
  const outputPath = join(outputDir, outputName);
  await combinarPdfs(pdfs, outputPath);

  try { await fs.rm(individualDir, { recursive: true, force: true }); } catch { }

  const result = { path: outputPath, total, succeeded: urlOkCount, failed: failures.length, failures: failures.map(f => f.ref) };
  if (emit) emit({ type: 'merge-done', ...result });
  return result;
}

export function parsearClienteDeTexto(texto) {
  if (!texto || typeof texto !== 'string') return null;
  const t = texto.toUpperCase();
  const conEtiqueta = t.match(/(?:RIF|R\.I\.F)\s*[:\-]?\s*([JVEGP])\s*-?\s*(\d{7,8})\s*-?\s*(\d)/);
  let rif = null;
  if (conEtiqueta) {
    rif = `${conEtiqueta[1]}${conEtiqueta[2]}${conEtiqueta[3]}`;
  } else {
    const general = t.match(/([JVEGP])\s*-?\s*(\d{7,8})\s*-?\s*(\d)/);
    if (general) rif = `${general[1]}${general[2]}${general[3]}`;
  }
  if (!rif) return null;
  let nombre = null;
  const etiqueta =
    t.match(/(?:RAZ[ÓO]N\s+SOCIAL|RAZON\s+SOCIAL)\s*[:\-]?\s*([^\n\r]{2,80})/) ||
    t.match(/(?:CLIENTE|DESTINATARIO|CONSUMIDOR)\s*[:\-]?\s*([^\n\r]{2,80})/);
  if (etiqueta) nombre = etiqueta[1].trim();
  return { rif, nombre };
}

export async function extraerClienteDeGuia(url) {
  const browser = await pdfPool.acquire();
  let page;
  try {
    page = await conPagina(browser);
    await page.goto(url, { waitUntil: 'networkidle0', timeout: 20000 });
    const texto = await page.evaluate(() => document.body.innerText);
    return parsearClienteDeTexto(texto);
  } catch {
    return null;
  } finally {
    if (page) await page.close().catch(() => {});
    pdfPool.release(browser);
  }
}

export async function generarCombinadoLocal(items, outputDir) {
  await mkdir(outputDir, { recursive: true });
  const total = items.length;
  const timestamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 14);
  const pdfs = [];
  const failures = [];
  for (let i = 0; i < total; i++) {
    const item = items[i];
    if (item && item.pdfPath && existsSync(item.pdfPath)) {
      pdfs.push(item.pdfPath);
    } else {
      failures.push({ index: i, url: (item && item.link) || '', ref: (item && (item.label || item.ref)) || `Guía ${i + 1}`, error: 'PDF local no disponible' });
    }
  }
  const result = { path: null, total, succeeded: pdfs.length, failed: failures.length, failures };
  if (total === 0) return result;

  const listaHtml = await generarListaHtml(items, failures);
  const tmpDir = join(outputDir, `temp-${timestamp}`);
  await mkdir(tmpDir, { recursive: true });
  const listaPath = join(tmpDir, '00-indice.pdf');
  try {
    await sicmHtmlToPdfFromHtml(listaHtml, listaPath);
    pdfs.unshift(listaPath);
  } catch (err) {
    console.error('Error generando índice PDF:', err.message);
  }

  if (pdfs.length <= 1 && failures.length === total) {
    try { await fs.rm(tmpDir, { recursive: true, force: true }); } catch { }
    return result;
  }

  const outputPath = join(outputDir, `guias-${timestamp}-${pdfs.length - 1}.pdf`);
  await combinarPdfs(pdfs, outputPath);
  try { await fs.rm(tmpDir, { recursive: true, force: true }); } catch { }
  return { ...result, path: outputPath };
}
