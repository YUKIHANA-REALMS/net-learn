use crate::db::{now_iso, Db};
use async_trait::async_trait;
use axum::extract::ws::Message;
use axum::extract::{FromRequest, FromRequestParts, Request};
use axum::http::request::Parts;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{DateTime, Duration, Utc};
use rand::RngCore;
use redis::aio::MultiplexedConnection;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration as StdDuration;
use tokio::sync::mpsc::UnboundedSender;

pub const EVENT_CHANNEL: &str = "netlearn:events";
pub const BROADCAST_CHANNEL: &str = "netlearn:broadcast";
pub const SESSION_PREFIX: &str = "netlearn:sess:";
pub const USER_SESSIONS_PREFIX: &str = "netlearn:user_sess:";
pub const ONLINE_PREFIX: &str = "netlearn:online:";

// ---------- JSON helpers ----------

pub fn js_string(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Array(_)) => "[object Array]".to_string(),
        Some(Value::Object(_)) => "[object Object]".to_string(),
    }
}

pub fn js_id(v: Option<&Value>) -> Option<i64> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::Bool(b)) => Some(if *b { 1 } else { 0 }),
        Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                return None;
            }
            t.parse::<i64>().ok().or_else(|| t.parse::<f64>().ok().map(|f| f as i64))
        }
        _ => None,
    }
}

pub fn js_f64(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::Bool(b)) => Some(if *b { 1.0 } else { 0.0 }),
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => {
            let t = s.trim();
            if t.is_empty() {
                None
            } else {
                t.parse::<f64>().ok()
            }
        }
        _ => None,
    }
}

pub fn sanitize_str(raw: &str, max: usize) -> String {
    raw.replace('\0', "").trim().chars().take(max).collect()
}

pub fn sanitize(v: Option<&Value>, max: usize) -> String {
    sanitize_str(&js_string(v), max)
}

pub fn body_str(body: &Value, key: &str) -> String {
    js_string(body.get(key))
}
pub fn body_i64(body: &Value, key: &str) -> Option<i64> {
    js_id(body.get(key))
}
pub fn body_f64(body: &Value, key: &str) -> Option<f64> {
    js_f64(body.get(key))
}

pub fn field_str(row: &Value, key: &str) -> String {
    js_string(row.get(key))
}
pub fn field_opt_str(row: &Value, key: &str) -> Option<String> {
    match row.get(key) {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Null) | None => None,
        Some(v) => Some(js_string(Some(v))),
    }
}
pub fn field_i64(row: &Value, key: &str) -> i64 {
    js_id(row.get(key)).unwrap_or(0)
}
pub fn field_bool(row: &Value, key: &str) -> bool {
    match row.get(key) {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        Some(Value::String(s)) => !s.is_empty() && s != "0" && s != "false",
        _ => false,
    }
}

// ---------- API errors ----------

#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
    pub extra: Option<serde_json::Map<String, Value>>,
}

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self { status, message: message.into(), extra: None }
    }
    pub fn bad(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }
    pub fn unauthorized() -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "Unauthorized")
    }
    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, message)
    }
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
    pub fn with_extra(mut self, key: &str, value: Value) -> Self {
        let map = self.extra.get_or_insert_with(serde_json::Map::new);
        map.insert(key.to_string(), value);
        self
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut obj = serde_json::Map::new();
        obj.insert("error".to_string(), Value::String(self.message));
        if let Some(extra) = self.extra {
            for (k, v) in extra {
                obj.insert(k, v);
            }
        }
        (self.status, Json(Value::Object(obj))).into_response()
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self {
        eprintln!("[sqlite] {e}");
        ApiError::internal("Server error.")
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(e: serde_json::Error) -> Self {
        eprintln!("[json] {e}");
        ApiError::internal("Server error.")
    }
}

// ---------- JSON body extractor ----------

pub struct JsonBody(pub Value);

#[async_trait]
impl<S> FromRequest<S> for JsonBody
where
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let bytes = axum::body::Bytes::from_request(req, state)
            .await
            .map_err(|_| ApiError::bad("Invalid request body."))?;
        if bytes.is_empty() {
            return Ok(JsonBody(json!({})));
        }
        if bytes.len() > 1024 * 1024 {
            return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large."));
        }
        let val: Value = serde_json::from_slice(&bytes).map_err(|_| ApiError::bad("Invalid JSON."))?;
        Ok(JsonBody(if val.is_object() { val } else { json!({}) }))
    }
}

