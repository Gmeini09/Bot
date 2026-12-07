'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const sp = require('../src/sptool');

test('sptool panel: state survives in the component ids, limits respected', () => {
  const st = { plan: 'developer', days: '365', devices: '10', count: '25', user: '11111111111111111111' };
  const id = sp.encode('create', st);
  assert.ok(id.length <= 100);
  assert.deepEqual(sp.decode(id), { action: 'create', st });
  assert.deepEqual(sp.decode('spx:x:hack:9999:77:1000:abc').st, { plan: 'premium', days: '30', devices: '1', count: '1', user: null }, 'bad values fall back');
  const v = sp.hubView({ open: 1, used: 2, revoked: 3, app: null }, st);
  assert.ok(v.components.length <= 5);
  for (const r of v.components) { assert.ok(r.components.length <= 5); for (const c of r.components) { assert.ok(c.custom_id.length <= 100); if (c.options) assert.ok(c.options.length <= 25); } }
  assert.match(JSON.stringify(v), /Keine App-Datei/);
});

test('sptool: without secret the command explains it is not set up', async () => {
  delete process.env.XVY_BRIDGE_SECRET;
  const calls = [];
  await sp.onCommand({ user: { id: '1' }, reply: async (p) => calls.push(p) });
  assert.match(calls[0].content, /nicht eingerichtet/);
});
