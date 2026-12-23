require('dotenv').config();
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const WebSocket = require('ws');
const { query, initDb } = require('./db');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });

const PORT = Number(process.env.PORT || 8000);
const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const UPLOADS = path.join(PUBLIC, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });

app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
app.use(helmet({
  contentSecurityPolicy: false, // keep simple for inline-free but local assets; avoids blocking ws/images
  crossOriginEmbedderPolicy: false,
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/uploads', express.static(UPLOADS, { maxAge: '1d' }));
app.use(express.static(PUBLIC, { extensions: ['html'] }));

const upload = multer({
  storage: multer.diskStorage({
    destination: (_, __, cb) => cb(null, UPLOADS),
    filename: (_, file, cb) => {
      const ext = (path.extname(file.originalname || '').toLowerCase() || '.png').slice(0, 10);
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    }
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    if (/^image\/(png|jpe?g|gif|webp)$/i.test(file.mimetype)) return cb(null, true);
    cb(new Error('Only image files are allowed'));
  }
});

// --- helpers ---
function makeToken() { return crypto.randomBytes(32).toString('hex'); }
function nowPlusDays(days) { return new Date(Date.now() + days * 86400000); }
function safeUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, nickname: u.nickname, pronouns: u.pronouns || '',
    bio: u.bio || '', pfp_url: u.pfp_url || '', banner_url: u.banner_url || '',
    theme_pref: u.theme_pref || 'dark', status_text: u.status_text || ''
  };
}
function sanitizeText(s, max=2000) {
  return String(s ?? '').replace(/\0/g, '').trim().slice(0, max);
}

async function getSession(token) {
  if (!token) return null;
  const r = await query(
    `SELECT s.id as token, s.expires_at, u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=$1 AND s.expires_at > NOW()`,
    [token]
  );
  return r.rows[0] || null;
}

async function auth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : (req.query.token || null);
  const session = await getSession(token);
  if (!session) return res.status(401).json({ error: 'Unauthorized' });
  req.user = session;
  req.token = token;
  next();
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

async function getMembership(chatId, userId) {
  const r = await query(`SELECT * FROM chat_members WHERE chat_id=$1 AND user_id=$2`, [chatId, userId]);
  return r.rows[0] || null;
}

async function isBlockedEither(a, b) {
  const r = await query(`SELECT 1 FROM blocks WHERE (blocker_id=$1 AND blocked_id=$2) OR (blocker_id=$2 AND blocked_id=$1) LIMIT 1`, [a, b]);
  return r.rowCount > 0;
}

// --- auth routes ---
app.post('/api/auth/register', asyncHandler(async (req, res) => {
  const username = sanitizeText(req.body.username, 32).toLowerCase();
  const nickname = sanitizeText(req.body.nickname, 50);
  const password = String(req.body.password || '');
  const questions = Array.isArray(req.body.questions) ? req.body.questions : [];
  if (!/^[a-z0-9_]{3,32}$/.test(username)) return res.status(400).json({ error: 'Username must be 3-32 chars: letters, numbers, underscore.' });
  if (nickname.length < 2) return res.status(400).json({ error: 'Nickname must be at least 2 characters.' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  const cleanQ = questions.map(q => ({ q: sanitizeText(q.question, 120), a: sanitizeText(q.answer, 120) })).filter(q => q.q && q.a);
  if (cleanQ.length < 2) return res.status(400).json({ error: 'Provide at least 2 recovery questions and answers.' });

  const exists = await query('SELECT id FROM users WHERE username=$1', [username]);
  if (exists.rowCount) return res.status(409).json({ error: 'Username already taken.' });

  const password_hash = await bcrypt.hash(password, 10);
  const u = await query(
    `INSERT INTO users (username, nickname, password_hash) VALUES ($1,$2,$3) RETURNING *`,
    [username, nickname, password_hash]
  );
  const user = u.rows[0];
  for (const qa of cleanQ) {
    const answer_hash = await bcrypt.hash(qa.a.toLowerCase(), 10);
    await query(`INSERT INTO recovery_answers (user_id, question, answer_hash) VALUES ($1,$2,$3)`, [user.id, qa.q, answer_hash]);
  }
  // create a personal "Notes" space? no, keep simple. create welcome DM-less state.
  const token = makeToken();
  await query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)`, [token, user.id, nowPlusDays(7)]);
  res.json({ token, user: safeUser(user) });
}));

app.post('/api/auth/login', asyncHandler(async (req, res) => {
  const username = sanitizeText(req.body.username, 32).toLowerCase();
  const password = String(req.body.password || '');
  const r = await query(`SELECT * FROM users WHERE username=$1`, [username]);
  const user = r.rows[0];
  if (!user) return res.status(401).json({ error: 'Invalid username or password.' });
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return res.status(401).json({ error: 'Invalid username or password.' });
  const token = makeToken();
  await query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)`, [token, user.id, nowPlusDays(7)]);
  res.json({ token, user: safeUser(user) });
}));

app.post('/api/auth/logout', auth, asyncHandler(async (req, res) => {
  await query(`DELETE FROM sessions WHERE id=$1`, [req.token]);
  res.json({ ok: true });
}));

app.get('/api/auth/me', auth, asyncHandler(async (req, res) => {
  res.json({ user: safeUser(req.user) });
}));

app.get('/api/auth/recovery-questions', asyncHandler(async (req, res) => {
  const username = sanitizeText(req.query.username, 32).toLowerCase();
  if (!username) return res.status(400).json({ error: 'Username required.' });
  const r = await query(`SELECT ra.id, ra.question FROM recovery_answers ra JOIN users u ON u.id=ra.user_id WHERE u.username=$1 ORDER BY ra.id`, [username]);
  // don't reveal if user exists? but needed for UX; return generic empty
  res.json({ questions: r.rows.map(x => ({ id: x.id, question: x.question })) });
}));

app.post('/api/auth/recover-login', asyncHandler(async (req, res) => {
  const username = sanitizeText(req.body.username, 32).toLowerCase();
  const answers = Array.isArray(req.body.answers) ? req.body.answers : [];
  const newPassword = String(req.body.newPassword || '');
  if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  const u = await query(`SELECT * FROM users WHERE username=$1`, [username]);
  const user = u.rows[0];
  if (!user) return res.status(400).json({ error: 'Recovery failed. Check your details.' });
  const q = await query(`SELECT id, answer_hash FROM recovery_answers WHERE user_id=$1 ORDER BY id`, [user.id]);
  if (q.rowCount < 2) return res.status(400).json({ error: 'Recovery not available.' });
  // require all provided answers to match corresponding questions
  let matched = 0;
  for (const ans of answers) {
    const id = Number(ans.id);
    const value = sanitizeText(ans.answer, 120).toLowerCase();
    const row = q.rows.find(r => r.id === id);
    if (!row || !value) continue;
    const ok = await bcrypt.compare(value, row.answer_hash);
    if (ok) matched++;
  }
  if (matched < Math.min(2, q.rowCount)) return res.status(400).json({ error: 'Recovery answers did not match.' });
  const password_hash = await bcrypt.hash(newPassword, 10);
  await query(`UPDATE users SET password_hash=$1 WHERE id=$2`, [password_hash, user.id]);
  await query(`DELETE FROM sessions WHERE user_id=$1`, [user.id]); // invalidate old sessions
  const token = makeToken();
  await query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)`, [token, user.id, nowPlusDays(7)]);
  res.json({ token, user: safeUser({ ...user, password_hash }), message: 'Password updated.' });
}));

// --- profile / settings ---
app.get('/api/users/me', auth, asyncHandler(async (req, res) => {
  res.json({ user: safeUser(req.user) });
}));

app.put('/api/users/me', auth, asyncHandler(async (req, res) => {
  const nickname = sanitizeText(req.body.nickname, 50) || req.user.nickname;
  const pronouns = sanitizeText(req.body.pronouns, 50);
  const bio = sanitizeText(req.body.bio, 280);
  const status_text = sanitizeText(req.body.status_text, 100);
  const theme_pref = ['dark','light'].includes(req.body.theme_pref) ? req.body.theme_pref : (req.user.theme_pref || 'dark');
  const r = await query(
    `UPDATE users SET nickname=$1, pronouns=$2, bio=$3, status_text=$4, theme_pref=$5 WHERE id=$6 RETURNING *`,
    [nickname, pronouns, bio, status_text, theme_pref, req.user.id]
  );
  res.json({ user: safeUser(r.rows[0]) });
}));

app.post('/api/users/me/avatar', auth, upload.single('avatar'), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const url = `/uploads/${req.file.filename}`;
  const r = await query(`UPDATE users SET pfp_url=$1 WHERE id=$2 RETURNING *`, [url, req.user.id]);
  res.json({ user: safeUser(r.rows[0]) });
}));

app.post('/api/users/me/banner', auth, upload.single('banner'), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const url = `/uploads/${req.file.filename}`;
  const r = await query(`UPDATE users SET banner_url=$1 WHERE id=$2 RETURNING *`, [url, req.user.id]);
  res.json({ user: safeUser(r.rows[0]) });
}));

app.put('/api/users/me/password', auth, asyncHandler(async (req, res) => {
  const currentPassword = String(req.body.currentPassword || '');
  const newPassword = String(req.body.newPassword || '');
  if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  const ok = await bcrypt.compare(currentPassword, req.user.password_hash);
  if (!ok) return res.status(400).json({ error: 'Current password is incorrect.' });
  const hash = await bcrypt.hash(newPassword, 10);
  await query(`UPDATE users SET password_hash=$1 WHERE id=$2`, [hash, req.user.id]);
  res.json({ ok: true });
}));

// --- user search / blocks / reports ---
app.get('/api/users/search', auth, asyncHandler(async (req, res) => {
  const q = sanitizeText(req.query.q, 32).toLowerCase();
  if (!q) return res.json({ users: [] });
  const r = await query(
    `SELECT id, username, nickname, pfp_url, status_text FROM users WHERE (username ILIKE $1 OR nickname ILIKE $1) AND id <> $2 ORDER BY username LIMIT 20`,
    [`%${q}%`, req.user.id]
  );
  res.json({ users: r.rows });
}));

app.post('/api/users/:id/block', auth, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'Invalid user.' });
  await query(`INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [req.user.id, targetId]);
  res.json({ ok: true });
}));

