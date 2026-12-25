use crate::db::{i, now_iso};
use crate::helpers::*;
use crate::state::*;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::mpsc::UnboundedSender;

pub async fn ws_handler(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
    ws: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let token = params.get("token").cloned().unwrap_or_default();
    let user = get_session(&state, &token)
        .await
        .ok_or_else(ApiError::unauthorized)?;
    Ok(ws.on_upgrade(move |socket| handle_socket(state, socket, user)))
}

async fn handle_socket(state: AppState, socket: WebSocket, user: User) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Message>();
    let conn_id = state.hub().register(user.id, tx.clone());
    state.redis().mark_online(user.id).await;

    let online_ids = get_online_user_ids(&state).await;
    let hello = json!({
        "type": "hello",
        "user": safe_user(&user),
        "online_user_ids": online_ids,
    });
    if let Ok(text) = serde_json::to_string(&hello) {
        let _ = sink.send(Message::Text(text)).await;
    }
    broadcast_presence(&state, user.id, true, &now_iso()).await;
    let _ = state
        .db()
        .execute("UPDATE users SET last_seen=NOW() WHERE id=$1", &[i(user.id)]);

    let mut ticker = tokio::time::interval(Duration::from_secs(30));
    ticker.tick().await;

    loop {
        tokio::select! {
            outgoing = rx.recv() => {
                match outgoing {
                    Some(msg) => {
                        if sink.send(msg).await.is_err() { break; }
                    }
                    None => break,
                }
            }
            incoming = stream.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        handle_client_message(&state, &user, &text, &tx).await;
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if sink.send(Message::Pong(payload)).await.is_err() { break; }
                    }
                    Some(Ok(Message::Pong(_))) => {}
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
            _ = ticker.tick() => {
                if sink.send(Message::Ping(Vec::new())).await.is_err() { break; }
                state.redis().mark_online(user.id).await;
            }
        }
    }

    let emptied = state.hub().unregister(user.id, conn_id);
    if emptied {
        state.redis().mark_offline(user.id).await;
        let _ = state
            .db()
            .execute("UPDATE users SET last_seen=NOW() WHERE id=$1", &[i(user.id)]);
        broadcast_presence(&state, user.id, false, &now_iso()).await;
    }
}

async fn handle_client_message(
    state: &AppState,
    user: &User,
    raw: &str,
    tx: &UnboundedSender<Message>,
) {
    let msg: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    let kind = field_str(&msg, "type");
    if kind == "ping" {
        let _ = tx.send(Message::Text(json!({ "type": "pong" }).to_string()));
        return;
    }
    if kind == "typing" {
        let chat_id = js_id(msg.get("chat_id")).unwrap_or(0);
        if get_membership(state, chat_id, user.id).await.ok().flatten().is_none() {
            return;
        }
        let members = match get_chat_member_ids(state, chat_id).await {
            Ok(m) => m,
            Err(_) => return,
        };
        let targets: Vec<i64> = members.into_iter().filter(|id| *id != user.id).collect();
        emit_to_users(
            state,
            &targets,
            json!({
                "type": "typing",
                "chat_id": chat_id,
                "user": { "id": user.id, "nickname": user.nickname },
            }),
        )
        .await;
        return;
    }
    if kind == "mark_read" {
        let chat_id = js_id(msg.get("chat_id")).unwrap_or(0);
        if get_membership(state, chat_id, user.id).await.ok().flatten().is_none() {
            return;
        }
        let prev = state.db().query(
            "SELECT last_read_message_id FROM read_state WHERE chat_id=$1 AND user_id=$2",
            &[i(chat_id), i(user.id)],
        );
        let old_max = match prev {
            Ok(rows) => rows
                .first()
                .map(|r| field_i64(r, "last_read_message_id"))
                .unwrap_or(0),
            Err(_) => return,
        };
        if state
            .db()
            .execute(
                "INSERT INTO read_state (chat_id, user_id, last_read_message_id) VALUES ($1,$2, COALESCE((SELECT MAX(id) FROM messages WHERE chat_id=$1),0)) ON CONFLICT(chat_id,user_id) DO UPDATE SET last_read_message_id=MAX(read_state.last_read_message_id, excluded.last_read_message_id)",
                &[i(chat_id), i(user.id)],
            )
            .is_err()
        {
            return;
        }
        let cur = state.db().query(
            "SELECT last_read_message_id FROM read_state WHERE chat_id=$1 AND user_id=$2",
            &[i(chat_id), i(user.id)],
        );
        let cur_max = match cur {
            Ok(rows) => rows
                .first()
                .map(|r| field_i64(r, "last_read_message_id"))
                .unwrap_or(0),
            Err(_) => return,
        };
        if cur_max > old_max {
            let members = match get_chat_member_ids(state, chat_id).await {
                Ok(m) => m,
                Err(_) => return,
            };
            let targets: Vec<i64> = members.into_iter().filter(|id| *id != user.id).collect();
            emit_to_users(
                state,
                &targets,
                json!({
                    "type": "messages_seen",
                    "chat_id": chat_id,
                    "user_id": user.id,
                }),
            )
            .await;
        }
    }
}
