'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeWorld, interaction, lastText } = require('./fake');
const { Store } = require('../src/store');
const roleall = require('../src/roleall');

async function setUp() {
  const w = makeWorld();
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'xvy-roleall-')));
  const logs = [];
  const ctx = { client: w.client, store, logs, async log(gd, e) { logs.push(e); } };
  w.guild.members.fetch = async () => w.guild.members.cache;
  const ch = await w.guild.channels.create({ name: 'admin', type: 0 });
  return { w, ctx, ch };
}
const wait = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

test('roleall: confirm, everyone gets the role, progress message, log; remove again', async () => {
  const { w, ctx, ch } = await setUp();
  const role = await w.guild.roles.create({ name: '・VOLK 𓇻' }); role.position = 3; role.permissions = 0n;
  const people = ['a', 'b', 'c'].map((n) => w.addUser(n));
  const botUser = w.addUser('otherbot'); botUser.user.bot = true;
  const cmd = interaction(w, w.owner, 'command', { commandName: 'roleall', opts: { rolle: role }, channel: ch });
  await roleall.onCommand(cmd, ctx);
  const confirm = cmd.calls.find((c) => c[0] === 'editReply')[1];
  assert.match(JSON.stringify(confirm), /\*\*4\*\* Menschen/, 'owner + 3 people (humans only)');
  const goId = confirm.components[0].components[0].custom_id;
  // someone else cannot press it
  const other = interaction(w, people[0], 'button', { customId: goId, channel: ch });
  await roleall.onButton(other, ctx);
  assert.match(lastText(other), /abgelaufen/);
  await roleall.onButton(interaction(w, w.owner, 'button', { customId: goId, channel: ch }), ctx);
  await wait();
  for (const p of people) assert.ok(p.roles.cache.has(role.id));
  assert.ok(!botUser.roles.cache.has(role.id), 'bots skipped');
  assert.match(JSON.stringify(ch.messages.cache.last().payload), /fertig.*4\/4/s);
  assert.match(ctx.logs[0].description, /\*\*4\*\*/);
  // take it away
  const rm = interaction(w, w.owner, 'command', { commandName: 'roleall', opts: { rolle: role, aktion: 'entfernen' }, channel: ch });
  await roleall.onCommand(rm, ctx);
  const id = rm.calls.find((c) => c[0] === 'editReply')[1].components[0].components[0].custom_id;
  await roleall.onButton(interaction(w, w.owner, 'button', { customId: id, channel: ch }), ctx);
  await wait();
  assert.ok(people.every((p) => !p.roles.cache.has(role.id)));
});

test('roleall: refuses roles above the bot, managed roles, non-admins; warns about dangerous roles', async () => {
  const { w, ctx, ch } = await setUp();
  const high = await w.guild.roles.create({ name: 'Top' }); high.position = 60;
  const r1 = interaction(w, w.owner, 'command', { commandName: 'roleall', opts: { rolle: high }, channel: ch });
  await roleall.onCommand(r1, ctx);
  assert.match(lastText(r1), /über der Rolle des Bots/);
  const managed = await w.guild.roles.create({ name: 'Booster' }); managed.position = 2; managed.managed = true;
  const r2 = interaction(w, w.owner, 'command', { commandName: 'roleall', opts: { rolle: managed }, channel: ch });
  await roleall.onCommand(r2, ctx);
  assert.match(lastText(r2), /Bot oder zu Server-Boosts/);
  const pleb = w.addUser('pleb');
  const ok = await w.guild.roles.create({ name: 'X' }); ok.position = 2; ok.permissions = 0n;
  const r3 = interaction(w, pleb, 'command', { commandName: 'roleall', opts: { rolle: ok }, channel: ch });
  await roleall.onCommand(r3, ctx);
  assert.match(lastText(r3), /Nur der Server-Owner/);
  const adm = await w.guild.roles.create({ name: 'Admin' }); adm.position = 4; adm.permissions = 8n;
  const r4 = interaction(w, w.owner, 'command', { commandName: 'roleall', opts: { rolle: adm }, channel: ch });
  await roleall.onCommand(r4, ctx);
  assert.match(JSON.stringify(r4.calls.at(-1)[1]), /Achtung/);
});
