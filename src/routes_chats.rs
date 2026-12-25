use crate::db::{i, null, s};
use crate::helpers::*;
use crate::state::*;
use axum::extract::{Path, Query, Request, State};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use rusqlite::types::Value as SqlValue;
use serde_json::{json, Value};
use std::collections::HashMap;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/chats", get(list_chats))
        .route("/api/chats/dm", post(create_dm))
        .route("/api/chats/group", post(create_group))
        .route("/api/chats/:id", get(get_chat))
        .route("/api/chats/:id/messages", get(get_messages).post(send_message))
        .route("/api/chats/:id/clear", post(clear_chat))
        .route("/api/chats/:id/lock", post(lock_chat))
        .route("/api/chats/:id/unlock", post(unlock_chat))
        .route("/api/chats/:id/remove-lock", post(remove_lock))
        .route("/api/chats/:id/settings", put(chat_settings))
        .route("/api/chats/:id/wallpaper", post(chat_wallpaper))
        .route(
            "/api/messages/:id",
            put(edit_message).delete(delete_message),
        )
        .route("/api/messages/:id/pin", post(pin_message))
        .route("/api/messages/:id/reactions", post(react_message))
}

async fn list_chats_for_user(state: &AppState, user_id: i64) -> Result<Vec<Value>, ApiError> {
    let mut rows = state.db().query(
        "SELECT c.id, c.type, c.name, c.created_at, cm.cleared_at, (cm.pin_hash IS NOT NULL) AS locked, cm.chat_theme, cm.chat_wallpaper, cm.nickname_override, (SELECT COUNT(*) FROM messages m LEFT JOIN read_state rs ON rs.chat_id=c.id AND rs.user_id=$1 WHERE m.chat_id=c.id AND m.deleted=FALSE AND m.id > COALESCE(rs.last_read_message_id,0) AND (cm.cleared_at IS NULL OR m.created_at > cm.cleared_at) AND m.user_id <> $1) AS unread_count FROM chats c JOIN chat_members cm ON cm.chat_id=c.id WHERE cm.user_id=$1 AND (c.type='group' OR EXISTS (SELECT 1 FROM chat_members cm3 JOIN follows f ON f.status='accepted' AND ((f.follower_id=$1 AND f.followed_id=cm3.user_id) OR (f.followed_id=$1 AND f.follower_id=cm3.user_id)) WHERE cm3.chat_id=c.id AND cm3.user_id<>$1)) ORDER BY COALESCE((SELECT MAX(created_at) FROM messages WHERE chat_id=c.id), c.created_at) DESC",
        &[i(user_id)],
    )?;
    for chat in &mut rows {
        let chat_id = field_i64(chat, "id");
        let other = state.db().query(
            "SELECT u.id, CASE WHEN u.is_deleted THEN 'deleted_user' ELSE u.username END AS username, CASE WHEN u.is_deleted THEN 'Unknown user' ELSE u.nickname END AS nickname, CASE WHEN u.is_deleted THEN '' ELSE u.pfp_url END AS pfp_url, CASE WHEN u.is_deleted THEN '' ELSE u.status_text END AS status_text, u.last_seen, u.is_deleted FROM chat_members cm2 JOIN users u ON u.id=cm2.user_id WHERE cm2.chat_id=$1 AND cm2.user_id <> $2 LIMIT 1",
            &[i(chat_id), i(user_id)],
        )?;
        let last = state.db().query(
            "SELECT id, content, kind, attachment_name, created_at, user_id, deleted FROM messages WHERE chat_id=$1 ORDER BY created_at DESC, id DESC LIMIT 1",
            &[i(chat_id)],
        )?;
        let unread = field_i64(chat, "unread_count");
        let locked = field_bool(chat, "locked");
        if let Some(obj) = chat.as_object_mut() {
            obj.insert(
                "other_user".to_string(),
                other.into_iter().next().unwrap_or(Value::Null),
            );
            obj.insert(
                "last_message".to_string(),
                last.into_iter().next().unwrap_or(Value::Null),
            );
            obj.insert("unread_count".to_string(), json!(unread));
            obj.insert("locked".to_string(), json!(locked));
        }
    }
    Ok(rows)
}

