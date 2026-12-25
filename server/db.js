const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');

const DB_HOST = process.env.DB_HOST || '127.0.0.1';
const DB_PORT = Number(process.env.DB_PORT || 8001);
const DB_NAME = process.env.DB_NAME || 'netlearn';
const DB_USER = process.env.DB_USER || 'netlearn';
const DB_PASSWORD = process.env.DB_PASSWORD || 'netlearn_password_change_me';

let pool;

function getPool() {
  if (!pool) {
    pool = mysql.createPool({
      host: DB_HOST,
      port: DB_PORT,
      database: DB_NAME,
      user: DB_USER,
      password: DB_PASSWORD,
      waitForConnections: true,
      connectionLimit: 10,
      namedPlaceholders: false,
      multipleStatements: true,
      timezone: 'Z',
      dateStrings: false,
      charset: 'utf8mb4',
    });
  }
  return pool;
}

function convertPlaceholders(text, params) {
  // Convert Postgres-style $1, $2... to MySQL ? placeholders.
  // Also handle "= ANY($n::type)" / "IN ($n)" patterns with array params.
  let sql = String(text);

  // Replace "= ANY($n::int[])" / "= ANY($n)" with a marker so we can expand arrays.
  sql = sql.replace(/=\s*ANY\s*\(\s*\$(\d+)(?:::[a-zA-Z\[\]]+)?\s*\)/gi, (_, n) => `IN (__ANY_${n}__)`);
  // Also handle IN ($n) where param may be an array
  sql = sql.replace(/\bIN\s*\(\s*\$(\d+)\s*\)/gi, (_, n) => `IN (__ANY_${n}__)`);

  // Replace ::timestamptz / ::int / other pg casts
  sql = sql.replace(/::timestamptz/gi, '');
  sql = sql.replace(/::int\[\]/gi, '');
  sql = sql.replace(/::int/gi, '');
  sql = sql.replace(/::text/gi, '');
  sql = sql.replace(/::varchar/gi, '');

  // ILIKE -> LIKE (MySQL/MariaDB default collation is case-insensitive)
  sql = sql.replace(/\bILIKE\b/gi, 'LIKE');

  // INTERVAL '7 days' -> INTERVAL 7 DAY (just in case)
  sql = sql.replace(/INTERVAL\s+'(\d+)\s+days?'/gi, 'INTERVAL $1 DAY');

  const outParams = [];

  sql = sql.replace(/__ANY_(\d+)__|\$(\d+)/g, (match, anyN, nStr) => {
    const idx = Number(anyN || nStr) - 1;
    if (idx < 0 || idx >= params.length) throw new Error(`Missing SQL parameter $${idx + 1}`);
    const val = params[idx];
    if (anyN) {
      // Array expansion for IN (...)
      if (Array.isArray(val)) {
        if (val.length === 0) return 'NULL'; // IN (NULL) is always false/unknown, safe for empty set
        for (const v of val) outParams.push(v);
        return val.map(() => '?').join(', ');
      }
      // Single value fallback
      outParams.push(val);
      return '?';
    }
    outParams.push(val);
    return '?';
  });

  return { sql, params: outParams };
}

async function query(text, params = []) {
  const p = getPool();
  const { sql, params: outParams } = convertPlaceholders(text, params);
  // Use query() (not execute/prepared) for compatibility with dynamic IN lists and portability.
  const [result] = await p.query(sql, outParams);

  if (Array.isArray(result)) {
    return { rows: result, rowCount: result.length, insertId: null };
  }

  return {
    rows: [],
    rowCount: Number(result.affectedRows || 0),
    insertId: result.insertId != null ? Number(result.insertId) : null,
    affectedRows: Number(result.affectedRows || 0),
    changedRows: Number(result.changedRows || 0),
  };
}

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const p = getPool();
  // Split on semicolons at end of lines/statements.
  const statements = schema
    .split(/;\s*\n/)
    .map(s => s.trim())
    .filter(s => s && !s.startsWith('--') && s !== ';');

  for (const stmt of statements) {
    try {
      await p.query(stmt);
    } catch (err) {
      const msg = String(err && (err.message || err.sqlMessage || ''));
      const code = String(err && err.code || '');
      // Ignore "already exists / duplicate" errors for migration-friendly reruns.
      if (/Duplicate column|Duplicate key name|already exists|check that column\/key exists/i.test(msg)) continue;
      if (code === 'ER_DUP_FIELDNAME' || code === 'ER_DUP_KEYNAME' || code === 'ER_TABLE_EXISTS_ERROR') continue;
      // MariaDB may throw different wording for duplicate index
      if (/ER_DUP_KEYNAME/i.test(code) || /ER_CANT_DROP_FIELD_OR_KEY/i.test(code)) continue;
      throw err;
    }
  }
}

async function closeDb() {
  if (pool) { await pool.end(); pool = null; }
}

module.exports = { getPool, query, initDb, closeDb };
