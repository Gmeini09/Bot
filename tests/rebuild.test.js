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

test('syncRoles: old-server roles copied, placeholders replaced, members get their old roles', async () => {
  const { syncRoles } = require('../src/rebuild');
  const { Coll } = require('./fake');
  const w = world();
  const G = w.guild;
  const ctx = makeCtx(w);
  // old server
  const s = makeWorld();
  const S = s.guild;
  S.roles.cache.delete(S.roles.everyone.id); S.id = SOURCE; S.roles.everyone.id = SOURCE; S.roles.cache.set(SOURCE, S.roles.everyone);
  const mk = async (name, position, extra = {}) => { const r = await S.roles.create({ name }); Object.assign(r, { position, color: 0xabcdef, hoist: true, permissions: 0n }, extra); return r; };
  const kaiser = await mk('・KAISER 𓇻', 40);
  const fuerst = await mk('・FÜRST 𓇻', 30);
  const mod = await mk('・MOD 𓇻', 20);
  const gg = await mk('.gg/xvy', 10, { hoist: false });
  const gw = await mk('giveaway perms', 5);
  const bot = await mk('Some Bot', 45, { managed: true });
  w.client.guilds.cache.set(SOURCE, S);
  const src = ctx.store.guild(SOURCE);
  Object.assign(src.config, { memberRoleId: gg.id, staffRoleIds: [mod.id], giveawayRoleId: gw.id, memberListRoleIds: [kaiser.id, fuerst.id] });
  // a user on both servers
  const alice = w.addUser('Alice');
  S.members.cache.set(alice.id, { id: alice.id, user: alice.user, roles: { cache: new Coll([[fuerst.id, fuerst], [gg.id, gg]]) } });

  await rebuild(G, ctx);
  const g = ctx.store.guild(G.id);
  const placeholderMember = g.rebuild.roles.mitglied;
  const verified = w.addUser('Bob');
  await verified.roles.add(placeholderMember);

  await syncRoles(G, ctx);
  const names = [...G.roles.cache.values()].map((r) => r.name);
  for (const n of ['・KAISER 𓇻', '・FÜRST 𓇻', '・MOD 𓇻', '.gg/xvy']) assert.ok(names.includes(n), `${n} exists`);
  assert.ok(!names.includes('Some Bot'), 'managed role not copied');
  assert.ok(!names.includes('✅・MITGLIED') && !names.includes('🛡️・MOD') && !names.includes('👑・KAISER'), 'placeholders gone');
  assert.equal(names.filter((n) => n === 'giveaway perms').length, 1, 'no duplicate giveaway role');
  const role = (n) => G.roles.cache.find((r) => r.name === n);
  assert.equal(g.config.memberRoleId, role('.gg/xvy').id);
  assert.ok(g.config.staffRoleIds.includes(role('・MOD 𓇻').id));
  assert.deepEqual(g.config.memberListRoleIds, [role('・KAISER 𓇻').id, role('・FÜRST 𓇻').id]);
  assert.ok(alice.roles.cache.has(role('・FÜRST 𓇻').id), 'Alice got FÜRST back');
  assert.ok(verified.roles.cache.has(role('.gg/xvy').id), 'verified member moved to .gg/xvy');
  assert.ok(w.owner.roles.cache.has(role('・KAISER 𓇻').id), 'owner moved to KAISER');
  // channel rights carried over: shop category opens for .gg/xvy
  const shopCat = G.channels.cache.get(G.channels.cache.get(g.config.shopChannelId).parentId);
  assert.ok(shopCat.permissionOverwrites.edits.some((e) => e.target === role('.gg/xvy').id && e.perms.ViewChannel === true));
  // only once
  assert.equal(await syncRoles(G, ctx), null);
});

