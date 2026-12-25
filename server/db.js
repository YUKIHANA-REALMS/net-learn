const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const Redis = require('ioredis');

const ROOT = path.join(__dirname, '..');
const DB_PATH = path.resolve(ROOT, process.env.DB_PATH || 'data/netlearn.sqlite');
const REDIS_HOST = (process.env.REDIS_HOST || process.env.DB_HOST || '127.0.0.1').replace(/[^a-zA-Z0-9._:-]/g, '').trim() || '127.0.0.1';
const REDIS_PORT = (() => {
  const raw = String(process.env.REDIS_PORT || process.env.DB_PORT || '');
  const digits = raw.match(/\d+/g);
  if (!digits) return 8001;
  const port = Number(digits.join(''));
  return Number.isInteger(port) && port >= 1024 && port < 65536 ? port : 8001;
})();

const INSTANCE_ID = crypto.randomBytes(8).toString('hex');
const EVENT_CHANNEL = 'netlearn:events';
const BROADCAST_CHANNEL = 'netlearn:broadcast';
const SESSION_PREFIX = 'netlearn:sess:';
const USER_SESSIONS_PREFIX = 'netlearn:user_sess:';
const ONLINE_PREFIX = 'netlearn:online:';

let sqlite = null;
let redis = null;
let subscriber = null;
let redisErrorLogged = false;

function getSqlite() {
  if (!sqlite) {
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    sqlite = new Database(DB_PATH);
    try {
      sqlite.pragma('journal_mode = WAL');
    } catch {
      // Some proot/FUSE filesystems do not support WAL; fall back safely.
      sqlite.pragma('journal_mode = DELETE');
    }
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');
    sqlite.pragma('synchronous = NORMAL');
    // Keep existing SQL portable: NOW() returns the same ISO-8601 UTC format
    // as all default timestamps, so lexicographic comparisons work correctly.
    sqlite.function('NOW', () => new Date().toISOString());
  }
  return sqlite;
}

function makeRedisClient() {
  const client = new Redis({
    host: REDIS_HOST,
    port: REDIS_PORT,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (times) => Math.min(times * 200, 2000),
    reconnectOnError: () => true,
  });
  client.on('error', (err) => {
    if (!redisErrorLogged) {
      redisErrorLogged = true;
      console.warn(`[redis] ${err.message} (continuing with SQLite + local realtime fallback)`);
    }
  });
  client.on('ready', () => { redisErrorLogged = false; });
  return client;
}

let redisConnecting = null;

function ensureRedis() {
  if (!redis) {
    redis = makeRedisClient();
    redis.on('end', () => { redis = null; subscriber = null; redisConnecting = null; });
    if (redis.status === 'wait') {
      redisConnecting = redis.connect().catch(() => {});
    }
  }
  return redis;
}

function getRedis() {
  const client = ensureRedis();
  return client && client.status === 'ready' ? client : null;
}

function redisReady() {
  return !!getRedis();
}

function normalizeParam(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === undefined) return null;
  return value;
}

function convertPlaceholders(text, params = []) {
  let sql = String(text);

  // Support both "= ANY($n)" and "IN ($n)" with array params.
  sql = sql.replace(/=\s*ANY\s*\(\s*\$(\d+)(?:::[a-zA-Z\[\]]+)?\s*\)/gi, (_, n) => `IN (__ANY_${n}__)`);
  sql = sql.replace(/\bIN\s*\(\s*\$(\d+)\s*\)/gi, (_, n) => `IN (__ANY_${n}__)`);

  // Strip any leftover PostgreSQL casts.
  sql = sql.replace(/::timestamptz/gi, '').replace(/::int\[\]/gi, '').replace(/::int/gi, '')
    .replace(/::text/gi, '').replace(/::varchar/gi, '');

  if (!/\$\d+|__ANY_\d+__/.test(sql)) {
    return { sql, params: params.map(normalizeParam) };
  }

  const outParams = [];
  sql = sql.replace(/__ANY_(\d+)__|\$(\d+)/g, (match, anyN, nStr) => {
    const idx = Number(anyN || nStr) - 1;
    if (idx < 0 || idx >= params.length) throw new Error(`Missing SQL parameter $${idx + 1}`);
    const val = params[idx];
    if (anyN && Array.isArray(val)) {
      if (val.length === 0) return 'NULL';
      for (const v of val) outParams.push(normalizeParam(v));
      return val.map(() => '?').join(', ');
    }
    outParams.push(normalizeParam(val));
    return '?';
  });

  return { sql, params: outParams };
}

async function query(text, params = []) {
  const db = getSqlite();
  const { sql, params: outParams } = convertPlaceholders(text, params);
  const stmt = db.prepare(sql);
  const returnsRows = /^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql);

  if (returnsRows) {
    const rows = stmt.all(...outParams);
    return { rows, rowCount: rows.length, insertId: null };
  }

  const info = stmt.run(...outParams);
  return {
    rows: [],
    rowCount: Number(info.changes || 0),
    insertId: info.lastInsertRowid != null ? Number(info.lastInsertRowid) : null,
    affectedRows: Number(info.changes || 0),
    changedRows: Number(info.changes || 0),
  };
}

