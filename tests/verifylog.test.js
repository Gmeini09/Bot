'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeWorld } = require('./fake');
const verifylog = require('../src/verifylog');

const roles = (ids) => ({ cache: { has: (id) => ids.includes(id) } });

test('verify log channel is created once and logs verify / unverify / leave', async () => {
  const w = makeWorld();
  const g = { config: { memberRoleId: 'R1', color: 0xffffff, name: 'XVY' } };
  const store = { save() {}, guild: () => g };
  const ch = await verifylog.ensureChannel(w.guild, g, store);
  assert.ok(ch && g.config.verifyLogChannelId === ch.id);
  assert.equal(await verifylog.ensureChannel(w.guild, g, store), null, 'not twice');
  const sent = []; ch.send = async (p) => { sent.push(p); return p; };
  w.guild.fetchAuditLogs = async () => ({ entries: [] });
  const user = { id: '42', tag: 'tester', username: 'tester', createdTimestamp: Date.now() - 1e9 };
  const mk = (ids) => ({ guild: w.guild, id: '42', user, roles: roles(ids), joinedTimestamp: Date.now() - 1e6 });
  const ctx = { store };
  await verifylog.onMemberUpdate(mk([]), mk(['R1']), ctx);
  await verifylog.onMemberUpdate(mk(['R1']), mk([]), ctx);
  await verifylog.onMemberUpdate(mk(['X']), mk(['X', 'Y']), ctx);
  await verifylog.onLeave(mk(['R1']), ctx);
  await verifylog.onLeave(mk([]), ctx);
  assert.deepEqual(sent.map((p) => p.embeds[0].title), ['✅ Verifiziert', '⛔ Verifizierung entfernt', '📤 Verifiziertes Mitglied hat den Server verlassen']);
});