app.post('/api/users/:id/unblock', auth, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  await query(`DELETE FROM blocks WHERE blocker_id=$1 AND blocked_id=$2`, [req.user.id, targetId]);
  res.json({ ok: true });
}));

app.get('/api/blocks', auth, asyncHandler(async (req, res) => {
  const r = await query(`SELECT u.id, u.username, u.nickname, u.pfp_url FROM blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=$1 ORDER BY u.username`, [req.user.id]);
  res.json({ users: r.rows });
}));

app.post('/api/reports', auth, asyncHandler(async (req, res) => {
  const reported_user_id = req.body.reported_user_id ? Number(req.body.reported_user_id) : null;
  const chat_id = req.body.chat_id ? Number(req.body.chat_id) : null;
  const message_id = req.body.message_id ? Number(req.body.message_id) : null;
  const reason = sanitizeText(req.body.reason, 1000);
  if (!reason) return res.status(400).json({ error: 'Reason is required.' });
  await query(`INSERT INTO reports (reporter_id, reported_user_id, chat_id, message_id, reason) VALUES ($1,$2,$3,$4,$5)`,
    [req.user.id, reported_user_id, chat_id, message_id, reason]);
  res.json({ ok: true });
}));

// --- chats ---
async function listChatsForUser(userId) {
  const r = await query(`
    SELECT c.id, c.type, c.name, c.created_at,
      cm.cleared_at, cm.pin_hash IS NOT NULL AS locked, cm.chat_theme, cm.chat_wallpaper, cm.nickname_override,
      (
        SELECT json_build_object('id', u.id, 'username', u.username, 'nickname', u.nickname, 'pfp_url', u.pfp_url, 'status_text', u.status_text)
        FROM chat_members cm2 JOIN users u ON u.id=cm2.user_id
        WHERE cm2.chat_id=c.id AND cm2.user_id <> $1
        LIMIT 1
      ) AS other_user,
      (
        SELECT json_build_object('id', m.id, 'content', m.content, 'created_at', m.created_at, 'user_id', m.user_id, 'deleted', m.deleted)
        FROM messages m WHERE m.chat_id=c.id
        ORDER BY m.created_at DESC LIMIT 1
      ) AS last_message,
      (
        SELECT COUNT(*)::int FROM messages m
        LEFT JOIN read_state rs ON rs.chat_id=c.id AND rs.user_id=$1
        WHERE m.chat_id=c.id AND m.deleted=false AND m.id > COALESCE(rs.last_read_message_id,0)
          AND (cm.cleared_at IS NULL OR m.created_at > cm.cleared_at)
          AND m.user_id <> $1
      ) AS unread_count
    FROM chats c
    JOIN chat_members cm ON cm.chat_id=c.id
    WHERE cm.user_id=$1
    ORDER BY COALESCE((SELECT MAX(created_at) FROM messages WHERE chat_id=c.id), c.created_at) DESC
  `, [userId]);
  return r.rows;
}

