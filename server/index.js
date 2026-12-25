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
const {
  query, initDb, initRedis, publishEvent, EVENT_CHANNEL, BROADCAST_CHANNEL,
  setRedisEventHandler, getCachedSession, cacheSession, deleteSession, deleteUserSessions,
  markRedisOnline, markRedisOffline, getRedisOnlineUserIds
} = require('./db');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ noServer: true });

function safePort(raw, fallback) {
  const digits = String(raw ?? '').match(/\d+/g);
  if (!digits) return fallback;
  const port = Number(digits.join(''));
  return Number.isInteger(port) && port >= 1024 && port < 65536 ? port : fallback;
}
const PORT = safePort(process.env.PORT, 8000);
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

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS),
  filename: (_, file, cb) => {
    const ext = (path.extname(file.originalname || '').toLowerCase() || '').slice(0, 12);
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
  }
});

function imageFileFilter(_, file, cb) {
  if (/^image\/(png|jpe?g|gif|webp)$/i.test(file.mimetype)) return cb(null, true);
  cb(new Error('Only image files are allowed'));
}

const upload = multer({ storage, limits: { fileSize: 8 * 1024 * 1024 }, fileFilter: imageFileFilter });

const attachmentUpload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const mime = String(file.mimetype || '').toLowerCase();
    // allow common media + common docs/archives/text; block nothing dangerous by default except empty unknown? allow most.
    const blocked = ['application/x-msdownload', 'application/x-sh', 'application/x-executable'];
    if (blocked.includes(mime)) return cb(new Error('Unsupported file type'));
    return cb(null, true);
  }
});

// --- helpers ---
function makeToken() { return crypto.randomBytes(32).toString('hex'); }
function nowPlusDays(days) { return new Date(Date.now() + days * 86400000); }
function safeUser(u) {
  if (!u) return null;
  const deleted = !!u.is_deleted;
  return {
    id: u.id,
    username: deleted ? 'deleted_user' : u.username,
    nickname: deleted ? 'Unknown user' : u.nickname,
    pronouns: deleted ? '' : (u.pronouns || ''),
    bio: deleted ? '' : (u.bio || ''),
    pfp_url: deleted ? '' : (u.pfp_url || ''),
    banner_url: deleted ? '' : (u.banner_url || ''),
    theme_pref: u.theme_pref || 'dark',
    status_text: deleted ? '' : (u.status_text || ''),
    last_seen: u.last_seen || null,
    is_deleted: deleted
  };
}
function sanitizeText(s, max=2000) {
  return String(s ?? '').replace(/\0/g, '').trim().slice(0, max);
}

const USER_BY_ID_SQL = `SELECT u.id, u.username, u.nickname, u.password_hash, u.pronouns, u.bio, u.pfp_url, u.banner_url, u.theme_pref, u.status_text, u.last_seen, u.is_deleted, u.created_at FROM users u WHERE u.id=$1`;

async function getSession(token) {
  if (!token) return null;

  // Fast path: Redis session cache (SQLite sessions table is the durable source of truth).
  const cached = await getCachedSession(token);
  if (cached && cached.user_id && new Date(cached.expires_at).getTime() > Date.now()) {
    const u = await query(USER_BY_ID_SQL, [cached.user_id]);
    const user = u.rows[0] || null;
    if (!user || user.is_deleted) return null;
    return { ...user, token, expires_at: cached.expires_at };
  }
  if (cached) deleteSession(token, cached.user_id);

  const r = await query(
    `SELECT s.id as token, s.expires_at, u.id, u.username, u.nickname, u.password_hash, u.pronouns, u.bio, u.pfp_url, u.banner_url, u.theme_pref, u.status_text, u.last_seen, u.is_deleted, u.created_at
     FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=$1 AND s.expires_at > NOW()`,
    [token]
  );
  const row = r.rows[0] || null;
  if (!row || row.is_deleted) return null;
  cacheSession(token, row.id, row.expires_at);
  return row;
}

async function createSession(userId) {
  const token = makeToken();
  const expires = nowPlusDays(7);
  await query(`INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2,$3)`, [token, userId, expires]);
  cacheSession(token, userId, expires);
  return token;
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
  const ins = await query(
    `INSERT INTO users (username, nickname, password_hash) VALUES ($1,$2,$3)`,
    [username, nickname, password_hash]
  );
  const u = await query(`SELECT * FROM users WHERE id=$1`, [ins.insertId]);
  const user = u.rows[0];
  for (const qa of cleanQ) {
    const answer_hash = await bcrypt.hash(qa.a.toLowerCase(), 10);
    await query(`INSERT INTO recovery_answers (user_id, question, answer_hash) VALUES ($1,$2,$3)`, [user.id, qa.q, answer_hash]);
  }
  // create a personal "Notes" space? no, keep simple. create welcome DM-less state.
  const token = await createSession(user.id);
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
  if (user.is_deleted) return res.status(403).json({ error: 'This account has been deleted.' });
  const token = await createSession(user.id);
  res.json({ token, user: safeUser(user) });
}));

app.post('/api/auth/logout', auth, asyncHandler(async (req, res) => {
  await query(`DELETE FROM sessions WHERE id=$1`, [req.token]);
  deleteSession(req.token, req.user.id);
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
  if (!user || user.is_deleted) return res.status(400).json({ error: 'Recovery failed. Check your details.' });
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
  deleteUserSessions(user.id);
  const token = await createSession(user.id);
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
  await query(
    `UPDATE users SET nickname=$1, pronouns=$2, bio=$3, status_text=$4, theme_pref=$5 WHERE id=$6`,
    [nickname, pronouns, bio, status_text, theme_pref, req.user.id]
  );
  const r = await query(`SELECT * FROM users WHERE id=$1`, [req.user.id]);
  res.json({ user: safeUser(r.rows[0]) });
}));

