use crate::db::{self, s};
use crate::state::*;
use axum::extract::Query;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/auth/register", post(register))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(me))
        .route("/api/auth/recovery-questions", get(recovery_questions))
        .route("/api/auth/recover-login", post(recover_login))
}

async fn register(
    axum::extract::State(state): axum::extract::State<AppState>,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let username = sanitize(body.get("username"), 32).to_lowercase();
    let nickname = sanitize(body.get("nickname"), 50);
    let password = body_str(&body, "password");
    let questions = body
        .get("questions")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    if !(3..=32).contains(&username.len())
        || !username
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
    {
        return Err(ApiError::bad(
            "Username must be 3-32 chars: letters, numbers, underscore.",
        ));
    }
    if nickname.chars().count() < 2 {
        return Err(ApiError::bad("Nickname must be at least 2 characters."));
    }
    if password.chars().count() < 6 {
        return Err(ApiError::bad("Password must be at least 6 characters."));
    }

    let mut clean_q: Vec<(String, String)> = Vec::new();
    for q in questions {
        let qq = sanitize(q.get("question"), 120);
        let aa = sanitize(q.get("answer"), 120);
        if !qq.is_empty() && !aa.is_empty() {
            clean_q.push((qq, aa));
        }
    }
    if clean_q.len() < 2 {
        return Err(ApiError::bad(
            "Provide at least 2 recovery questions and answers.",
        ));
    }

    let exists = state
        .db()
        .query("SELECT id FROM users WHERE username=$1", &[s(&username)])?;
    if !exists.is_empty() {
        return Err(ApiError::new(
            axum::http::StatusCode::CONFLICT,
            "Username already taken.",
        ));
    }

    let password_hash = hash_password(password).await?;
    let user_id = state.db().insert(
        "INSERT INTO users (username, nickname, password_hash) VALUES ($1,$2,$3)",
        &[s(&username), s(&nickname), s(&password_hash)],
    )?;
    let rows = state
        .db()
        .query("SELECT * FROM users WHERE id=$1", &[db::i(user_id)])?;
    let row = rows.first().ok_or_else(|| ApiError::internal("Server error."))?;
    for (qq, aa) in clean_q {
        let answer_hash = hash_password(aa.to_lowercase()).await?;
        state.db().execute(
            "INSERT INTO recovery_answers (user_id, question, answer_hash) VALUES ($1,$2,$3)",
            &[db::i(user_id), s(&qq), s(&answer_hash)],
        )?;
    }
    let token = create_session(&state, user_id).await?;
    let user = user_from_row(row, &token, "");
    Ok(Json(json!({ "token": token, "user": safe_user(&user) })))
}

async fn login(
    axum::extract::State(state): axum::extract::State<AppState>,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let username = sanitize(body.get("username"), 32).to_lowercase();
    let password = body_str(&body, "password");
    let rows = state
        .db()
        .query("SELECT * FROM users WHERE username=$1", &[s(&username)])?;
    let row = match rows.first() {
        Some(r) => r,
        None => return Err(ApiError::new(axum::http::StatusCode::UNAUTHORIZED, "Invalid username or password.")),
    };
    let password_hash = field_str(row, "password_hash");
    if !verify_password(password, password_hash).await {
        return Err(ApiError::new(
            axum::http::StatusCode::UNAUTHORIZED,
            "Invalid username or password.",
        ));
    }
    if field_bool(row, "is_deleted") {
        return Err(ApiError::forbidden("This account has been deleted."));
    }
    let user_id = field_i64(row, "id");
    let token = create_session(&state, user_id).await?;
    let user = user_from_row(row, &token, "");
    Ok(Json(json!({ "token": token, "user": safe_user(&user) })))
}

async fn logout(
    axum::extract::State(state): axum::extract::State<AppState>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    state
        .db()
        .execute("DELETE FROM sessions WHERE id=$1", &[s(&auth.token)])?;
    state
        .redis()
        .delete_session(&auth.token, Some(auth.user.id))
        .await;
    Ok(Json(json!({ "ok": true })))
}

async fn me(auth: AuthUser) -> Json<Value> {
    Json(json!({ "user": safe_user(&auth.user) }))
}

async fn recovery_questions(
    axum::extract::State(state): axum::extract::State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    let username = params
        .get("username")
        .map(|u| sanitize_str(u, 32).to_lowercase())
        .unwrap_or_default();
    if username.is_empty() {
        return Err(ApiError::bad("Username required."));
    }
    let rows = state.db().query(
        "SELECT ra.id, ra.question FROM recovery_answers ra JOIN users u ON u.id=ra.user_id WHERE u.username=$1 ORDER BY ra.id",
        &[s(&username)],
    )?;
    let questions: Vec<Value> = rows
        .iter()
        .map(|r| json!({ "id": field_i64(r, "id"), "question": field_str(r, "question") }))
        .collect();
    Ok(Json(json!({ "questions": questions })))
}

async fn recover_login(
    axum::extract::State(state): axum::extract::State<AppState>,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let username = sanitize(body.get("username"), 32).to_lowercase();
    let answers = body
        .get("answers")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let new_password = body_str(&body, "newPassword");
    if new_password.chars().count() < 6 {
        return Err(ApiError::bad(
            "New password must be at least 6 characters.",
        ));
    }
    let rows = state
        .db()
        .query("SELECT * FROM users WHERE username=$1", &[s(&username)])?;
    let row = match rows.first() {
        Some(r) if !field_bool(r, "is_deleted") => r,
        _ => return Err(ApiError::bad("Recovery failed. Check your details.")),
    };
    let user_id = field_i64(row, "id");
    let q = state.db().query(
        "SELECT id, answer_hash FROM recovery_answers WHERE user_id=$1 ORDER BY id",
        &[db::i(user_id)],
    )?;
    if q.len() < 2 {
        return Err(ApiError::bad("Recovery not available."));
    }
    let mut matched = 0usize;
    for ans in &answers {
        let id = js_id(ans.get("id"));
        let value = sanitize(ans.get("answer"), 120).to_lowercase();
        if value.is_empty() {
            continue;
        }
        if let Some(qrow) = q.iter().find(|r| js_id(r.get("id")) == id) {
            let hash = field_str(qrow, "answer_hash");
            if verify_password(value, hash).await {
                matched += 1;
            }
        }
    }
    if matched < std::cmp::min(2, q.len()) {
        return Err(ApiError::bad("Recovery answers did not match."));
    }
    let password_hash = hash_password(new_password).await?;
    state.db().execute(
        "UPDATE users SET password_hash=$1 WHERE id=$2",
        &[s(&password_hash), db::i(user_id)],
    )?;
    state
        .db()
        .execute("DELETE FROM sessions WHERE user_id=$1", &[db::i(user_id)])?;
    state.redis().delete_user_sessions(user_id).await;
    let token = create_session(&state, user_id).await?;
    let user = user_from_row(row, &token, "");
    Ok(Json(json!({
        "token": token,
        "user": safe_user(&user),
        "message": "Password updated.",
    })))
}