app.get('/api/chats', auth, asyncHandler(async (req, res) => {
  res.json({ chats: await listChatsForUser(req.user.id) });
}));

app.post('/api/chats/dm', auth, asyncHandler(async (req, res) => {
  const targetId = Number(req.body.user_id);
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'Invalid user.' });
  const target = await query(`SELECT id FROM users WHERE id=$1`, [targetId]);
  if (!target.rowCount) return res.status(404).json({ error: 'User not found.' });
  if (await isBlockedEither(req.user.id, targetId)) return res.status(403).json({ error: 'Cannot start chat with this user.' });

  const existing = await query(`
    SELECT c.id FROM chats c
    JOIN chat_members a ON a.chat_id=c.id AND a.user_id=$1
    JOIN chat_members b ON b.chat_id=c.id AND b.user_id=$2
    WHERE c.type='dm' LIMIT 1
  `, [req.user.id, targetId]);
  if (existing.rowCount) return res.json({ chat_id: existing.rows[0].id, existing: true });

  const c = await query(`INSERT INTO chats (type, created_by) VALUES ('dm', $1) RETURNING id`, [req.user.id]);
  const chatId = c.rows[0].id;
  await query(`INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'member'), ($1,$3,'member')`, [chatId, req.user.id, targetId]);
  await query(`INSERT INTO read_state (chat_id, user_id) VALUES ($1,$2), ($1,$3) ON CONFLICT DO NOTHING`, [chatId, req.user.id, targetId]);
  emitToUsers([req.user.id, targetId], { type: 'chats_changed' });
  res.json({ chat_id: chatId, existing: false });
}));

