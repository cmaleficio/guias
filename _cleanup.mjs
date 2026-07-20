import Database from 'better-sqlite3';
const db = new Database('data/facturas.db');
const r = db.prepare("DELETE FROM facturas WHERE serie != 'ZAVF'").run();
console.log('Deleted:', r.changes);
const s = db.prepare('SELECT COUNT(*) as c FROM facturas').get();
console.log('Remaining:', s.c);
