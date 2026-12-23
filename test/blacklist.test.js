const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { MessageFlags } = require('discord.js');
const createBlacklist = require('../src/services/blacklist');

test('blacklist permissions, server isolation, /say and removal', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const blacklist = createBlacklist(db);
  const path = require.resolve('../src/services/settings');
  require.cache[path] = { loaded: true, exports: { blacklist } };
  const { commands, handleSlashCommand } = require('../src/commands/slashCommands');
  delete require.cache[path];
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