app.post('/api/chats/group', auth, asyncHandler(async (req, res) => {
  const name = sanitizeText(req.body.name, 80);
  const memberIds = Array.isArray(req.body.member_ids) ? [...new Set(req.body.member_ids.map(Number).filter(n => n && n !== req.user.id))] : [];
  if (name.length < 2) return res.status(400).json({ error: 'Group name is required.' });
  if (memberIds.length < 1) return res.status(400).json({ error: 'Pick at least one member.' });
  const c = await query(`INSERT INTO chats (type, name, created_by) VALUES ('group', $1, $2) RETURNING id`, [name, req.user.id]);
  const chatId = c.rows[0].id;
  await query(`INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'owner')`, [chatId, req.user.id]);
  await query(`INSERT INTO read_state (chat_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [chatId, req.user.id]);
  for (const id of memberIds) {
    const exists = await query(`SELECT id FROM users WHERE id=$1`, [id]);
    if (exists.rowCount) {
      await query(`INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING`, [chatId, id]);
      await query(`INSERT INTO read_state (chat_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [chatId, id]);
    }
  }
  const members = await getChatMemberIds(chatId);
  emitToUsers(members, { type: 'chats_changed' });
  res.json({ chat_id: chatId });
}));

app.get('/api/chats/:id', auth, asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  const c = await query(`SELECT * FROM chats WHERE id=$1`, [chatId]);
  const chat = c.rows[0];
  const members = await query(`
    SELECT u.id, u.username, u.nickname, u.pfp_url, u.status_text, cm.role, cm.nickname_override
    FROM chat_members cm JOIN users u ON u.id=cm.user_id WHERE cm.chat_id=$1 ORDER BY u.nickname
  `, [chatId]);
  res.json({
    chat: {
      ...chat,
      locked: !!m.pin_hash,
      chat_theme: m.chat_theme || 'dark',
      chat_wallpaper: m.chat_wallpaper || '',
      nickname_override: m.nickname_override || '',
      cleared_at: m.cleared_at
    },
    members: members.rows
  });
}));

