'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const verify = require('../src/verify');
const commands = require('../src/commands');

test('verify panel uses a link button when a verify URL is set', () => {
  const g = { config: { name: 'XVY', rulesText: 'Regeln', color: '#ffffff' } };
  assert.equal(verify.panel(g).components[0].components[0].custom_id, 'verify:start');
  g.config.verifyUrl = 'https://restorecord.com/verify/123';
  const b = verify.panel(g).components[0].components[0];
  assert.equal(b.style, 5); assert.equal(b.url, g.config.verifyUrl); assert.equal(b.custom_id, undefined);
});

test('/config stays within Discord limits', () => {
  const list = commands.list || commands.COMMANDS || commands.commands || commands;
  const arr = Array.isArray(list) ? list : (typeof list === 'function' ? list() : Object.values(list));
  const cfg = arr.find((c) => (c.name || c.toJSON?.().name) === 'config');
  const subs = (cfg.options || cfg.toJSON?.().options);
  assert.ok(subs.length <= 25, `config has ${subs.length} subcommands`);
});