app.post('/api/users/me/avatar', auth, upload.single('avatar'), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const url = `/uploads/${req.file.filename}`;
  await query(`UPDATE users SET pfp_url=$1 WHERE id=$2`, [url, req.user.id]);
  const r = await query(`SELECT * FROM users WHERE id=$1`, [req.user.id]);
  res.json({ user: safeUser(r.rows[0]) });
}));

app.post('/api/users/me/banner', auth, upload.single('banner'), asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  const url = `/uploads/${req.file.filename}`;
  await query(`UPDATE users SET banner_url=$1 WHERE id=$2`, [url, req.user.id]);
  const r = await query(`SELECT * FROM users WHERE id=$1`, [req.user.id]);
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

function removeUploadFile(url) {
  if (!url || !String(url).startsWith('/uploads/')) return;
  const name = path.basename(String(url));
  if (!name || name.includes('..')) return;
  const file = path.join(UPLOADS, name);
  try { fs.unlinkSync(file); } catch {}
}

app.post('/api/users/me/delete', auth, asyncHandler(async (req, res) => {
  const answers = Array.isArray(req.body.answers) ? req.body.answers : [];
  const q = await query(`SELECT id, answer_hash FROM recovery_answers WHERE user_id=$1 ORDER BY id`, [req.user.id]);
  if (q.rowCount < 2) return res.status(400).json({ error: 'Recovery questions are not set for this account.' });
  const given = new Map();
  for (const ans of answers) {
    if (!ans) continue;
    const value = sanitizeText(ans.answer, 120).toLowerCase();
    if (value) given.set(Number(ans.id), value);
  }
  // Every recovery question must be answered correctly.
  for (const row of q.rows) {
    const value = given.get(Number(row.id));
    if (!value || !(await bcrypt.compare(value, row.answer_hash))) {
      return res.status(400).json({ error: 'Recovery answers did not match. Account was not deleted.' });
    }
  }

  removeUploadFile(req.user.pfp_url);
  removeUploadFile(req.user.banner_url);
  await query(`UPDATE users SET is_deleted=true, nickname='Unknown user', username=$1, pronouns='', bio='', pfp_url='', banner_url='', status_text='', password_hash='deleted', last_seen=NOW() WHERE id=$2`, [`deleted_${req.user.id}`, req.user.id]);
  await query(`DELETE FROM sessions WHERE user_id=$1`, [req.user.id]);
  deleteUserSessions(req.user.id);
  await query(`DELETE FROM recovery_answers WHERE user_id=$1`, [req.user.id]);
  await query(`DELETE FROM follows WHERE follower_id=$1 OR followed_id=$1`, [req.user.id]);
  emitToUsers([req.user.id], { type: 'force_logout' });
  broadcastPresence(req.user.id, false, new Date().toISOString());
  res.json({ ok: true });
}));

// --- follows / notifications ---
async function canTalk(a, b) {
  const r = await query(`
    SELECT 1 FROM follows
    WHERE status='accepted'
      AND ((follower_id=$1 AND followed_id=$2) OR (follower_id=$2 AND followed_id=$1))
    LIMIT 1`, [a, b]);
  return r.rowCount > 0;
}

async function followRelation(meId, otherId) {
  const r = await query(`
    SELECT follower_id, followed_id, status FROM follows
    WHERE (follower_id=$1 AND followed_id=$2) OR (follower_id=$2 AND followed_id=$1)`, [meId, otherId]);
  let iFollow = 'none';
  let theyFollow = 'none';
  for (const row of r.rows) {
    if (Number(row.follower_id) === Number(meId)) iFollow = row.status;
    else theyFollow = row.status;
  }
  return { iFollow, theyFollow };
}

async function followCounts(userId) {
  const r = await query(`
    SELECT
      (SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.follower_id AND u.is_deleted=FALSE
       WHERE f.followed_id=$1 AND f.status='accepted') AS followers_count,
      (SELECT COUNT(*) FROM follows f JOIN users u ON u.id=f.followed_id AND u.is_deleted=FALSE
       WHERE f.follower_id=$1 AND f.status='accepted') AS following_count`, [userId]);
  return {
    followers_count: Number(r.rows[0]?.followers_count || 0),
    following_count: Number(r.rows[0]?.following_count || 0)
  };
}

function followUserSummary(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    username: row.username || 'user',
    nickname: row.nickname || 'User',
    pfp_url: row.pfp_url || '',
    status_text: row.status_text || '',
    last_seen: row.last_seen || null,
    is_deleted: !!row.is_deleted
  };
}

app.get('/api/friends', auth, asyncHandler(async (req, res) => {
  const r = await query(`
    SELECT DISTINCT u.id, u.username, u.nickname, u.pfp_url, u.status_text, u.last_seen, u.is_deleted
    FROM follows f
    JOIN users u ON u.id = CASE WHEN f.follower_id = $1 THEN f.followed_id ELSE f.follower_id END
    WHERE f.status = 'accepted'
      AND (f.follower_id = $1 OR f.followed_id = $1)
      AND u.id <> $1
      AND u.is_deleted = FALSE
      AND NOT EXISTS (
        SELECT 1 FROM blocks b
        WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
           OR (b.blocker_id = u.id AND b.blocked_id = $1)
      )`, [req.user.id]);
  const onlineIds = new Set(await getOnlineUserIds());
  const friends = r.rows.map((u) => ({
    ...followUserSummary(u),
    online: onlineIds.has(Number(u.id))
  }));
  friends.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return (a.nickname || a.username || '').localeCompare(b.nickname || b.username || '', undefined, { sensitivity: 'base' });
  });
  res.json({ friends });
}));

