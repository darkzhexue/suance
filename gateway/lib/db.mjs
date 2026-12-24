import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  name TEXT PRIMARY KEY,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'pending',
  salt TEXT,
  hash TEXT,
  created_at TEXT,
  approved_at TEXT,
  tenant_port INTEGER,
  container_name TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  exp INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  created_by TEXT,
  used_by TEXT,
  expires_at INTEGER,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT,
  actor TEXT,
  action TEXT,
  target TEXT,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  k TEXT PRIMARY KEY,
  v TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_name ON sessions(name);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(exp);
`;

/** 用户公开列（不含 salt / hash）。listUsers 永远走这个列表。 */
const USER_PUBLIC_COLUMNS = 'name, role, status, created_at, approved_at, tenant_port, container_name, last_error';

const USER_MUTABLE_COLUMNS = new Set([
  'role',
  'status',
  'salt',
  'hash',
  'approved_at',
  'tenant_port',
  'container_name',
  'last_error',
]);

export class Store {
  constructor(dbPath) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec(SCHEMA);
    this.stmts = {
      getUser: this.db.prepare('SELECT * FROM users WHERE name = ?'),
      listUsers: this.db.prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users ORDER BY name`),
      insertUser: this.db.prepare(
        'INSERT INTO users (name, role, status, salt, hash, created_at, approved_at, tenant_port, container_name, last_error) ' +
          'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ),
      deleteUser: this.db.prepare('DELETE FROM users WHERE name = ?'),
      usedPorts: this.db.prepare('SELECT tenant_port FROM users WHERE tenant_port IS NOT NULL'),
      portTaken: this.db.prepare('SELECT 1 AS taken FROM users WHERE tenant_port = ? LIMIT 1'),
      claimPort: this.db.prepare('UPDATE users SET tenant_port = ? WHERE name = ? AND tenant_port IS NULL'),
      insertSession: this.db.prepare('INSERT INTO sessions (id, name, exp) VALUES (?, ?, ?)'),
      getSession: this.db.prepare('SELECT id, name, exp FROM sessions WHERE id = ?'),
      deleteSession: this.db.prepare('DELETE FROM sessions WHERE id = ?'),
      deleteSessionsByUser: this.db.prepare('DELETE FROM sessions WHERE name = ?'),
      deleteExpiredSessions: this.db.prepare('DELETE FROM sessions WHERE exp <= ?'),
      insertInvite: this.db.prepare(
        'INSERT INTO invites (code, created_by, used_by, expires_at, created_at) VALUES (?, ?, NULL, ?, ?)',
      ),
      getInvite: this.db.prepare('SELECT * FROM invites WHERE code = ?'),
      claimInvite: this.db.prepare('UPDATE invites SET used_by = ? WHERE code = ? AND used_by IS NULL'),
      listInvites: this.db.prepare('SELECT * FROM invites ORDER BY created_at DESC LIMIT 100'),
      insertAudit: this.db.prepare('INSERT INTO audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)'),
      listAudit: this.db.prepare('SELECT id, at, actor, action, target, detail FROM audit ORDER BY id DESC LIMIT ?'),
      getSetting: this.db.prepare('SELECT v FROM settings WHERE k = ?'),
      setSetting: this.db.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'),
    };
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* 已关闭 */
    }
  }

  // ---------- users ----------

  getUser(name) {
    const row = this.stmts.getUser.get(name);
    return row ? { ...row } : null;
  }

  listUsers() {
    return this.stmts.listUsers.all().map((row) => ({ ...row }));
  }

  createUser({ name, role = 'user', status = 'pending', salt = null, hash = null, createdAt = new Date().toISOString(), approvedAt = null }) {
    this.stmts.insertUser.run(name, role, status, salt, hash, createdAt, approvedAt, null, null, null);
    return this.getUser(name);
  }

  /** 只允许更新白名单列；未提供的列保持原值。 */
  updateUser(name, patch) {
    const cols = Object.keys(patch || {}).filter((key) => USER_MUTABLE_COLUMNS.has(key));
    if (!cols.length) return this.getUser(name);
    const sql = `UPDATE users SET ${cols.map((col) => `${col} = ?`).join(', ')} WHERE name = ?`;
    this.db.prepare(sql).run(...cols.map((col) => (patch[col] === undefined ? null : patch[col])), name);
    return this.getUser(name);
  }

  deleteUser(name) {
    this.stmts.deleteSessionsByUser.run(name);
    return this.stmts.deleteUser.run(name).changes > 0;
  }

  // ---------- ports ----------

  usedPorts() {
    return new Set(this.stmts.usedPorts.all().map((row) => Number(row.tenant_port)));
  }

  /**
   * 原子占用端口（跨进程安全）：事务内确认用户尚未分配端口、且候选端口未被其他用户占用，再写入。
   * 返回：
   *  - 数字：用户最终端口（新占用成功，或已有端口）
   *  - false：候选端口已被其他用户占用，调用方应尝试下一个端口
   *  - null：用户不存在
   */
  claimPort(name, port) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const user = this.getUser(name);
      if (!user) {
        this.db.exec('ROLLBACK');
        return null;
      }
      if (user.tenant_port) {
        this.db.exec('COMMIT');
        return Number(user.tenant_port);
      }
      if (this.stmts.portTaken.get(port)) {
        this.db.exec('ROLLBACK');
        return false;
      }
      this.stmts.claimPort.run(port, name);
      this.db.exec('COMMIT');
      return port;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* 忽略回滚错误 */
      }
      throw err;
    }
  }

  // ---------- sessions ----------

  createSession(id, name, exp) {
    this.stmts.insertSession.run(id, name, exp);
  }

  getSession(id) {
    const row = this.stmts.getSession.get(id);
    return row ? { ...row } : null;
  }

  deleteSession(id) {
    this.stmts.deleteSession.run(id);
  }

  deleteSessionsByUser(name) {
    this.stmts.deleteSessionsByUser.run(name);
  }

  cleanupSessions(nowSec = Math.floor(Date.now() / 1000)) {
    return this.stmts.deleteExpiredSessions.run(nowSec).changes;
  }

  // ---------- invites ----------

  createInvite({ code, createdBy, expiresAt, createdAt = new Date().toISOString() }) {
    this.stmts.insertInvite.run(code, createdBy, expiresAt, createdAt);
    return this.getInvite(code);
  }

  getInvite(code) {
    const row = this.stmts.getInvite.get(code);
    return row ? { ...row } : null;
  }

  claimInvite(code, name) {
    return this.stmts.claimInvite.run(name, code).changes > 0;
  }

  listInvites() {
    return this.stmts.listInvites.all().map((row) => ({ ...row }));
  }

  // ---------- audit ----------

  audit(actor, action, target = null, detail = null) {
    this.stmts.insertAudit.run(
      new Date().toISOString(),
      actor || 'system',
      String(action),
      target == null ? null : String(target).slice(0, 120),
      detail == null ? null : String(detail).slice(0, 1000),
    );
  }

  listAudit(limit = 100) {
    const n = Math.max(1, Math.min(500, Number.parseInt(limit, 10) || 100));
    return this.stmts.listAudit.all(n).map((row) => ({ ...row }));
  }

  // ---------- settings ----------

  getSetting(key) {
    const row = this.stmts.getSetting.get(key);
    return row ? row.v : null;
  }

  setSetting(key, value) {
    this.stmts.setSetting.run(key, String(value));
  }
}

export { USER_PUBLIC_COLUMNS };