// ---------- Application state ----------

pub struct Hub {
    sockets: Mutex<HashMap<i64, HashMap<u64, UnboundedSender<Message>>>>,
    next_conn: AtomicU64,
}

impl Hub {
    fn new() -> Self {
        Self { sockets: Mutex::new(HashMap::new()), next_conn: AtomicU64::new(1) }
    }

    pub fn register(&self, user_id: i64, sender: UnboundedSender<Message>) -> u64 {
        let conn_id = self.next_conn.fetch_add(1, Ordering::Relaxed);
        let mut guard = self.sockets.lock().unwrap();
        guard.entry(user_id).or_default().insert(conn_id, sender);
        conn_id
    }

    pub fn unregister(&self, user_id: i64, conn_id: u64) -> bool {
        let mut guard = self.sockets.lock().unwrap();
        let mut empty = false;
        if let Some(map) = guard.get_mut(&user_id) {
            map.remove(&conn_id);
            if map.is_empty() {
                guard.remove(&user_id);
                empty = true;
            }
        }
        empty
    }

    pub fn send_to_users(&self, user_ids: &[i64], data: &Value) {
        let payload = match serde_json::to_string(data) {
            Ok(p) => p,
            Err(_) => return,
        };
        let guard = self.sockets.lock().unwrap();
        for uid in user_ids {
            if let Some(map) = guard.get(uid) {
                for sender in map.values() {
                    let _ = sender.send(Message::Text(payload.clone()));
                }
            }
        }
    }

    pub fn send_to_all(&self, data: &Value) {
        let payload = match serde_json::to_string(data) {
            Ok(p) => p,
            Err(_) => return,
        };
        let guard = self.sockets.lock().unwrap();
        for map in guard.values() {
            for sender in map.values() {
                let _ = sender.send(Message::Text(payload.clone()));
            }
        }
    }

    pub fn local_online_ids(&self) -> Vec<i64> {
        let guard = self.sockets.lock().unwrap();
        guard.keys().copied().collect()
    }
}

pub struct RedisManager {
    pub url: String,
    conn: tokio::sync::Mutex<Option<MultiplexedConnection>>,
    ready: AtomicBool,
    error_logged: AtomicBool,
}

