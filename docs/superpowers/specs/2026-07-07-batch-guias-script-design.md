# batch-guias.js — Diseño

## Propósito
Script Node.js standalone que automatiza el ciclo completo de guías para múltiples facturas sin modificar la aplicación en producción.

## Pipeline por factura
1. `POST /api/guia/generar?serie=X&numero=Y&tipoDoc=F` → genera guía en SICM
2. `POST /api/guia/aprobar?idGuia=Z` → aprueba la guía en SICM
3. Acumula link `http://sicm.gob.ve/g_4cguia.php?id_guia=Z` para abrir al final

## Input
- Args CLI: `node batch-guias.js SERIE-NUMERO [SERIE-NUMERO...]`
- Pipe: `echo "A-1,B-2" | node batch-guias.js`
- Archivo: `node batch-guias.js --file lista.txt`
- Formato: `SERIE-NUMERO` por línea, o separado por coma

## Flags
| Flag | Default | Descripción |
|------|---------|-------------|
| `--api-url` | `http://192.168.0.14:3020` | Base URL del API |
| `--concurrency` | `2` | Guías en paralelo |
| `--generate-only` | `false` | Solo generar, saltar aprobación |
| `--no-open` | `false` | No abrir navegador al final |

## Concurrencia
Usa un semáforo simple (array de promesas con límite). Cada factura se procesa en su propio flujo. Si una falla (cliente sin SICM, guía ya existe, SICM caído), se registra el error y continúa con las siguientes.

## Salida en consola
- Progreso en tiempo real: `[1/5] A-12345 → Generada (ID: 67890) → Aprobada`
- Resumen final: cuántas generadas, aprobadas, fallaron, cuánto tardó

## Apertura de PDFs
Usa `powershell Start-Process <url>` en Windows para abrir cada link SICM en el navegador por defecto (una pestaña por guía aprobada).

## Dependencias
Ninguna. Node.js 18+ (fetch nativo, child_process, readline). Archivo único.