async fn list_chats(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let chats = list_chats_for_user(&state, auth.user.id).await?;
    Ok(Json(json!({ "chats": chats })))
}

async fn create_dm(
    State(state): State<AppState>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let target_id = js_id(body.get("user_id")).unwrap_or(0);
    if target_id == 0 || target_id == auth.user.id {
        return Err(ApiError::bad("Invalid user."));
    }
    let target = state.db().query(
        "SELECT id FROM users WHERE id=$1 AND is_deleted = FALSE",
        &[i(target_id)],
    )?;
    if target.is_empty() {
        return Err(ApiError::not_found("User not found."));
    }
    if is_blocked_either(&state, auth.user.id, target_id).await? {
        return Err(ApiError::forbidden("Cannot start chat with this user."));
    }
    if !can_talk(&state, auth.user.id, target_id).await? {
        return Err(ApiError::forbidden(
            "Follow this user and wait for them to accept before messaging.",
        ));
    }
    let existing = state.db().query(
        "SELECT c.id FROM chats c JOIN chat_members a ON a.chat_id=c.id AND a.user_id=$1 JOIN chat_members b ON b.chat_id=c.id AND b.user_id=$2 WHERE c.type='dm' LIMIT 1",
        &[i(auth.user.id), i(target_id)],
    )?;
    if let Some(row) = existing.first() {
        return Ok(Json(json!({ "chat_id": field_i64(row, "id"), "existing": true })));
    }
    let chat_id = state.db().insert(
        "INSERT INTO chats (type, created_by) VALUES ('dm', $1)",
        &[i(auth.user.id)],
    )?;
    state.db().execute(
        "INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'member'), ($1,$3,'member')",
        &[i(chat_id), i(auth.user.id), i(target_id)],
    )?;
    state.db().execute(
        "INSERT OR IGNORE INTO read_state (chat_id, user_id) VALUES ($1,$2), ($1,$3)",
        &[i(chat_id), i(auth.user.id), i(target_id)],
    )?;
    emit_to_users(
        &state,
        &[auth.user.id, target_id],
        json!({ "type": "chats_changed" }),
    )
    .await;
    Ok(Json(json!({ "chat_id": chat_id, "existing": false })))
}

async fn create_group(
    State(state): State<AppState>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let name = sanitize(body.get("name"), 80);
    let mut member_ids: Vec<i64> = Vec::new();
    if let Some(arr) = body.get("member_ids").and_then(|v| v.as_array()) {
        for v in arr {
            if let Some(n) = js_id(Some(v)) {
                if n != 0 && n != auth.user.id && !member_ids.contains(&n) {
                    member_ids.push(n);
                }
            }
        }
    }
    if name.chars().count() < 2 {
        return Err(ApiError::bad("Group name is required."));
    }
    if member_ids.is_empty() {
        return Err(ApiError::bad("Pick at least one member."));
    }
    let chat_id = state.db().insert(
        "INSERT INTO chats (type, name, created_by) VALUES ('group', $1, $2)",
        &[s(&name), i(auth.user.id)],
    )?;
    state.db().execute(
        "INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'owner')",
        &[i(chat_id), i(auth.user.id)],
    )?;
    state.db().execute(
        "INSERT OR IGNORE INTO read_state (chat_id, user_id) VALUES ($1,$2)",
        &[i(chat_id), i(auth.user.id)],
    )?;
    let mut added = 0;
    for id in member_ids {
        let exists = state
            .db()
            .query(
                "SELECT id FROM users WHERE id=$1 AND is_deleted = FALSE",
                &[i(id)],
            )?;
        if !exists.is_empty() && can_talk(&state, auth.user.id, id).await? {
            state.db().execute(
                "INSERT OR IGNORE INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'member')",
                &[i(chat_id), i(id)],
            )?;
            state.db().execute(
                "INSERT OR IGNORE INTO read_state (chat_id, user_id) VALUES ($1,$2)",
                &[i(chat_id), i(id)],
            )?;
            added += 1;
        }
    }
    if added == 0 {
        return Err(ApiError::forbidden(
            "Follow each other and get accepted before creating a group.",
        ));
    }
    let members = get_chat_member_ids(&state, chat_id).await?;
    emit_to_users(&state, &members, json!({ "type": "chats_changed" })).await;
    Ok(Json(json!({ "chat_id": chat_id })))
}

