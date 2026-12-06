'use strict';
// Ticket system v2: questions per type, applications only for the leadership, archive, rating by DM, statistics.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeWorld, interaction, lastText } = require('./fake');
const { Store } = require('../src/store');
const setup = require('../src/setup');
const verify = require('../src/verify');
const tickets = require('../src/tickets');
const shop = require('../src/shop');
const { htmlTranscript, markdown } = require('../src/transcript-html');

async function setUp() {
  const world = makeWorld();
  const G = world.guild;
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'xvy-tickets-')));
  const logs = [];
  const ctx = { client: world.client, store, logs, verify, tickets, shop, async log(gd, e) { logs.push(e); }, async refreshPanels(gd, g) { await setup.postAll(gd, g, ctx); } };
  const g = store.guild(G.id);
  const role = async (name, position) => { const r = await G.roles.create({ name }); r.position = position; return r; };
  const kaiser = await role('・KAISER 𓇻', 40);
  const prinz = await role('・KRONPRINZ 𓇻', 39);
  const mod = await role('・MOD 𓇻', 20);
  const cat = await G.channels.create({ name: 'TICKETS', type: 4 });
  const log = await G.channels.create({ name: 'ticket-log', type: 0 });
  const fb = await G.channels.create({ name: 'bewertungen', type: 0 });
  Object.assign(g.config, { staffRoleIds: [kaiser.id, mod.id], ticketCategoryId: cat.id, ticketLogChannelId: log.id, feedbackChannelId: fb.id, modLogChannelId: log.id });
  tickets.ensureLeads(G, g);
  const modUser = world.addUser('mod', { roles: [mod], position: 10 });
  const boss = world.addUser('boss', { roles: [kaiser], position: 30 });
  return { world, G, ctx, g, kaiser, prinz, mod, modUser, boss, log, fb };
}

async function open(world, ctx, user, type, fields) {
  const sel = interaction(world, user, 'select', { customId: 'ticket:open', values: [type] });
  await tickets.onSelect(sel, ctx);
  if (!fields) { const g = ctx.store.guild(world.guild.id); const [chId] = Object.entries(g.tickets).find(([, t]) => t.userId === user.id); return { sel, ch: world.guild.channels.cache.get(chId), chId }; }
  const create = interaction(world, user, 'modal', { customId: `ticket:create:${type}`, fields });
  await tickets.onCreate(create, ctx);
  const g = ctx.store.guild(world.guild.id);
  const [chId] = Object.entries(g.tickets).find(([, t]) => t.userId === user.id);
  return { sel, create, ch: world.guild.channels.cache.get(chId), chId };
}

test('leadership roles: found by name once, /config leitung can change them', async () => {
  const { g, kaiser, prinz } = await setUp();
  assert.deepEqual(g.config.leadRoleIds.sort(), [kaiser.id, prinz.id].sort());
  assert.ok(g.config.leadRolesInit);
});

