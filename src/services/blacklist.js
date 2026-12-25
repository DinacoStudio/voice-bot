const OWNER_ID = '969921410338291742';

module.exports = function createBlacklist(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS tts_blacklist (
    guild_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (guild_id, user_id)
  )`);
  if (!db.prepare('PRAGMA table_info(tts_blacklist)').all().some(c => c.name === 'locked_by')) {
    db.exec('ALTER TABLE tts_blacklist ADD COLUMN locked_by TEXT');
  }
  const check = db.prepare('SELECT locked_by FROM tts_blacklist WHERE guild_id = ? AND user_id = ?');
  const add = db.prepare(`INSERT INTO tts_blacklist (guild_id, user_id, locked_by) VALUES (?, ?, ?)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET locked_by = excluded.locked_by
    WHERE tts_blacklist.locked_by IS NULL AND excluded.locked_by IS NOT NULL`);
  const remove = db.prepare(`DELETE FROM tts_blacklist WHERE guild_id = ? AND user_id = ?
    AND (locked_by IS NULL OR locked_by = ?)`);
  const list = db.prepare('SELECT user_id, locked_by FROM tts_blacklist WHERE guild_id = ? ORDER BY user_id LIMIT 21 OFFSET ?');
  return {
    has: (guild, user) => Boolean(check.get(guild, user)),
    add(guild, user, actor) {
      const lock = actor === OWNER_ID ? actor : null;
      if (!add.run(guild, user, lock).changes) return 'exists';
      return lock ? 'locked' : 'added';
    },
    remove(guild, user, actor) {
      if (remove.run(guild, user, actor).changes) return 'removed';
      return check.get(guild, user) ? 'locked' : 'missing';
    },
    page: (guild, page) => list.all(guild, (page - 1) * 20),
  };
};
