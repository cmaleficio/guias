// lock-guia.mjs
// Lock cross-process para serializar la generación de guías SICM entre
// todos los flujos de fpatria (servicio polling, batch manual y CLI).
// Motivo: el backend SOAP compartido puede cruzar respuestas si recibe
// llamadas concurrentes; forzamos UNA guía en vuelo a la vez.

export const LOCK_KEY = 'generacion_guia';
export const LOCK_TTL_MS = 180000;
export const HEARTBEAT_MS = 30000;
export const ACQUIRE_TIMEOUT_MS = 600000;
export const ACQUIRE_RETRY_MS = 250;

export function asegurarTablaLocks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS locks (
      key           TEXT PRIMARY KEY,
      owner         TEXT NOT NULL,
      heartbeat_at  INTEGER NOT NULL
    )
  `);
}

function refrescarHeartbeat(db, owner) {
  const res = db
    .prepare('UPDATE locks SET heartbeat_at = ? WHERE key = ? AND owner = ?')
    .run(Date.now(), LOCK_KEY, owner);
  return res.changes > 0;
}

async function adquirirLock(db) {
  asegurarTablaLocks(db);
  const owner = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const fin = Date.now() + ACQUIRE_TIMEOUT_MS;
  while (Date.now() < fin) {
    try {
      db.prepare('BEGIN IMMEDIATE').run();
      const fila = db.prepare('SELECT owner, heartbeat_at FROM locks WHERE key = ?').get(LOCK_KEY);
      if (!fila) {
        db.prepare('INSERT INTO locks (key, owner, heartbeat_at) VALUES (?, ?, ?)').run(LOCK_KEY, owner, Date.now());
        db.prepare('COMMIT').run();
        return owner;
      }
      if (Date.now() - fila.heartbeat_at > LOCK_TTL_MS) {
        db.prepare('UPDATE locks SET owner = ?, heartbeat_at = ? WHERE key = ?').run(owner, Date.now(), LOCK_KEY);
        db.prepare('COMMIT').run();
        return owner;
      }
      db.prepare('ROLLBACK').run();
    } catch {
      try { db.prepare('ROLLBACK').run(); } catch { }
    }
    await new Promise((r) => setTimeout(r, ACQUIRE_RETRY_MS));
  }
  throw new Error(`No se pudo adquirir el lock '${LOCK_KEY}' en ${ACQUIRE_TIMEOUT_MS}ms`);
}

export async function conLockGuia(db, fn) {
  const owner = await adquirirLock(db);
  let robado = false;
  const hb = setInterval(() => {
    if (!refrescarHeartbeat(db, owner)) robado = true;
  }, HEARTBEAT_MS);
  try {
    const resultado = await fn();
    if (robado) throw new Error(`Lock '${LOCK_KEY}' fue robado (dueño anterior no hizo heartbeat)`);
    return resultado;
  } finally {
    clearInterval(hb);
    try {
      db.prepare('DELETE FROM locks WHERE key = ? AND owner = ?').run(LOCK_KEY, owner);
    } catch { }
  }
}