impl RedisManager {
    pub fn new(host: &str, port: u16) -> Self {
        Self {
            url: format!("redis://{host}:{port}/"),
            conn: tokio::sync::Mutex::new(None),
            ready: AtomicBool::new(false),
            error_logged: AtomicBool::new(false),
        }
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::Relaxed)
    }

    async fn get_conn(&self) -> Option<MultiplexedConnection> {
        self.conn.lock().await.clone()
    }

    async fn try_connect(&self) -> Result<MultiplexedConnection, String> {
        let client = redis::Client::open(self.url.clone()).map_err(|e| e.to_string())?;
        let conn = tokio::time::timeout(StdDuration::from_secs(3), client.get_multiplexed_async_connection())
            .await
            .map_err(|_| "redis connect timeout".to_string())?
            .map_err(|e| e.to_string())?;
        *self.conn.lock().await = Some(conn.clone());
        self.ready.store(true, Ordering::Relaxed);
        Ok(conn)
    }

    pub async fn connection_loop(state: AppState) {
        let r = state.redis();
        match r.try_connect().await {
            Ok(_) => {
                println!("[redis] connected (sessions cache, presence, pub/sub)");
                r.error_logged.store(false, Ordering::Relaxed);
            }
            Err(_) => {
                if !r.error_logged.swap(true, Ordering::Relaxed) {
                    eprintln!("[redis] unavailable; using SQLite + local realtime fallback");
                }
            }
        }
        loop {
            tokio::time::sleep(StdDuration::from_secs(3)).await;
            if r.is_ready() {
                let ping_ok = match r.get_conn().await {
                    Some(mut c) => tokio::time::timeout(
                        StdDuration::from_secs(2),
                        redis::cmd("PING").query_async::<_, String>(&mut c),
                    )
                    .await
                    .map(|res| res.is_ok())
                    .unwrap_or(false),
                    None => false,
                };
                if !ping_ok {
                    *r.conn.lock().await = None;
                    r.ready.store(false, Ordering::Relaxed);
                }
            }
            if !r.is_ready() {
                match r.try_connect().await {
                    Ok(_) => {
                        println!("[redis] connected (sessions cache, presence, pub/sub)");
                        r.error_logged.store(false, Ordering::Relaxed);
                    }
                    Err(_) => {
                        if !r.error_logged.swap(true, Ordering::Relaxed) {
                            eprintln!("[redis] unavailable; using SQLite + local realtime fallback");
                        }
                    }
                }
            }
        }
    }

    pub async fn cmd<T: redis::FromRedisValue>(&self, cmd: &redis::Cmd) -> Option<T> {
        let mut conn = self.get_conn().await?;
        match tokio::time::timeout(StdDuration::from_secs(2), cmd.query_async::<_, T>(&mut conn)).await {
            Ok(Ok(v)) => Some(v),
            _ => None,
        }
    }

    pub async fn get_cached_session(&self, token: &str) -> Option<(i64, String)> {
        let mut cmd = redis::cmd("GET");
        cmd.arg(format!("{SESSION_PREFIX}{token}"));
        let raw: Option<String> = self.cmd(&cmd).await?;
        let val: Value = serde_json::from_str(&raw?).ok()?;
        let uid = field_i64(&val, "user_id");
        let expires = field_str(&val, "expires_at");
        if uid > 0 && !expires.is_empty() {
            Some((uid, expires))
        } else {
            None
        }
    }

    pub async fn cache_session(&self, token: &str, user_id: i64, expires_at: &str) {
        let expires_dt = DateTime::parse_from_rfc3339(expires_at).ok();
        let ttl = match expires_dt {
            Some(dt) => {
                let ms = (dt.with_timezone(&Utc) - Utc::now()).num_milliseconds();
                (ms as f64 / 1000.0).ceil() as i64
            }
            None => 0,
        };
        if ttl <= 0 {
            return;
        }
        let payload = json!({"user_id": user_id, "expires_at": expires_at}).to_string();
        let mut set = redis::cmd("SET");
        set.arg(format!("{SESSION_PREFIX}{token}")).arg(payload).arg("EX").arg(ttl);
        self.cmd::<()>(&set).await;
        let mut sadd = redis::cmd("SADD");
        sadd.arg(format!("{USER_SESSIONS_PREFIX}{user_id}")).arg(token);
        self.cmd::<i64>(&sadd).await;
    }

    pub async fn delete_session(&self, token: &str, user_id: Option<i64>) {
        let mut del = redis::cmd("DEL");
        del.arg(format!("{SESSION_PREFIX}{token}"));
        self.cmd::<i64>(&del).await;
        if let Some(uid) = user_id {
            let mut srem = redis::cmd("SREM");
            srem.arg(format!("{USER_SESSIONS_PREFIX}{uid}")).arg(token);
            self.cmd::<i64>(&srem).await;
        }
    }

    pub async fn delete_user_sessions(&self, user_id: i64) {
        let mut smembers = redis::cmd("SMEMBERS");
        smembers.arg(format!("{USER_SESSIONS_PREFIX}{user_id}"));
        let tokens: Vec<String> = match self.cmd(&smembers).await {
            Some(t) => t,
            None => return,
        };
        if !tokens.is_empty() {
            let mut del = redis::cmd("DEL");
            for t in &tokens {
                del.arg(format!("{SESSION_PREFIX}{t}"));
            }
            self.cmd::<i64>(&del).await;
        }
        let mut del_set = redis::cmd("DEL");
        del_set.arg(format!("{USER_SESSIONS_PREFIX}{user_id}"));
        self.cmd::<i64>(&del_set).await;
    }

    pub async fn publish(&self, channel: &str, payload: &str) {
        let mut pubcmd = redis::cmd("PUBLISH");
        pubcmd.arg(channel).arg(payload);
        self.cmd::<i64>(&pubcmd).await;
    }

    pub async fn mark_online(&self, user_id: i64) {
        let mut c = redis::cmd("SET");
        c.arg(format!("{ONLINE_PREFIX}{user_id}")).arg("1").arg("EX").arg(90);
        self.cmd::<()>(&c).await;
    }

    pub async fn mark_offline(&self, user_id: i64) {
        let mut c = redis::cmd("DEL");
        c.arg(format!("{ONLINE_PREFIX}{user_id}"));
        self.cmd::<i64>(&c).await;
    }

    pub async fn get_redis_online_ids(&self) -> Vec<i64> {
        let mut ids = Vec::new();
        let mut cursor = "0".to_string();
        loop {
            let mut c = redis::cmd("SCAN");
            c.arg(&cursor).arg("MATCH").arg(format!("{ONLINE_PREFIX}*")).arg("COUNT").arg(100);
            let res: Option<(String, Vec<String>)> = self.cmd(&c).await;
            let (next, keys) = match res {
                Some(v) => v,
                None => break,
            };
            for key in keys {
                if let Some(id_str) = key.strip_prefix(ONLINE_PREFIX) {
                    if let Ok(id) = id_str.parse::<i64>() {
                        if id > 0 {
                            ids.push(id);
                        }
                    }
                }
            }
            cursor = next;
            if cursor == "0" {
                break;
            }
        }
        ids
    }
}