test('each type asks its own questions; answers end up in the ticket', async () => {
  const { world, ctx } = await setUp();
  const u = world.addUser('kunde');
  const { sel, ch } = await open(world, ctx, u, 'report', { wer: 'Troll#1', topic: 'Spam im Chat', beweise: 'https://imgur.com/x' });
  const ids = sel.calls[0][1].components.map((r) => r.components[0].custom_id);
  assert.deepEqual(ids, ['wer', 'topic', 'beweise']);
  const text = JSON.stringify(ch.messages.cache.first().payload);
  assert.match(text, /Wen meldest du/);
  assert.match(text, /Troll#1/);
  assert.match(text, /imgur/);
  for (const [, qs] of Object.entries(tickets.DEFAULT_QUESTIONS)) for (const q of qs) assert.ok(q.label.length <= 45, `${q.label} fits a Discord label`);
});

test('applications: only the leadership sees, gets pinged and may claim', async () => {
  const { world, ctx, g, kaiser, prinz, mod, modUser, boss } = await setUp();
  const u = world.addUser('bewerber');
  const { sel, ch } = await open(world, ctx, u, 'bewerbung');
  assert.ok(!sel.calls.some((c) => c[0] === 'modal'), 'no form before the application ticket');
  const tpl = JSON.stringify(ch.messages.cache.last().payload);
  for (const line of ['Name:', 'Alter:', 'FiveM bzw. Headshot', 'Warum XVY', '2 Stärken', 'anderen Community', 'welchem Server', 'empfohlen', 'Clips (YT-Video)']) assert.ok(tpl.includes(line), `template has ${line}`);
  const roleIds = ch.overwrites.filter((o) => o.type === 0 && o.allow).map((o) => o.id);
  assert.ok(roleIds.includes(kaiser.id) && roleIds.includes(prinz.id));
  assert.ok(!roleIds.includes(mod.id), 'normal team does not see applications');
  assert.match(ch.messages.cache.first().payload.content, new RegExp(prinz.id));
  assert.doesNotMatch(ch.messages.cache.first().payload.content, new RegExp(mod.id));
  const c1 = interaction(world, modUser, 'button', { customId: 'ticket:claim', channel: ch });
  await tickets.onClaim(c1, ctx);
  assert.match(lastText(c1), /Nur das Team/);
  await tickets.onClaim(interaction(world, boss, 'button', { customId: 'ticket:claim', channel: ch }), ctx);
  assert.equal(g.tickets[ch.id].claimedBy, boss.id);
  // a support ticket is seen by the whole team
  const v = world.addUser('kunde');
  const s = await open(world, ctx, v, 'support', { topic: 'Hilfe' });
  assert.ok(s.ch.overwrites.some((o) => o.id === mod.id));
});

test('close → archive → reopen → close → delete; rating by DM; statistics', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { world, ctx, g, modUser, fb } = await setUp();
  const u = world.addUser('kunde');
  const { ch, chId } = await open(world, ctx, u, 'support', { topic: 'Kauf geht nicht' });
  // team answers → first response recorded
  tickets.onMessage({ guild: world.guild, channelId: chId, author: modUser.user, member: modUser }, ctx);
  assert.equal(g.tickets[chId].firstResponder, modUser.id);
  await tickets.closeTicket(ch, ctx, modUser.id, 'Erledigt');
  assert.ok(g.archived[chId]);
  const last = ch.messages.cache.last().payload;
  assert.match(JSON.stringify(last.components), /ticket:reopen/);
  // only the team may reopen
  const nope = interaction(world, u, 'button', { customId: 'ticket:reopen', channel: ch });
  await tickets.onReopen(nope, ctx);
  assert.match(lastText(nope), /Nur das Team/);
  await tickets.onReopen(interaction(world, modUser, 'button', { customId: 'ticket:reopen', channel: ch }), ctx);
  assert.ok(g.tickets[chId] && !g.archived[chId]);
  assert.equal(ch.parentId, g.config.ticketCategoryId);
  assert.ok(ch.permissionOverwrites.edits.some((e) => e.target === u.id && e.perms?.ViewChannel === true), 'creator back in');
  await tickets.closeTicket(ch, ctx, modUser.id);
  assert.equal(g.ticketHistory.length, 2);

  // rating from the DM (no guild on the interaction)
  const dm = u.user.dms[u.user.dms.length - 1];
  const starId = dm.components[0].components[4].custom_id; // 5 stars
  const btn = { customId: starId, user: u.user, calls: [], reply: async (p) => btn.calls.push(['reply', p]), showModal: async (p) => btn.calls.push(['modal', p]) };
  await tickets.onRateButton(btn, ctx);
  assert.equal(btn.calls[0][0], 'modal');
  const modalId = btn.calls[0][1].custom_id;
  const stranger = world.addUser('fremd');
  const bad = { customId: modalId, user: stranger.user, calls: [], reply: async (p) => bad.calls.push(p), fields: { getTextInputValue: () => '' } };
  await tickets.onRateModal(bad, ctx);
  assert.match(JSON.stringify(bad.calls[0]), /gibt es nicht mehr/);
  const sub = { customId: modalId, user: u.user, calls: [], isFromMessage: () => true, update: async (p) => sub.calls.push(p), reply: async (p) => sub.calls.push(p), fields: { getTextInputValue: () => 'Super schnell!' } };
  await tickets.onRateModal(sub, ctx);
  const rated = g.ticketHistory[1];
  assert.equal(rated.rating.stars, 5);
  assert.match(JSON.stringify(fb.messages.cache.last().payload), /Super schnell/);
  assert.match(JSON.stringify(fb.messages.cache.last().payload), new RegExp(modUser.id), 'shows who handled it');
  // only once
  const again = { customId: starId, user: u.user, calls: [], reply: async (p) => again.calls.push(p), showModal: async (p) => again.calls.push(p) };
  await tickets.onRateButton(again, ctx);
  assert.match(JSON.stringify(again.calls[0]), /schon bewertet/);

  const s = tickets.ticketStats(g);
  assert.equal(s.closed, 2);
  assert.equal(s.team[0].id, modUser.id);
  assert.equal(s.team[0].tickets, 2);
  assert.equal(s.team[0].rating, 5);
  const cmd = interaction(world, modUser, 'command', { commandName: 'ticket', sub: 'statistik', opts: {} });
  await tickets.onCommand(cmd, ctx);
  assert.match(lastText(cmd), /Ticket-Statistik/);
  const notTeam = interaction(world, u, 'command', { commandName: 'ticket', sub: 'statistik', opts: {} });
  await tickets.onCommand(notTeam, ctx);
  assert.match(lastText(notTeam), /Nur für das Team/);

  // delete from the archive
  await tickets.onDelete(interaction(world, modUser, 'button', { customId: 'ticket:delete', channel: ch }), ctx);
  assert.ok(!g.archived[chId]);
  t.mock.timers.tick(3000);
  await new Promise((r) => setImmediate(r));
  assert.ok(ch.deleted);
});

