const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { MessageFlags, PermissionFlagsBits, Routes } = require('discord.js');
const createBlacklist = require('../src/services/blacklist');

function loadCommands(blacklist) {
  const path = require.resolve('../src/services/settings');
  require.cache[path] = { loaded: true, exports: { blacklist } };
  const modulePath = require.resolve('../src/commands/slashCommands');
  const handlers = require(modulePath);
  delete require.cache[path];
  delete require.cache[modulePath];
  return handlers;
}

test('registers both commands on every guild from a single iterator', async () => {
  const { registerGuildCommands } = loadCommands();
  const calls = [];
  const rest = { async post(route, { body }) {
    calls.push({ route, body });
    return body;
  } };
  const ids = ['123', '456'];
  await registerGuildCommands('789', rest, ids.values());
  assert.equal(calls.length, 4);
  for (const id of ids) {
    const bodies = calls.filter(c => c.route === Routes.applicationGuildCommands('789', id)).map(c => c.body);
    assert.deepEqual(bodies.map(b => b.name).sort(), ['blacklist', 'fishvoice']);
    assert.equal(bodies.find(b => b.name === 'blacklist').default_member_permissions,
      String(PermissionFlagsBits.Administrator));
  }
});

test('blacklist permissions, server isolation, /say and removal', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const blacklist = createBlacklist(db);
  const { commands, handleSlashCommand } = loadCommands(blacklist);
  const command = commands.find(c => c.name === 'blacklist').toJSON();
  assert.deepEqual(command.options.map(o => o.name), ['add', 'remove', 'list']);
  const removed = [];
  const invoke = (action, admin = true) => handleSlashCommand({
    guildId: 'a', user: { id: '123' }, memberPermissions: { has: () => admin },
    isButton: () => false, isStringSelectMenu: () => false, isChatInputCommand: () => true,
    commandName: action === 'say' ? 'say' : 'blacklist',
    options: { getSubcommand: () => action, getUser: () => ({ id: '123' }), getInteger: () => null },
    reply: data => {
      assert.equal(data.flags, MessageFlags.Ephemeral);
      return data.content;
    },
  }, (...args) => removed.push(args));
  await invoke('add', false);
  assert.equal(blacklist.has('a', '123'), false);
  await invoke('add');
  await invoke('add');
  assert.deepEqual(removed, [['a', '123']]);
  assert.equal(createBlacklist(db).has('a', '123'), true);
  assert.equal(blacklist.has('b', '123'), false);
  assert.match(await invoke('list'), /<@123>/);
  assert.match(await invoke('say'), /отключили/);
  await invoke('remove');
  assert.equal(blacklist.has('a', '123'), false);
});