async fn get_chat(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    let c = state
        .db()
        .query("SELECT * FROM chats WHERE id=$1", &[i(chat_id)])?;
    let mut chat = c.into_iter().next().unwrap_or_else(|| json!({}));
    let members = state.db().query(
        "SELECT u.id, CASE WHEN u.is_deleted THEN 'deleted_user' ELSE u.username END AS username, CASE WHEN u.is_deleted THEN 'Unknown user' ELSE u.nickname END AS nickname, CASE WHEN u.is_deleted THEN '' ELSE u.pfp_url END AS pfp_url, CASE WHEN u.is_deleted THEN '' ELSE u.status_text END AS status_text, u.last_seen, u.is_deleted, cm.role, cm.nickname_override FROM chat_members cm JOIN users u ON u.id=cm.user_id WHERE cm.chat_id=$1 ORDER BY u.nickname",
        &[i(chat_id)],
    )?;
    let locked = !field_is_null(&m, "pin_hash");
    let chat_theme = field_str_or(&m, "chat_theme", "dark");
    let chat_wallpaper = field_str(&m, "chat_wallpaper");
    let nickname_override = field_str(&m, "nickname_override");
    let cleared_at = m.get("cleared_at").cloned().unwrap_or(Value::Null);
    if let Some(obj) = chat.as_object_mut() {
        obj.insert("locked".to_string(), json!(locked));
        obj.insert("chat_theme".to_string(), json!(chat_theme));
        obj.insert("chat_wallpaper".to_string(), json!(chat_wallpaper));
        obj.insert("nickname_override".to_string(), json!(nickname_override));
        obj.insert("cleared_at".to_string(), cleared_at);
    }
    Ok(Json(json!({ "chat": chat, "members": members })))
}