app.get('/api/follows/requests', auth, asyncHandler(async (req, res) => {
  const r = await query(`
    SELECT u.id, u.username, u.nickname, u.pfp_url, u.status_text, u.last_seen, u.is_deleted, f.created_at
    FROM follows f JOIN users u ON u.id=f.follower_id
    WHERE f.followed_id=$1 AND f.status='pending' AND u.is_deleted = FALSE
    ORDER BY f.created_at DESC`, [req.user.id]);
  res.json({ requests: r.rows.map(x => ({ ...followUserSummary(x), requested_at: x.created_at })) });
}));

app.post('/api/follows/:id/request', auth, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  if (!Number.isFinite(targetId) || targetId <= 0 || targetId === req.user.id) {
    return res.status(400).json({ error: 'Invalid user.' });
  }
  const target = await query(`SELECT id, username, nickname, pfp_url, status_text, last_seen, is_deleted FROM users WHERE id=$1 AND is_deleted = FALSE`, [targetId]);
  if (!target.rowCount) return res.status(404).json({ error: 'User not found.' });
  if (await isBlockedEither(req.user.id, targetId)) return res.status(403).json({ error: 'Cannot follow this user.' });

  const existing = await query(`SELECT status FROM follows WHERE follower_id=$1 AND followed_id=$2`, [req.user.id, targetId]);
  if (existing.rowCount) return res.json({ ok: true, status: existing.rows[0].status });

  // If they already requested/follow you, make it an accepted connection both ways where appropriate.
  const reverse = await query(`SELECT status FROM follows WHERE follower_id=$1 AND followed_id=$2`, [targetId, req.user.id]);
  const reverseStatus = reverse.rows[0]?.status || null;

  if (reverseStatus === 'pending') {
    // They requested you; accept their request and also mark your side as accepted.
    await query(`UPDATE follows SET status='accepted', updated_at=NOW() WHERE follower_id=$1 AND followed_id=$2`, [targetId, req.user.id]);
    await query(`INSERT INTO follows (follower_id, followed_id, status, updated_at)
                 VALUES ($1,$2,'accepted',NOW())
                 ON CONFLICT(follower_id, followed_id) DO UPDATE SET status='accepted', updated_at=NOW()`, [req.user.id, targetId]);
    emitToUsers([targetId], { type: 'follow_accepted', user_id: req.user.id });
    emitToUsers([req.user.id], { type: 'follow_accepted', user_id: targetId });
    emitToUsers([req.user.id, targetId], { type: 'chats_changed' });
    return res.json({ ok: true, status: 'accepted' });
  }

  const status = reverseStatus === 'accepted' ? 'accepted' : 'pending';
  await query(`INSERT INTO follows (follower_id, followed_id, status, updated_at)
               VALUES ($1,$2,$3,NOW())
               ON CONFLICT(follower_id, followed_id) DO UPDATE SET status=excluded.status, updated_at=NOW()`, [req.user.id, targetId, status]);

  if (status === 'accepted') {
    emitToUsers([targetId], { type: 'follow_accepted', user_id: req.user.id });
    emitToUsers([req.user.id], { type: 'follow_accepted', user_id: targetId });
    emitToUsers([req.user.id, targetId], { type: 'chats_changed' });
  } else {
    emitToUsers([targetId], { type: 'follow_request', from: followUserSummary({
      id: req.user.id,
      username: req.user.username,
      nickname: req.user.nickname,
      pfp_url: req.user.pfp_url,
      status_text: req.user.status_text,
      last_seen: req.user.last_seen,
      is_deleted: req.user.is_deleted
    }) });
  }
  res.json({ ok: true, status });
}));

app.post('/api/follows/:id/accept', auth, asyncHandler(async (req, res) => {
  const requesterId = Number(req.params.id);
  if (!requesterId || requesterId === req.user.id) return res.status(400).json({ error: 'Invalid user.' });
  const r = await query(`UPDATE follows SET status='accepted', updated_at=NOW()
                         WHERE follower_id=$1 AND followed_id=$2 AND status='pending'`, [requesterId, req.user.id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Follow request not found.' });
  emitToUsers([requesterId], { type: 'follow_accepted', user_id: req.user.id });
  emitToUsers([req.user.id], { type: 'follow_accepted', user_id: requesterId });
  res.json({ ok: true });
}));

app.post('/api/follows/:id/ignore', auth, asyncHandler(async (req, res) => {
  const requesterId = Number(req.params.id);
  if (!requesterId) return res.status(400).json({ error: 'Invalid user.' });
  await query(`DELETE FROM follows WHERE follower_id=$1 AND followed_id=$2 AND status='pending'`, [requesterId, req.user.id]);
  res.json({ ok: true });
}));

app.post('/api/follows/:id/unfollow', auth, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  if (!targetId) return res.status(400).json({ error: 'Invalid user.' });
  await query(`DELETE FROM follows WHERE follower_id=$1 AND followed_id=$2`, [req.user.id, targetId]);
  res.json({ ok: true });
}));

