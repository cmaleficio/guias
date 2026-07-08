import { writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { PDFDocument } from 'pdf-lib';

const __dirname = dirname(fileURLToPath(import.meta.url));

function findWkhtmltopdf() {
  const candidates = [
    'wkhtmltopdf',
    'C:\\Program Files\\wkhtmltopdf\\bin\\wkhtmltopdf.exe',
    'C:\\Program Files (x86)\\wkhtmltopdf\\bin\\wkhtmltopdf.exe',
  ];
  for (const cmd of candidates) {
    try {
      execSync(`"${cmd}" --version`, { stdio: 'ignore' });
      return cmd;
    } catch { }
  }
  throw new Error(
    'wkhtmltopdf no encontrado. Instalalo desde https://wkhtmltopdf.org/downloads.html',
  );
}

const WKHTMLTOPDF = findWkhtmltopdf();

export async function sicmHtmlToPdf(url, outputPath) {
  const tmpHtml = join(tmpdir(), `sicm-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);

  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    },
  });

  if (!res.ok) throw new Error(`Error fetching ${url}: HTTP ${res.status}`);

  const html = await res.text();

  const fixedHtml = html
    .replace(/(src|href|action)=(["'])\//g, (m, attr, quote) => {
      return `${attr}=${quote}http://sicm.gob.ve/`;
    })
    .replace(/url\(['"]?\//g, 'url(http://sicm.gob.ve/');

  await writeFile(tmpHtml, fixedHtml, 'utf-8');

  try {
    execSync(
      `"${WKHTMLTOPDF}" --enable-local-file-access "${tmpHtml}" "${outputPath}"`,
      { stdio: 'pipe', timeout: 30000 },
    );
  } catch (e) {
    if (e.status !== 1) throw e;
  } finally {
    try { await import('node:fs/promises').then(fs => fs.unlink(tmpHtml)); } catch { }
  }
}

export async function combinarPdfs(pdfPaths, outputPath) {
  const combinedPdf = await PDFDocument.create();

  for (const pdfPath of pdfPaths) {
    const pdfBytes = await import('node:fs/promises').then(fs =>
      fs.readFile(pdfPath),
    );
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const indices = doc.getPageIndices();
    const pages = await combinedPdf.copyPages(doc, indices);
    for (const page of pages) {
      combinedPdf.addPage(page);
    }
  }

  const bytes = await combinedPdf.save();
  await writeFile(outputPath, bytes);

  for (const pdfPath of pdfPaths) {
    try { await import('node:fs/promises').then(fs => fs.unlink(pdfPath)); } catch { }
  }
}

function extraerRef(u) {
  if (typeof u === 'object' && u !== null) {
    const serie = u.serie || '';
    const numero = u.numero || '';
    return serie && numero ? `${serie}-${numero}` : (u.label || '');
  }
  return '';
}

async function generarListaHtml(urls) {
  const items = urls.map((u, i) => {
    const url = typeof u === 'string' ? u : (u.link || u.url || '');
    const ref = extraerRef(u) || url.match(/id_guia=(\d+)/)?.[1] || `Guía ${i + 1}`;
    return `<tr>
      <td style="padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#334155">${ref}</td>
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

export async function generarCombinado(urls, outputDir) {
  await mkdir(outputDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[:.-]/g, '').slice(0, 14);
  const individualDir = join(outputDir, `temp-${timestamp}`);
  await mkdir(individualDir, { recursive: true });

  const pdfs = [];

  for (let i = 0; i < urls.length; i++) {
    const url = typeof urls[i] === 'string' ? urls[i] : urls[i].link || urls[i].url;
    const pdfPath = join(individualDir, `guia-${i + 1}.pdf`);
    process.stdout.write(`  PDF ${i + 1}/${urls.length}: convirtiendo... `);
    try {
      await sicmHtmlToPdf(url, pdfPath);
      pdfs.push(pdfPath);
      console.log('OK');
    } catch (err) {
      console.log(`ERR ${err.message}`);
    }
  }

  if (pdfs.length === 0) {
    try { await import('node:fs/promises').then(fs => fs.rm(individualDir, { recursive: true, force: true })); } catch { }
    throw new Error('No se pudo generar ningún PDF');
  }

  process.stdout.write(`  Generando índice... `);
  const listaHtml = await generarListaHtml(urls);
  const listaPath = join(individualDir, '00-indice.pdf');
  const tmpLista = join(tmpdir(), `indice-${Date.now()}.html`);
  await writeFile(tmpLista, listaHtml, 'utf-8');
  try {
    execSync(`"${WKHTMLTOPDF}" --enable-local-file-access "${tmpLista}" "${listaPath}"`, { stdio: 'pipe' });
  } catch (e) {
    if (e.status !== 1) throw e;
  }
  try { await import('node:fs/promises').then(fs => fs.unlink(tmpLista)); } catch { }
  pdfs.unshift(listaPath);
  console.log('OK');

  const outputName = `guias-${timestamp}-${pdfs.length - 1}.pdf`;
  const outputPath = join(outputDir, outputName);

  process.stdout.write(`  Combinando ${pdfs.length} PDFs... `);
  await combinarPdfs(pdfs, outputPath);
  console.log('OK');

  try { await import('node:fs/promises').then(fs => fs.rm(individualDir, { recursive: true, force: true })); } catch { }

  return outputPath;
}
