// Accounts database (SQLite through Node's built-in node:sqlite, no dependencies).
// One file, by default DATA_DIR/studio.db. The schema version lives in PRAGMA user_version.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE users (
     id TEXT PRIMARY KEY,
     email TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name TEXT NOT NULL DEFAULT '',
     pw_hash TEXT NOT NULL, pw_salt TEXT NOT NULL, pw_iter INTEGER NOT NULL,
     pwv INTEGER NOT NULL DEFAULT 1,
     role TEXT NOT NULL DEFAULT 'user',
     email_verified_at TEXT, created_at TEXT NOT NULL, last_login TEXT
   );
   CREATE TABLE tokens (
     hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     purpose TEXT NOT NULL,
     expires_at INTEGER NOT NULL, used_at INTEGER
   );
   CREATE INDEX tokens_user ON tokens (user_id, purpose);
   CREATE TABLE patches (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     pedal TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, pos INTEGER NOT NULL,
     updated_at TEXT NOT NULL, deleted_at TEXT,
     PRIMARY KEY (user_id, pedal, id)
   );
   CREATE TABLE docs (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     pedal TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, updated_at TEXT NOT NULL,
     PRIMARY KEY (user_id, pedal, kind)
   );
   CREATE TABLE admin_log (at TEXT NOT NULL, admin_id TEXT NOT NULL, action TEXT NOT NULL, target_id TEXT);`,
  `CREATE TABLE messages (
     id TEXT PRIMARY KEY,
     sender_id TEXT REFERENCES users(id) ON DELETE SET NULL,
     recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     message_date TEXT NOT NULL,
     title TEXT NOT NULL,
     objects TEXT NOT NULL,
     created_at TEXT NOT NULL,
     read_at TEXT
   );
   CREATE INDEX messages_recipient ON messages (recipient_id, read_at, created_at);`,
  `CREATE TABLE changelog (
     id TEXT PRIMARY KEY,
     created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
     entry_date TEXT NOT NULL,
     title TEXT NOT NULL,
     objects TEXT NOT NULL,
     created_at TEXT NOT NULL
   );
   CREATE INDEX changelog_date ON changelog (entry_date, created_at);`,
  `ALTER TABLE changelog ADD COLUMN kind TEXT NOT NULL DEFAULT 'Change log';`,
  `ALTER TABLE messages ADD COLUMN audience TEXT NOT NULL DEFAULT '';`,
  `CREATE TABLE desktop_downloads (
     id INTEGER PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     downloaded_at TEXT NOT NULL,
     version TEXT NOT NULL
   );
   CREATE INDEX desktop_downloads_time ON desktop_downloads (downloaded_at DESC);`,
  // The desktop app was removed (2026-11-20): its download log goes too
  `DROP TABLE IF EXISTS desktop_downloads;`,
  // Activity of each account, one row per day (UTC): page loads while signed in, syncs, and patches or docs the
  // syncs changed. Only counters, no pages or addresses; rows older than ACTIVITY_DAYS are removed.
  `CREATE TABLE activity (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     day TEXT NOT NULL,
     visits INTEGER NOT NULL DEFAULT 0, syncs INTEGER NOT NULL DEFAULT 0, changes INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (user_id, day)
   );
   CREATE INDEX activity_day ON activity (day);`
];

export const ACTIVITY_DAYS = 90;

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const version = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try { db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${v + 1}`); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return accounts(db);
}

