module.exports = function createBlacklist(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS tts_blacklist (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  )`);
  const check = db.prepare('SELECT 1 FROM tts_blacklist WHERE guild_id = ? AND user_id = ?');
  const add = db.prepare('INSERT OR IGNORE INTO tts_blacklist (guild_id, user_id) VALUES (?, ?)');
  const remove = db.prepare('DELETE FROM tts_blacklist WHERE guild_id = ? AND user_id = ?');
  const list = db.prepare('SELECT user_id FROM tts_blacklist WHERE guild_id = ? ORDER BY user_id LIMIT 21 OFFSET ?');
  return {
    has: (guild, user) => Boolean(check.get(guild, user)),
    add: (guild, user) => Boolean(add.run(guild, user).changes),
    remove: (guild, user) => Boolean(remove.run(guild, user).changes),
    page: (guild, page) => list.all(guild, (page - 1) * 20).map(row => row.user_id),
  };
};
