use crate::db::i;
use crate::state::*;
use axum::extract::{FromRequest, Multipart, Request};
use axum::http::StatusCode;
use serde_json::{json, Value};
use std::collections::HashMap;

pub async fn get_membership(state: &AppState, chat_id: i64, user_id: i64) -> Result<Option<Value>, ApiError> {
    let rows = state.db().query(
        "SELECT * FROM chat_members WHERE chat_id=$1 AND user_id=$2",
        &[i(chat_id), i(user_id)],
    )?;
    Ok(rows.into_iter().next())
}

pub async fn is_blocked_either(state: &AppState, a: i64, b: i64) -> Result<bool, ApiError> {
    let rows = state.db().query(
        "SELECT 1 FROM blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1) LIMIT 1",
        &[i(a), i(b)],
    )?;
    Ok(!rows.is_empty())
}

pub async fn can_talk(state: &AppState, a: i64, b: i64) -> Result<bool, ApiError> {
    let rows = state.db().query(
        "SELECT 1 FROM follows WHERE status='accepted' AND ((follower_id=$1 AND followed_id=$2) OR (follower_id=$2 AND followed_id=$1)) LIMIT 1",
        &[i(a), i(b)],
    )?;
    Ok(!rows.is_empty())
}

pub async fn get_chat_member_ids(state: &AppState, chat_id: i64) -> Result<Vec<i64>, ApiError> {
    let rows = state.db().query(
        "SELECT user_id FROM chat_members WHERE chat_id=$1",
        &[i(chat_id)],
    )?;
    Ok(rows.iter().map(|r| field_i64(r, "user_id")).collect())
}

pub async fn can_access_message(
    state: &AppState,
    user_id: i64,
    message_id: i64,
) -> Result<Option<Value>, ApiError> {
    let rows = state.db().query(
        "SELECT m.*, cm.user_id as member_id FROM messages m JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=$1 WHERE m.id=$2",
        &[i(user_id), i(message_id)],
    )?;
    Ok(rows.into_iter().next())
}

pub async fn get_message_payload(
    state: &AppState,
    message_id: i64,
    viewer_id: Option<i64>,
) -> Result<Option<Value>, ApiError> {
    let rows = state.db().query(
        "SELECT msg.id, msg.chat_id, msg.user_id, msg.content, msg.kind, msg.attachment_url, msg.attachment_name, msg.attachment_mime, msg.attachment_size, msg.reply_to, msg.created_at, msg.edited_at, msg.deleted, msg.pinned, u.username, u.nickname, u.pfp_url, u.is_deleted, rm.content AS reply_content, rm.kind AS reply_kind, rm.attachment_name AS reply_attachment_name, ru.nickname AS reply_nickname FROM messages msg JOIN users u ON u.id=msg.user_id LEFT JOIN messages rm ON rm.id=msg.reply_to LEFT JOIN users ru ON ru.id=rm.user_id WHERE msg.id=$1",
        &[i(message_id)],
    )?;
    let mut msg = match rows.into_iter().next() {
        Some(m) => m,
        None => return Ok(None),
    };
    let viewer = viewer_id.unwrap_or(0);
    let rr = state.db().query(
        "SELECT emoji, COUNT(*) as count, MAX(user_id = $1) as mine FROM reactions WHERE message_id=$2 GROUP BY emoji ORDER BY COUNT(*) DESC, emoji ASC",
        &[i(viewer), i(message_id)],
    )?;
    let chat_id = field_i64(&msg, "chat_id");
    let user_id = field_i64(&msg, "user_id");
    let seen = state.db().query(
        "SELECT COUNT(*) AS cnt FROM read_state rs JOIN users u ON u.id = rs.user_id AND u.is_deleted = FALSE WHERE rs.chat_id=$1 AND rs.user_id <> $2 AND rs.last_read_message_id >= $3",
        &[i(chat_id), i(user_id), i(message_id)],
    )?;
    let seen_count = seen.first().map(|r| field_i64(r, "cnt")).unwrap_or(0);
    let author_deleted = field_bool(&msg, "is_deleted");
    if let Some(obj) = msg.as_object_mut() {
        obj.insert("reactions".to_string(), Value::Array(rr));
        obj.insert("seen_count".to_string(), json!(seen_count));
        if author_deleted {
            obj.insert("nickname".to_string(), json!("Unknown user"));
            obj.insert("username".to_string(), json!("deleted_user"));
            obj.insert("pfp_url".to_string(), json!(""));
        }
    }
    Ok(Some(msg))
}

pub async fn emit_message_update(state: &AppState, message_id: i64) -> Result<(), ApiError> {
    let base = match get_message_payload(state, message_id, None).await? {
        Some(m) => m,
        None => return Ok(()),
    };
    let chat_id = field_i64(&base, "chat_id");
    let members = get_chat_member_ids(state, chat_id).await?;
    for uid in members {
        let personalized = get_message_payload(state, message_id, Some(uid)).await?;
        if let Some(msg) = personalized {
            emit_to_users(
                state,
                &[uid],
                json!({ "type": "message_updated", "chat_id": chat_id, "message": msg }),
            )
            .await;
        }
    }
    Ok(())
}

// ---------- Uploads / request body parsing ----------

pub struct UploadedFile {
    pub original_name: String,
    pub mime: String,
    pub size: usize,
    pub data: Vec<u8>,
}

pub struct RequestData {
    pub fields: HashMap<String, String>,
    pub files: Vec<(String, UploadedFile)>,
    pub json: Option<Value>,
}