app.get('/api/users/:id/follows', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const type = req.query.type === 'following' ? 'following' : 'followers';
  if (!id) return res.status(400).json({ error: 'Invalid user.' });
  if (id !== req.user.id && !(await canTalk(req.user.id, id))) {
    return res.status(403).json({ error: 'Follow each other to view this list.' });
  }
  const sql = type === 'followers'
    ? `SELECT u.id, u.username, u.nickname, u.pfp_url, u.status_text, u.last_seen, u.is_deleted
       FROM follows f JOIN users u ON u.id=f.follower_id
       WHERE f.followed_id=$1 AND f.status='accepted' AND u.is_deleted=FALSE
       ORDER BY f.updated_at DESC, u.nickname`
    : `SELECT u.id, u.username, u.nickname, u.pfp_url, u.status_text, u.last_seen, u.is_deleted
       FROM follows f JOIN users u ON u.id=f.followed_id
       WHERE f.follower_id=$1 AND f.status='accepted' AND u.is_deleted=FALSE
       ORDER BY f.updated_at DESC, u.nickname`;
  const r = await query(sql, [id]);
  res.json({ users: r.rows.map(followUserSummary) });
}));

// --- user search / blocks / reports ---
function publicProfile(u) {
  const deleted = !!u.is_deleted;
  return {
    id: u.id,
    username: deleted ? 'deleted_user' : u.username,
    nickname: deleted ? 'Unknown user' : u.nickname,
    pronouns: deleted ? '' : (u.pronouns || ''),
    bio: deleted ? '' : (u.bio || ''),
    status_text: deleted ? '' : (u.status_text || ''),
    pfp_url: deleted ? '' : (u.pfp_url || ''),
    banner_url: deleted ? '' : (u.banner_url || ''),
    last_seen: u.last_seen || null,
    is_deleted: deleted
  };
}

app.get('/api/users/:id/profile', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid user.' });
  const r = await query(`
    SELECT id, username, nickname, pronouns, bio, status_text, pfp_url, banner_url, last_seen, is_deleted
    FROM users WHERE id=$1 AND is_deleted = FALSE`, [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'User not found.' });
  const user = publicProfile(r.rows[0]);
  const [relation, counts] = await Promise.all([
    id === req.user.id ? Promise.resolve({ iFollow: 'none', theyFollow: 'none' }) : followRelation(req.user.id, id),
    followCounts(id)
  ]);
  res.json({
    user: {
      ...user,
      ...counts,
      relation,
      can_view_follows: id === req.user.id || relation.iFollow === 'accepted' || relation.theyFollow === 'accepted'
    }
  });
}));

app.get('/api/users/search', auth, asyncHandler(async (req, res) => {
  const q = sanitizeText(req.query.q, 32).toLowerCase();
  if (!q) return res.json({ users: [] });
  const r = await query(
    `SELECT id, username, nickname, pfp_url, status_text, last_seen FROM users
     WHERE (LOWER(username) LIKE $1 OR LOWER(nickname) LIKE $1) AND id <> $2 AND is_deleted = FALSE
     ORDER BY username LIMIT 20`,
    [`%${q}%`, req.user.id]
  );
  res.json({ users: r.rows });
}));

app.post('/api/users/:id/block', auth, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'Invalid user.' });
  await query(`INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES ($1,$2)`, [req.user.id, targetId]);
  res.json({ ok: true });
}));

app.post('/api/users/:id/unblock', auth, asyncHandler(async (req, res) => {
  const targetId = Number(req.params.id);
  await query(`DELETE FROM blocks WHERE blocker_id=$1 AND blocked_id=$2`, [req.user.id, targetId]);
  res.json({ ok: true });
}));