pub struct Inner {
    pub db: Db,
    pub redis: RedisManager,
    pub hub: Hub,
    pub instance_id: String,
    pub public_dir: PathBuf,
    pub uploads_dir: PathBuf,
    pub port: u16,
}

#[derive(Clone)]
pub struct AppState(pub Arc<Inner>);

impl AppState {
    pub fn new(db: Db, redis: RedisManager, public_dir: PathBuf, uploads_dir: PathBuf, port: u16) -> Self {
        let mut bytes = [0u8; 8];
        rand::thread_rng().fill_bytes(&mut bytes);
        let instance_id = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        Self(Arc::new(Inner {
            db,
            redis,
            hub: Hub::new(),
            instance_id,
            public_dir,
            uploads_dir,
            port,
        }))
    }

    pub fn db(&self) -> &Db {
        &self.0.db
    }
    pub fn redis(&self) -> &RedisManager {
        &self.0.redis
    }
    pub fn hub(&self) -> &Hub {
        &self.0.hub
    }
}

// ---------- Users / sessions ----------

#[derive(Clone, Debug)]
pub struct User {
    pub id: i64,
    pub username: String,
    pub nickname: String,
    pub password_hash: String,
    pub pronouns: String,
    pub bio: String,
    pub pfp_url: String,
    pub banner_url: String,
    pub theme_pref: String,
    pub status_text: String,
    pub last_seen: Option<String>,
    pub is_deleted: bool,
    pub token: String,
    pub expires_at: String,
}

pub fn user_from_row(row: &Value, token: &str, expires_at: &str) -> User {
    User {
        id: field_i64(row, "id"),
        username: field_str(row, "username"),
        nickname: field_str(row, "nickname"),
        password_hash: field_str(row, "password_hash"),
        pronouns: field_str(row, "pronouns"),
        bio: field_str(row, "bio"),
        pfp_url: field_str(row, "pfp_url"),
        banner_url: field_str(row, "banner_url"),
        theme_pref: {
            let t = field_str(row, "theme_pref");
            if t.is_empty() { "dark".to_string() } else { t }
        },
        status_text: field_str(row, "status_text"),
        last_seen: field_opt_str(row, "last_seen"),
        is_deleted: field_bool(row, "is_deleted"),
        token: token.to_string(),
        expires_at: expires_at.to_string(),
    }
}

pub fn safe_user(u: &User) -> Value {
    let deleted = u.is_deleted;
    json!({
        "id": u.id,
        "username": if deleted { "deleted_user".to_string() } else { u.username.clone() },
        "nickname": if deleted { "Unknown user".to_string() } else { u.nickname.clone() },
        "pronouns": if deleted { String::new() } else { u.pronouns.clone() },
        "bio": if deleted { String::new() } else { u.bio.clone() },
        "pfp_url": if deleted { String::new() } else { u.pfp_url.clone() },
        "banner_url": if deleted { String::new() } else { u.banner_url.clone() },
        "theme_pref": if u.theme_pref.is_empty() { "dark" } else { &u.theme_pref },
        "status_text": if deleted { String::new() } else { u.status_text.clone() },
        "last_seen": u.last_seen,
        "is_deleted": deleted,
    })
}

