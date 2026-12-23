const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const pool = new Pool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 8001),
  database: process.env.DB_NAME || 'netlearn',
  user: process.env.DB_USER || 'netlearn',
  password: process.env.DB_PASSWORD || 'netlearn_password_change_me',
});

async function query(text, params) {
  return pool.query(text, params);
}

async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(schema);
}

module.exports = { pool, query, initDb };
