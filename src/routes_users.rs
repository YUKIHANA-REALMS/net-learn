use crate::db::{self, i, null, now_iso, s};
use crate::helpers::*;
use crate::state::*;
use axum::extract::{Path, Query, Request, State};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use rusqlite::types::Value as SqlValue;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/users/me", get(me_get).put(me_put))
        .route("/api/users/me/avatar", post(upload_avatar))
        .route("/api/users/me/banner", post(upload_banner))
        .route("/api/users/me/password", put(change_password))
        .route("/api/users/me/delete", post(delete_account))
        .route("/api/users/search", get(search_users))
        .route("/api/users/:id/profile", get(profile))
        .route("/api/users/:id/follows", get(follow_list))
        .route("/api/users/:id/block", post(block))
        .route("/api/users/:id/unblock", post(unblock))
        .route("/api/blocks", get(list_blocks))
        .route("/api/reports", post(create_report))
        .route("/api/friends", get(friends))
        .route("/api/follows/requests", get(follow_requests))
        .route("/api/follows/:id/request", post(follow_request))
        .route("/api/follows/:id/accept", post(follow_accept))
        .route("/api/follows/:id/ignore", post(follow_ignore))
        .route("/api/follows/:id/unfollow", post(follow_unfollow))
}

fn opt_id(v: Option<&Value>) -> SqlValue {
    match js_id(v) {
        Some(n) if n != 0 => i(n),
        _ => null(),
    }
}

async fn me_get(auth: AuthUser) -> Json<Value> {
    Json(json!({ "user": safe_user(&auth.user) }))
}

async fn me_put(
    State(state): State<AppState>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let nickname = {
        let n = sanitize(body.get("nickname"), 50);
        if n.is_empty() {
            auth.user.nickname.clone()
        } else {
            n
        }
    };
    let pronouns = sanitize(body.get("pronouns"), 50);
    let bio = sanitize(body.get("bio"), 280);
    let status_text = sanitize(body.get("status_text"), 100);
    let theme_pref = match body.get("theme_pref").and_then(|v| v.as_str()) {
        Some("dark") => "dark".to_string(),
        Some("light") => "light".to_string(),
        _ => {
            if auth.user.theme_pref.is_empty() {
                "dark".to_string()
            } else {
                auth.user.theme_pref.clone()
            }
        }
    };
    state.db().execute(
        "UPDATE users SET nickname=$1, pronouns=$2, bio=$3, status_text=$4, theme_pref=$5 WHERE id=$6",
        &[
            s(&nickname),
            s(&pronouns),
            s(&bio),
            s(&status_text),
            s(&theme_pref),
            i(auth.user.id),
        ],
    )?;
    let rows = state
        .db()
        .query("SELECT * FROM users WHERE id=$1", &[i(auth.user.id)])?;
    let row = rows.first().ok_or_else(|| ApiError::internal("Server error."))?;
    let user = user_from_row(row, &auth.user.token, "");
    Ok(Json(json!({ "user": safe_user(&user) })))
}

async fn handle_image_upload(
    state: &AppState,
    auth: &AuthUser,
    req: Request,
    field: &str,
    column: &str,
) -> Result<Json<Value>, ApiError> {
    let data = parse_request(state, req).await?;
    let file = match data.file(field) {
        Some(f) => f,
        None => return Err(ApiError::bad("No file uploaded.")),
    };
    validate_image(file)?;
    let filename = save_upload(state, file)?;
    let url = format!("/uploads/{filename}");
    state.db().execute(
        &format!("UPDATE users SET {column}=$1 WHERE id=$2"),
        &[s(&url), i(auth.user.id)],
    )?;
    let rows = state
        .db()
        .query("SELECT * FROM users WHERE id=$1", &[i(auth.user.id)])?;
    let row = rows.first().ok_or_else(|| ApiError::internal("Server error."))?;
    let user = user_from_row(row, &auth.user.token, "");
    Ok(Json(json!({ "user": safe_user(&user) })))
}

async fn upload_avatar(
    State(state): State<AppState>,
    auth: AuthUser,
    req: Request,
) -> Result<Json<Value>, ApiError> {
    handle_image_upload(&state, &auth, req, "avatar", "pfp_url").await
}