async fn get_messages(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    Query(params): Query<HashMap<String, String>>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    let chat_row = state
        .db()
        .query("SELECT type FROM chats WHERE id=$1", &[i(chat_id)])?;
    if let Some(row) = chat_row.first() {
        if field_str(row, "type") == "dm" {
            let other = state.db().query(
                "SELECT user_id FROM chat_members WHERE chat_id=$1 AND user_id<>$2 LIMIT 1",
                &[i(chat_id), i(auth.user.id)],
            )?;
            if let Some(o) = other.first() {
                if !can_talk(&state, auth.user.id, field_i64(o, "user_id")).await? {
                    return Err(ApiError::forbidden("Follow each other to view this chat."));
                }
            }
        }
    }
    if !field_is_null(&m, "pin_hash") {
        let pin = params.get("pin").cloned().unwrap_or_default();
        let hash = field_str(&m, "pin_hash");
        let ok = !pin.is_empty() && verify_password(pin, hash).await;
        if !ok {
            return Err(ApiError::forbidden("Chat is locked.").with_extra("locked", json!(true)));
        }
    }
    let limit_raw = params
        .get("limit")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(100.0);
    let limit = if limit_raw.is_nan() {
        100.0
    } else {
        limit_raw.min(200.0)
    } as i64;
    let before = params
        .get("before")
        .and_then(|v| v.parse::<i64>().ok());

    let mut sql = String::from(
        "SELECT msg.id, msg.chat_id, msg.user_id, msg.content, msg.kind, msg.attachment_url, msg.attachment_name, msg.attachment_mime, msg.attachment_size, msg.reply_to, msg.created_at, msg.edited_at, msg.deleted, msg.pinned, u.username, u.nickname, u.pfp_url, u.is_deleted, rm.content AS reply_content, rm.kind AS reply_kind, rm.attachment_name AS reply_attachment_name, ru.nickname AS reply_nickname FROM messages msg JOIN users u ON u.id=msg.user_id LEFT JOIN messages rm ON rm.id=msg.reply_to LEFT JOIN users ru ON ru.id=rm.user_id WHERE msg.chat_id=$1 AND ($2 IS NULL OR msg.created_at > $2)",
    );
    let cleared = crate::db::value_to_sql(&m.get("cleared_at").cloned().unwrap_or(Value::Null));
    let mut qparams: Vec<SqlValue> = vec![i(chat_id), cleared];
    if let Some(b) = before {
        sql.push_str(" AND msg.id < $3");
        qparams.push(i(b));
        sql.push_str(" ORDER BY msg.id DESC LIMIT $4");
        qparams.push(i(limit));
    } else {
        sql.push_str(" ORDER BY msg.id DESC LIMIT $3");
        qparams.push(i(limit));
    }
    let mut msgs = state.db().query(&sql, &qparams)?;
    msgs.reverse();

    let ids: Vec<i64> = msgs.iter().map(|x| field_i64(x, "id")).collect();
    let mut by_msg: HashMap<i64, Vec<Value>> = HashMap::new();
    if !ids.is_empty() {
        let placeholders: Vec<String> = (0..ids.len()).map(|idx| format!("${}", idx + 2)).collect();
        let sql = format!(
            "SELECT message_id, emoji, COUNT(*) as count, MAX(user_id = $1) as mine FROM reactions WHERE message_id IN ({}) GROUP BY message_id, emoji ORDER BY emoji ASC",
            placeholders.join(",")
        );
        let mut rp: Vec<SqlValue> = vec![i(auth.user.id)];
        for id in &ids {
            rp.push(i(*id));
        }
        let reactions = state.db().query(&sql, &rp)?;
        for rx in reactions {
            let mid = field_i64(&rx, "message_id");
            by_msg.entry(mid).or_default().push(json!({
                "emoji": field_str(&rx, "emoji"),
                "count": field_i64(&rx, "count"),
                "mine": field_i64(&rx, "mine"),
            }));
        }
    }

    let seen_rows = state.db().query(
        "SELECT m.id as message_id, COUNT(rs.user_id) as seen_count FROM messages m JOIN read_state rs ON rs.chat_id = m.chat_id AND rs.user_id <> m.user_id AND rs.last_read_message_id >= m.id JOIN users u ON u.id = rs.user_id AND u.is_deleted = FALSE WHERE m.chat_id=$1 AND m.user_id=$2 GROUP BY m.id",
        &[i(chat_id), i(auth.user.id)],
    )?;
    let mut seen_map: HashMap<i64, i64> = HashMap::new();
    for row in &seen_rows {
        seen_map.insert(field_i64(row, "message_id"), field_i64(row, "seen_count"));
    }
    for msg in &mut msgs {
        let mid = field_i64(msg, "id");
        let reactions = by_msg.remove(&mid).unwrap_or_default();
        let seen_count = seen_map.get(&mid).copied().unwrap_or(0);
        let author_deleted = field_bool(msg, "is_deleted");
        if let Some(obj) = msg.as_object_mut() {
            obj.insert("reactions".to_string(), Value::Array(reactions));
            obj.insert("seen_count".to_string(), json!(seen_count));
            if author_deleted {
                obj.insert("nickname".to_string(), json!("Unknown user"));
                obj.insert("username".to_string(), json!("deleted_user"));
                obj.insert("pfp_url".to_string(), json!(""));
            }
        }
    }

    let prev_read = state.db().query(
        "SELECT last_read_message_id FROM read_state WHERE chat_id=$1 AND user_id=$2",
        &[i(chat_id), i(auth.user.id)],
    )?;
    let old_max = prev_read
        .first()
        .map(|r| field_i64(r, "last_read_message_id"))
        .unwrap_or(0);
    state.db().execute(
        "INSERT INTO read_state (chat_id, user_id, last_read_message_id) VALUES ($1,$2, COALESCE((SELECT MAX(id) FROM messages WHERE chat_id=$1),0)) ON CONFLICT(chat_id,user_id) DO UPDATE SET last_read_message_id=MAX(read_state.last_read_message_id, excluded.last_read_message_id)",
        &[i(chat_id), i(auth.user.id)],
    )?;
    let cur_read = state.db().query(
        "SELECT last_read_message_id FROM read_state WHERE chat_id=$1 AND user_id=$2",
        &[i(chat_id), i(auth.user.id)],
    )?;
    let cur_max = cur_read
        .first()
        .map(|r| field_i64(r, "last_read_message_id"))
        .unwrap_or(0);
    if cur_max > old_max {
        let members: Vec<i64> = get_chat_member_ids(&state, chat_id)
            .await?
            .into_iter()
            .filter(|id| *id != auth.user.id)
            .collect();
        emit_to_users(
            &state,
            &members,
            json!({ "type": "messages_seen", "chat_id": chat_id, "user_id": auth.user.id }),
        )
        .await;
    }

    Ok(Json(json!({ "messages": msgs, "locked": false })))
}