pub fn public_profile_row(row: &Value) -> Value {
    let deleted = field_bool(row, "is_deleted");
    json!({
        "id": field_i64(row, "id"),
        "username": if deleted { "deleted_user".to_string() } else { field_str(row, "username") },
        "nickname": if deleted { "Unknown user".to_string() } else { field_str(row, "nickname") },
        "pronouns": if deleted { String::new() } else { field_str(row, "pronouns") },
        "bio": if deleted { String::new() } else { field_str(row, "bio") },
        "status_text": if deleted { String::new() } else { field_str(row, "status_text") },
        "pfp_url": if deleted { String::new() } else { field_str(row, "pfp_url") },
        "banner_url": if deleted { String::new() } else { field_str(row, "banner_url") },
        "last_seen": row.get("last_seen").cloned().unwrap_or(Value::Null),
        "is_deleted": deleted,
    })
}

pub fn follow_summary(row: &Value) -> Value {
    let username = field_str(row, "username");
    let nickname = field_str(row, "nickname");
    let is_deleted = field_bool(row, "is_deleted");
    json!({
        "id": field_i64(row, "id"),
        "username": if username.is_empty() { "user".to_string() } else { username },
        "nickname": if nickname.is_empty() { "User".to_string() } else { nickname },
        "pfp_url": field_str(row, "pfp_url"),
        "status_text": field_str(row, "status_text"),
        "last_seen": row.get("last_seen").cloned().unwrap_or(Value::Null),
        "is_deleted": is_deleted,
    })
}

fn mint_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn now_plus_days(days: i64) -> String {
    (Utc::now() + Duration::days(days)).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

pub async fn get_session(state: &AppState, token: &str) -> Option<User> {
    if token.is_empty() {
        return None;
    }
    // Fast path: Redis session cache.
    if let Some((uid, expires_at)) = state.redis().get_cached_session(token).await {
        if expires_at > now_iso() {
            let rows = state
                .db()
                .query(
                    "SELECT u.id, u.username, u.nickname, u.password_hash, u.pronouns, u.bio, u.pfp_url, u.banner_url, u.theme_pref, u.status_text, u.last_seen, u.is_deleted, u.created_at FROM users u WHERE u.id=$1",
                    &[crate::db::i(uid)],
                )
                .ok()?;
            let row = rows.first()?;
            if field_bool(row, "is_deleted") {
                return None;
            }
            return Some(user_from_row(row, token, &expires_at));
        }
        state.redis().delete_session(token, Some(uid)).await;
    }

    let rows = state
        .db()
        .query(
            "SELECT u.id, u.username, u.nickname, u.password_hash, u.pronouns, u.bio, u.pfp_url, u.banner_url, u.theme_pref, u.status_text, u.last_seen, u.is_deleted, u.created_at, s.expires_at AS _expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=$1 AND s.expires_at > NOW()",
            &[crate::db::s(token)],
        )
        .ok()?;
    let row = rows.first()?;
    if field_bool(row, "is_deleted") {
        return None;
    }
    let expires_at = field_str(row, "_expires_at");
    let user = user_from_row(row, token, &expires_at);
    state.redis().cache_session(token, user.id, &expires_at).await;
    Some(user)
}

pub async fn create_session(state: &AppState, user_id: i64) -> Result<String, ApiError> {
    let token = mint_token();
    let expires = now_plus_days(7);
    state.db().execute(
        "INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)",
        &[crate::db::s(&token), crate::db::i(user_id), crate::db::s(&expires)],
    )?;
    state.redis().cache_session(&token, user_id, &expires).await;
    Ok(token)
}

pub struct AuthUser {
    pub user: User,
    pub token: String,
}

#[async_trait]
impl FromRequestParts<AppState> for AuthUser {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let header = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        let mut token = header.strip_prefix("Bearer ").unwrap_or("").to_string();
        if token.is_empty() {
            if let Some(q) = parts.uri.query() {
                for (k, v) in form_urlencoded::parse(q.as_bytes()) {
                    if k == "token" {
                        token = v.to_string();
                        break;
                    }
                }
            }
        }
        let user = get_session(state, &token)
            .await
            .ok_or_else(ApiError::unauthorized)?;
        Ok(AuthUser { user, token })
    }
}