app.get('/api/blocks', auth, asyncHandler(async (req, res) => {
  const r = await query(`SELECT u.id, u.username, u.nickname, u.pfp_url FROM blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=$1 AND u.is_deleted = FALSE ORDER BY u.username`, [req.user.id]);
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
      cm.cleared_at, (cm.pin_hash IS NOT NULL) AS locked, cm.chat_theme, cm.chat_wallpaper, cm.nickname_override,
      (
        SELECT COUNT(*) FROM messages m
        LEFT JOIN read_state rs ON rs.chat_id=c.id AND rs.user_id=$1
        WHERE m.chat_id=c.id AND m.deleted=FALSE AND m.id > COALESCE(rs.last_read_message_id,0)
          AND (cm.cleared_at IS NULL OR m.created_at > cm.cleared_at)
          AND m.user_id <> $1
      ) AS unread_count
    FROM chats c
    JOIN chat_members cm ON cm.chat_id=c.id
    WHERE cm.user_id=$1
      AND (c.type='group' OR EXISTS (
        SELECT 1 FROM chat_members cm3
        JOIN follows f ON f.status='accepted'
          AND ((f.follower_id=$1 AND f.followed_id=cm3.user_id)
            OR (f.followed_id=$1 AND f.follower_id=cm3.user_id))
        WHERE cm3.chat_id=c.id AND cm3.user_id<>$1
      ))
    ORDER BY COALESCE((SELECT MAX(created_at) FROM messages WHERE chat_id=c.id), c.created_at) DESC
  `, [userId]);

  const rows = r.rows;
  for (const chat of rows) {
    // other user (for DMs)
    const o = await query(`
      SELECT u.id,
        CASE WHEN u.is_deleted THEN 'deleted_user' ELSE u.username END AS username,
        CASE WHEN u.is_deleted THEN 'Unknown user' ELSE u.nickname END AS nickname,
        CASE WHEN u.is_deleted THEN '' ELSE u.pfp_url END AS pfp_url,
        CASE WHEN u.is_deleted THEN '' ELSE u.status_text END AS status_text,
        u.last_seen, u.is_deleted
      FROM chat_members cm2 JOIN users u ON u.id=cm2.user_id
      WHERE cm2.chat_id=$1 AND cm2.user_id <> $2
      LIMIT 1
    `, [chat.id, userId]);
    chat.other_user = o.rows[0] || null;

    const lm = await query(`
      SELECT id, content, kind, attachment_name, created_at, user_id, deleted
      FROM messages WHERE chat_id=$1 ORDER BY created_at DESC, id DESC LIMIT 1
    `, [chat.id]);
    chat.last_message = lm.rows[0] || null;
    chat.unread_count = Number(chat.unread_count || 0);
    chat.locked = !!chat.locked;
  }
  return rows;
}

app.get('/api/chats', auth, asyncHandler(async (req, res) => {
  res.json({ chats: await listChatsForUser(req.user.id) });
}));

app.post('/api/chats/dm', auth, asyncHandler(async (req, res) => {
  const targetId = Number(req.body.user_id);
  if (!targetId || targetId === req.user.id) return res.status(400).json({ error: 'Invalid user.' });
  const target = await query(`SELECT id FROM users WHERE id=$1 AND is_deleted = FALSE`, [targetId]);
  if (!target.rowCount) return res.status(404).json({ error: 'User not found.' });
  if (await isBlockedEither(req.user.id, targetId)) return res.status(403).json({ error: 'Cannot start chat with this user.' });
  if (!(await canTalk(req.user.id, targetId))) return res.status(403).json({ error: 'Follow this user and wait for them to accept before messaging.' });

  const existing = await query(`
    SELECT c.id FROM chats c
    JOIN chat_members a ON a.chat_id=c.id AND a.user_id=$1
    JOIN chat_members b ON b.chat_id=c.id AND b.user_id=$2
    WHERE c.type='dm' LIMIT 1
  `, [req.user.id, targetId]);
  if (existing.rowCount) return res.json({ chat_id: existing.rows[0].id, existing: true });

  const c = await query(`INSERT INTO chats (type, created_by) VALUES ('dm', $1)`, [req.user.id]);
  const chatId = c.insertId;
  await query(`INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'member'), ($1,$3,'member')`, [chatId, req.user.id, targetId]);
  await query(`INSERT OR IGNORE INTO read_state (chat_id, user_id) VALUES ($1,$2), ($1,$3)`, [chatId, req.user.id, targetId]);
  emitToUsers([req.user.id, targetId], { type: 'chats_changed' });
  res.json({ chat_id: chatId, existing: false });
}));

app.post('/api/chats/group', auth, asyncHandler(async (req, res) => {
  const name = sanitizeText(req.body.name, 80);
  const memberIds = Array.isArray(req.body.member_ids) ? [...new Set(req.body.member_ids.map(Number).filter(n => n && n !== req.user.id))] : [];
  if (name.length < 2) return res.status(400).json({ error: 'Group name is required.' });
  if (memberIds.length < 1) return res.status(400).json({ error: 'Pick at least one member.' });
  const c = await query(`INSERT INTO chats (type, name, created_by) VALUES ('group', $1, $2)`, [name, req.user.id]);
  const chatId = c.insertId;
  await query(`INSERT INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'owner')`, [chatId, req.user.id]);
  await query(`INSERT OR IGNORE INTO read_state (chat_id, user_id) VALUES ($1,$2)`, [chatId, req.user.id]);
  let added = 0;
  for (const id of memberIds) {
    const exists = await query(`SELECT id FROM users WHERE id=$1 AND is_deleted = FALSE`, [id]);
    if (exists.rowCount && await canTalk(req.user.id, id)) {
      await query(`INSERT OR IGNORE INTO chat_members (chat_id, user_id, role) VALUES ($1,$2,'member')`, [chatId, id]);
      await query(`INSERT OR IGNORE INTO read_state (chat_id, user_id) VALUES ($1,$2)`, [chatId, id]);
      added++;
    }
  }
  if (!added) return res.status(403).json({ error: 'Follow each other and get accepted before creating a group.' });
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
    SELECT u.id,
           CASE WHEN u.is_deleted THEN 'deleted_user' ELSE u.username END AS username,
           CASE WHEN u.is_deleted THEN 'Unknown user' ELSE u.nickname END AS nickname,
           CASE WHEN u.is_deleted THEN '' ELSE u.pfp_url END AS pfp_url,
           CASE WHEN u.is_deleted THEN '' ELSE u.status_text END AS status_text,
           u.last_seen, u.is_deleted,
           cm.role, cm.nickname_override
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
  const chatRow = (await query(`SELECT type FROM chats WHERE id=$1`, [chatId])).rows[0];
  if (chatRow && chatRow.type === 'dm') {
    const other = (await query(`SELECT user_id FROM chat_members WHERE chat_id=$1 AND user_id<>$2 LIMIT 1`, [chatId, req.user.id])).rows[0];
    if (other && !(await canTalk(req.user.id, other.user_id))) return res.status(403).json({ error: 'Follow each other to view this chat.' });
  }
  if (m.pin_hash) {
    const pin = String(req.query.pin || '');
    const ok = pin && await bcrypt.compare(pin, m.pin_hash);
    if (!ok) return res.status(403).json({ error: 'Chat is locked.', locked: true });
  }
  const limit = Math.min(Number(req.query.limit || 100), 200);
  const before = req.query.before ? Number(req.query.before) : null;
  const params = [chatId, m.cleared_at, limit];
  let sql = `
    SELECT msg.id, msg.chat_id, msg.user_id, msg.content, msg.kind, msg.attachment_url, msg.attachment_name, msg.attachment_mime, msg.attachment_size,
           msg.reply_to, msg.created_at, msg.edited_at, msg.deleted, msg.pinned,
           u.username, u.nickname, u.pfp_url, u.is_deleted,
           rm.content AS reply_content, rm.kind AS reply_kind, rm.attachment_name AS reply_attachment_name, ru.nickname AS reply_nickname
    FROM messages msg
    JOIN users u ON u.id=msg.user_id
    LEFT JOIN messages rm ON rm.id=msg.reply_to
    LEFT JOIN users ru ON ru.id=rm.user_id
    WHERE msg.chat_id=$1 AND ($2 IS NULL OR msg.created_at > $2)
  `;
  if (before) { params.push(before); sql += ` AND msg.id < $${params.length}`; }
  sql += ` ORDER BY msg.id DESC LIMIT $3`;
  const r = await query(sql, params);
  const msgs = r.rows.reverse();
  const ids = msgs.map(x => x.id);
  let reactions = [];
  if (ids.length) {
    const rr = await query(`SELECT message_id, emoji, COUNT(*) as count, MAX(user_id = $2) as mine
                            FROM reactions WHERE message_id IN ($1) GROUP BY message_id, emoji ORDER BY emoji ASC`, [ids, req.user.id]);
    reactions = rr.rows;
  }
  const byMsg = {};
  for (const rx of reactions) {
    byMsg[rx.message_id] = byMsg[rx.message_id] || [];
    byMsg[rx.message_id].push({ emoji: rx.emoji, count: rx.count, mine: rx.mine });
  }
  // seen map: for messages sent by me, how many other members have read >= msg.id
  const seenRows = await query(`
    SELECT m.id as message_id, COUNT(rs.user_id) as seen_count
    FROM messages m
    JOIN read_state rs ON rs.chat_id = m.chat_id AND rs.user_id <> m.user_id AND rs.last_read_message_id >= m.id
    JOIN users u ON u.id = rs.user_id AND u.is_deleted = FALSE
    WHERE m.chat_id=$1 AND m.user_id=$2
    GROUP BY m.id
  `, [chatId, req.user.id]);
  const seenMap = {};
  for (const row of seenRows.rows) seenMap[row.message_id] = row.seen_count;
  for (const msg of msgs) {
    msg.reactions = byMsg[msg.id] || [];
    msg.seen_count = seenMap[msg.id] || 0;
    if (msg.is_deleted) { msg.nickname = 'Unknown user'; msg.username = 'deleted_user'; msg.pfp_url = ''; }
  }
  const prevRead = await query(`SELECT last_read_message_id FROM read_state WHERE chat_id=$1 AND user_id=$2`, [chatId, req.user.id]);
  const oldMax = Number(prevRead.rows[0]?.last_read_message_id || 0);
  await query(`INSERT INTO read_state (chat_id, user_id, last_read_message_id) VALUES ($1,$2, COALESCE((SELECT MAX(id) FROM messages WHERE chat_id=$1),0))
               ON CONFLICT(chat_id,user_id) DO UPDATE SET last_read_message_id=MAX(read_state.last_read_message_id, excluded.last_read_message_id)`, [chatId, req.user.id]);
  const curRead = await query(`SELECT last_read_message_id FROM read_state WHERE chat_id=$1 AND user_id=$2`, [chatId, req.user.id]);
  if (Number(curRead.rows[0]?.last_read_message_id || 0) > oldMax) {
    const members = (await getChatMemberIds(chatId)).filter(id => id !== req.user.id);
    emitToUsers(members, { type: 'messages_seen', chat_id: chatId, user_id: req.user.id });
  }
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

app.post('/api/chats/:id/messages', auth, attachmentUpload.single('file'), asyncHandler(async (req, res) => {
  const chatId = Number(req.params.id);
  const m = await getMembership(chatId, req.user.id);
  if (!m) return res.status(404).json({ error: 'Chat not found.' });
  const body = req.body || {};
  const content = sanitizeText(body.content, 4000);
  const replyTo = body.reply_to ? Number(body.reply_to) : null;
  const kindInput = sanitizeText(body.kind || '', 20).toLowerCase();
  const locationLat = body.lat !== undefined && body.lat !== '' ? Number(body.lat) : null;
  const locationLng = body.lng !== undefined && body.lng !== '' ? Number(body.lng) : null;
  const chat = (await query(`SELECT * FROM chats WHERE id=$1`, [chatId])).rows[0];
  if (chat && chat.type === 'dm') {
    const other = (await query(`SELECT user_id FROM chat_members WHERE chat_id=$1 AND user_id<>$2 LIMIT 1`, [chatId, req.user.id])).rows[0];
    if (other) {
      if (await isBlockedEither(req.user.id, other.user_id)) return res.status(403).json({ error: 'Messaging is unavailable in this chat.' });
      if (!(await canTalk(req.user.id, other.user_id))) return res.status(403).json({ error: 'Follow each other before messaging.' });
    }
  }
  if (replyTo) {
    const rr = await query(`SELECT id FROM messages WHERE id=$1 AND chat_id=$2`, [replyTo, chatId]);
    if (!rr.rowCount) return res.status(400).json({ error: 'Reply target not found.' });
  }

  let kind = 'text';
  let attachment_url = '';
  let attachment_name = '';
  let attachment_mime = '';
  let attachment_size = 0;
  let finalContent = content;

  if (req.file) {
    attachment_url = `/uploads/${req.file.filename}`;
    attachment_name = sanitizeText(req.file.originalname || req.file.filename, 180);
    attachment_mime = req.file.mimetype || '';
    attachment_size = Number(req.file.size || 0);
    if (attachment_mime.startsWith('image/')) kind = 'image';
    else if (attachment_mime.startsWith('video/')) kind = 'video';
    else if (attachment_mime.startsWith('audio/')) kind = (kindInput === 'voice') ? 'voice' : 'audio';
    else kind = 'file';
  } else if (kindInput === 'location') {
    if (!Number.isFinite(locationLat) || !Number.isFinite(locationLng)) return res.status(400).json({ error: 'Invalid location.' });
    kind = 'location';
    finalContent = JSON.stringify({ lat: locationLat, lng: locationLng, label: content || 'Shared location' });
  } else {
    if (!content) return res.status(400).json({ error: 'Message cannot be empty.' });
    kind = 'text';
  }

  const r = await query(
    `INSERT INTO messages (chat_id, user_id, content, kind, attachment_url, attachment_name, attachment_mime, attachment_size, reply_to)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [chatId, req.user.id, finalContent, kind, attachment_url, attachment_name, attachment_mime, attachment_size, replyTo]
  );
  const msgId = r.insertId;
  const members = await getChatMemberIds(chatId);
  for (const uid of members) {
    const payload = await getMessagePayload(msgId, uid);
    emitToUsers([uid], { type: 'message_new', chat_id: chatId, message: payload });
  }
  const mine = await getMessagePayload(msgId, req.user.id);
  res.json({ message: mine });
}));