async fn upload_banner(
    State(state): State<AppState>,
    auth: AuthUser,
    req: Request,
) -> Result<Json<Value>, ApiError> {
    handle_image_upload(&state, &auth, req, "banner", "banner_url").await
}

async fn change_password(
    State(state): State<AppState>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let current_password = body_str(&body, "currentPassword");
    let new_password = body_str(&body, "newPassword");
    if new_password.chars().count() < 6 {
        return Err(ApiError::bad("New password must be at least 6 characters."));
    }
    if !verify_password(current_password, auth.user.password_hash.clone()).await {
        return Err(ApiError::bad("Current password is incorrect."));
    }
    let hash = hash_password(new_password).await?;
    state.db().execute(
        "UPDATE users SET password_hash=$1 WHERE id=$2",
        &[s(&hash), i(auth.user.id)],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn delete_account(
    State(state): State<AppState>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let answers = body
        .get("answers")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let q = state.db().query(
        "SELECT id, answer_hash FROM recovery_answers WHERE user_id=$1 ORDER BY id",
        &[i(auth.user.id)],
    )?;
    if q.len() < 2 {
        return Err(ApiError::bad(
            "Recovery questions are not set for this account.",
        ));
    }
    let mut given: HashMap<i64, String> = HashMap::new();
    for ans in &answers {
        if let Some(id) = js_id(ans.get("id")) {
            let value = sanitize(ans.get("answer"), 120).to_lowercase();
            if !value.is_empty() {
                given.insert(id, value);
            }
        }
    }
    for row in &q {
        let id = field_i64(row, "id");
        let hash = field_str(row, "answer_hash");
        let value = match given.get(&id) {
            Some(v) => v.clone(),
            None => {
                return Err(ApiError::bad(
                    "Recovery answers did not match. Account was not deleted.",
                ))
            }
        };
        if !verify_password(value, hash).await {
            return Err(ApiError::bad(
                "Recovery answers did not match. Account was not deleted.",
            ));
        }
    }

    remove_upload_file(&state, &auth.user.pfp_url);
    remove_upload_file(&state, &auth.user.banner_url);
    state.db().execute(
        "UPDATE users SET is_deleted=true, nickname='Unknown user', username=$1, pronouns='', bio='', pfp_url='', banner_url='', status_text='', password_hash='deleted', last_seen=NOW() WHERE id=$2",
        &[s(format!("deleted_{}", auth.user.id)), i(auth.user.id)],
    )?;
    state.db().execute(
        "DELETE FROM sessions WHERE user_id=$1",
        &[i(auth.user.id)],
    )?;
    state.redis().delete_user_sessions(auth.user.id).await;
    state.db().execute(
        "DELETE FROM recovery_answers WHERE user_id=$1",
        &[i(auth.user.id)],
    )?;
    state.db().execute(
        "DELETE FROM follows WHERE follower_id=$1 OR followed_id=$1",
        &[i(auth.user.id)],
    )?;
    emit_to_users(&state, &[auth.user.id], json!({ "type": "force_logout" })).await;
    broadcast_presence(&state, auth.user.id, false, &now_iso()).await;
    Ok(Json(json!({ "ok": true })))
}

async fn follow_relation(
    state: &AppState,
    me_id: i64,
    other_id: i64,
) -> Result<Value, ApiError> {
    let rows = state.db().query(
        "SELECT follower_id, followed_id, status FROM follows WHERE (follower_id=$1 AND followed_id=$2) OR (follower_id=$2 AND followed_id=$1)",
        &[i(me_id), i(other_id)],
    )?;
    let mut i_follow = "none".to_string();
    let mut they_follow = "none".to_string();
    for row in &rows {
        if field_i64(row, "follower_id") == me_id {
            i_follow = field_str(row, "status");
        } else {
            they_follow = field_str(row, "status");
        }
    }
    Ok(json!({ "iFollow": i_follow, "theyFollow": they_follow }))
}

async fn follow_counts(state: &AppState, user_id: i64) -> Result<(i64, i64), ApiError> {
    let rows = state.db().query(
        "SELECT (SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.follower_id AND u.is_deleted=FALSE WHERE f.followed_id=$1 AND f.status='accepted') AS followers_count, (SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.followed_id AND u.is_deleted=FALSE WHERE f.follower_id=$1 AND f.status='accepted') AS following_count",
        &[i(user_id)],
    )?;
    let row = rows.first();
    let followers = row.map(|r| field_i64(r, "followers_count")).unwrap_or(0);
    let following = row.map(|r| field_i64(r, "following_count")).unwrap_or(0);
    Ok((followers, following))
}

async fn friends(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let rows = state.db().query(
        "SELECT DISTINCT u.id, u.username, u.nickname, u.pfp_url, u.status_text, u.last_seen, u.is_deleted FROM follows f JOIN users u ON u.id = CASE WHEN f.follower_id = $1 THEN f.followed_id ELSE f.follower_id END WHERE f.status = 'accepted' AND (f.follower_id = $1 OR f.followed_id = $1) AND u.id <> $1 AND u.is_deleted = FALSE AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = $1 AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = $1))",
        &[i(auth.user.id)],
    )?;
    let online_ids: HashSet<i64> = get_online_user_ids(&state).await.into_iter().collect();
    let mut list: Vec<Value> = rows
        .iter()
        .map(|u| {
            let mut summary = follow_summary(u);
            let online = online_ids.contains(&field_i64(u, "id"));
            if let Some(obj) = summary.as_object_mut() {
                obj.insert("online".to_string(), json!(online));
            }
            summary
        })
        .collect();
    list.sort_by(|a, b| {
        let ao = field_bool(a, "online");
        let bo = field_bool(b, "online");
        if ao != bo {
            return if ao {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
        }
        let an = {
            let n = field_str(a, "nickname");
            if n.is_empty() { field_str(a, "username") } else { n }
        }
        .to_lowercase();
        let bn = {
            let n = field_str(b, "nickname");
            if n.is_empty() { field_str(b, "username") } else { n }
        }
        .to_lowercase();
        an.cmp(&bn)
    });
    Ok(Json(json!({ "friends": list })))
}

async fn follow_requests(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let rows = state.db().query(
        "SELECT u.id, u.username, u.nickname, u.pfp_url, u.status_text, u.last_seen, u.is_deleted, f.created_at FROM follows f JOIN users u ON u.id=f.follower_id WHERE f.followed_id=$1 AND f.status='pending' AND u.is_deleted = FALSE ORDER BY f.created_at DESC",
        &[i(auth.user.id)],
    )?;
    let requests: Vec<Value> = rows
        .iter()
        .map(|x| {
            let mut summary = follow_summary(x);
            if let Some(obj) = summary.as_object_mut() {
                obj.insert(
                    "requested_at".to_string(),
                    x.get("created_at").cloned().unwrap_or(Value::Null),
                );
            }
            summary
        })
        .collect();
    Ok(Json(json!({ "requests": requests })))
}

fn me_summary(user: &User) -> Value {
    follow_summary(&json!({
        "id": user.id,
        "username": user.username,
        "nickname": user.nickname,
        "pfp_url": user.pfp_url,
        "status_text": user.status_text,
        "last_seen": user.last_seen,
        "is_deleted": user.is_deleted,
    }))
}

async fn follow_request(
    State(state): State<AppState>,
    Path(target_id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    if target_id <= 0 || target_id == auth.user.id {
        return Err(ApiError::bad("Invalid user."));
    }
    let target = state.db().query(
        "SELECT id, username, nickname, pfp_url, status_text, last_seen, is_deleted FROM users WHERE id=$1 AND is_deleted = FALSE",
        &[i(target_id)],
    )?;
    if target.is_empty() {
        return Err(ApiError::not_found("User not found."));
    }
    if is_blocked_either(&state, auth.user.id, target_id).await? {
        return Err(ApiError::forbidden("Cannot follow this user."));
    }

    let existing = state.db().query(
        "SELECT status FROM follows WHERE follower_id=$1 AND followed_id=$2",
        &[i(auth.user.id), i(target_id)],
    )?;
    if let Some(row) = existing.first() {
        return Ok(Json(json!({ "ok": true, "status": field_str(row, "status") })));
    }

    let reverse = state.db().query(
        "SELECT status FROM follows WHERE follower_id=$1 AND followed_id=$2",
        &[i(target_id), i(auth.user.id)],
    )?;
    let reverse_status = reverse.first().map(|r| field_str(r, "status"));

    if reverse_status.as_deref() == Some("pending") {
        state.db().execute(
            "UPDATE follows SET status='accepted', updated_at=NOW() WHERE follower_id=$1 AND followed_id=$2",
            &[i(target_id), i(auth.user.id)],
        )?;
        state.db().execute(
            "INSERT INTO follows (follower_id, followed_id, status, updated_at) VALUES ($1,$2,'accepted',NOW()) ON CONFLICT(follower_id, followed_id) DO UPDATE SET status='accepted', updated_at=NOW()",
            &[i(auth.user.id), i(target_id)],
        )?;
        emit_to_users(
            &state,
            &[target_id],
            json!({ "type": "follow_accepted", "user_id": auth.user.id }),
        )
        .await;
        emit_to_users(
            &state,
            &[auth.user.id],
            json!({ "type": "follow_accepted", "user_id": target_id }),
        )
        .await;
        emit_to_users(
            &state,
            &[auth.user.id, target_id],
            json!({ "type": "chats_changed" }),
        )
        .await;
        return Ok(Json(json!({ "ok": true, "status": "accepted" })));
    }

    let status = if reverse_status.as_deref() == Some("accepted") {
        "accepted"
    } else {
        "pending"
    };
    state.db().execute(
        "INSERT INTO follows (follower_id, followed_id, status, updated_at) VALUES ($1,$2,$3,NOW()) ON CONFLICT(follower_id, followed_id) DO UPDATE SET status=excluded.status, updated_at=NOW()",
        &[i(auth.user.id), i(target_id), s(status)],
    )?;
    if status == "accepted" {
        emit_to_users(
            &state,
            &[target_id],
            json!({ "type": "follow_accepted", "user_id": auth.user.id }),
        )
        .await;
        emit_to_users(
            &state,
            &[auth.user.id],
            json!({ "type": "follow_accepted", "user_id": target_id }),
        )
        .await;
        emit_to_users(
            &state,
            &[auth.user.id, target_id],
            json!({ "type": "chats_changed" }),
        )
        .await;
    } else {
        emit_to_users(
            &state,
            &[target_id],
            json!({ "type": "follow_request", "from": me_summary(&auth.user) }),
        )
        .await;
    }
    Ok(Json(json!({ "ok": true, "status": status })))
}

async fn follow_accept(
    State(state): State<AppState>,
    Path(requester_id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    if requester_id == 0 || requester_id == auth.user.id {
        return Err(ApiError::bad("Invalid user."));
    }
    let changed = state.db().execute(
        "UPDATE follows SET status='accepted', updated_at=NOW() WHERE follower_id=$1 AND followed_id=$2 AND status='pending'",
        &[i(requester_id), i(auth.user.id)],
    )?;
    if changed == 0 {
        return Err(ApiError::not_found("Follow request not found."));
    }
    emit_to_users(
        &state,
        &[requester_id],
        json!({ "type": "follow_accepted", "user_id": auth.user.id }),
    )
    .await;
    emit_to_users(
        &state,
        &[auth.user.id],
        json!({ "type": "follow_accepted", "user_id": requester_id }),
    )
    .await;
    Ok(Json(json!({ "ok": true })))
}

async fn follow_ignore(
    State(state): State<AppState>,
    Path(requester_id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    if requester_id == 0 {
        return Err(ApiError::bad("Invalid user."));
    }
    state.db().execute(
        "DELETE FROM follows WHERE follower_id=$1 AND followed_id=$2 AND status='pending'",
        &[i(requester_id), i(auth.user.id)],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn follow_unfollow(
    State(state): State<AppState>,
    Path(target_id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    if target_id == 0 {
        return Err(ApiError::bad("Invalid user."));
    }
    state.db().execute(
        "DELETE FROM follows WHERE follower_id=$1 AND followed_id=$2",
        &[i(auth.user.id), i(target_id)],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn follow_list(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    Query(params): Query<HashMap<String, String>>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let kind = if params.get("type").map(|t| t.as_str()) == Some("following") {
        "following"
    } else {
        "followers"
    };
    if id == 0 {
        return Err(ApiError::bad("Invalid user."));
    }
    if id != auth.user.id && !can_talk(&state, auth.user.id, id).await? {
        return Err(ApiError::forbidden(
            "Follow each other to view this list.",
        ));
    }
    let sql = if kind == "followers" {
        "SELECT u.id, u.username, u.nickname, u.pfp_url, u.status_text, u.last_seen, u.is_deleted FROM follows f JOIN users u ON u.id=f.follower_id WHERE f.followed_id=$1 AND f.status='accepted' AND u.is_deleted=FALSE ORDER BY f.updated_at DESC, u.nickname"
    } else {
        "SELECT u.id, u.username, u.nickname, u.pfp_url, u.status_text, u.last_seen, u.is_deleted FROM follows f JOIN users u ON u.id=f.followed_id WHERE f.follower_id=$1 AND f.status='accepted' AND u.is_deleted=FALSE ORDER BY f.updated_at DESC, u.nickname"
    };
    let rows = state.db().query(sql, &[i(id)])?;
    let users: Vec<Value> = rows.iter().map(follow_summary).collect();
    Ok(Json(json!({ "users": users })))
}

async fn profile(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    if id == 0 {
        return Err(ApiError::bad("Invalid user."));
    }
    let rows = state.db().query(
        "SELECT id, username, nickname, pronouns, bio, status_text, pfp_url, banner_url, last_seen, is_deleted FROM users WHERE id=$1 AND is_deleted = FALSE",
        &[i(id)],
    )?;
    let row = rows
        .first()
        .ok_or_else(|| ApiError::not_found("User not found."))?;
    let relation = if id == auth.user.id {
        json!({ "iFollow": "none", "theyFollow": "none" })
    } else {
        follow_relation(&state, auth.user.id, id).await?
    };
    let (followers_count, following_count) = follow_counts(&state, id).await?;
    let can_view_follows = id == auth.user.id
        || field_str(&relation, "iFollow") == "accepted"
        || field_str(&relation, "theyFollow") == "accepted";
    let mut user = public_profile_row(row);
    if let Some(obj) = user.as_object_mut() {
        obj.insert("followers_count".to_string(), json!(followers_count));
        obj.insert("following_count".to_string(), json!(following_count));
        obj.insert("relation".to_string(), relation);
        obj.insert("can_view_follows".to_string(), json!(can_view_follows));
    }
    Ok(Json(json!({ "user": user })))
}

async fn search_users(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let q = params
        .get("q")
        .map(|v| sanitize_str(v, 32).to_lowercase())
        .unwrap_or_default();
    if q.is_empty() {
        return Ok(Json(json!({ "users": [] })));
    }
    let rows = state.db().query(
        "SELECT id, username, nickname, pfp_url, status_text, last_seen FROM users WHERE (LOWER(username) LIKE $1 OR LOWER(nickname) LIKE $1) AND id <> $2 AND is_deleted = FALSE ORDER BY username LIMIT 20",
        &[s(format!("%{q}%")), i(auth.user.id)],
    )?;
    Ok(Json(json!({ "users": rows })))
}

async fn block(
    State(state): State<AppState>,
    Path(target_id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    if target_id == 0 || target_id == auth.user.id {
        return Err(ApiError::bad("Invalid user."));
    }
    state.db().execute(
        "INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES ($1,$2)",
        &[i(auth.user.id), i(target_id)],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn unblock(
    State(state): State<AppState>,
    Path(target_id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    state.db().execute(
        "DELETE FROM blocks WHERE blocker_id=$1 AND blocked_id=$2",
        &[i(auth.user.id), i(target_id)],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn list_blocks(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let rows = state.db().query(
        "SELECT u.id, u.username, u.nickname, u.pfp_url FROM blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=$1 AND u.is_deleted = FALSE ORDER BY u.username",
        &[i(auth.user.id)],
    )?;
    Ok(Json(json!({ "users": rows })))
}

async fn create_report(
    State(state): State<AppState>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let reported_user_id = opt_id(body.get("reported_user_id"));
    let chat_id = opt_id(body.get("chat_id"));
    let message_id = opt_id(body.get("message_id"));
    let reason = sanitize(body.get("reason"), 1000);
    if reason.is_empty() {
        return Err(ApiError::bad("Reason is required."));
    }
    state.db().execute(
        "INSERT INTO reports (reporter_id, reported_user_id, chat_id, message_id, reason) VALUES ($1,$2,$3,$4,$5)",
        &[
            i(auth.user.id),
            reported_user_id,
            chat_id,
            message_id,
            s(&reason),
        ],
    )?;
    Ok(Json(json!({ "ok": true })))
}

#[allow(dead_code)]
fn _use_db_helpers() -> SqlValue {
    db::null()
}