test('archive: tickets older than the archive days are deleted by the tick', async () => {
  const { world, ctx, g, modUser } = await setUp();
  const u = world.addUser('kunde');
  const { ch, chId } = await open(world, ctx, u, 'support', { topic: 'x' });
  await tickets.closeTicket(ch, ctx, modUser.id);
  await tickets.tick(ctx, Date.now() + 6 * 86_400_000);
  assert.ok(!ch.deleted);
  await tickets.tick(ctx, Date.now() + 8 * 86_400_000);
  assert.ok(ch.deleted && !g.archived[chId]);
});

test('HTML transcript: escapes content, renders Markdown and mentions', () => {
  assert.equal(markdown('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.match(markdown('**fett** und <@1>', { users: { 1: 'Max' } }), /<b>fett<\/b> und <span class="mention">@Max<\/span>/);
  assert.match(markdown('```\n<b>code</b>\n```'), /<pre>&lt;b&gt;code&lt;\/b&gt;<\/pre>/);
  const html = htmlTranscript({ guildName: 'XVY', channelName: 'support-0001', info: [['Ticket', '#0001']], messages: [
    { createdTimestamp: 1, author: 'a', authorId: '1', authorName: 'Anna', content: 'Hallo', files: [{ url: 'https://cdn/x.png', name: 'x.png' }] },
    { createdTimestamp: 2, author: 'a', authorId: '1', authorName: 'Anna', content: 'noch was' },
    { createdTimestamp: 3, author: 'b', authorId: '2', authorName: 'Bot', bot: true, content: '', embedList: [{ title: 'Ticket', description: 'Info', fields: [{ name: 'Art', value: 'Support' }] }] },
  ] });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.equal((html.match(/class="group"/g) || []).length, 2, 'messages of one author are grouped');
  assert.match(html, /<img class="att-img" src="https:\/\/cdn\/x.png"/);
  assert.match(html, /class="bot">BOT/);
  assert.match(html, /3 Nachrichten/);
});