fn parse_opt_f64(v: &str) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    match v.parse::<f64>() {
        Ok(x) if x.is_finite() => Some(x),
        _ => None,
    }
}

async fn send_message(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    auth: AuthUser,
    req: Request,
) -> Result<Json<Value>, ApiError> {
    let body = parse_request(&state, req).await?;
    let m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    let _ = m;
    let content = sanitize_str(&body.str("content"), 4000);
    let reply_to = js_id(Some(&Value::String(body.str("reply_to")))).filter(|n| *n != 0);
    let kind_input = sanitize_str(&body.str("kind"), 20).to_lowercase();
    let location_lat = parse_opt_f64(&body.str("lat"));
    let location_lng = parse_opt_f64(&body.str("lng"));
    let chat = state
        .db()
        .query("SELECT * FROM chats WHERE id=$1", &[i(chat_id)])?
        .into_iter()
        .next();
    if let Some(chat) = &chat {
        if field_str(chat, "type") == "dm" {
            let other = state.db().query(
                "SELECT user_id FROM chat_members WHERE chat_id=$1 AND user_id<>$2 LIMIT 1",
                &[i(chat_id), i(auth.user.id)],
            )?;
            if let Some(o) = other.first() {
                let other_id = field_i64(o, "user_id");
                if is_blocked_either(&state, auth.user.id, other_id).await? {
                    return Err(ApiError::forbidden("Messaging is unavailable in this chat."));
                }
                if !can_talk(&state, auth.user.id, other_id).await? {
                    return Err(ApiError::forbidden("Follow each other before messaging."));
                }
            }
        }
    }
    if let Some(rid) = reply_to {
        let rr = state.db().query(
            "SELECT id FROM messages WHERE id=$1 AND chat_id=$2",
            &[i(rid), i(chat_id)],
        )?;
        if rr.is_empty() {
            return Err(ApiError::bad("Reply target not found."));
        }
    }

    let mut kind = "text".to_string();
    let mut attachment_url = String::new();
    let mut attachment_name = String::new();
    let mut attachment_mime = String::new();
    let mut attachment_size: i64 = 0;
    let mut final_content = content.clone();

    if let Some(file) = body.file("file") {
        validate_attachment(file)?;
        let filename = save_upload(&state, file)?;
        attachment_url = format!("/uploads/{filename}");
        attachment_name = sanitize_str(&file.original_name, 180);
        attachment_mime = file.mime.clone();
        attachment_size = file.size as i64;
        let mime = attachment_mime.to_lowercase();
        if mime.starts_with("image/") {
            kind = "image".to_string();
        } else if mime.starts_with("video/") {
            kind = "video".to_string();
        } else if mime.starts_with("audio/") {
            kind = if kind_input == "voice" {
                "voice".to_string()
            } else {
                "audio".to_string()
            };
        } else {
            kind = "file".to_string();
        }
    } else if kind_input == "location" {
        let (lat, lng) = match (location_lat, location_lng) {
            (Some(lat), Some(lng)) => (lat, lng),
            _ => return Err(ApiError::bad("Invalid location.")),
        };
        kind = "location".to_string();
        let label = if content.is_empty() {
            "Shared location".to_string()
        } else {
            content.clone()
        };
        final_content = serde_json::to_string(&json!({
            "lat": lat,
            "lng": lng,
            "label": label,
        }))?;
    } else {
        if content.is_empty() {
            return Err(ApiError::bad("Message cannot be empty."));
        }
        kind = "text".to_string();
    }

    let reply_val = match reply_to {
        Some(id) => i(id),
        None => null(),
    };
    let msg_id = state.db().insert(
        "INSERT INTO messages (chat_id, user_id, content, kind, attachment_url, attachment_name, attachment_mime, attachment_size, reply_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        &[
            i(chat_id),
            i(auth.user.id),
            s(&final_content),
            s(&kind),
            s(&attachment_url),
            s(&attachment_name),
            s(&attachment_mime),
            i(attachment_size),
            reply_val,
        ],
    )?;
    let members = get_chat_member_ids(&state, chat_id).await?;
    for uid in members {
        if let Some(payload) = get_message_payload(&state, msg_id, Some(uid)).await? {
            emit_to_users(
                &state,
                &[uid],
                json!({ "type": "message_new", "chat_id": chat_id, "message": payload }),
            )
            .await;
        }
    }
    let mine = get_message_payload(&state, msg_id, Some(auth.user.id)).await?;
    Ok(Json(json!({ "message": mine })))
}

