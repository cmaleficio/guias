// verificar-guia.mjs
// Verifica que la guía SICM pertenezca al cliente esperado antes de aprobarla.
// Protege contra el bug de cruce de respuestas del cliente SOAP del backend
// (192.168.0.14:3020), que puede generar guías con el cliente equivocado.

import { extraerClienteDeGuia } from './pdf-utils.mjs';

export function normalizarRif(rif) {
  if (!rif) return '';
  return String(rif).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function normalizarNombre(nombre) {
  if (!nombre) return '';
  return String(nombre)
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function verificarGuiaEnSicm({ link, rifEsperado, nombreEsperado }) {
  if (!link) return { resultado: 'no_verificable', motivo: 'Sin link SICM' };
  const extraido = await extraerClienteDeGuia(link);
  if (!extraido || !extraido.rif) {
    return { resultado: 'no_verificable', motivo: 'No se pudo leer el RIF en la página SICM' };
  }
  const rifGuia = normalizarRif(extraido.rif);
  const rifEsp = normalizarRif(rifEsperado);
  if (rifEsp && rifGuia !== rifEsp) {
    return { resultado: 'mismatch', motivo: `RIF en SICM (${extraido.rif}) no coincide con factura (${rifEsperado})` };
  }
  if (!rifEsp && nombreEsperado) {
    const nomGuia = normalizarNombre(extraido.nombre || '');
    const nomEsp = normalizarNombre(nombreEsperado);
    if (nomGuia && nomEsp && nomGuia !== nomEsp) {
      return { resultado: 'mismatch', motivo: `Cliente en SICM (${extraido.nombre}) no coincide con factura (${nombreEsperado})` };
    }
  }
  return { resultado: 'coincide' };
}