// ---------- Realtime helpers ----------

pub async fn emit_to_users(state: &AppState, user_ids: &[i64], data: Value) {
    let mut seen = HashSet::new();
    let ids: Vec<i64> = user_ids.iter().copied().filter(|id| seen.insert(*id)).collect();
    state.hub().send_to_users(&ids, &data);
    let event = json!({
        "origin": state.0.instance_id,
        "targets": ids,
        "data": data,
    });
    if let Ok(payload) = serde_json::to_string(&event) {
        state.redis().publish(EVENT_CHANNEL, &payload).await;
    }
}

pub async fn broadcast_presence(state: &AppState, user_id: i64, online: bool, last_seen: &str) {
    let data = json!({
        "type": "presence",
        "user_id": user_id,
        "online": online,
        "last_seen": last_seen,
    });
    state.hub().send_to_all(&data);
    let event = json!({
        "origin": state.0.instance_id,
        "data": data,
    });
    if let Ok(payload) = serde_json::to_string(&event) {
        state.redis().publish(BROADCAST_CHANNEL, &payload).await;
    }
}

pub async fn get_online_user_ids(state: &AppState) -> Vec<i64> {
    let mut ids: HashSet<i64> = state.hub().local_online_ids().into_iter().collect();
    for id in state.redis().get_redis_online_ids().await {
        ids.insert(id);
    }
    ids.into_iter().collect()
}

pub fn handle_pubsub_message(state: &AppState, channel: &str, raw: &str) {
    let msg: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    if field_str(&msg, "origin") == state.0.instance_id {
        return;
    }
    if channel == EVENT_CHANNEL {
        if let Some(targets) = msg.get("targets").and_then(|v| v.as_array()) {
            let ids: Vec<i64> = targets.iter().filter_map(|v| js_id(Some(v))).collect();
            if let Some(data) = msg.get("data") {
                state.hub().send_to_users(&ids, data);
            }
        }
    } else if channel == BROADCAST_CHANNEL {
        if let Some(data) = msg.get("data") {
            state.hub().send_to_all(data);
        }
    }
}

pub async fn run_pubsub_listener(state: AppState) {
    loop {
        match subscribe_once(&state).await {
            Ok(()) => {}
            Err(_) => {}
        }
        tokio::time::sleep(StdDuration::from_secs(2)).await;
    }
}

async fn subscribe_once(state: &AppState) -> Result<(), String> {
    let client = redis::Client::open(state.redis().url.clone()).map_err(|e| e.to_string())?;
    let mut pubsub = tokio::time::timeout(StdDuration::from_secs(3), client.get_async_pubsub())
        .await
        .map_err(|_| "pubsub connect timeout".to_string())?
        .map_err(|e| e.to_string())?;
    pubsub
        .subscribe(EVENT_CHANNEL)
        .await
        .map_err(|e| e.to_string())?;
    pubsub
        .subscribe(BROADCAST_CHANNEL)
        .await
        .map_err(|e| e.to_string())?;
    let mut stream = pubsub.on_message();
    use futures_util::StreamExt;
    while let Some(msg) = stream.next().await {
        let channel = msg.get_channel_name().to_string();
        let payload: String = msg.get_payload().map_err(|e| e.to_string())?;
        handle_pubsub_message(state, &channel, &payload);
    }
    Err("pubsub stream ended".to_string())
}

// ---------- Password helpers ----------

pub async fn hash_password(password: String) -> Result<String, ApiError> {
    tokio::task::spawn_blocking(move || bcrypt::hash(password, 10))
        .await
        .map_err(|_| ApiError::internal("Server error."))?
        .map_err(|_| ApiError::internal("Server error."))
}

pub async fn verify_password(password: String, hash: String) -> bool {
    tokio::task::spawn_blocking(move || bcrypt::verify(password, &hash).unwrap_or(false))
        .await
        .unwrap_or(false)
}

pub fn random_filename(original_name: &str) -> String {
    let ext = std::path::Path::new(original_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_lowercase()))
        .unwrap_or_default();
    let ext: String = ext.chars().take(12).collect();
    let mut bytes = [0u8; 6];
    rand::thread_rng().fill_bytes(&mut bytes);
    let rand_hex = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{ms}-{rand_hex}{ext}")
}