impl RequestData {
    pub fn str(&self, key: &str) -> String {
        if let Some(j) = &self.json {
            js_string(j.get(key))
        } else {
            self.fields.get(key).cloned().unwrap_or_default()
        }
    }

    pub fn has(&self, key: &str) -> bool {
        if let Some(j) = &self.json {
            j.get(key).is_some()
        } else {
            self.fields.contains_key(key)
        }
    }

    pub fn file(&self, name: &str) -> Option<&UploadedFile> {
        self.files
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, f)| f)
    }
}

pub async fn parse_request(
    state: &AppState,
    req: Request,
) -> Result<RequestData, ApiError> {
    let content_type = req
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();

    if content_type.starts_with("multipart/form-data") {
        let mut multipart = Multipart::from_request(req, state)
            .await
            .map_err(|_| ApiError::bad("Invalid upload."))?;
        let mut fields = HashMap::new();
        let mut files = Vec::new();
        while let Some(field) = multipart
            .next_field()
            .await
            .map_err(|_| ApiError::bad("Invalid upload."))?
        {
            let name = field.name().unwrap_or("").to_string();
            let file_name = field.file_name().map(|s| s.to_string());
            let mime = field.content_type().map(|s| s.to_string()).unwrap_or_default();
            if let Some(orig) = file_name {
                let data = field
                    .bytes()
                    .await
                    .map_err(|_| ApiError::bad("File too large (max 25MB for attachments, 8MB for images)."))?;
                files.push((
                    name,
                    UploadedFile {
                        original_name: if orig.is_empty() { "file".to_string() } else { orig },
                        mime,
                        size: data.len(),
                        data: data.to_vec(),
                    },
                ));
            } else {
                let text = field
                    .text()
                    .await
                    .map_err(|_| ApiError::bad("Invalid form field."))?;
                fields.insert(name, text);
            }
        }
        return Ok(RequestData { fields, files, json: None });
    }

    let bytes = axum::body::to_bytes(req.into_body(), 1024 * 1024)
        .await
        .map_err(|_| ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Payload too large."))?;
    if content_type.starts_with("application/x-www-form-urlencoded") {
        let mut fields = HashMap::new();
        for (k, v) in form_urlencoded::parse(&bytes) {
            fields.insert(k.to_string(), v.to_string());
        }
        return Ok(RequestData { fields, files: Vec::new(), json: None });
    }
    if bytes.is_empty() {
        return Ok(RequestData {
            fields: HashMap::new(),
            files: Vec::new(),
            json: Some(json!({})),
        });
    }
    let val: Value = serde_json::from_slice(&bytes).map_err(|_| ApiError::bad("Invalid JSON."))?;
    Ok(RequestData {
        fields: HashMap::new(),
        files: Vec::new(),
        json: Some(if val.is_object() { val } else { json!({}) }),
    })
}

fn is_image_mime(mime: &str) -> bool {
    matches!(
        mime.to_lowercase().as_str(),
        "image/png" | "image/jpeg" | "image/jpg" | "image/gif" | "image/webp"
    )
}

pub fn validate_image(file: &UploadedFile) -> Result<(), ApiError> {
    if !is_image_mime(&file.mime) {
        return Err(ApiError::bad("Only image files are allowed"));
    }
    if file.size > 8 * 1024 * 1024 {
        return Err(ApiError::bad(
            "File too large (max 25MB for attachments, 8MB for images).",
        ));
    }
    Ok(())
}

pub fn validate_attachment(file: &UploadedFile) -> Result<(), ApiError> {
    let mime = file.mime.to_lowercase();
    let blocked = [
        "application/x-msdownload",
        "application/x-sh",
        "application/x-executable",
    ];
    if blocked.contains(&mime.as_str()) {
        return Err(ApiError::bad("Unsupported file type"));
    }
    if file.size > 25 * 1024 * 1024 {
        return Err(ApiError::bad(
            "File too large (max 25MB for attachments, 8MB for images).",
        ));
    }
    Ok(())
}

pub fn save_upload(state: &AppState, file: &UploadedFile) -> Result<String, ApiError> {
    let filename = random_filename(&file.original_name);
    let dest = state.0.uploads_dir.join(&filename);
    std::fs::write(&dest, &file.data).map_err(|e| {
        eprintln!("[upload] write {}: {e}", dest.display());
        ApiError::internal("Server error.")
    })?;
    Ok(filename)
}

pub fn remove_upload_file(state: &AppState, url: &str) {
    if !url.starts_with("/uploads/") {
        return;
    }
    let name = match std::path::Path::new(url).file_name().and_then(|s| s.to_str()) {
        Some(n) => n,
        None => return,
    };
    if name.is_empty() || name.contains("..") {
        return;
    }
    let _ = std::fs::remove_file(state.0.uploads_dir.join(name));
}

// Handler helper for simple JSON bodies (keeps call sites short).
pub async fn json_body(state: &AppState, req: Request) -> Result<Value, ApiError> {
    let data = parse_request(state, req).await?;
    Ok(data.json.unwrap_or_else(|| json!({})))
}

pub fn field_is_null(row: &Value, key: &str) -> bool {
    matches!(row.get(key), None | Some(Value::Null))
}

pub fn field_str_or(row: &Value, key: &str, fallback: &str) -> String {
    let v = field_str(row, key);
    if v.is_empty() {
        fallback.to_string()
    } else {
        v
    }
}
