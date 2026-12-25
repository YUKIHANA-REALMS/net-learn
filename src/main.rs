mod db;
mod helpers;
mod routes_auth;
mod routes_chats;
mod routes_users;
mod state;
mod ws;

use crate::db::Db;
use crate::state::{AppState, RedisManager};
use axum::extract::DefaultBodyLimit;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::json;
use std::net::SocketAddr;
use std::path::PathBuf;
use tower_http::services::ServeDir;

fn digits_port(raw: Option<&str>, fallback: u16, min: u16) -> u16 {
    let raw = match raw {
        Some(r) if !r.is_empty() => r,
        _ => return fallback,
    };
    let joined: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    if joined.is_empty() {
        return fallback;
    }
    match joined.parse::<u32>() {
        Ok(p) if p >= min as u32 && p < 65536 => p as u16,
        _ => fallback,
    }
}

fn sanitize_redis_host(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "127.0.0.1".to_string()
    } else {
        trimmed.to_string()
    }
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "ok": true }))
}

async fn serve_app(axum::extract::State(state): axum::extract::State<AppState>) -> Response {
    serve_file(&state.0.public_dir.join("app.html")).await
}

async fn serve_index(axum::extract::State(state): axum::extract::State<AppState>) -> Response {
    serve_file(&state.0.public_dir.join("index.html")).await
}

async fn serve_file(path: &std::path::Path) -> Response {
    match tokio::fs::read(path).await {
        Ok(bytes) => {
            let mime = if path.extension().and_then(|e| e.to_str()) == Some("html") {
                "text/html; charset=utf-8"
            } else {
                "application/octet-stream"
            };
            ([(axum::http::header::CONTENT_TYPE, mime)], bytes).into_response()
        }
        Err(_) => (StatusCode::NOT_FOUND, "Not found").into_response(),
    }
}

#[tokio::main]
async fn main() {
    let _ = dotenvy::dotenv();

    let port = digits_port(std::env::var("PORT").ok().as_deref(), 8000, 1024);
    let root = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let db_path = std::env::var("DB_PATH")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(|v| {
            let p = PathBuf::from(v.trim());
            if p.is_absolute() {
                p
            } else {
                root.join(p)
            }
        })
        .unwrap_or_else(|| root.join("data").join("netlearn.sqlite"));

    let redis_host_raw = std::env::var("REDIS_HOST")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| std::env::var("DB_HOST").ok().filter(|v| !v.trim().is_empty()))
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let redis_host = sanitize_redis_host(&redis_host_raw);
    let redis_port_raw = std::env::var("REDIS_PORT")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| std::env::var("DB_PORT").ok().filter(|v| !v.trim().is_empty()));
    let redis_port = digits_port(redis_port_raw.as_deref(), 8001, 1024);

    let public_dir = root.join("public");
    let uploads_dir = public_dir.join("uploads");
    if let Err(e) = std::fs::create_dir_all(&uploads_dir) {
        eprintln!("[startup] could not create uploads dir: {e}");
    }

    let db = match Db::open(&db_path) {
        Ok(db) => db,
        Err(e) => {
            eprintln!("[startup] database init failed: {e}");
            std::process::exit(1);
        }
    };
    let redis = RedisManager::new(&redis_host, redis_port);
    let state = AppState::new(db, redis, public_dir.clone(), uploads_dir, port);

    tokio::spawn(RedisManager::connection_loop(state.clone()));
    tokio::spawn(state::run_pubsub_listener(state.clone()));

    let app = Router::new()
        .merge(routes_auth::router())
        .merge(routes_users::router())
        .merge(routes_chats::router())
        .route("/api/health", get(health))
        .route("/ws", get(ws::ws_handler))
        .route("/", get(serve_index))
        .route("/app", get(serve_app))
        .fallback_service(ServeDir::new(&public_dir))
        .layer(DefaultBodyLimit::max(30 * 1024 * 1024))
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = match tokio::net::TcpListener::bind(addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[startup] bind {addr} failed: {e}");
            std::process::exit(1);
        }
    };
    println!("NetLearn running on http://0.0.0.0:{port}");
    if let Err(e) = axum::serve(listener, app).await {
        eprintln!("[server] error: {e}");
        std::process::exit(1);
    }
}
