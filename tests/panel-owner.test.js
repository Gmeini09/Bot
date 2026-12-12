'use strict';
// After the bot account is re-created, old panels belong to another user: they are replaced, not edited.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeWorld } = require('./fake');
const setup = require('../src/setup');

test('postPanel replaces a panel posted by an earlier bot account', async () => {
  const w = makeWorld();
  const ch = await w.guild.channels.create({ name: 'tickets', type: 0 });
  const g = { panels: {} };
  const first = await setup.postPanel(w.guild, g, 'tickets', ch.id, { content: 'v1' });
  // same account: edited in place
  const again = await setup.postPanel(w.guild, g, 'tickets', ch.id, { content: 'v2' });
  assert.equal(again.id, first.id);
  // the message now looks like it came from the old, deleted bot
  first.author = { id: '999', bot: true };
  const fresh = await setup.postPanel(w.guild, g, 'tickets', ch.id, { content: 'v3' });
  assert.notEqual(fresh.id, first.id);
  assert.ok(first.deleted, 'old panel removed');
  assert.equal(g.panels.tickets, fresh.id);
});