app.get('/api/chats/:id/messages', auth, asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  if (m.pin_hash) {
    const pin = String(req.query.pin || '');
    const ok = pin && await bcrypt.compare(pin, m.pin_hash);
    if (!ok) return res.status(403).json({ error: 'Chat is locked.', locked: true });
  }
  const limit = Math.min(Number(req.query.limit || 100), 200);
  const before = req.query.before ? Number(req.query.before) : null;
  const params = [chatId, m.cleared_at, limit];
  let sql = `
    SELECT msg.id, msg.chat_id, msg.user_id, msg.content, msg.reply_to, msg.created_at, msg.edited_at, msg.deleted, msg.pinned,
           u.username, u.nickname, u.pfp_url,
           rm.content AS reply_content, ru.nickname AS reply_nickname
    FROM messages msg
    JOIN users u ON u.id=msg.user_id
    LEFT JOIN messages rm ON rm.id=msg.reply_to
    LEFT JOIN users ru ON ru.id=rm.user_id
    WHERE msg.chat_id=$1 AND ($2::timestamptz IS NULL OR msg.created_at > $2)
  `;
  if (before) { params.push(before); sql += ` AND msg.id < $${params.length}`; }
  sql += ` ORDER BY msg.id DESC LIMIT $3`;
  const r = await query(sql, params);
  const msgs = r.rows.reverse();
  // attach reactions
  const ids = msgs.map(x => x.id);
  let reactions = [];
  if (ids.length) {
    const rr = await query(`SELECT message_id, emoji, COUNT(*)::int as count, BOOL_OR(user_id=$2) as mine
                            FROM reactions WHERE message_id = ANY($1::int[]) GROUP BY message_id, emoji`, [ids, req.user.id]);
    reactions = rr.rows;
  }
  const byMsg = {};
  for (const rx of reactions) {
    byMsg[rx.message_id] = byMsg[rx.message_id] || [];
    byMsg[rx.message_id].push({ emoji: rx.emoji, count: rx.count, mine: rx.mine });
  }
  for (const msg of msgs) msg.reactions = byMsg[msg.id] || [];
  await query(`INSERT INTO read_state (chat_id, user_id, last_read_message_id) VALUES ($1,$2, COALESCE((SELECT MAX(id) FROM messages WHERE chat_id=$1),0))
               ON CONFLICT (chat_id,user_id) DO UPDATE SET last_read_message_id=EXCLUDED.last_read_message_id`, [chatId, req.user.id]);
  res.json({ messages: msgs, locked: false });
}));

async function getChatMemberIds(chatId) {
  const r = await query(`SELECT user_id FROM chat_members WHERE chat_id=$1`, [chatId]);
  return r.rows.map(x => x.user_id);
}

async function canAccessMessage(userId, messageId) {
  const r = await query(`SELECT m.*, cm.user_id as member_id FROM messages m JOIN chat_members cm ON cm.chat_id=m.chat_id AND cm.user_id=$2 WHERE m.id=$1`, [messageId, userId]);
  return r.rows[0] || null;
}

app.post('/api/chats/:id/messages', auth, asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  const content = sanitizeText(req.body.content, 4000);
  const replyTo = req.body.reply_to ? Number(req.body.reply_to) : null;
  if (!content) return res.status(400).json({ error: 'Message cannot be empty.' });
  // block check for DM
  const chat = (await query(`SELECT * FROM chats WHERE id=$1`, [chatId])).rows[0];
  if (chat.type === 'dm') {
    const other = (await query(`SELECT user_id FROM chat_members WHERE chat_id=$1 AND user_id<>$2 LIMIT 1`, [chatId, req.user.id])).rows[0];
    if (other && await isBlockedEither(req.user.id, other.user_id)) return res.status(403).json({ error: 'Messaging is unavailable in this chat.' });
  }
  if (replyTo) {
    const rr = await query(`SELECT id FROM messages WHERE id=$1 AND chat_id=$2`, [replyTo, chatId]);
    if (!rr.rowCount) return res.status(400).json({ error: 'Reply target not found.' });
  }
  const r = await query(`INSERT INTO messages (chat_id, user_id, content, reply_to) VALUES ($1,$2,$3,$4) RETURNING *`, [chatId, req.user.id, content, replyTo]);
  const msg = r.rows[0];
  const full = await query(`
    SELECT msg.id, msg.chat_id, msg.user_id, msg.content, msg.reply_to, msg.created_at, msg.edited_at, msg.deleted, msg.pinned,
           u.username, u.nickname, u.pfp_url, rm.content AS reply_content, ru.nickname AS reply_nickname
    FROM messages msg JOIN users u ON u.id=msg.user_id
    LEFT JOIN messages rm ON rm.id=msg.reply_to LEFT JOIN users ru ON ru.id=rm.user_id
    WHERE msg.id=$1`, [msg.id]);
  const payload = { ...full.rows[0], reactions: [] };
  const members = await getChatMemberIds(chatId);
  emitToUsers(members, { type: 'message_new', chat_id: chatId, message: payload });
  res.json({ message: payload });
}));