async fn edit_message(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let content = sanitize(body.get("content"), 4000);
    if content.is_empty() {
        return Err(ApiError::bad("Message cannot be empty."));
    }
    let msg = state
        .db()
        .query("SELECT * FROM messages WHERE id=$1", &[i(id)])?
        .into_iter()
        .next();
    let msg = match msg {
        Some(m) if field_i64(&m, "user_id") == auth.user.id => m,
        _ => return Err(ApiError::not_found("Message not found.")),
    };
    if field_bool(&msg, "deleted") {
        return Err(ApiError::bad("Cannot edit deleted message."));
    }
    if field_str(&msg, "kind") != "text" {
        return Err(ApiError::bad("Only text messages can be edited."));
    }
    state.db().execute(
        "UPDATE messages SET content=$1, edited_at=NOW() WHERE id=$2",
        &[s(&content), i(id)],
    )?;
    emit_message_update(&state, id).await?;
    let payload = get_message_payload(&state, id, Some(auth.user.id)).await?;
    Ok(Json(json!({ "message": payload })))
}

async fn delete_message(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let msg = state
        .db()
        .query("SELECT * FROM messages WHERE id=$1", &[i(id)])?
        .into_iter()
        .next();
    match msg {
        Some(m) if field_i64(&m, "user_id") == auth.user.id => {}
        _ => return Err(ApiError::not_found("Message not found.")),
    }
    state.db().execute(
        "UPDATE messages SET deleted=true, content='', attachment_url='', attachment_name='', attachment_mime='', attachment_size=0, edited_at=NOW() WHERE id=$1",
        &[i(id)],
    )?;
    emit_message_update(&state, id).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn pin_message(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let msg = can_access_message(&state, auth.user.id, id)
        .await?
        .ok_or_else(|| ApiError::not_found("Message not found."))?;
    let _ = msg;
    state.db().execute(
        "UPDATE messages SET pinned = NOT pinned WHERE id=$1",
        &[i(id)],
    )?;
    let up = state
        .db()
        .query("SELECT pinned FROM messages WHERE id=$1", &[i(id)])?;
    let pinned = up.first().map(|r| field_bool(r, "pinned")).unwrap_or(false);
    emit_message_update(&state, id).await?;
    Ok(Json(json!({ "ok": true, "pinned": pinned })))
}

async fn react_message(
    State(state): State<AppState>,
    Path(id): Path<i64>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let emoji = sanitize(body.get("emoji"), 16);
    if emoji.is_empty() {
        return Err(ApiError::bad("Emoji required."));
    }
    let msg = can_access_message(&state, auth.user.id, id)
        .await?
        .ok_or_else(|| ApiError::not_found("Message not found."))?;
    let existing = state.db().query(
        "SELECT id FROM reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3",
        &[i(id), i(auth.user.id), s(&emoji)],
    )?;
    if let Some(row) = existing.first() {
        state.db().execute(
            "DELETE FROM reactions WHERE id=$1",
            &[i(field_i64(row, "id"))],
        )?;
    } else {
        state.db().execute(
            "INSERT OR IGNORE INTO reactions (message_id, user_id, emoji) VALUES ($1,$2,$3)",
            &[i(id), i(auth.user.id), s(&emoji)],
        )?;
    }
    let chat_id = field_i64(&msg, "chat_id");
    let members = get_chat_member_ids(&state, chat_id).await?;
    for uid in members {
        let rr = state.db().query(
            "SELECT emoji, COUNT(*) as count, MAX(user_id = $1) as mine FROM reactions WHERE message_id=$2 GROUP BY emoji ORDER BY emoji ASC",
            &[i(uid), i(id)],
        )?;
        emit_to_users(
            &state,
            &[uid],
            json!({
                "type": "reaction_updated",
                "chat_id": chat_id,
                "message_id": id,
                "reactions": rr,
            }),
        )
        .await;
    }
    let rr_mine = state.db().query(
        "SELECT emoji, COUNT(*) as count, MAX(user_id = $1) as mine FROM reactions WHERE message_id=$2 GROUP BY emoji ORDER BY emoji ASC",
        &[i(auth.user.id), i(id)],
    )?;
    Ok(Json(json!({ "reactions": rr_mine })))
}

async fn clear_chat(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    auth: AuthUser,
) -> Result<Json<Value>, ApiError> {
    let _m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    state.db().execute(
        "UPDATE chat_members SET cleared_at=NOW() WHERE chat_id=$1 AND user_id=$2",
        &[i(chat_id), i(auth.user.id)],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn lock_chat(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let pin = body_str(&body, "pin");
    if pin.len() != 4 || !pin.chars().all(|c| c.is_ascii_digit()) {
        return Err(ApiError::bad("PIN must be exactly 4 digits."));
    }
    let _m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    let hash = hash_password(pin).await?;
    state.db().execute(
        "UPDATE chat_members SET pin_hash=$1 WHERE chat_id=$2 AND user_id=$3",
        &[s(&hash), i(chat_id), i(auth.user.id)],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn unlock_chat(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let pin = body_str(&body, "pin");
    let m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    if field_is_null(&m, "pin_hash") {
        return Ok(Json(json!({ "ok": true })));
    }
    let hash = field_str(&m, "pin_hash");
    if !verify_password(pin, hash).await {
        return Err(ApiError::forbidden("Incorrect PIN."));
    }
    Ok(Json(json!({ "ok": true })))
}

async fn remove_lock(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let pin = body_str(&body, "pin");
    let m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    if !field_is_null(&m, "pin_hash") {
        let hash = field_str(&m, "pin_hash");
        if !verify_password(pin, hash).await {
            return Err(ApiError::forbidden("Incorrect PIN."));
        }
    }
    state.db().execute(
        "UPDATE chat_members SET pin_hash=NULL WHERE chat_id=$1 AND user_id=$2",
        &[i(chat_id), i(auth.user.id)],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn chat_settings(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    auth: AuthUser,
    JsonBody(body): JsonBody,
) -> Result<Json<Value>, ApiError> {
    let m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    let theme = match body.get("chat_theme").and_then(|v| v.as_str()) {
        Some(t) if ["dark", "light", "custom"].contains(&t) => t.to_string(),
        _ => field_str_or(&m, "chat_theme", "dark"),
    };
    let wallpaper = if body.get("chat_wallpaper").is_some() {
        sanitize(body.get("chat_wallpaper"), 500)
    } else {
        field_str(&m, "chat_wallpaper")
    };
    let nickname_override = if body.get("nickname_override").is_some() {
        sanitize(body.get("nickname_override"), 50)
    } else {
        field_str(&m, "nickname_override")
    };
    state.db().execute(
        "UPDATE chat_members SET chat_theme=$1, chat_wallpaper=$2, nickname_override=$3 WHERE chat_id=$4 AND user_id=$5",
        &[
            s(&theme),
            s(&wallpaper),
            s(&nickname_override),
            i(chat_id),
            i(auth.user.id),
        ],
    )?;
    Ok(Json(json!({ "ok": true })))
}

async fn chat_wallpaper(
    State(state): State<AppState>,
    Path(chat_id): Path<i64>,
    auth: AuthUser,
    req: Request,
) -> Result<Json<Value>, ApiError> {
    let data = parse_request(&state, req).await?;
    let _m = get_membership(&state, chat_id, auth.user.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Chat not found."))?;
    let file = match data.file("wallpaper") {
        Some(f) => f,
        None => return Err(ApiError::bad("No file uploaded.")),
    };
    validate_image(file)?;
    let filename = save_upload(&state, file)?;
    let url = format!("/uploads/{filename}");
    state.db().execute(
        "UPDATE chat_members SET chat_theme='custom', chat_wallpaper=$1 WHERE chat_id=$2 AND user_id=$3",
        &[s(&url), i(chat_id), i(auth.user.id)],
    )?;
    Ok(Json(json!({ "ok": true, "wallpaper": url })))
}
