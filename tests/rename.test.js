'use strict';
// One-time product rename "SP Tool" → "Settings Tool".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renameProducts, LAYOUTS } = require('../src/adopt');

test('renames SP Tool products once, keeps others', async () => {
  const g = { products: {
    p1: { id: 'p1', name: 'XVY SP Tool', description: 'Das SP-Tool für FiveM' },
    p2: { id: 'p2', name: 'NVE', description: 'NVE Grafik-Preset' },
  } };
  let saved = 0, refreshed = 0; const logs = [];
  const ctx = { store: { save() { saved++; } }, shop: { async refreshPanel() { refreshed++; } }, async log(_, e) { logs.push(e); } };
  const layout = LAYOUTS['1553861110866911253'];
  const changed = await renameProducts({}, g, layout, ctx);
  assert.equal(g.products.p1.name, 'XVY Settings Tool');
  assert.equal(g.products.p1.description, 'Das Settings Tool für FiveM');
  assert.equal(g.products.p2.name, 'NVE');
  assert.equal(changed.length, 1); assert.equal(refreshed, 1);
  g.products.p1.name = 'SP Tool'; // owner renames back later → not touched again
  assert.equal((await renameProducts({}, g, layout, ctx)).length, 0);
  assert.equal(g.products.p1.name, 'SP Tool');
});