app.put('/api/messages/:id', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const content = sanitizeText(req.body.content, 4000);
  if (!content) return res.status(400).json({ error: 'Message cannot be empty.' });
  const r = await query(`SELECT * FROM messages WHERE id=$1`, [id]);
  const msg = r.rows[0];
  if (!msg || msg.user_id !== req.user.id) return res.status(404).json({ error: 'Message not found.' });
  if (msg.deleted) return res.status(400).json({ error: 'Cannot edit deleted message.' });
  if (msg.kind !== 'text') return res.status(400).json({ error: 'Only text messages can be edited.' });
  await query(`UPDATE messages SET content=$1, edited_at=NOW() WHERE id=$2`, [content, id]);
  await emitMessageUpdate(id);
  const payload = await getMessagePayload(id, req.user.id);
  res.json({ message: payload });
}));

app.delete('/api/messages/:id', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const r = await query(`SELECT * FROM messages WHERE id=$1`, [id]);
  const msg = r.rows[0];
  if (!msg || msg.user_id !== req.user.id) return res.status(404).json({ error: 'Message not found.' });
  await query(`UPDATE messages SET deleted=true, content='', attachment_url='', attachment_name='', attachment_mime='', attachment_size=0, edited_at=NOW() WHERE id=$1`, [id]);
  await emitMessageUpdate(id);
  res.json({ ok: true });
}));

