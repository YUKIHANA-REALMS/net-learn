use chrono::Utc;
use rusqlite::functions::FunctionFlags;
use rusqlite::types::Value as SqlValue;
use rusqlite::{params_from_iter, Connection};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

pub fn now_iso() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

pub struct Db {
    conn: Mutex<Connection>,
    pub path: PathBuf,
}

fn sql_value_to_json(v: SqlValue) -> Value {
    match v {
        SqlValue::Null => Value::Null,
        SqlValue::Integer(n) => json!(n),
        SqlValue::Real(f) => json!(f),
        SqlValue::Text(s) => Value::String(s),
        SqlValue::Blob(b) => Value::String(String::from_utf8_lossy(&b).to_string()),
    }
}

pub fn value_to_sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(if *b { 1 } else { 0 }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                SqlValue::Integer(i)
            } else if let Some(u) = n.as_u64() {
                SqlValue::Integer(u as i64)
            } else {
                SqlValue::Real(n.as_f64().unwrap_or(0.0))
            }
        }
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

pub fn s(v: impl Into<String>) -> SqlValue {
    SqlValue::Text(v.into())
}
pub fn i(v: i64) -> SqlValue {
    SqlValue::Integer(v)
}
pub fn null() -> SqlValue {
    SqlValue::Null
}

impl Db {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("create db dir: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("open sqlite: {e}"))?;
        if conn.pragma_update(None, "journal_mode", "WAL").is_err() {
            let _ = conn.pragma_update(None, "journal_mode", "DELETE");
        }
        let _ = conn.pragma_update(None, "foreign_keys", "ON");
        let _ = conn.busy_timeout(Duration::from_millis(5000));
        let _ = conn.pragma_update(None, "synchronous", "NORMAL");

        conn.create_scalar_function(
            "NOW",
            0,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            |_ctx| Ok(now_iso()),
        )
        .map_err(|e| format!("register NOW(): {e}"))?;

        let schema = include_str!("../schema.sql");
        conn.execute_batch(schema)
            .map_err(|e| format!("apply schema: {e}"))?;

        ensure_column(&conn, "users", "last_seen", "TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))")?;
        ensure_column(&conn, "users", "is_deleted", "INTEGER NOT NULL DEFAULT 0")?;
        ensure_column(&conn, "messages", "kind", "VARCHAR(20) NOT NULL DEFAULT 'text'")?;
        ensure_column(&conn, "messages", "attachment_url", "TEXT NOT NULL DEFAULT ''")?;
        ensure_column(&conn, "messages", "attachment_name", "TEXT NOT NULL DEFAULT ''")?;
        ensure_column(&conn, "messages", "attachment_mime", "TEXT NOT NULL DEFAULT ''")?;
        ensure_column(&conn, "messages", "attachment_size", "INTEGER NOT NULL DEFAULT 0")?;

        Ok(Self {
            conn: Mutex::new(conn),
            path: path.to_path_buf(),
        })
    }

    pub fn query(&self, sql: &str, params: &[SqlValue]) -> Result<Vec<Value>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(sql)?;
        let col_names: Vec<String> = stmt.column_names().iter().map(|c| c.to_string()).collect();
        let mut rows = stmt.query(params_from_iter(params.iter()))?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut map = Map::new();
            for (idx, name) in col_names.iter().enumerate() {
                let val: SqlValue = row.get(idx)?;
                map.insert(name.clone(), sql_value_to_json(val));
            }
            out.push(Value::Object(map));
        }
        Ok(out)
    }

    pub fn query_one(&self, sql: &str, params: &[SqlValue]) -> Result<Option<Value>, rusqlite::Error> {
        Ok(self.query(sql, params)?.into_iter().next())
    }

    pub fn execute(&self, sql: &str, params: &[SqlValue]) -> Result<usize, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute(sql, params_from_iter(params.iter()))
    }

    pub fn insert(&self, sql: &str, params: &[SqlValue]) -> Result<i64, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute(sql, params_from_iter(params.iter()))?;
        Ok(conn.last_insert_rowid())
    }

    pub fn batch(&self, sql: &str) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(sql)
    }

    pub fn _path(&self) -> &PathBuf {
        &self.path
    }
}

fn ensure_column(conn: &Connection, table: &str, column: &str, definition: &str) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| format!("pragma {table}: {e}"))?;
    let names: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("pragma query {table}: {e}"))?
        .filter_map(|r| r.ok())
        .collect();
    if !names.iter().any(|n| n == column) {
        conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {column} {definition}"), [])
            .map_err(|e| format!("add column {table}.{column}: {e}"))?;
    }
    Ok(())
}
