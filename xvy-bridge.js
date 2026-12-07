'use strict';
// XVY bridge: lets the XV¥ Kaiserreich bot (own Discord app, own Railway project) manage SP Tool keys.
// Small HTTP API under /api/xvy/* on this bot's web server, protected by a shared secret
// (XVY_BRIDGE_SECRET) and the Discord ID of the person acting, who must be an SP Tool admin.
// It writes into the same SQLite license database as the key panel, so keys work in the app at once.
// Without XVY_BRIDGE_SECRET it does nothing; any error here never stops the bot.

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const OWNER_ID = '697402284849627180';
const PLANS = new Set(['free', 'premium', 'creator', 'developer']);
const MAX_APP_BYTES = 10 * 1024 * 1024;
const PAGE = 10;
const WHERE = { open: 'redeemed_by IS NULL AND revoked = 0', used: 'redeemed_by IS NOT NULL', revoked: 'revoked = 1', all: '1 = 1' };

const dataDir = () => process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.DATA_DIR || path.join(__dirname, 'data');
const appDir = () => path.join(dataDir(), 'sptool-app');

let db = null;
function openDb() {
  if (db) return db;
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(dataDir(), 'sptool-license.db');
  if (!fs.existsSync(file)) throw new Error('license database missing');
  db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 4000');
  return db;
}
const audit = (actor, action, target, detail) => {
  try { openDb().prepare('INSERT INTO audit_log (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)').run(Date.now(), actor, action, target, detail ? JSON.stringify(detail) : null); } catch { /* optional */ }
};

function isAdmin(id) {
  const ids = new Set([OWNER_ID, ...String(process.env.SPTOOL_ADMIN_IDS || process.env.ADMIN_DISCORD_IDS || '').split(/[,\s;]+/).filter(Boolean)]);
  if (ids.has(id)) return true;
  try { return openDb().prepare('SELECT role FROM users WHERE discord_id = ?').get(id)?.role === 'admin'; } catch { return false; }
}

const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newKey() {
  const b = crypto.randomBytes(16);
  let s = '';
  for (let i = 0; i < 16; i++) s += KEY_ALPHABET[b[i] % KEY_ALPHABET.length];
  return `SPT-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}`;
}
const isKey = (k) => /^SPT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(k);

function appMeta() {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(appDir(), 'meta.json'), 'utf8'));
    const file = path.join(appDir(), meta.stored);
    if (!fs.existsSync(file)) return null;
    return { ...meta, file };
  } catch { return null; }
}
const publicMeta = (m) => (m ? { name: m.name, size: m.size, version: m.version ?? null, uploadedAt: m.uploadedAt, sha256: m.sha256 } : null);

// ── actions ─────────────────────────────────────────────────────────────────
function stats() {
  const d = openDb();
  const n = (w) => d.prepare(`SELECT COUNT(*) AS n FROM license_keys WHERE ${w}`).get().n;
  return { open: n(WHERE.open), used: n(WHERE.used), revoked: n(WHERE.revoked), app: publicMeta(appMeta()) };
}

function createKeys(actor, body) {
  const plan = String(body.plan || '');
  const count = Number(body.count);
  const days = body.days == null || Number(body.days) === 0 ? null : Number(body.days);
  const devices = Number(body.devices);
  if (!PLANS.has(plan)) throw Object.assign(new Error('unknown plan'), { status: 400 });
  if (!Number.isInteger(count) || count < 1 || count > 25) throw Object.assign(new Error('count 1-25'), { status: 400 });
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) throw Object.assign(new Error('days'), { status: 400 });
  if (!Number.isInteger(devices) || devices < 1 || devices > 20) throw Object.assign(new Error('devices 1-20'), { status: 400 });
  const user = /^\d{17,20}$/.test(String(body.user || '')) ? String(body.user) : null;
  const note = user ? `XVY-Bot für ${user}` : 'XVY-Bot';
  const d = openDb();
  const keys = [];
  d.exec('BEGIN IMMEDIATE');
  try {
    const ins = d.prepare('INSERT INTO license_keys (key, plan, days, max_devices, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < count; i++) {
      let k = newKey();
      while (d.prepare('SELECT 1 FROM license_keys WHERE key = ?').get(k)) k = newKey();
      ins.run(k, plan, days, devices, note, actor, Date.now());
      keys.push(k);
    }
    d.exec('COMMIT');
  } catch (e) { d.exec('ROLLBACK'); throw e; }
  audit(actor, 'keys.created', user, { plan, count, days, devices, via: 'xvy-bot' });
  return { keys, plan, days, devices };
}

