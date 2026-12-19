'use strict';
// Einmalige Änderung (Wunsch vom 19.12.2026) an der SP-Tool-Lizenzdatenbank:
//  1. Jede Lizenz und jeder Key bekommt HWID-Limit 0 (= unbegrenzt viele PCs).
//  2. Alles, was NICHT lifetime ist, endet am 21.12.2026 um 11:59 (Wien).
//     - Bestehende Lizenzen mit Ablaufdatum: Ablauf genau auf diesen Zeitpunkt.
//     - Bis dahin eingelöste Zeit-Keys: werden alle 5 Minuten auf diesen Zeitpunkt gekürzt.
//     - Noch offene Zeit-Keys: werden um 11:59 gesperrt (nicht mehr einlösbar).
// Vor der ersten Änderung wird ein Backup der Datenbank auf dem Volume gespeichert.
// Datei kann nach dem 21.12. wieder entfernt werden.

const fs = require('fs');
const path = require('path');

const TARGET = Date.parse('2026-12-21T11:59:00+01:00'); // 1797850740000
const dataDir = () => process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.DATA_DIR || path.join(__dirname, 'sptool-license', 'data');
const dbFile = () => path.join(dataDir(), 'sptool-license.db');
const marker = () => path.join(dataDir(), 'sptool-dec21-done.json');
const log = (...a) => console.log('[SP Tool 21.12.]', ...a);

function open() {
  if (!fs.existsSync(dbFile())) return null;
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile());
  db.exec('PRAGMA busy_timeout = 8000');
  return db;
}

const tables = (db) => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
const cols = (db, t) => db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
// Lizenz-Tabellen: haben max_devices + expires_at (+ revoked). Key-Tabellen: days + redeemed_by.
const licenseTables = (db) => tables(db).filter((t) => { const c = cols(db, t.name); return c.includes('max_devices') && c.includes('expires_at') && c.includes('revoked'); });
const keyTables = (db) => tables(db).filter((t) => { const c = cols(db, t.name); return c.includes('days') && c.includes('redeemed_by') && c.includes('revoked'); });

// Alte Schemas erlauben max_devices nur 1–20. Dann Tabelle einmal mit 0–20 neu anlegen (Daten bleiben).
function allowZero(db, t) {
  if (!/max_devices[^,]*BETWEEN\s+1\s+AND/i.test(t.sql)) return;
  const sql = t.sql.replace(/(max_devices[^,]*BETWEEN\s+)1(\s+AND)/i, '$10$2').replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?("?)[^\s("]+\2/i, `CREATE TABLE "${t.name}__dec21"`);
  const c = cols(db, t.name).map((x) => `"${x}"`).join(', ');
  db.exec(`${sql}; INSERT INTO "${t.name}__dec21" (${c}) SELECT ${c} FROM "${t.name}"; DROP TABLE "${t.name}"; ALTER TABLE "${t.name}__dec21" RENAME TO "${t.name}";`);
  log(`Tabelle ${t.name}: 0 PCs jetzt erlaubt`);
}

function oneTime(db) {
  if (fs.existsSync(marker())) return;
  const backup = path.join(dataDir(), `sptool-license.backup-vor-dec21-${Date.now()}.db`);
  db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
  log('Backup:', backup);
  const done = { at: new Date().toISOString(), backup, tables: {} };
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of licenseTables(db)) allowZero(db, t);
    for (const t of licenseTables(db)) {
      const hw = db.prepare(`UPDATE "${t.name}" SET max_devices = 0`).run().changes;
      const exp = db.prepare(`UPDATE "${t.name}" SET expires_at = ? WHERE expires_at IS NOT NULL AND revoked = 0`).run(TARGET).changes;
      done.tables[t.name] = { hwidLimit0: hw, expiresSet: exp };
    }
    for (const t of keyTables(db)) {
      const hw = cols(db, t.name).includes('max_devices') ? db.prepare(`UPDATE "${t.name}" SET max_devices = 0 WHERE redeemed_by IS NULL`).run().changes : 0;
      done.tables[t.name] = { hwidLimit0: hw };
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  fs.writeFileSync(marker(), JSON.stringify(done, null, 2));
  log('Erledigt:', JSON.stringify(done.tables));
}

// Läuft bis 21.12. 11:59 immer wieder: neu eingelöste Zeit-Lizenzen kürzen; ab 11:59 offene Zeit-Keys sperren.
function enforce(db) {
  for (const t of licenseTables(db)) {
    const n = db.prepare(`UPDATE "${t.name}" SET expires_at = ? WHERE expires_at IS NOT NULL AND expires_at > ? AND revoked = 0`).run(TARGET, TARGET).changes;
    if (n) log(`${t.name}: ${n} Lizenz(en) auf 21.12. 11:59 gekürzt`);
    if (cols(db, t.name).includes('max_devices')) db.prepare(`UPDATE "${t.name}" SET max_devices = 0 WHERE max_devices <> 0`).run();
  }
  if (Date.now() >= TARGET) {
    for (const t of keyTables(db)) {
      const n = db.prepare(`UPDATE "${t.name}" SET revoked = 1 WHERE redeemed_by IS NULL AND days IS NOT NULL AND revoked = 0`).run().changes;
      if (n) log(`${t.name}: ${n} offene Zeit-Key(s) gesperrt`);
    }
  }
}

function run() {
  let db;
  try {
    db = open();
    if (!db) return log('Datenbank noch nicht da – später nochmal');
    oneTime(db);
    enforce(db);
  } catch (e) {
    console.error('[SP Tool 21.12.] Fehler:', e?.message || e);
  } finally {
    try { db?.close(); } catch {}
  }
}

if (Date.now() < TARGET + 7 * 86_400_000) {
  setTimeout(run, 20_000); // nach dem Start, wenn der Lizenzserver die DB angelegt/migriert hat
  const iv = setInterval(() => { run(); if (Date.now() > TARGET + 3_600_000) clearInterval(iv); }, 5 * 60_000);
  iv.unref?.();
  const ms = TARGET - Date.now();
  if (ms > 0) setTimeout(run, ms + 1000).unref?.();
}