app.post('/api/messages/:id/pin', auth, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const msg = await canAccessMessage(req.user.id, id);
  if (!msg) return res.status(404).json({ error: 'Message not found.' });
  await query(`UPDATE messages SET pinned = NOT pinned WHERE id=$1`, [id]);
  const up = await query(`SELECT pinned FROM messages WHERE id=$1`, [id]);
  await emitMessageUpdate(id);
  res.json({ ok: true, pinned: !!(up.rows[0] && up.rows[0].pinned) });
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
    await query(`INSERT OR IGNORE INTO reactions (message_id, user_id, emoji) VALUES ($1,$2,$3)`, [id, req.user.id, emoji]);
  }
  const members = await getChatMemberIds(msg.chat_id);
  for (const uid of members) {
    const rr = await query(`SELECT emoji, COUNT(*) as count, MAX(user_id = $2) as mine FROM reactions WHERE message_id=$1 GROUP BY emoji ORDER BY emoji ASC`, [id, uid]);
    emitToUsers([uid], { type: 'reaction_updated', chat_id: msg.chat_id, message_id: id, reactions: rr.rows });
  }
  const rrMine = await query(`SELECT emoji, COUNT(*) as count, MAX(user_id = $2) as mine FROM reactions WHERE message_id=$1 GROUP BY emoji ORDER BY emoji ASC`, [id, req.user.id]);
  res.json({ reactions: rrMine.rows });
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
  const wallpaper = req.body.chat_wallpaper !== undefined ? sanitizeText(req.body.chat_wallpaper, 500) : (m.chat_wallpaper || '');
  const nicknameOverride = req.body.nickname_override !== undefined ? sanitizeText(req.body.nickname_override, 50) : (m.nickname_override || '');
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

// --- websocket (local sockets + Redis pub/sub for cross-process realtime) ---
const socketsByUser = new Map(); // userId -> Set(ws)

function wsSend(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}

function emitLocalToUsers(userIds, data) {
  for (const uid of userIds) {
    const set = socketsByUser.get(Number(uid));
    if (!set) continue;
    for (const ws of set) wsSend(ws, data);
  }
}

function emitLocalBroadcast(data) {
  const payload = JSON.stringify(data);
  wss.clients.forEach(ws => { if (ws.readyState === WebSocket.OPEN) ws.send(payload); });
}

function emitToUsers(userIds, data) {
  const ids = [...new Set(userIds.map(Number))];
  emitLocalToUsers(ids, data);
  // Redis pub/sub carries the event to any other app processes; remote handlers
  // ignore our own INSTANCE_ID so local clients never receive duplicates.
  publishEvent(EVENT_CHANNEL, { targets: ids, data });
}

function broadcastPresence(userId, online, lastSeen) {
  const data = { type: 'presence', user_id: Number(userId), online: !!online, last_seen: lastSeen || new Date().toISOString() };
  emitLocalBroadcast(data);
  publishEvent(BROADCAST_CHANNEL, { data });
}

