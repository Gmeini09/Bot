'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeWorld } = require('./fake');
const roles = require('../src/sptool-roles');

function setUp(licenses) {
  roles._resetCache();
  process.env.XVY_BRIDGE_SECRET = 'x'.repeat(40);
  const w = makeWorld();
  const logs = [];
  const ctx = { client: w.client, logs, async log(g, e) { logs.push(e); } };
  w.guild.members.fetch = async () => w.guild.members.cache;
  const real = global.fetch;
  let fail = false;
  global.fetch = async (url) => { if (String(url).includes('/api/xvy/licenses')) { if (fail) return new Response('{}', { status: 502 }); return new Response(JSON.stringify({ now: Date.now(), licenses: licenses() }), { status: 200 }); } return real(url); };
  return { w, ctx, logs, setFail: (v) => { fail = v; }, restore: () => { global.fetch = real; } };
}

test('customer role: active licences get it, expired/revoked lose it (with DM), others untouched', async (t) => {
  let lic = [];
  const { w, ctx, logs, setFail, restore } = setUp(() => lic);
  t.after(restore);
  const anna = w.addUser('anna'); const bob = w.addUser('bob'); const carl = w.addUser('carl'); const dora = w.addUser('dora');
  lic = [
    { id: anna.id, plan: 'premium', expiresAt: Date.now() + 864e5 * 30, keyDays: 30, viaKey: true, active: true, state: 'active' },
    { id: bob.id, plan: 'creator', expiresAt: null, keyDays: null, viaKey: false, active: true, state: 'active' },
    { id: carl.id, plan: 'premium', expiresAt: Date.now() - 1000, keyDays: 7, viaKey: true, active: false, state: 'expired' },
  ];
  await roles.syncAll(ctx);
  const role = w.guild.roles.cache.find((r) => r.name === 'SP Tool Customer');
  assert.ok(role, 'role created');
  assert.ok(anna.roles.cache.has(role.id) && bob.roles.cache.has(role.id));
  assert.ok(!carl.roles.cache.has(role.id) && !dora.roles.cache.has(role.id));
  assert.match(logs[0].description, /Premium · Key: 30 Tage/);
  // anna's licence expires, dora got the role by hand (no licence)
  await dora.roles.add(role);
  lic[0] = { ...lic[0], active: false, state: 'expired', expiresAt: Date.now() - 5 };
  await roles.syncAll(ctx);
  assert.ok(!anna.roles.cache.has(role.id), 'expired → removed');
  assert.ok(!dora.roles.cache.has(role.id), 'no licence → removed');
  assert.ok(bob.roles.cache.has(role.id));
  assert.match(JSON.stringify(anna.user.dms.at(-1)), /abgelaufen/);
  assert.match(logs.at(-1).description, /Lizenz abgelaufen/);
  // server down: nothing is removed
  lic[1] = { ...lic[1], active: false, state: 'revoked' };
  setFail(true);
  assert.equal(await roles.syncAll(ctx), null);
  assert.ok(bob.roles.cache.has(role.id), 'kept while the licence server is unreachable');
});

test('customer role: given on join when the licence is active', async (t) => {
  const { w, ctx, restore } = setUp(() => [{ id: newbie.id, plan: 'developer', expiresAt: null, viaKey: true, keyDays: null, active: true, state: 'active' }]);
  t.after(restore);
  var newbie = w.addUser('newbie');
  await roles.onJoin(newbie, ctx);
  assert.ok(newbie.roles.cache.some((r) => r.name === 'SP Tool Customer'));
});