app.put('/api/messages/:id', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const content = sanitizeText(req.body.content, 4000);
  if (!content) return res.status(400).json({ error: 'Message cannot be empty.' });
  const r = await query(`SELECT * FROM messages WHERE id=$1`, [id]);
  const msg = r.rows[0];
  if (!msg || msg.user_id !== req.user.id) return res.status(404).json({ error: 'Message not found.' });
  if (msg.deleted) return res.status(400).json({ error: 'Cannot edit deleted message.' });
  const up = await query(`UPDATE messages SET content=$1, edited_at=NOW() WHERE id=$2 RETURNING *`, [content, id]);
  const members = await getChatMemberIds(msg.chat_id);
  emitToUsers(members, { type: 'message_updated', chat_id: msg.chat_id, message: { ...up.rows[0], user_id: msg.user_id } });
  res.json({ message: up.rows[0] });
}));

app.delete('/api/messages/:id', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const r = await query(`SELECT * FROM messages WHERE id=$1`, [id]);
  const msg = r.rows[0];
  if (!msg || msg.user_id !== req.user.id) return res.status(404).json({ error: 'Message not found.' });
  const up = await query(`UPDATE messages SET deleted=true, content='', edited_at=NOW() WHERE id=$1 RETURNING *`, [id]);
  const members = await getChatMemberIds(msg.chat_id);
  emitToUsers(members, { type: 'message_updated', chat_id: msg.chat_id, message: { ...up.rows[0], user_id: msg.user_id } });
  res.json({ ok: true });
}));

app.post('/api/messages/:id/pin', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const msg = await canAccessMessage(req.user.id, id);
  if (!msg) return res.status(404).json({ error: 'Message not found.' });
  const up = await query(`UPDATE messages SET pinned = NOT pinned WHERE id=$1 RETURNING *`, [id]);
  const members = await getChatMemberIds(msg.chat_id);
  emitToUsers(members, { type: 'message_updated', chat_id: msg.chat_id, message: up.rows[0] });
  res.json({ ok: true, pinned: up.rows[0].pinned });
}));