test('mirrorChannels: old channels with mapped rights, settings moved, tickets kept, own structure gone', async () => {
  const { syncRoles, mirrorChannels } = require('../src/rebuild');
  const w = world();
  const G = w.guild;
  const ctx = makeCtx(w);
  const s = makeWorld();
  const S = s.guild;
  S.roles.cache.delete(S.roles.everyone.id); S.id = SOURCE; S.roles.everyone.id = SOURCE; S.roles.cache.set(SOURCE, S.roles.everyone);
  const volk = await S.roles.create({ name: '・VOLK 𓇻' }); volk.position = 5;
  const graf = await S.roles.create({ name: '・GRAF 𓇻' }); graf.position = 20;
  w.client.guilds.cache.set(SOURCE, S);
  const VIEW = 1n << 10n;
  const mk = (name, type, parent, overwrites = []) => S.channels.create({ name, type, parent, permissionOverwrites: overwrites, topic: type === 0 ? `Thema ${name}` : undefined });
  const welcomeCat = await mk('।︱ ᴡɪʟʟᴋᴏᴍᴍᴇɴ ︱।', 4, null, [{ id: SOURCE, type: 0, allow: VIEW }]);
  const wilk = await mk('✋┇wilkommen', 0, welcomeCat.id);
  const shopCat = await mk('।︱Shop︱।', 4, null, [{ id: SOURCE, type: 0, deny: VIEW }, { id: volk.id, type: 0, allow: VIEW }]);
  const bestellen = await mk('🛒┇bestellen', 0, shopCat.id, [{ id: SOURCE, type: 0, deny: VIEW }, { id: volk.id, type: 0, allow: VIEW }]);
  const ticketCat = await mk('।︱OFFENE TICKETS︱।', 4);
  const oldTicket = await mk('bewerbung-0046-gio', 0, ticketCat.id);
  const talk = await mk('🔊┇Talk 1', 2, shopCat.id, [{ id: graf.id, type: 0, allow: VIEW }]);
  const src = ctx.store.guild(SOURCE);
  Object.assign(src.config, { memberRoleId: volk.id, welcomeChannelId: wilk.id, shopChannelId: bestellen.id, ticketCategoryId: ticketCat.id });
  src.tickets[oldTicket.id] = { no: 46, userId: '1' };

  await rebuild(G, ctx);
  await syncRoles(G, ctx);
  const g = ctx.store.guild(G.id);
  // an open ticket on the new server
  const u = w.addUser('kunde');
  const tk = await G.channels.create({ name: 'support-0003-kunde', type: 0, parent: g.config.ticketCategoryId });
  g.tickets[tk.id] = { no: 3, userId: u.id, type: 'support', openedAt: Date.now() };
  const ownShop = G.channels.cache.get(g.rebuild.channels.shop);

  const res = await mirrorChannels(G, ctx);
  assert.ok(res);
  const byName = (n) => [...G.channels.cache.values()].find((c) => c.name === n);
  for (const n of ['।︱ ᴡɪʟʟᴋᴏᴍᴍᴇɴ ︱।', '✋┇wilkommen', '।︱Shop︱।', '🛒┇bestellen', '🔊┇Talk 1', '।︱OFFENE TICKETS︱।']) assert.ok(byName(n), `${n} created`);
  assert.ok(!byName('bewerbung-0046-gio'), 'old tickets not copied');
  assert.equal(byName('🛒┇bestellen').parentId, byName('।︱Shop︱।').id);
  assert.equal(byName('✋┇wilkommen').topic, 'Thema ✋┇wilkommen');
  assert.equal(byName('🔊┇Talk 1').type, 2);
  const newVolk = G.roles.cache.find((r) => r.name === '・VOLK 𓇻');
  assert.ok(byName('🛒┇bestellen').overwrites.some((o) => o.id === newVolk.id && o.allow === VIEW), 'role rights mapped');
  assert.ok(byName('🛒┇bestellen').overwrites.some((o) => o.id === TARGET && o.deny === VIEW), '@everyone mapped');
  assert.equal(g.config.shopChannelId, byName('🛒┇bestellen').id);
  assert.equal(g.config.welcomeChannelId, byName('✋┇wilkommen').id);
  assert.equal(g.config.ticketCategoryId, byName('।︱OFFENE TICKETS︱।').id);
  assert.equal(tk.parentId, g.config.ticketCategoryId, 'open ticket moved');
  assert.ok(!tk.deleted);
  assert.ok(ownShop.deleted, 'own structure removed');
  assert.ok(byName('🛒┇bestellen').messages.cache.size >= 1, 'shop panel posted in the new channel');
  assert.equal(await mirrorChannels(G, ctx), null, 'only once');
});
