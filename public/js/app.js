(() => {
  const token = sessionStorage.getItem('netlearn_token');
  if (!token) { window.location.replace('/'); return; }

  // --- State ---
  const state = {
    me: null,
    chats: [],
    activeChatId: null,
    activeChat: null,
    members: [],
    messages: [],
    replyTo: null,
    typingUsers: new Map(),
    unlockedChats: new Set(), // session-only
    ws: null,
    wsTimer: null,
    pendingContextMessage: null,
  };

  // --- Elements ---
  const $ = (id) => document.getElementById(id);
  const dmList = $('dmList');
  const groupList = $('groupList');
  const messagesEl = $('messages');
  const emptyState = $('emptyState');
  const chatTitle = $('chatTitle');
  const chatSubtitle = $('chatSubtitle');
  const chatHeaderAvatar = $('chatHeaderAvatar');
  const composerForm = $('composerForm');
  const messageInput = $('messageInput');
  const replyPreview = $('replyPreview');
  const replyPreviewName = $('replyPreviewName');
  const replyPreviewContent = $('replyPreviewContent');
  const typingIndicator = $('typingIndicator');
  const chatMenu = $('chatMenu');
  const modalOverlay = $('modalOverlay');
  const modalTitle = $('modalTitle');
  const modalBody = $('modalBody');
  const modalFooter = $('modalFooter');
  const settingsOverlay = $('settingsOverlay');
  const contextMenu = $('messageContextMenu');
  const toastWrap = $('toastWrap');

  // --- Utils ---
  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  function fmtTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function fmtDay(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
  }
  function initials(name) {
    const n = (name || '?').trim();
    return (n[0] || '?').toUpperCase();
  }
  function toast(text, type='') {
    const t = document.createElement('div');
    t.className = 'toast ' + type;
    t.textContent = text;
    toastWrap.appendChild(t);
    setTimeout(() => { t.remove(); }, 3200);
  }
  function avatarHtml(url, name, cls='avatar') {
    if (url) return `<div class="${cls}"><img src="${escapeHtml(url)}" alt=""></div>`;
    return `<div class="${cls}"><span>${escapeHtml(initials(name))}</span></div>`;
  }
  function avatarNode(url, name) {
    if (url) return `<img src="${escapeHtml(url)}" alt="">`;
    return `<span>${escapeHtml(initials(name))}</span>`;
  }

  async function api(path, opts={}) {
    const res = await fetch(path, {
      ...opts,
      headers: {
        ...(opts.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        Authorization: 'Bearer ' + token,
        ...(opts.headers || {})
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Request failed');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function closeModal() {
    modalOverlay.classList.remove('show');
    modalOverlay.setAttribute('aria-hidden', 'true');
    modalBody.innerHTML = '';
    modalFooter.innerHTML = '';
  }
  function openModal(title, bodyHtml, footerHtml='') {
    modalTitle.textContent = title;
    modalBody.innerHTML = bodyHtml;
    modalFooter.innerHTML = footerHtml;
    modalOverlay.classList.add('show');
    modalOverlay.setAttribute('aria-hidden', 'false');
  }
  $('modalClose').addEventListener('click', closeModal);
  modalOverlay.addEventListener('click', (e) => { if (e.target === modalOverlay) closeModal(); });

  // --- Auth / session ---
  async function loadMe() {
    try {
      const data = await api('/api/auth/me');
      state.me = data.user;
      sessionStorage.setItem('netlearn_user', JSON.stringify(data.user));
      applyMe();
      applyTheme(state.me.theme_pref || 'dark');
    } catch (e) {
      sessionStorage.removeItem('netlearn_token');
      sessionStorage.removeItem('netlearn_user');
      window.location.replace('/');
    }
  }

  function applyMe() {
    const me = state.me;
    if (!me) return;
    $('meName').textContent = me.nickname || me.username;
    $('meStatus').textContent = me.status_text || 'Online';
    const av = $('meAvatar');
    av.innerHTML = me.pfp_url ? `<img src="${escapeHtml(me.pfp_url)}" alt="">` : `<span>${escapeHtml(initials(me.nickname))}</span>`;
    // settings preview
    $('settingsNickname').value = me.nickname || '';
    $('settingsPronouns').value = me.pronouns || '';
    $('settingsBio').value = me.bio || '';
    $('settingsStatus').value = me.status_text || '';
    $('settingsPreviewName').textContent = me.nickname || me.username;
    $('settingsPreviewUsername').textContent = '@' + me.username;
    $('accountUsername').textContent = me.username;
    const sav = $('settingsAvatarPreview');
    sav.innerHTML = me.pfp_url ? `<img src="${escapeHtml(me.pfp_url)}" alt="">` : `<span id="settingsAvatarFallback">${escapeHtml(initials(me.nickname))}</span>`;
    const banner = $('settingsBannerPreview');
    if (me.banner_url) {
      banner.style.backgroundImage = `url('${me.banner_url.replace(/'/g, "\\'")}')`;
      banner.innerHTML = '';
    } else {
      banner.style.backgroundImage = '';
      banner.innerHTML = '<span class="banner-hint">Banner</span>';
    }
    document.querySelectorAll('input[name="themePref"]').forEach(r => { r.checked = r.value === (me.theme_pref || 'dark'); });
  }

  function applyTheme(theme) {
    document.body.classList.toggle('theme-light', theme === 'light');
    document.body.classList.toggle('theme-dark', theme !== 'light');
  }

  // --- Chats ---
  async function loadChats(selectId=null) {
    const data = await api('/api/chats');
    state.chats = data.chats || [];
    renderChatLists();
    if (selectId) {
      await openChat(selectId);
    } else if (state.activeChatId) {
      const still = state.chats.find(c => c.id === state.activeChatId);
      if (still) renderChatLists();
      else resetActiveChat();
    }
  }

  function chatDisplayName(chat) {
    if (chat.type === 'group') return chat.name || 'Group';
    const o = chat.other_user || {};
    return chat.nickname_override || o.nickname || o.username || 'Direct Message';
  }
  function chatPreview(chat) {
    const lm = chat.last_message;
    if (!lm) return 'No messages yet';
    if (lm.deleted) return 'Message deleted';
    return lm.content || '';
  }
  function chatAvatar(chat) {
    if (chat.type === 'group') return { url: '', name: chat.name || 'G' };
    const o = chat.other_user || {};
    return { url: o.pfp_url || '', name: chat.nickname_override || o.nickname || o.username || 'U' };
  }

  function renderChatLists() {
    const dms = state.chats.filter(c => c.type === 'dm');
    const groups = state.chats.filter(c => c.type === 'group');
    dmList.innerHTML = dms.length ? dms.map(chatItemHtml).join('') : '<div class="muted small" style="padding:8px;">No DMs yet.</div>';
    groupList.innerHTML = groups.length ? groups.map(chatItemHtml).join('') : '<div class="muted small" style="padding:8px;">No groups yet.</div>';
    document.querySelectorAll('.chat-item').forEach(el => {
      el.addEventListener('click', () => openChat(Number(el.dataset.chatId)));
    });
  }

  function chatItemHtml(chat) {
    const av = chatAvatar(chat);
    const active = chat.id === state.activeChatId ? 'active' : '';
    const time = chat.last_message?.created_at ? fmtTime(chat.last_message.created_at) : '';
    const unread = chat.unread_count > 0 ? `<span class="unread-badge">${chat.unread_count}</span>` : '';
    const lock = chat.locked ? ' 🔒' : '';
    return `
      <div class="chat-item ${active}" data-chat-id="${chat.id}">
        ${avatarHtml(av.url, av.name, 'avatar')}
        <div class="chat-item-text">
          <div class="chat-item-top">
            <span class="chat-item-name">${escapeHtml(chatDisplayName(chat))}${lock}</span>
            <span class="chat-item-time">${escapeHtml(time)}</span>
          </div>
          <div class="chat-item-preview">${escapeHtml(chatPreview(chat))}${unread}</div>
        </div>
      </div>`;
  }

  function resetActiveChat() {
    state.activeChatId = null;
    state.activeChat = null;
    state.members = [];
    state.messages = [];
    state.replyTo = null;
    chatTitle.textContent = 'Select a chat';
    chatSubtitle.textContent = 'Choose a DM or group to start messaging';
    chatHeaderAvatar.innerHTML = '<span>#</span>';
    messagesEl.innerHTML = '';
    messagesEl.appendChild(emptyState);
    emptyState.style.display = 'block';
    updateReplyPreview();
  }

  async function openChat(chatId) {
    state.activeChatId = chatId;
    renderChatLists();
    closeSidebar();
    chatMenu.classList.remove('show');
    try {
      const data = await api(`/api/chats/${chatId}`);
      state.activeChat = data.chat;
      state.members = data.members || [];
      updateChatHeader();
      // lock handling
      if (state.activeChat.locked && !state.unlockedChats.has(chatId)) {
        await promptUnlock(chatId);
        return;
      }
      await loadMessages(chatId);
      await loadChats(); // refresh unread counts
      // ensure active selection remains
      state.activeChatId = chatId;
      renderChatLists();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function updateChatHeader() {
    const chat = state.activeChat;
    if (!chat) return;
    // find chat list item for name/avatar
    const listChat = state.chats.find(c => c.id === chat.id);
    const name = listChat ? chatDisplayName(listChat) : (chat.type === 'group' ? chat.name : 'Direct Message');
    chatTitle.textContent = name;
    if (chat.type === 'group') {
      chatSubtitle.textContent = `${state.members.length} members`;
      chatHeaderAvatar.innerHTML = '<span>#</span>';
    } else {
      const other = state.members.find(m => m.id !== state.me.id) || listChat?.other_user || {};
      chatSubtitle.textContent = other.status_text || ('@' + (other.username || 'user'));
      chatHeaderAvatar.innerHTML = other.pfp_url ? `<img src="${escapeHtml(other.pfp_url)}" alt="">` : `<span>${escapeHtml(initials(name))}</span>`;
    }
    applyChatTheme();
  }

  async function promptUnlock(chatId) {
    openModal('Chat is locked', `
      <p class="muted" style="margin-top:0">Enter the 4-digit PIN to open this chat.</p>
      <div class="field">
        <label>PIN</label>
        <input id="unlockPinInput" type="password" inputmode="numeric" maxlength="4" placeholder="••••" />
      </div>
    `, `
      <button class="btn btn-ghost-dark" id="unlockCancelBtn">Cancel</button>
      <button class="btn btn-white" id="unlockSubmitBtn">Unlock</button>
    `);
    $('unlockCancelBtn').onclick = () => { closeModal(); };
    $('unlockSubmitBtn').onclick = async () => {
      const pin = $('unlockPinInput').value.trim();
      try {
        await api(`/api/chats/${chatId}/unlock`, { method: 'POST', body: JSON.stringify({ pin }) });
        state.unlockedChats.add(chatId);
        closeModal();
        await loadMessages(chatId);
      } catch (e) { toast(e.message, 'error'); }
    };
  }

  async function loadMessages(chatId) {
    const pin = state.unlockedChats.has(chatId) ? (state._pins && state._pins.get(chatId)) : null;
    // We don't store PINs. For locked chats, we unlock via /unlock then fetch without pin is blocked by server.
    // So we need to pass pin in query. We'll ask for it and store in memory for this session only.
    let url = `/api/chats/${chatId}/messages?limit=150`;
    if (state.activeChat && state.activeChat.locked) {
      const pinVal = sessionPinFor(chatId);
      if (!pinVal) { await promptUnlockAndStore(chatId); return; }
      url += `&pin=${encodeURIComponent(pinVal)}`;
    }
    try {
      const data = await api(url);
      if (state.activeChatId !== chatId) return;
      state.messages = data.messages || [];
      renderMessages();
    } catch (e) {
      if (e.status === 403 && e.data && e.data.locked) {
        state.unlockedChats.delete(chatId);
        sessionPins().delete(chatId);
        await promptUnlockAndStore(chatId);
        return;
      }
      toast(e.message, 'error');
    }
  }

  function sessionPins() {
    if (!state._pins) state._pins = new Map();
    return state._pins;
  }
  function sessionPinFor(chatId) { return sessionPins().get(chatId) || null; }

  async function promptUnlockAndStore(chatId) {
    openModal('Chat is locked', `
      <p class="muted" style="margin-top:0">Enter the 4-digit PIN to open this chat.</p>
      <div class="field">
        <label>PIN</label>
        <input id="unlockPinInput" type="password" inputmode="numeric" maxlength="4" placeholder="••••" />
      </div>
    `, `
      <button class="btn btn-ghost-dark" id="unlockCancelBtn">Cancel</button>
      <button class="btn btn-white" id="unlockSubmitBtn">Unlock</button>
    `);
    $('unlockCancelBtn').onclick = () => { closeModal(); };
    $('unlockSubmitBtn').onclick = async () => {
      const pin = $('unlockPinInput').value.trim();
      if (!/^\d{4}$/.test(pin)) { toast('Enter a 4-digit PIN.', 'warn'); return; }
      try {
        await api(`/api/chats/${chatId}/unlock`, { method: 'POST', body: JSON.stringify({ pin }) });
        sessionPins().set(chatId, pin);
        state.unlockedChats.add(chatId);
        closeModal();
        await loadMessages(chatId);
      } catch (e) { toast(e.message, 'error'); }
    };
  }

  function renderMessages() {
    if (!state.activeChatId) { resetActiveChat(); return; }
    if (!state.messages.length) {
      messagesEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">&lt;/&gt;</div>
          <h2>No messages yet</h2>
          <p>Say hello to start the conversation.</p>
        </div>`;
      return;
    }
    let html = '';
    let lastDay = '';
    for (const msg of state.messages) {
      const day = fmtDay(msg.created_at);
      if (day && day !== lastDay) {
        html += `<div class="day-divider"><span>${escapeHtml(day)}</span></div>`;
        lastDay = day;
      }
      html += messageHtml(msg);
    }
    messagesEl.innerHTML = html;
    messagesEl.scrollTop = messagesEl.scrollHeight;
    bindMessageEvents();
  }

  function messageHtml(msg) {
    const mine = msg.user_id === state.me.id;
    const name = msg.nickname || msg.username || 'User';
    const deleted = !!msg.deleted;
    const content = deleted ? 'This message was deleted.' : escapeHtml(msg.content);
    const reply = msg.reply_to ? `
      <div class="reply-snippet">
        <strong>${escapeHtml(msg.reply_nickname || 'User')}</strong>
        <span>${escapeHtml((msg.reply_content || '').slice(0, 120))}</span>
      </div>` : '';
    const edited = msg.edited_at && !deleted ? '<span class="msg-edited">(edited)</span>' : '';
    const pin = msg.pinned ? '<div class="pin-tag">📌 Pinned</div>' : '';
    const reactions = (msg.reactions || []).map(r => `
      <button class="reaction-chip ${r.mine ? 'mine' : ''}" data-react-msg="${msg.id}" data-emoji="${escapeHtml(r.emoji)}">
        ${escapeHtml(r.emoji)} ${r.count}
      </button>`).join('');
    return `
      <div class="msg ${mine ? 'me' : ''} ${deleted ? 'deleted' : ''} ${msg.pinned ? 'pinned' : ''}" data-msg-id="${msg.id}">
        <div class="msg-avatar">${msg.pfp_url ? `<img src="${escapeHtml(msg.pfp_url)}" alt="">` : escapeHtml(initials(name))}</div>
        <div class="msg-body">
          <div class="msg-meta">
            <span class="msg-name">${escapeHtml(name)}</span>
            <span>${escapeHtml(fmtTime(msg.created_at))}</span>
          </div>
          ${pin}
          <div class="msg-bubble" data-bubble-id="${msg.id}">
            ${reply}
            <span class="msg-content">${content}</span>${edited}
          </div>
          ${reactions ? `<div class="reactions">${reactions}</div>` : ''}
        </div>
      </div>`;
  }

  function bindMessageEvents() {
    // reaction clicks
    messagesEl.querySelectorAll('[data-react-msg]').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const id = Number(btn.dataset.reactMsg);
        const emoji = btn.dataset.emoji;
        try { await api(`/api/messages/${id}/reactions`, { method: 'POST', body: JSON.stringify({ emoji }) }); }
        catch (err) { toast(err.message, 'error'); }
      });
    });

    // context menu (desktop right click / mobile long press)
    messagesEl.querySelectorAll('.msg-bubble').forEach(bubble => {
      const id = Number(bubble.dataset.bubbleId);
      bubble.addEventListener('contextmenu', (e) => { e.preventDefault(); showContextMenu(e.clientX, e.clientY, id); });
      let pressTimer = null;
      bubble.addEventListener('touchstart', (e) => {
        const t = e.touches[0];
        pressTimer = setTimeout(() => showContextMenu(t.clientX, t.clientY, id), 450);
      }, { passive: true });
      bubble.addEventListener('touchend', () => clearTimeout(pressTimer));
      bubble.addEventListener('touchmove', () => clearTimeout(pressTimer));
    });
  }

  function showContextMenu(x, y, messageId) {
    const msg = state.messages.find(m => m.id === messageId);
    if (!msg) return;
    state.pendingContextMessage = msg;
    const mine = msg.user_id === state.me.id;
    // show/hide edit/delete based on ownership
    contextMenu.querySelector('[data-msg-action="edit"]').style.display = (mine && !msg.deleted) ? '' : 'none';
    contextMenu.querySelector('[data-msg-action="delete"]').style.display = (mine && !msg.deleted) ? '' : 'none';
    contextMenu.querySelector('[data-msg-action="reply"]').style.display = !msg.deleted ? '' : 'none';
    contextMenu.querySelector('[data-msg-action="pin"]').style.display = !msg.deleted ? '' : 'none';
    contextMenu.classList.remove('hidden');
    const menuW = 180, menuH = 220;
    const left = Math.min(x, window.innerWidth - menuW - 10);
    const top = Math.min(y, window.innerHeight - menuH - 10);
    contextMenu.style.left = left + 'px';
    contextMenu.style.top = top + 'px';
  }
  function hideContextMenu() { contextMenu.classList.add('hidden'); state.pendingContextMessage = null; }
  document.addEventListener('click', (e) => { if (!contextMenu.contains(e.target)) hideContextMenu(); });
  document.addEventListener('scroll', hideContextMenu, true);
  window.addEventListener('resize', hideContextMenu);

  contextMenu.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-msg-action]');
    if (!btn || !state.pendingContextMessage) return;
    const action = btn.dataset.msgAction;
    const msg = state.pendingContextMessage;
    hideContextMenu();
    if (action === 'reply') {
      state.replyTo = msg;
      updateReplyPreview();
      messageInput.focus();
    } else if (action === 'react') {
      openEmojiPickerForMessage(msg);
    } else if (action === 'pin') {
      try { await api(`/api/messages/${msg.id}/pin`, { method: 'POST' }); }
      catch (err) { toast(err.message, 'error'); }
    } else if (action === 'edit') {
      openEditMessage(msg);
    } else if (action === 'delete') {
      openDeleteMessage(msg);
    }
  });

  function openEmojiPickerForMessage(msg) {
    const emojis = ['👍','❤️','😂','😮','😢','🔥','🎉','✅'];
    openModal('React to message', `
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${emojis.map(e => `<button class="btn btn-ghost-dark" data-pick-emoji="${e}" style="font-size:22px;padding:10px 14px">${e}</button>`).join('')}
      </div>
    `);
    modalBody.querySelectorAll('[data-pick-emoji]').forEach(b => b.addEventListener('click', async () => {
      try { await api(`/api/messages/${msg.id}/reactions`, { method: 'POST', body: JSON.stringify({ emoji: b.dataset.pickEmoji }) }); closeModal(); }
      catch (err) { toast(err.message, 'error'); }
    }));
  }

  function openEditMessage(msg) {
    openModal('Edit message', `
      <div class="field">
        <label>Message</label>
        <textarea id="editMessageText" rows="4" maxlength="4000">${escapeHtml(msg.content)}</textarea>
      </div>
    `, `
      <button class="btn btn-ghost-dark" id="cancelEditMsg">Cancel</button>
      <button class="btn btn-white" id="saveEditMsg">Save</button>
    `);
    $('cancelEditMsg').onclick = closeModal;
    $('saveEditMsg').onclick = async () => {
      const content = $('editMessageText').value.trim();
      if (!content) return toast('Message cannot be empty.', 'warn');
      try { await api(`/api/messages/${msg.id}`, { method: 'PUT', body: JSON.stringify({ content }) }); closeModal(); }
      catch (err) { toast(err.message, 'error'); }
    };
  }

  function openDeleteMessage(msg) {
    openModal('Delete message', `<p class="muted" style="margin:0">Delete this message? This cannot be undone.</p>`, `
      <button class="btn btn-ghost-dark" id="cancelDeleteMsg">Cancel</button>
      <button class="btn btn-danger" id="confirmDeleteMsg">Delete</button>
    `);
    $('cancelDeleteMsg').onclick = closeModal;
    $('confirmDeleteMsg').onclick = async () => {
      try { await api(`/api/messages/${msg.id}`, { method: 'DELETE' }); closeModal(); }
      catch (err) { toast(err.message, 'error'); }
    };
  }

  // --- Composer ---
  function updateReplyPreview() {
    if (!state.replyTo) {
      replyPreview.classList.add('hidden');
      replyPreviewName.textContent = '';
      replyPreviewContent.textContent = '';
      return;
    }
    replyPreview.classList.remove('hidden');
    replyPreviewName.textContent = state.replyTo.nickname || state.replyTo.username || 'User';
    replyPreviewContent.textContent = state.replyTo.content || '';
  }
  $('cancelReplyBtn').addEventListener('click', () => { state.replyTo = null; updateReplyPreview(); });

  composerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const content = messageInput.value.trim();
    if (!content || !state.activeChatId) return;
    messageInput.value = '';
    const payload = { content };
    if (state.replyTo) payload.reply_to = state.replyTo.id;
    try {
      await api(`/api/chats/${state.activeChatId}/messages`, { method: 'POST', body: JSON.stringify(payload) });
      state.replyTo = null;
      updateReplyPreview();
    } catch (err) {
      toast(err.message, 'error');
      messageInput.value = content;
    }
  });

  // typing
  let lastTypingSent = 0;
  messageInput.addEventListener('input', () => {
    if (!state.ws || state.ws.readyState !== WebSocket.OPEN || !state.activeChatId) return;
    const now = Date.now();
    if (now - lastTypingSent < 2000) return;
    lastTypingSent = now;
    state.ws.send(JSON.stringify({ type: 'typing', chat_id: state.activeChatId }));
  });

  function showTyping() {
    const names = Array.from(state.typingUsers.values()).filter(v => v.chatId === state.activeChatId).map(v => v.name);
    typingIndicator.textContent = names.length ? `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} typing...` : '';
  }

  // Emoji picker (composer)
  const emojis = ['😀','😁','😂','🤣','😊','😍','😎','😮','😢','😡','👍','👎','🔥','🎉','✅','❤️','🙏','💯','🤔','👀','✨','💡','🚀','📌'];
  const emojiPicker = $('emojiPicker');
  emojiPicker.innerHTML = emojis.map(e => `<button type="button" data-emoji="${e}">${e}</button>`).join('');
  $('emojiBtn').addEventListener('click', (e) => { e.stopPropagation(); emojiPicker.classList.toggle('hidden'); });
  emojiPicker.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-emoji]');
    if (!btn) return;
    messageInput.value += btn.dataset.emoji;
    messageInput.focus();
  });
  document.addEventListener('click', (e) => { if (!emojiPicker.contains(e.target) && e.target.id !== 'emojiBtn') emojiPicker.classList.add('hidden'); });

  // --- WebSocket ---
  function connectWs() {
    if (state.ws) { try { state.ws.close(); } catch {} }
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${window.location.host}/ws?token=${encodeURIComponent(token)}`);
    state.ws = ws;
    ws.addEventListener('open', () => {
      if (state.wsTimer) clearInterval(state.wsTimer);
      state.wsTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
      }, 25000);
    });
    ws.addEventListener('message', async (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      handleWs(msg);
    });
    ws.addEventListener('close', () => {
      if (state.wsTimer) clearInterval(state.wsTimer);
      setTimeout(() => { if (sessionStorage.getItem('netlearn_token')) connectWs(); }, 2000);
    });
    ws.addEventListener('error', () => { /* close handler will retry */ });
  }

  async function handleWs(msg) {
    if (msg.type === 'hello') return;
    if (msg.type === 'chats_changed') {
      await loadChats();
      return;
    }
    if (msg.type === 'message_new') {
      if (state.activeChatId === msg.chat_id) {
        // if locked and not unlocked, ignore content
        if (state.activeChat && state.activeChat.locked && !sessionPinFor(msg.chat_id)) return;
        state.messages.push(msg.message);
        // keep list bounded
        if (state.messages.length > 300) state.messages = state.messages.slice(-300);
        renderMessages();
        // mark read by reloading chat list counts (simple)
        loadChats().then(() => { state.activeChatId = msg.chat_id; renderChatLists(); });
      } else {
        loadChats();
      }
      return;
    }
    if (msg.type === 'message_updated') {
      if (state.activeChatId === msg.chat_id) {
        const idx = state.messages.findIndex(m => m.id === msg.message.id);
        if (idx >= 0) {
          state.messages[idx] = { ...state.messages[idx], ...msg.message };
          // keep reactions if not provided
          if (!msg.message.reactions && state.messages[idx].reactions) msg.message.reactions = state.messages[idx].reactions;
          renderMessages();
        } else {
          loadMessages(msg.chat_id);
        }
      }
      return;
    }
    if (msg.type === 'reaction_updated') {
      if (state.activeChatId === msg.chat_id) {
        const m = state.messages.find(x => x.id === msg.message_id);
        if (m) { m.reactions = msg.reactions || []; renderMessages(); }
      }
      return;
    }
    if (msg.type === 'typing') {
      if (msg.chat_id !== state.activeChatId) return;
      const key = msg.user?.id + ':' + msg.chat_id;
      state.typingUsers.set(key, { name: msg.user?.nickname || 'Someone', chatId: msg.chat_id });
      showTyping();
      setTimeout(() => { state.typingUsers.delete(key); showTyping(); }, 2200);
    }
  }

  // --- New DM / Group ---
  $('newDmBtn').addEventListener('click', () => {
    openModal('Start a direct message', `
      <div class="field">
        <label>Find a user</label>
        <input id="dmSearchInput" type="text" placeholder="Search by username or nickname" />
      </div>
      <div id="dmSearchResults" class="blocked-list"></div>
    `);
    const input = $('dmSearchInput');
    let t = null;
    input.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const q = input.value.trim();
        const wrap = $('dmSearchResults');
        if (!q) { wrap.innerHTML = ''; return; }
        try {
          const data = await api('/api/users/search?q=' + encodeURIComponent(q));
          if (!data.users.length) { wrap.innerHTML = '<p class="muted small">No users found.</p>'; return; }
          wrap.innerHTML = data.users.map(u => `
            <div class="blocked-user">
              <div class="blocked-user-info">
                ${avatarHtml(u.pfp_url, u.nickname || u.username, 'avatar')}
                <div>
                  <div style="font-weight:600;font-size:14px">${escapeHtml(u.nickname || u.username)}</div>
                  <div class="muted small">@${escapeHtml(u.username)}</div>
                </div>
              </div>
              <button class="btn btn-white btn-small" data-start-dm="${u.id}">Message</button>
            </div>`).join('');
          wrap.querySelectorAll('[data-start-dm]').forEach(btn => btn.addEventListener('click', async () => {
            try {
              const r = await api('/api/chats/dm', { method: 'POST', body: JSON.stringify({ user_id: Number(btn.dataset.startDm) }) });
              closeModal();
              await loadChats(r.chat_id);
            } catch (err) { toast(err.message, 'error'); }
          }));
        } catch (err) { toast(err.message, 'error'); }
      }, 250);
    });
    input.focus();
  });

  $('newGroupBtn').addEventListener('click', () => {
    openModal('Create a group', `
      <div class="field">
        <label>Group name</label>
        <input id="groupNameInput" type="text" maxlength="80" placeholder="e.g. Study Group" />
      </div>
      <div class="field">
        <label>Add members (search)</label>
        <input id="groupSearchInput" type="text" placeholder="Search users" />
      </div>
      <div id="groupSearchResults" class="blocked-list" style="margin-bottom:10px"></div>
      <div class="field">
        <label>Selected members</label>
        <div id="groupSelected" class="muted small">No members selected yet.</div>
      </div>
    `, `
      <button class="btn btn-ghost-dark" id="cancelGroupBtn">Cancel</button>
      <button class="btn btn-white" id="createGroupBtn">Create group</button>
    `);
    const selected = new Map();
    const renderSelected = () => {
      const wrap = $('groupSelected');
      if (!selected.size) { wrap.innerHTML = '<span class="muted small">No members selected yet.</span>'; return; }
      wrap.innerHTML = Array.from(selected.values()).map(u => `
        <span style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid #444;border-radius:999px;margin:4px 6px 0 0;font-size:13px">
          ${escapeHtml(u.nickname || u.username)}
          <button data-remove-member="${u.id}" style="color:#ff6b70">✕</button>
        </span>`).join('');
      wrap.querySelectorAll('[data-remove-member]').forEach(b => b.addEventListener('click', () => { selected.delete(Number(b.dataset.removeMember)); renderSelected(); }));
    };
    const input = $('groupSearchInput');
    let t = null;
    input.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        const q = input.value.trim();
        const wrap = $('groupSearchResults');
        if (!q) { wrap.innerHTML = ''; return; }
        try {
          const data = await api('/api/users/search?q=' + encodeURIComponent(q));
          wrap.innerHTML = data.users.map(u => `
            <div class="blocked-user">
              <div class="blocked-user-info">
                ${avatarHtml(u.pfp_url, u.nickname || u.username, 'avatar')}
                <div><div style="font-weight:600;font-size:14px">${escapeHtml(u.nickname || u.username)}</div><div class="muted small">@${escapeHtml(u.username)}</div></div>
              </div>
              <button class="btn btn-ghost-dark btn-small" data-add-member="${u.id}" data-name="${escapeHtml(u.nickname || u.username)}" data-username="${escapeHtml(u.username)}" data-pfp="${escapeHtml(u.pfp_url || '')}">Add</button>
            </div>`).join('') || '<p class="muted small">No users found.</p>';
          wrap.querySelectorAll('[data-add-member]').forEach(btn => btn.addEventListener('click', () => {
            const id = Number(btn.dataset.addMember);
            selected.set(id, { id, nickname: btn.dataset.name, username: btn.dataset.username, pfp_url: btn.dataset.pfp });
            renderSelected();
          }));
        } catch (err) { toast(err.message, 'error'); }
      }, 250);
    });
    $('cancelGroupBtn').onclick = closeModal;
    $('createGroupBtn').onclick = async () => {
      const name = $('groupNameInput').value.trim();
      if (!name) return toast('Group name is required.', 'warn');
      if (!selected.size) return toast('Add at least one member.', 'warn');
      try {
        const r = await api('/api/chats/group', { method: 'POST', body: JSON.stringify({ name, member_ids: Array.from(selected.keys()) }) });
        closeModal();
        await loadChats(r.chat_id);
      } catch (err) { toast(err.message, 'error'); }
    };
  });

  // --- Chat menu actions ---
  $('chatMenuBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (!state.activeChatId) { toast('Open a chat first.', 'warn'); return; }
    chatMenu.classList.toggle('show');
  });
  document.addEventListener('click', (e) => { if (!chatMenu.contains(e.target) && e.target.id !== 'chatMenuBtn') chatMenu.classList.remove('show'); });

  chatMenu.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    chatMenu.classList.remove('show');
    if (!state.activeChatId) return;
    const chatId = state.activeChatId;

    if (action === 'clear-chat') {
      openModal('Clear chat', `<p class="muted" style="margin:0">This clears the chat for you only. Other members will still see messages.</p>`, `
        <button class="btn btn-ghost-dark" id="cancelClearChat">Cancel</button>
        <button class="btn btn-warning" id="confirmClearChat">Clear for me</button>
      `);
      $('cancelClearChat').onclick = closeModal;
      $('confirmClearChat').onclick = async () => {
        try { await api(`/api/chats/${chatId}/clear`, { method: 'POST' }); closeModal(); state.messages = []; renderMessages(); toast('Chat cleared.', 'success'); }
        catch (err) { toast(err.message, 'error'); }
      };
    }

    if (action === 'lock-chat') {
      openModal('Lock chat', `
        <p class="muted" style="margin-top:0">Set a 4-digit PIN. You'll need it to open this chat in this session.</p>
        <div class="field"><label>4-digit PIN</label><input id="lockPinInput" type="password" inputmode="numeric" maxlength="4" placeholder="1234" /></div>
      `, `
        <button class="btn btn-ghost-dark" id="cancelLock">Cancel</button>
        <button class="btn btn-white" id="confirmLock">Set lock</button>
      `);
      $('cancelLock').onclick = closeModal;
      $('confirmLock').onclick = async () => {
        const pin = $('lockPinInput').value.trim();
        if (!/^\d{4}$/.test(pin)) return toast('PIN must be exactly 4 digits.', 'warn');
        try {
          await api(`/api/chats/${chatId}/lock`, { method: 'POST', body: JSON.stringify({ pin }) });
          sessionPins().set(chatId, pin);
          state.unlockedChats.add(chatId);
          closeModal(); toast('Chat locked.', 'success'); await loadChats(); state.activeChatId = chatId; renderChatLists();
          const d = await api(`/api/chats/${chatId}`); state.activeChat = d.chat;
        } catch (err) { toast(err.message, 'error'); }
      };
    }

    if (action === 'unlock-chat') {
      await promptUnlockAndStore(chatId);
    }

    if (action === 'remove-lock') {
      openModal('Remove chat lock', `
        <p class="muted" style="margin-top:0">Enter the current PIN to remove the lock.</p>
        <div class="field"><label>Current PIN</label><input id="removeLockPin" type="password" inputmode="numeric" maxlength="4" placeholder="1234" /></div>
      `, `
        <button class="btn btn-ghost-dark" id="cancelRemoveLock">Cancel</button>
        <button class="btn btn-danger" id="confirmRemoveLock">Remove lock</button>
      `);
      $('cancelRemoveLock').onclick = closeModal;
      $('confirmRemoveLock').onclick = async () => {
        const pin = $('removeLockPin').value.trim();
        try {
          await api(`/api/chats/${chatId}/remove-lock`, { method: 'POST', body: JSON.stringify({ pin }) });
          sessionPins().delete(chatId);
          state.unlockedChats.delete(chatId);
          closeModal(); toast('Lock removed.', 'success');
          const d = await api(`/api/chats/${chatId}`); state.activeChat = d.chat;
          await loadChats(); state.activeChatId = chatId; renderChatLists();
        } catch (err) { toast(err.message, 'error'); }
      };
    }

    if (action === 'chat-theme') {
      const current = state.activeChat?.chat_theme || 'dark';
      const wallpaper = state.activeChat?.chat_wallpaper || '';
      openModal('Chat theme', `
        <div class="field">
          <label>Theme</label>
          <select id="chatThemeSelect">
            <option value="dark" ${current==='dark'?'selected':''}>Dark</option>
            <option value="light" ${current==='light'?'selected':''}>Light</option>
            <option value="custom" ${current==='custom'?'selected':''}>Custom image</option>
          </select>
        </div>
        <div class="field">
          <label>Custom wallpaper (optional)</label>
          <input id="chatWallpaperInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" />
          <div class="help">Upload an image to use as this chat's background. This applies for you only.</div>
        </div>
        ${wallpaper ? `<p class="muted small">Current wallpaper set.</p>` : ''}
      `, `
        <button class="btn btn-ghost-dark" id="cancelChatTheme">Cancel</button>
        <button class="btn btn-white" id="saveChatTheme">Save</button>
      `);
      $('cancelChatTheme').onclick = closeModal;
      $('saveChatTheme').onclick = async () => {
        const chat_theme = $('chatThemeSelect').value;
        const file = $('chatWallpaperInput').files[0];
        try {
          if (file) {
            const fd = new FormData();
            fd.append('wallpaper', file);
            const r = await fetch(`/api/chats/${chatId}/wallpaper`, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
            const data = await r.json().catch(()=>({}));
            if (!r.ok) throw new Error(data.error || 'Upload failed');
          }
          await api(`/api/chats/${chatId}/settings`, { method: 'PUT', body: JSON.stringify({ chat_theme, chat_wallpaper: state.activeChat?.chat_wallpaper || '' }) });
          const d = await api(`/api/chats/${chatId}`); state.activeChat = d.chat;
          applyChatTheme();
          closeModal(); toast('Chat theme saved.', 'success');
        } catch (err) { toast(err.message, 'error'); }
      };
    }

    if (action === 'user-manage') {
      openUserManagement();
    }
  });

  function applyChatTheme() {
    const chat = state.activeChat;
    // reset
    messagesEl.style.backgroundImage = '';
    messagesEl.style.backgroundSize = '';
    messagesEl.style.backgroundPosition = '';
    messagesEl.style.backgroundColor = '';
    if (!chat) return;
    if (chat.chat_theme === 'light') {
      messagesEl.style.backgroundColor = '#f2f2f2';
    } else if (chat.chat_theme === 'custom' && chat.chat_wallpaper) {
      messagesEl.style.backgroundImage = `linear-gradient(rgba(0,0,0,0.45), rgba(0,0,0,0.45)), url('${chat.chat_wallpaper.replace(/'/g, "\\'")}')`;
      messagesEl.style.backgroundSize = 'cover';
      messagesEl.style.backgroundPosition = 'center';
    } else {
      messagesEl.style.backgroundColor = '';
    }
  }

  function openUserManagement() {
    const chat = state.activeChat;
    if (!chat) return;
    const otherMembers = state.members.filter(m => m.id !== state.me.id);
    const isDm = chat.type === 'dm';
    const other = isDm ? otherMembers[0] : null;

    const memberOptions = otherMembers.map(m => `<option value="${m.id}">${escapeHtml(m.nickname || m.username)} (@${escapeHtml(m.username)})</option>`).join('');

    openModal('User management', `
      <div class="field">
        <label>Select user</label>
        <select id="manageUserSelect">
          <option value="">Choose a user...</option>
          ${memberOptions}
        </select>
      </div>
      <div id="manageUserActions" class="hidden">
        <div class="panel-block" style="margin-top:0">
          <div style="display:flex;gap:10px;align-items:center;margin-bottom:12px">
            <div class="avatar" id="manageUserAvatar"><span>U</span></div>
            <div>
              <strong id="manageUserName"></strong>
              <div class="muted small" id="manageUserUsername"></div>
            </div>
          </div>
          <div class="field">
            <label>Friend nickname (only you see this)</label>
            <input id="manageNicknameOverride" type="text" maxlength="50" placeholder="Custom nickname for this chat" />
            <div class="help">For DMs, this changes how this person appears in your chat list.</div>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px">
            <button class="btn btn-white btn-small" id="saveNicknameOverrideBtn">Save nickname</button>
          </div>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px">
          <button class="btn btn-warning btn-small" id="reportUserBtn">Report user</button>
          <button class="btn btn-danger btn-small" id="blockUserBtn">Block user</button>
        </div>
      </div>
      ${!otherMembers.length ? '<p class="muted small">No other members in this chat.</p>' : ''}
    `, `<button class="btn btn-ghost-dark" id="closeManageUser">Close</button>`);
    $('closeManageUser').onclick = closeModal;

    const select = $('manageUserSelect');
    const actions = $('manageUserActions');
    if (isDm && other) {
      select.value = String(other.id);
      showManageUser(other.id);
    }
    select.addEventListener('change', () => {
      const id = Number(select.value);
      if (!id) { actions.classList.add('hidden'); return; }
      showManageUser(id);
    });

    function showManageUser(id) {
      const u = state.members.find(m => m.id === id);
      if (!u) return;
      actions.classList.remove('hidden');
      $('manageUserAvatar').innerHTML = u.pfp_url ? `<img src="${escapeHtml(u.pfp_url)}" alt="">` : `<span>${escapeHtml(initials(u.nickname || u.username))}</span>`;
      $('manageUserName').textContent = u.nickname || u.username;
      $('manageUserUsername').textContent = '@' + u.username;
      // load current override from chat settings
      $('manageNicknameOverride').value = (isDm ? (state.activeChat.nickname_override || '') : '');

      $('saveNicknameOverrideBtn').onclick = async () => {
        const nickname_override = $('manageNicknameOverride').value.trim();
        try {
          await api(`/api/chats/${state.activeChatId}/settings`, {
            method: 'PUT',
            body: JSON.stringify({
              chat_theme: state.activeChat.chat_theme || 'dark',
              chat_wallpaper: state.activeChat.chat_wallpaper || '',
              nickname_override
            })
          });
          state.activeChat.nickname_override = nickname_override;
          await loadChats();
          renderChatLists();
          updateChatHeader();
          toast('Nickname saved.', 'success');
        } catch (err) { toast(err.message, 'error'); }
      };

      $('reportUserBtn').onclick = () => {
        openModal('Report user', `
          <p class="muted" style="margin-top:0">Report <strong>${escapeHtml(u.nickname || u.username)}</strong>. Our team can review this report.</p>
          <div class="field"><label>Reason</label><textarea id="reportReason" rows="4" maxlength="1000" placeholder="Describe the issue..."></textarea></div>
        `, `
          <button class="btn btn-ghost-dark" id="cancelReport">Cancel</button>
          <button class="btn btn-warning" id="submitReport">Submit report</button>
        `);
        $('cancelReport').onclick = openUserManagement;
        $('submitReport').onclick = async () => {
          const reason = $('reportReason').value.trim();
          if (!reason) return toast('Please provide a reason.', 'warn');
          try {
            await api('/api/reports', { method: 'POST', body: JSON.stringify({ reported_user_id: u.id, chat_id: state.activeChatId, reason }) });
            closeModal();
            toast('Report submitted. Thank you.', 'success');
          } catch (err) { toast(err.message, 'error'); }
        };
      };

      $('blockUserBtn').onclick = () => {
        openModal('Block user', `
          <p class="muted" style="margin:0">Block <strong>${escapeHtml(u.nickname || u.username)}</strong>? They won't be able to start new DMs with you, and messaging in existing DMs will be unavailable.</p>
        `, `
          <button class="btn btn-ghost-dark" id="cancelBlock">Cancel</button>
          <button class="btn btn-danger" id="confirmBlock">Block</button>
        `);
        $('cancelBlock').onclick = openUserManagement;
        $('confirmBlock').onclick = async () => {
          try {
            await api(`/api/users/${u.id}/block`, { method: 'POST' });
            closeModal();
            toast('User blocked.', 'success');
            loadBlockedUsers();
          } catch (err) { toast(err.message, 'error'); }
        };
      };
    }
  }

  // --- Settings ---
  function openSettings(tab='profile') {
    settingsOverlay.classList.add('show');
    settingsOverlay.setAttribute('aria-hidden', 'false');
    switchSettingsTab(tab);
    loadBlockedUsers();
  }
  function closeSettings() {
    settingsOverlay.classList.remove('show');
    settingsOverlay.setAttribute('aria-hidden', 'true');
  }
  function switchSettingsTab(tab) {
    document.querySelectorAll('.settings-nav-item[data-settings-tab]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.settingsTab === tab);
    });
    document.querySelectorAll('.settings-pane').forEach(p => p.classList.add('hidden'));
    const pane = document.getElementById('settings-' + tab);
    if (pane) pane.classList.remove('hidden');
  }

  $('openSettingsBtn').addEventListener('click', () => openSettings('profile'));
  $('openProfileQuick').addEventListener('click', () => openSettings('profile'));
  $('settingsClose').addEventListener('click', closeSettings);
  settingsOverlay.addEventListener('click', (e) => { if (e.target === settingsOverlay) closeSettings(); });
  document.querySelectorAll('.settings-nav-item[data-settings-tab]').forEach(btn => {
    btn.addEventListener('click', () => switchSettingsTab(btn.dataset.settingsTab));
  });

  $('saveProfileBtn').addEventListener('click', async () => {
    try {
      const payload = {
        nickname: $('settingsNickname').value.trim(),
        pronouns: $('settingsPronouns').value.trim(),
        bio: $('settingsBio').value.trim(),
        status_text: $('settingsStatus').value.trim(),
        theme_pref: (state.me && state.me.theme_pref) || 'dark'
      };
      const data = await api('/api/users/me', { method: 'PUT', body: JSON.stringify(payload) });
      state.me = data.user;
      applyMe();
      toast('Profile saved.', 'success');
      await loadChats();
    } catch (err) { toast(err.message, 'error'); }
  });

  async function uploadProfileFile(inputId, endpoint, fieldName) {
    const input = $(inputId);
    const file = input.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append(fieldName, file);
    const res = await fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    state.me = data.user;
    applyMe();
    await loadChats();
  }

  $('avatarInput').addEventListener('change', async () => {
    try { await uploadProfileFile('avatarInput', '/api/users/me/avatar', 'avatar'); toast('Profile picture updated.', 'success'); }
    catch (err) { toast(err.message, 'error'); }
    finally { $('avatarInput').value = ''; }
  });
  $('bannerInput').addEventListener('change', async () => {
    try { await uploadProfileFile('bannerInput', '/api/users/me/banner', 'banner'); toast('Banner updated.', 'success'); }
    catch (err) { toast(err.message, 'error'); }
    finally { $('bannerInput').value = ''; }
  });

  $('changePasswordBtn').addEventListener('click', async () => {
    const currentPassword = $('currentPassword').value;
    const newPassword = $('newPassword').value;
    if (!currentPassword || !newPassword) return toast('Fill in both password fields.', 'warn');
    try {
      await api('/api/users/me/password', { method: 'PUT', body: JSON.stringify({ currentPassword, newPassword }) });
      $('currentPassword').value = '';
      $('newPassword').value = '';
      toast('Password updated.', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });

  $('saveThemeBtn').addEventListener('click', async () => {
    const selected = document.querySelector('input[name="themePref"]:checked');
    const theme_pref = selected ? selected.value : 'dark';
    try {
      const data = await api('/api/users/me', { method: 'PUT', body: JSON.stringify({
        nickname: state.me.nickname,
        pronouns: state.me.pronouns || '',
        bio: state.me.bio || '',
        status_text: state.me.status_text || '',
        theme_pref
      })});
      state.me = data.user;
      applyTheme(theme_pref);
      applyMe();
      toast('Theme saved.', 'success');
    } catch (err) { toast(err.message, 'error'); }
  });

  async function loadBlockedUsers() {
    try {
      const data = await api('/api/blocks');
      const wrap = $('blockedUsersList');
      if (!data.users.length) { wrap.innerHTML = '<p class="muted small">No blocked users.</p>'; return; }
      wrap.innerHTML = data.users.map(u => `
        <div class="blocked-user">
          <div class="blocked-user-info">
            ${avatarHtml(u.pfp_url, u.nickname || u.username, 'avatar')}
            <div>
              <div style="font-weight:600;font-size:14px">${escapeHtml(u.nickname || u.username)}</div>
              <div class="muted small">@${escapeHtml(u.username)}</div>
            </div>
          </div>
          <button class="btn btn-ghost-dark btn-small" data-unblock="${u.id}">Unblock</button>
        </div>`).join('');
      wrap.querySelectorAll('[data-unblock]').forEach(btn => btn.addEventListener('click', async () => {
        try { await api(`/api/users/${btn.dataset.unblock}/unblock`, { method: 'POST' }); toast('User unblocked.', 'success'); loadBlockedUsers(); }
        catch (err) { toast(err.message, 'error'); }
      }));
    } catch (e) { /* ignore */ }
  }

  $('logoutBtn').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    sessionStorage.removeItem('netlearn_token');
    sessionStorage.removeItem('netlearn_user');
    window.location.replace('/');
  });

  // --- Sidebar mobile ---
  function openSidebar() { $('sidebar').classList.add('open'); $('sidebarOverlay').classList.add('show'); }
  function closeSidebar() { $('sidebar').classList.remove('open'); $('sidebarOverlay').classList.remove('show'); }
  $('openSidebarBtn').addEventListener('click', openSidebar);
  $('closeSidebarBtn').addEventListener('click', closeSidebar);
  $('sidebarOverlay').addEventListener('click', closeSidebar);

  // --- Misc ---
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closeSettings();
      hideContextMenu();
      chatMenu.classList.remove('show');
      emojiPicker.classList.add('hidden');
    }
  });

  // When chat opened, apply theme
  const originalOpenChat = openChat;
  // wrap by monkey patching isn't needed; we'll just call applyChatTheme in loadMessages/render flow
  const _loadMessages = loadMessages;
  // easier: patch loadMessages to apply theme after
  // but we already defined it; instead just add applyChatTheme call inside openChat by redefining.

  // --- Init ---
  async function init() {
    await loadMe();
    connectWs();
    await loadChats();
    // auto-open first chat? no, show empty state
  }

  // chat theme applied in updateChatHeader()

  init().catch(err => {
    console.error(err);
    toast('Failed to load workspace.', 'error');
  });

})();