function listKeys(filter, page) {
  const d = openDb();
  const w = WHERE[filter] ?? WHERE.open;
  const p = Math.max(0, Number(page) || 0);
  const rows = d.prepare(`SELECT key, plan, days, max_devices, note, created_by, created_at, redeemed_by, redeemed_at, revoked FROM license_keys WHERE ${w} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(PAGE + 1, p * PAGE);
  const total = d.prepare(`SELECT COUNT(*) AS n FROM license_keys WHERE ${w}`).get().n;
  return { rows: rows.slice(0, PAGE), more: rows.length > PAGE, total, page: p };
}

function revokeKey(actor, key) {
  key = String(key || '').trim().toUpperCase();
  if (!isKey(key)) throw Object.assign(new Error('invalid key'), { status: 400 });
  const r = openDb().prepare('UPDATE license_keys SET revoked = 1 WHERE key = ? AND revoked = 0 AND redeemed_by IS NULL').run(key);
  if (!r.changes) throw Object.assign(new Error('key not found, already redeemed or already revoked'), { status: 404 });
  audit(actor, 'key.revoked', key, { via: 'xvy-bot' });
  return { ok: true };
}

function storeApp(actor, buf, name, version) {
  if (buf.length > MAX_APP_BYTES) throw Object.assign(new Error('max 10 MB'), { status: 413 });
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) throw Object.assign(new Error('not a zip'), { status: 400 });
  fs.mkdirSync(appDir(), { recursive: true });
  const safe = String(name || 'SPTool.zip').replace(/[^\w.\- ]+/g, '').trim() || 'SPTool.zip';
  const stored = `app-${Date.now()}.zip`;
  fs.writeFileSync(path.join(appDir(), stored), buf);
  const old = appMeta();
  const meta = { name: safe, stored, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), version: version || null, uploadedAt: Date.now(), uploadedBy: actor };
  fs.writeFileSync(path.join(appDir(), 'meta.json'), JSON.stringify(meta, null, 2));
  if (old && old.stored !== stored) { try { fs.unlinkSync(old.file); } catch { /* ignore */ } }
  audit(actor, 'app.uploaded', null, { name: safe, size: buf.length, version: version || null, via: 'xvy-bot' });
  return publicMeta(meta);
}

// ── http ────────────────────────────────────────────────────────────────────
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function secretOk(given) {
  const want = process.env.XVY_BRIDGE_SECRET || '';
  if (want.length < 32 || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
}
const fails = new Map(); // ip → { n, until }

async function handle(req, res) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  const f = fails.get(ip);
  if (f && f.until > Date.now()) return json(res, 429, { error: 'rate_limited' });
  if (!secretOk(req.headers['x-xvy-secret'])) {
    const n = (f?.n || 0) + 1;
    fails.set(ip, { n, until: n >= 5 ? Date.now() + 15 * 60_000 : 0 });
    return json(res, 401, { error: 'unauthorized' });
  }
  fails.delete(ip);
  const actor = String(req.headers['x-xvy-actor'] || '');
  if (!/^\d{17,20}$/.test(actor) || !isAdmin(actor)) return json(res, 403, { error: 'forbidden', message: 'Kein SP Tool Admin.' });
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '');
  const m = req.method;
  try {
    if (m === 'GET' && p === '/api/xvy/stats') return json(res, 200, stats());
    if (m === 'GET' && p === '/api/xvy/keys') return json(res, 200, listKeys(url.searchParams.get('filter'), url.searchParams.get('page')));
    if (m === 'POST' && p === '/api/xvy/keys') return json(res, 200, createKeys(actor, JSON.parse((await readBody(req, 10_000)).toString('utf8') || '{}')));
    if (m === 'POST' && p === '/api/xvy/keys/revoke') return json(res, 200, revokeKey(actor, JSON.parse((await readBody(req, 10_000)).toString('utf8') || '{}').key));
    if (m === 'GET' && p === '/api/xvy/app') {
      const a = appMeta();
      if (!a) return json(res, 404, { error: 'no_app' });
      res.writeHead(200, { 'content-type': 'application/zip', 'content-length': a.size, 'x-file-name': encodeURIComponent(a.name), 'x-file-version': encodeURIComponent(a.version || ''), 'cache-control': 'no-store' });
      return fs.createReadStream(a.file).pipe(res);
    }
    if (m === 'POST' && p === '/api/xvy/app') {
      const buf = await readBody(req, MAX_APP_BYTES);
      return json(res, 200, storeApp(actor, buf, decodeURIComponent(String(req.headers['x-file-name'] || '')), decodeURIComponent(String(req.headers['x-file-version'] || ''))));
    }
    return json(res, 404, { error: 'not_found' });
  } catch (e) {
    if (e.status) return json(res, e.status, { error: 'bad_request', message: e.message });
    console.error('❌ XVY-Bridge:', e?.message || e);
    return json(res, 500, { error: 'internal' });
  }
}

function install() {
  if (!process.env.XVY_BRIDGE_SECRET) { console.log('ℹ️ XVY-Bridge aus (XVY_BRIDGE_SECRET fehlt)'); return; }
  const original = http.createServer;
  http.createServer = function xvyBridgeCreateServer(...args) {
    const i = args.findIndex((a) => typeof a === 'function');
    if (i >= 0) {
      const inner = args[i];
      args[i] = function xvyBridgeHandler(req, res) {
        if (String(req.url || '').startsWith('/api/xvy/')) {
          handle(req, res).catch((e) => { console.error('❌ XVY-Bridge:', e?.message || e); if (!res.headersSent) json(res, 500, { error: 'internal' }); });
          return undefined;
        }
        return inner.call(this, req, res);
      };
    }
    return original.apply(this, args);
  };
  console.log('✅ XVY-Bridge bereit: /api/xvy');
}

try { install(); } catch (e) { console.error('❌ XVY-Bridge deaktiviert:', e?.message || e); }

module.exports = { handle, createKeys, listKeys, revokeKey, stats, storeApp, secretOk, isAdmin, _setDb: (d) => { db = d; } };
