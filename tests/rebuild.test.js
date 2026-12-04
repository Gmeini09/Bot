'use strict';
// One-time rebuild of the new main server: new roles/channels, old ones gone, settings copied, runs only once.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeWorld } = require('./fake');
const { Store } = require('../src/store');
const setup = require('../src/setup');
const verify = require('../src/verify');
const tickets = require('../src/tickets');
const shop = require('../src/shop');
const { rebuild, TARGET, SOURCE } = require('../src/rebuild');

function world() {
  const w = makeWorld();
  const G = w.guild;
  // become the target server
  const everyone = G.roles.everyone;
  G.roles.cache.delete(everyone.id);
  G.id = TARGET; everyone.id = TARGET;
  G.roles.cache.set(TARGET, everyone);
  return w;
}

function makeCtx(w) {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'xvy-rebuild-')));
  const logs = [];
  const ctx = { client: w.client, store, logs, verify, tickets, shop, async log(guild, e) { logs.push(e); }, async refreshPanels() {} };
  return ctx;
}

test('rebuild: replaces every channel and role, copies settings, posts panels, runs once', async () => {
  const w = world();
  const G = w.guild;
  const ctx = makeCtx(w);
  // old server: products and texts
  const src = ctx.store.guild(SOURCE);
  src.config.paymentInfo = 'PayPal: xvy@mail.at';
  src.config.name = 'XVY Kaiserreich';
  src.products = { p1: { id: 'p1', name: 'XV¥ Tweaks', price: 10, description: '', emoji: '🛠️', enabled: true, createdAt: 1 } };
  src.productCounter = 1;
  src.discounts = { XVY10: { type: 'percent', value: 10, uses: 5, usedBy: ['a'] } };
  // new server as it is now
  const cat = await G.channels.create({ name: 'Support', type: 4 });
  const oldChannels = [cat, await G.channels.create({ name: 'support-0002', type: 0, parent: cat.id }), await G.channels.create({ name: '✅│verify', type: 0 })];
  const member = await G.roles.create({ name: '👤 Member' }); member.position = 3;
  const booster = await G.roles.create({ name: 'Server Booster' }); booster.position = 2; booster.managed = true;
  const above = await G.roles.create({ name: 'Higher than bot' }); above.position = 60;

  const res = await rebuild(G, ctx);
  assert.ok(res);
  for (const c of oldChannels) assert.ok(c.deleted, `${c.name} deleted`);
  assert.ok(member.deleted, 'old member role deleted');
  assert.ok(!booster.deleted, 'managed role kept');
  assert.ok(!above.deleted, 'role above the bot kept');

  const g = ctx.store.guild(G.id);
  const c = g.config;
  const name = (id) => G.channels.cache.get(id)?.name;
  assert.equal(name(c.shopChannelId), '🛍️┇shop');
  assert.equal(name(c.verifyChannelId), '📜┇regeln');
  assert.equal(name(c.modLogChannelId), '🛡️┇mod-log');
  assert.equal(G.channels.cache.get(c.ticketCategoryId).type, 4);
  assert.equal(G.roles.cache.get(c.memberRoleId).name, '✅・MITGLIED');
  assert.equal(c.staffRoleIds.length, 2);
  assert.equal(c.paymentInfo, 'PayPal: xvy@mail.at');
  assert.equal(Object.values(g.products)[0].name, 'XV¥ Tweaks');
  assert.equal(g.discounts.XVY10.uses, 0);
  assert.ok(w.owner.roles.cache.has(g.rebuild.roles.kaiser), 'owner gets KAISER');

  // members-only category hides itself from @everyone, team category too
  const shopCat = G.channels.cache.get(G.channels.cache.get(c.shopChannelId).parentId);
  assert.ok(shopCat.overwrites.some((o) => o.id === TARGET && o.deny), 'shop hidden for unverified');
  // panels posted
  for (const id of [c.shopChannelId, c.supportChannelId, c.verifyChannelId]) assert.ok(G.channels.cache.get(id).messages.cache.size >= 1, `${name(id)} has a panel`);
  assert.ok(ctx.logs.some((l) => /neu aufgebaut/.test(l.title)));

  // second start: nothing happens
  const count = G.channels.cache.size;
  assert.equal(await rebuild(G, ctx), null);
  assert.equal(G.channels.cache.size, count);
});

test('rebuild: other servers are never touched', async () => {
  const w = makeWorld();
  const ctx = makeCtx(w);
  const ch = await w.guild.channels.create({ name: 'chat', type: 0 });
  assert.equal(await rebuild(w.guild, ctx), null);
  assert.ok(!ch.deleted);
});

test('rebuild: continues after a crash halfway without duplicates', async () => {
  const w = world();
  const G = w.guild;
  const ctx = makeCtx(w);
  const orig = G.channels.create.bind(G.channels);
  let n = 0;
  G.channels.create = async (o) => { if (++n === 5) throw new Error('crash'); return orig(o); };
  await assert.rejects(rebuild(G, ctx));
  G.channels.create = orig;
  await rebuild(G, ctx);
  const names = [...G.channels.cache.values()].map((c) => c.name);
  assert.equal(names.length, new Set(names).size, 'no duplicate channels');
  assert.equal([...G.roles.cache.values()].filter((r) => r.name === '✅・MITGLIED').length, 1);
});