setRedisEventHandler((channel, msg) => {
  if (channel === EVENT_CHANNEL && Array.isArray(msg.targets)) emitLocalToUsers(msg.targets, msg.data);
  else if (channel === BROADCAST_CHANNEL) emitLocalBroadcast(msg.data);
});

async function getOnlineUserIds() {
  const local = Array.from(socketsByUser.keys()).map(Number);
  const remote = await getRedisOnlineUserIds();
  return [...new Set([...local, ...remote])];
}

async function getMessagePayload(messageId, viewerId = null) {
  const r = await query(`
    SELECT msg.id, msg.chat_id, msg.user_id, msg.content, msg.kind, msg.attachment_url, msg.attachment_name, msg.attachment_mime, msg.attachment_size,
           msg.reply_to, msg.created_at, msg.edited_at, msg.deleted, msg.pinned,
           u.username, u.nickname, u.pfp_url, u.is_deleted,
           rm.content AS reply_content, rm.kind AS reply_kind, rm.attachment_name AS reply_attachment_name, ru.nickname AS reply_nickname
    FROM messages msg
    JOIN users u ON u.id=msg.user_id
    LEFT JOIN messages rm ON rm.id=msg.reply_to
    LEFT JOIN users ru ON ru.id=rm.user_id
    WHERE msg.id=$1`, [messageId]);
  const msg = r.rows[0];
  if (!msg) return null;
  const rr = await query(`
    SELECT emoji, COUNT(*) as count, MAX(user_id = $2) as mine
    FROM reactions WHERE message_id=$1 GROUP BY emoji ORDER BY COUNT(*) DESC, emoji ASC
  `, [messageId, viewerId || 0]);
  const seen = await query(`
    SELECT COUNT(*) AS cnt FROM read_state rs
    JOIN users u ON u.id = rs.user_id AND u.is_deleted = FALSE
    WHERE rs.chat_id=$1 AND rs.user_id <> $2 AND rs.last_read_message_id >= $3
  `, [msg.chat_id, msg.user_id, msg.id]);
  msg.reactions = rr.rows;
  msg.seen_count = Number(seen.rows[0]?.cnt || 0);
  if (msg.is_deleted) { msg.nickname = 'Unknown user'; msg.username = 'deleted_user'; msg.pfp_url = ''; }
  return msg;
}

async function emitMessageUpdate(messageId) {
  const base = await getMessagePayload(messageId, 0);
  if (!base) return;
  const members = await getChatMemberIds(base.chat_id);
  for (const uid of members) {
    const personalized = await getMessagePayload(messageId, uid);
    emitToUsers([uid], { type: 'message_updated', chat_id: base.chat_id, message: personalized });
  }
}

wss.on('connection', async (ws, req, user) => {
  ws.userId = user.id;
  ws.isAlive = true;
  if (!socketsByUser.has(user.id)) socketsByUser.set(user.id, new Set());
  socketsByUser.get(user.id).add(ws);
  markRedisOnline(user.id);
  wsSend(ws, { type: 'hello', user: safeUser(user), online_user_ids: await getOnlineUserIds() });
  broadcastPresence(user.id, true, new Date().toISOString());
  query(`UPDATE users SET last_seen=NOW() WHERE id=$1`, [user.id]).catch(() => {});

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
    if (msg.type === 'mark_read') {
      const chatId = Number(msg.chat_id);
      const m = await getMembership(chatId, user.id);
      if (!m) return;
      const prevRead = await query(`SELECT last_read_message_id FROM read_state WHERE chat_id=$1 AND user_id=$2`, [chatId, user.id]);
      const oldMax = Number(prevRead.rows[0]?.last_read_message_id || 0);
      await query(`INSERT INTO read_state (chat_id, user_id, last_read_message_id)
                   VALUES ($1,$2, COALESCE((SELECT MAX(id) FROM messages WHERE chat_id=$1),0))
                   ON CONFLICT(chat_id,user_id) DO UPDATE SET last_read_message_id=MAX(read_state.last_read_message_id, excluded.last_read_message_id)`, [chatId, user.id]);
      const curRead = await query(`SELECT last_read_message_id FROM read_state WHERE chat_id=$1 AND user_id=$2`, [chatId, user.id]);
      if (Number(curRead.rows[0]?.last_read_message_id || 0) > oldMax) {
        const members = await getChatMemberIds(chatId);
        emitToUsers(members.filter(id => id !== user.id), { type: 'messages_seen', chat_id: chatId, user_id: user.id });
      }
    }
  });
  ws.on('close', async () => {
    const set = socketsByUser.get(user.id);
    if (set) { set.delete(ws); if (set.size === 0) socketsByUser.delete(user.id); }
    if (!socketsByUser.has(user.id)) {
      markRedisOffline(user.id);
      try {
        await query(`UPDATE users SET last_seen=NOW() WHERE id=$1`, [user.id]);
        broadcastPresence(user.id, false, new Date().toISOString());
      } catch {}
    }
  });
});

const wsPing = setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
    if (ws.userId) markRedisOnline(ws.userId);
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
  if (err.message === 'Only image files are allowed' || err.message === 'Unsupported file type') {
    return res.status(400).json({ error: err.message });
  }
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'File too large (max 25MB for attachments, 8MB for images).' });
  res.status(500).json({ error: 'Server error.' });
});

async function start() {
  await initDb();
  await initRedis();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`NetLearn running on http://0.0.0.0:${PORT}`);
  });
}
start().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