// Queries used by the server and the command-line scripts.
function accounts(db) {
  const q = sql => db.prepare(sql);
  const now = () => new Date().toISOString();
  const s = {
    getMeta: q('SELECT value FROM meta WHERE key = ?'),
    setMeta: q('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'),
    byEmail: q('SELECT * FROM users WHERE email = ?'),
    byId: q('SELECT * FROM users WHERE id = ?'),
    insertUser: q(`INSERT INTO users (id, email, name, pw_hash, pw_salt, pw_iter, role, created_at, last_login)
                   VALUES (:id, :email, :name, :hash, :salt, :iterations, :role, :created_at, :last_login)`),
    setPassword: q('UPDATE users SET pw_hash = :hash, pw_salt = :salt, pw_iter = :iterations, pwv = pwv + 1 WHERE id = :id'),
    bumpPwv: q('UPDATE users SET pwv = pwv + 1 WHERE id = ?'),
    removeUser: q('DELETE FROM users WHERE id = ?'),
    setRole: q('UPDATE users SET role = ? WHERE id = ?'),
    setName: q('UPDATE users SET name = ? WHERE id = ?'),
    loggedIn: q('UPDATE users SET last_login = ? WHERE id = ?'),
    verified: q('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?'),
    addMessage: q(`INSERT INTO messages (id, sender_id, recipient_id, message_date, title, objects, audience, created_at)
                   VALUES (:id, :sender_id, :recipient_id, :message_date, :title, :objects, :audience, :created_at)`),
    messageById: q('SELECT * FROM messages WHERE id = ?'),
    updateMessage: q('UPDATE messages SET message_date = :message_date, title = :title, objects = :objects WHERE id = :id'),
    removeMessage: q('DELETE FROM messages WHERE id = ?'),
    unreadMessages: q(`SELECT m.*, s.email AS sender_email, s.name AS sender_name
                       FROM messages m LEFT JOIN users s ON s.id = m.sender_id
                       WHERE m.recipient_id = ? AND m.read_at IS NULL
                       ORDER BY m.message_date DESC, m.created_at DESC`),
    allMessages: q(`SELECT m.*, s.email AS sender_email, s.name AS sender_name, r.email AS recipient_email, r.name AS recipient_name
                    FROM messages m LEFT JOIN users s ON s.id = m.sender_id LEFT JOIN users r ON r.id = m.recipient_id
                    WHERE m.recipient_id = ?
                    ORDER BY m.message_date DESC, m.created_at DESC`),
    markMessagesRead: q('UPDATE messages SET read_at = ? WHERE recipient_id = ? AND read_at IS NULL'),
    addChangelog: q(`INSERT INTO changelog (id, created_by, entry_date, title, objects, kind, created_at)
                     VALUES (:id, :created_by, :entry_date, :title, :objects, :kind, :created_at)`),
    changelogById: q('SELECT * FROM changelog WHERE id = ?'),
    updateChangelog: q(`UPDATE changelog SET entry_date = :entry_date, title = :title, objects = :objects, kind = :kind WHERE id = :id`),
    removeChangelog: q('DELETE FROM changelog WHERE id = ?'),
    allChangelog: q(`SELECT c.*, u.email AS creator_email, u.name AS creator_name
                     FROM changelog c LEFT JOIN users u ON u.id = c.created_by
                     ORDER BY c.entry_date DESC, c.created_at DESC`),
    addToken: q('INSERT INTO tokens (hash, user_id, purpose, expires_at) VALUES (?, ?, ?, ?)'),
    findToken: q('SELECT * FROM tokens WHERE hash = ? AND purpose = ? AND used_at IS NULL AND expires_at > ?'),
    useToken: q('UPDATE tokens SET used_at = ? WHERE hash = ?'),
    dropTokens: q('DELETE FROM tokens WHERE user_id = ? AND purpose = ?'),
    purgeTokens: q('DELETE FROM tokens WHERE expires_at <= ? OR used_at IS NOT NULL'),
    noteActivity: q(`INSERT INTO activity (user_id, day, visits, syncs, changes) VALUES (:id, :day, :visits, :syncs, :changes)
                     ON CONFLICT (user_id, day) DO UPDATE SET visits = visits + excluded.visits, syncs = syncs + excluded.syncs, changes = changes + excluded.changes`),
    purgeActivity: q('DELETE FROM activity WHERE day < ?')
  };
  const today = () => now().slice(0, 10);
  let purgedOn = '';
  return {
    db,
    meta: key => s.getMeta.get(key)?.value ?? null,
    setMeta: (key, value) => s.setMeta.run(key, value),
    userByEmail: email => s.byEmail.get(email) ?? null,
    userById: id => s.byId.get(id) ?? null,
    // hashed = { hash, salt, iterations } from auth.hashPassword
    createUser: ({ id, email, name = '', role = 'user', hashed }) => {
      s.insertUser.run({ id, email, name, role, ...hashed, created_at: now(), last_login: now() });
      return s.byId.get(id);
    },
    setPassword: (id, hashed) => s.setPassword.run({ id, ...hashed }), // pwv + 1 closes every open session
    signOutEverywhere: id => s.bumpPwv.run(id),
    removeUser: id => s.removeUser.run(id), // patches, docs and tokens go with it (ON DELETE CASCADE)
    setRole: (id, role) => s.setRole.run(role, id),
    setName: (id, name) => s.setName.run(name, id),
    touchLogin: id => s.loggedIn.run(now(), id),
    markVerified: id => s.verified.run(now(), id),
    addMessage: ({ id, senderId, recipientId, audience = '', date, title, objects, createdAt = now() }) => s.addMessage.run({ id, sender_id: senderId, recipient_id: recipientId, message_date: date, title, objects, audience, created_at: createdAt }),
    messageById: id => s.messageById.get(id) ?? null,
    updateMessage: ({ id, date, title, objects }) => s.updateMessage.run({ id, message_date: date, title, objects }),
    removeMessage: id => s.removeMessage.run(id),
    unreadMessages: userId => s.unreadMessages.all(userId),
    allMessages: userId => s.allMessages.all(userId),
    markMessagesRead: userId => s.markMessagesRead.run(now(), userId),
    addChangelog: ({ id, createdBy, date, title, objects, kind = 'Change log', createdAt = now() }) => s.addChangelog.run({ id, created_by: createdBy, entry_date: date, title, objects, created_at: createdAt, kind }),
    changelogById: id => s.changelogById.get(id) ?? null,
    updateChangelog: ({ id, date, title, objects, kind }) => s.updateChangelog.run({ id, entry_date: date, title, objects, kind }),
    removeChangelog: id => s.removeChangelog.run(id),
    allChangelog: () => s.allChangelog.all(),
    addToken: (hash, userId, purpose, ttlSeconds, at = Date.now()) => s.addToken.run(hash, userId, purpose, at + ttlSeconds * 1000),
    // The token's user, or null if the token is unknown, used or expired. `consume` marks it used.
    tokenUser: (hash, purpose, consume = false) => {
      const token = s.findToken.get(hash, purpose, Date.now());
      if (!token) return null;
      if (consume) s.useToken.run(Date.now(), hash);
      return s.byId.get(token.user_id) ?? null;
    },
    dropTokens: (userId, purpose) => s.dropTokens.run(userId, purpose),
    purgeTokens: () => s.purgeTokens.run(Date.now()),
    // Adds to today's counters of an account; once a day it also drops the rows older than ACTIVITY_DAYS.
    noteActivity: (id, { visits = 0, syncs = 0, changes = 0 } = {}) => {
      const day = today();
      if (purgedOn !== day) { purgedOn = day; s.purgeActivity.run(new Date(Date.now() - ACTIVITY_DAYS * 864e5).toISOString().slice(0, 10)); }
      s.noteActivity.run({ id, day, visits, syncs, changes });
    },
    close: () => db.close()
  };
}
