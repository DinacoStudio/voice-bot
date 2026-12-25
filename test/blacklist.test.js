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
  const invoke = (action, admin = true, actor = '123') => handleSlashCommand({
    guildId: 'a', user: { id: actor }, memberPermissions: { has: () => admin },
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

  const owner = '969921410338291742';
  assert.match(await invoke('add', true, owner), /🔒/);
  await invoke('add');
  assert.match(await invoke('remove'), /🔒/);
  assert.match(await invoke('list'), /🔒 <@123>/);
  assert.equal(blacklist.has('a', '123'), true);
  await invoke('remove', true, owner);
  assert.equal(blacklist.has('a', '123'), false);
});

test('legacy entries stay unlocked until claimed on a specific server', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE tts_blacklist (guild_id TEXT, user_id TEXT, PRIMARY KEY (guild_id, user_id));
    INSERT INTO tts_blacklist VALUES ('a','123'), ('b','123')`);
  const owner = '969921410338291742';
  const list = createBlacklist(db);
  assert.equal(list.add('a', '123', owner), 'locked');
  assert.equal(list.remove('b', '123', '456'), 'removed');
  const reopened = createBlacklist(db);
  assert.equal(reopened.remove('a', '123', '456'), 'locked');
  assert.equal(reopened.remove('a', '123', owner), 'removed');
});
