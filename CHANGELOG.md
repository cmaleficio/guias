# Changelog

## 2026-07-08

### Added
- **PDF combinado con wkhtmltopdf** (`pdf-utils.mjs`): nuevo módulo que descarga el HTML de cada guía de SICM, lo convierte a PDF con wkhtmltopdf y combina múltiples PDFs en uno solo usando `pdf-lib`.
- **`batch-guias.mjs --combine-pdf`**: nueva flag que activa la generación de un PDF combinado al final del proceso batch.
- **`servicio-guias.mjs`**: checkbox "Combinar en PDF" en la interfaz web. Al activarlo, después de procesar todas las guías se genera un PDF combinado y se muestra enlace de descarga.
- **wkhtmltopdf 0.12.6** instalado en `C:\Program Files\wkhtmltopdf\bin\wkhtmltopdf.exe`.