function ensureColumn(table, column, definition) {
  const db = getSqlite();
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

async function initDb() {
  const db = getSqlite();
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const statements = schema
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('--'));
  for (const stmt of statements) db.exec(stmt);

  // Idempotent migrations for any existing SQLite installs
  ensureColumn('users', 'last_seen', "TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))");
  ensureColumn('users', 'is_deleted', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('messages', 'kind', "VARCHAR(20) NOT NULL DEFAULT 'text'");
  ensureColumn('messages', 'attachment_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('messages', 'attachment_name', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('messages', 'attachment_mime', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('messages', 'attachment_size', 'INTEGER NOT NULL DEFAULT 0');
}

async function initRedis() {
  const pub = ensureRedis();
  if (redisConnecting) await redisConnecting;
  if (!subscriber) {
    subscriber = makeRedisClient();
    subscriber.on('message', handleRedisMessage);
    subscriber.on('ready', () => {
      subscriber.subscribe(EVENT_CHANNEL, BROADCAST_CHANNEL).catch(() => {});
    });
    subscriber.on('end', () => { subscriber = null; });
    await subscriber.connect().catch(() => {});
  }
  logRedisStatus(pub);
}

function logRedisStatus(pub) {
  if (pub && pub.status === 'ready') console.log('[redis] connected (sessions cache, presence, pub/sub)');
  else console.warn('[redis] unavailable; using SQLite + local realtime fallback');
}

// --- Redis session cache (SQLite sessions remains the durable source of truth) ---
async function getCachedSession(token) {
  const r = getRedis();
  if (!r || !token) return null;
  try {
    const raw = await r.get(SESSION_PREFIX + token);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function cacheSession(token, userId, expiresAt) {
  const r = getRedis();
  if (!r || !token) return;
  const expiresMs = new Date(expiresAt).getTime();
  const ttl = Math.ceil((expiresMs - Date.now()) / 1000);
  if (!Number.isFinite(ttl) || ttl <= 0) return;
  const uid = Number(userId);
  r.set(SESSION_PREFIX + token, JSON.stringify({ user_id: uid, expires_at: new Date(expiresMs).toISOString() }), 'EX', ttl).catch(() => {});
  r.sadd(USER_SESSIONS_PREFIX + uid, token).catch(() => {});
}

function deleteSession(token, userId = null) {
  const r = getRedis();
  if (!r || !token) return;
  r.del(SESSION_PREFIX + token).catch(() => {});
  if (userId != null) r.srem(USER_SESSIONS_PREFIX + Number(userId), token).catch(() => {});
}

function deleteUserSessions(userId) {
  const r = getRedis();
  if (!r) return;
  const uid = Number(userId);
  const setKey = USER_SESSIONS_PREFIX + uid;
  r.smembers(setKey).then((tokens) => {
    if (Array.isArray(tokens) && tokens.length) {
      r.del(...tokens.map((t) => SESSION_PREFIX + t)).catch(() => {});
    }
    r.del(setKey).catch(() => {});
  }).catch(() => {});
}

// --- Redis realtime helpers ---
let eventHandler = () => {};
function setRedisEventHandler(handler) { eventHandler = handler; }
function handleRedisMessage(channel, raw) {
  try {
    const msg = JSON.parse(raw);
    if (!msg || msg.origin === INSTANCE_ID) return;
    eventHandler(channel, msg);
  } catch {}
}

function publishEvent(channel, payload) {
  const r = getRedis();
  if (!r) return false;
  r.publish(channel, JSON.stringify({ origin: INSTANCE_ID, ...payload })).catch(() => {});
  return true;
}

function markRedisOnline(userId) {
  const r = getRedis();
  if (r) r.set(ONLINE_PREFIX + Number(userId), '1', 'EX', 90).catch(() => {});
}

function markRedisOffline(userId) {
  const r = getRedis();
  if (r) r.del(ONLINE_PREFIX + Number(userId)).catch(() => {});
}

async function getRedisOnlineUserIds() {
  const r = getRedis();
  if (!r) return [];
  const ids = [];
  let cursor = '0';
  try {
    do {
      const [next, keys] = await r.scan(cursor, 'MATCH', ONLINE_PREFIX + '*', 'COUNT', 100);
      for (const key of keys) {
        const id = Number(key.slice(ONLINE_PREFIX.length));
        if (Number.isFinite(id) && id > 0) ids.push(id);
      }
      cursor = next;
    } while (cursor !== '0');
  } catch {}
  return ids;
}

async function closeDb() {
  if (sqlite) { try { sqlite.close(); } catch {} sqlite = null; }
  await Promise.allSettled([
    redis ? redis.quit() : Promise.resolve(),
    subscriber ? subscriber.quit() : Promise.resolve(),
  ]);
  redis = null;
  subscriber = null;
}

module.exports = {
  INSTANCE_ID,
  EVENT_CHANNEL,
  BROADCAST_CHANNEL,
  DB_PATH,
  REDIS_HOST,
  REDIS_PORT,
  getSqlite,
  query,
  initDb,
  initRedis,
  closeDb,
  getRedis,
  redisReady,
  setRedisEventHandler,
  publishEvent,
  getCachedSession,
  cacheSession,
  deleteSession,
  deleteUserSessions,
  markRedisOnline,
  markRedisOffline,
  getRedisOnlineUserIds,
};