app.post('/api/messages/:id/reactions', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const emoji = sanitizeText(req.body.emoji, 16);
  if (!emoji) return res.status(400).json({ error: 'Emoji required.' });
  const msg = await canAccessMessage(req.user.id, id);
  if (!msg) return res.status(404).json({ error: 'Message not found.' });
  const existing = await query(`SELECT id FROM reactions WHERE message_id=$1 AND user_id=$2 AND emoji=$3`, [id, req.user.id, emoji]);
  if (existing.rowCount) {
    await query(`DELETE FROM reactions WHERE id=$1`, [existing.rows[0].id]);
  } else {
    await query(`INSERT INTO reactions (message_id, user_id, emoji) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, req.user.id, emoji]);
  }
  const rr = await query(`SELECT emoji, COUNT(*)::int as count, BOOL_OR(user_id=$2) as mine FROM reactions WHERE message_id=$1 GROUP BY emoji`, [id, req.user.id]);
  const members = await getChatMemberIds(msg.chat_id);
  emitToUsers(members, { type: 'reaction_updated', chat_id: msg.chat_id, message_id: id, reactions: rr.rows });
  res.json({ reactions: rr.rows });
}));

// --- chat settings / management ---
app.post('/api/chats/:id/clear', auth, asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  await query(`UPDATE chat_members SET cleared_at=NOW() WHERE chat_id=$1 AND user_id=$2`, [chatId, req.user.id]);
  res.json({ ok: true });
}));

app.post('/api/chats/:id/lock', auth, asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const pin = String(req.body.pin || '');
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'PIN must be exactly 4 digits.' });
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  const hash = await bcrypt.hash(pin, 10);
  await query(`UPDATE chat_members SET pin_hash=$1 WHERE chat_id=$2 AND user_id=$3`, [hash, chatId, req.user.id]);
  res.json({ ok: true });
}));

app.post('/api/chats/:id/unlock', auth, asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const pin = String(req.body.pin || '');
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  if (!m.pin_hash) return res.json({ ok: true });
  const ok = await bcrypt.compare(pin, m.pin_hash);
  if (!ok) return res.status(403).json({ error: 'Incorrect PIN.' });
  // return a short-lived unlock marker is unnecessary; client just remembers per-session
  res.json({ ok: true });
}));

app.post('/api/chats/:id/remove-lock', auth, asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const pin = String(req.body.pin || '');
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  if (m.pin_hash) {
    const ok = await bcrypt.compare(pin, m.pin_hash);
    if (!ok) return res.status(403).json({ error: 'Incorrect PIN.' });
  }
  await query(`UPDATE chat_members SET pin_hash=NULL WHERE chat_id=$1 AND user_id=$2`, [chatId, req.user.id]);
  res.json({ ok: true });
}));

app.put('/api/chats/:id/settings', auth, asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  const theme = ['dark','light','custom'].includes(req.body.chat_theme) ? req.body.chat_theme : (m.chat_theme || 'dark');
  const wallpaper = sanitizeText(req.body.chat_wallpaper || '', 500);
  const nicknameOverride = sanitizeText(req.body.nickname_override || '', 50);
  await query(`UPDATE chat_members SET chat_theme=$1, chat_wallpaper=$2, nickname_override=$3 WHERE chat_id=$4 AND user_id=$5`,
    [theme, wallpaper, nicknameOverride, chatId, req.user.id]);
  res.json({ ok: true });
}));

app.post('/api/chats/:id/wallpaper', auth, upload.single('wallpaper'), asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const url = `/uploads/${req.file.filename}`;
  await query(`UPDATE chat_members SET chat_theme='custom', chat_wallpaper=$1 WHERE chat_id=$2 AND user_id=$3`, [url, chatId, req.user.id]);
  res.json({ ok: true, wallpaper: url });
}));

// --- websocket ---
const socketsByUser = new Map(); // userId -> Set(ws)

function wsSend(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function emitToUsers(userIds, data) {
  for (const uid of userIds) {
    const set = socketsByUser.get(Number(uid));
    if (!set) continue;
    for (const ws of set) wsSend(ws, data);
  }
}

wss.on('connection', (ws, req, user) => {
  ws.userId = user.id;
  ws.isAlive = true;
  if (!socketsByUser.has(user.id)) socketsByUser.set(user.id, new Set());
  socketsByUser.get(user.id).add(ws);
  wsSend(ws, { type: 'hello', user: safeUser(user) });

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'ping') return wsSend(ws, { type: 'pong' });
    if (msg.type === 'typing') {
      const chatId = Number(msg.chat_id);
      const m = await getMembership(chatId, user.id);
      if (!m) return;
      const members = await getChatMemberIds(chatId);
      emitToUsers(members.filter(id => id !== user.id), { type: 'typing', chat_id: chatId, user: { id: user.id, nickname: user.nickname } });
    }
  });
  ws.on('close', () => {
    const set = socketsByUser.get(user.id);
    if (set) { set.delete(ws); if (set.size === 0) socketsByUser.delete(user.id); }
  });
});

const wsPing = setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);
wss.on('close', () => clearInterval(wsPing));

server.on('upgrade', async (request, socket, head) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const token = url.searchParams.get('token');
    const user = await getSession(token);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, user);
    });
  } catch (e) {
    socket.destroy();
  }
});

// --- misc ---
app.get('/api/health', (_, res) => res.json({ ok: true }));

// SPA-ish fallback for app pages
app.get('/app', (req, res) => res.sendFile(path.join(PUBLIC, 'app.html')));
app.get('/', (req, res) => res.sendFile(path.join(PUBLIC, 'index.html')));

app.use((err, req, res, next) => {
  console.error(err);
  if (err.message === 'Only image files are allowed') return res.status(400).json({ error: err.message });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'File too large (max 5MB).' });
  res.status(500).json({ error: 'Server error.' });
});

async function start() {
  await initDb();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`NetLearn running on http://0.0.0.0:${PORT}`);
  });
}
start().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
