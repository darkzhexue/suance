import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { DEFAULT_SESSION_TTL_SEC } from './config.mjs';

const scryptAsync = promisify(crypto.scrypt);

// scrypt 参数：N=32768, r=8, p=3，maxmem 64MB。每次哈希随机 16 字节盐。
const SCRYPT_PARAMS = Object.freeze({ N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
const SCRYPT_KEY_LEN = 64;

export const SESSION_COOKIE = 'suance_session';

/** 用户名：2-20 位，小写字母开头，仅含小写字母、数字、连字符。 */
export const USERNAME_RE = /^[a-z][a-z0-9-]{1,19}$/;

/** 系统保留名（子域名/内网主机冲突）；admin 允许作为普通用户名（管理员由 CLI 创建）。 */
export const RESERVED_NAMES = new Set(['app', 'registry', 'www', 'api', 'mail', 'root', 'suance']);

export function validateUsername(name) {
  if (typeof name !== 'string' || !USERNAME_RE.test(name)) {
    return '用户名需为 2-20 位小写字母、数字或连字符，且以字母开头';
  }
  if (RESERVED_NAMES.has(name)) return '该用户名已被系统保留';
  return null;
}

export function validatePassword(password) {
  if (typeof password !== 'string') return '密码格式无效';
  const len = [...password].length;
  if (len < 6) return '密码长度至少 6 位';
  if (len > 200) return '密码长度不能超过 200 位';
  return null;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = await scryptAsync(password, salt, SCRYPT_KEY_LEN, SCRYPT_PARAMS);
  return { salt, hash: key.toString('hex') };
}

export async function verifyPassword(password, salt, hash) {
  if (typeof password !== 'string' || typeof salt !== 'string' || typeof hash !== 'string') return false;
  if (!salt || !hash || !/^[0-9a-f]+$/i.test(hash) || hash.length % 2 !== 0) return false;
  const expected = Buffer.from(hash, 'hex');
  let actual;
  try {
    actual = await scryptAsync(password, salt, expected.length || SCRYPT_KEY_LEN, SCRYPT_PARAMS);
  } catch {
    return false;
  }
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export function newSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

export function newInviteCode() {
  return crypto.randomBytes(12).toString('base64url');
}

export function sessionCookie(token, config, maxAgeSec = DEFAULT_SESSION_TTL_SEC) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (config.cookieSecure) parts.push('Secure');
  if (config.cookieDomain) parts.push(`Domain=${config.cookieDomain}`);
  return parts.join('; ');
}

export function clearSessionCookie(config) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (config.cookieSecure) parts.push('Secure');
  if (config.cookieDomain) parts.push(`Domain=${config.cookieDomain}`);
  return parts.join('; ');
}

export function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    const raw = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

export function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 进程内固定窗口限流器（stage 0 足够；多实例部署时需换成共享存储）。
 * check() 只判断不计数；hit() 计数；reset() 用于登录成功后清零。
 */
export class RateLimiter {
  constructor({ max, windowMs, now = () => Date.now() }) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
    this.entries = new Map();
  }

  #entry(key) {
    const t = this.now();
    let entry = this.entries.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + this.windowMs };
      this.entries.set(key, entry);
    }
    if (this.entries.size > 5000) this.prune();
    return entry;
  }

  check(key) {
    const entry = this.#entry(key);
    if (entry.count >= this.max) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - this.now()) / 1000)) };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  hit(key) {
    this.#entry(key).count += 1;
  }

  reset(key) {
    this.entries.delete(key);
  }

  prune() {
    const t = this.now();
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= t) this.entries.delete(key);
    }
  }
}
