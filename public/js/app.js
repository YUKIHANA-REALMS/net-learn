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
    onlineUserIds: new Set(),
    wsHello: false,
    friends: [],
    presence: new Map(),
    profileCache: new Map(),
    followRequests: [],
    followBack: [],
    recording: null,
    currentView: 'home',
  };

  // --- Elements ---
  const $ = (id) => document.getElementById(id);
  const dmList = $('dmList');
  const groupList = $('groupList');
  const messagesEl = $('messages');
  const emptyState = $('emptyState');
  const emptyFriendsList = $('emptyFriendsList');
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
  const profileOverlay = $('profileOverlay');
  const notificationsOverlay = $('notificationsOverlay');
  const notificationsBody = $('notificationsBody');
  const notifBadge = $('notifBadge');
  const bottomNavNotifBadge = $('bottomNavNotifBadge');
  const notifsRequestsList = $('notifsRequestsList');
  const notifsFollowBackList = $('notifsFollowBackList');
  const notifsRequestsCount = $('notifsRequestsCount');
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

  // Keep the mobile soft keyboard up while chatting (focus must be restored synchronously
  // on submit and after any DOM re-render, otherwise Android IME dismisses the keyboard).
  function keepComposerFocus() {
    try {
      if (document.activeElement !== messageInput) messageInput.focus({ preventScroll: true });
    } catch {
      if (document.activeElement !== messageInput) messageInput.focus();
    }
    requestAnimationFrame(() => {
      if (document.activeElement !== messageInput) {
        try { messageInput.focus({ preventScroll: true }); } catch { messageInput.focus(); }
      }
    });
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
    const name = me.nickname || me.username || 'User';
    $('meName').textContent = name;
    $('meStatus').textContent = me.status_text || 'Online';
    $('settingsPreviewName').textContent = name;
    $('settingsPreviewUsername').textContent = '@' + me.username;
    const av = $('meAvatar');
    if (av) av.innerHTML = me.pfp_url ? `<img src="${escapeHtml(me.pfp_url)}" alt="">` : `<span id="meAvatarFallback">${escapeHtml(initials(name))}</span>`;
    const sav = $('settingsAvatarPreview');
    if (sav) sav.innerHTML = me.pfp_url ? `<img src="${escapeHtml(me.pfp_url)}" alt="">` : `<span id="settingsAvatarFallback">${escapeHtml(initials(name))}</span>`;
    const banner = $('settingsBannerPreview');
    if (banner) { banner.style.backgroundImage = me.banner_url ? `url('${String(me.banner_url).replace(/'/g, "\\'")}')` : ''; banner.classList.toggle('has-image', !!me.banner_url); }
    $('accountUsername').textContent = '@' + me.username;
    $('settingsNickname').value = me.nickname || '';
    $('settingsPronouns').value = me.pronouns || '';
    $('settingsBio').value = me.bio || '';
    $('settingsStatus').value = me.status_text || '';
    document.querySelectorAll('input[name="themePref"]').forEach(r => { r.checked = r.value === (me.theme_pref || 'dark'); });

    // Profile page
    const setText = (id, val) => { const el=$(id); if (el) el.textContent = val; };
    setText('profilePageName', name);
    setText('profilePageUsername', '@' + me.username);
    setText('profilePageStatus', me.status_text || 'No status yet.');
    const pPron = $('profilePagePronouns'); if (pPron) { pPron.textContent = me.pronouns || ''; pPron.classList.toggle('hidden', !me.pronouns); }
    setText('profilePageBio', me.bio || 'No bio yet. Tap Edit profile to add one.');
    const pAv = $('profilePageAvatar'); if (pAv) pAv.innerHTML = me.pfp_url ? `<img src="${escapeHtml(me.pfp_url)}" alt="">` : `<span id="profilePageAvatarFallback">${escapeHtml(initials(name))}</span>`;
    const pBanner = $('profilePageBanner'); if (pBanner) pBanner.style.backgroundImage = me.banner_url ? `url('${String(me.banner_url).replace(/'/g, "\\'")}')` : '';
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
  function msgPreviewText(lm) {
    if (!lm) return 'No messages yet';
    if (lm.deleted) return 'Message deleted';
    if (lm.kind === 'image') return 'Photo';
    if (lm.kind === 'video') return 'Video';
    if (lm.kind === 'audio') return 'Audio';
    if (lm.kind === 'voice') return 'Voice note';
    if (lm.kind === 'file') return (lm.attachment_name || 'File');
    if (lm.kind === 'location') return 'Location';
    return lm.content || '';
  }
  function chatPreview(chat) {
    return msgPreviewText(chat.last_message);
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

  function isOnline(userId) { return state.onlineUserIds.has(Number(userId)); }
  function formatLastSeen(iso) {
    if (!iso) return 'last seen recently';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return 'last seen recently';
    const diff = Date.now() - d.getTime();
    if (diff < 60_000) return 'last seen just now';
    if (diff < 3600_000) return `last seen ${Math.floor(diff/60000)} min ago`;
    const sameDay = new Date().toDateString() === d.toDateString();
    if (sameDay) return `last seen today at ${d.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}`;
    return `last seen ${d.toLocaleDateString([], {month:'short', day:'numeric'})} ${d.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})}`;
  }

  // --- Friends (accepted follows) ---
  function isFriendOnline(friend) {
    if (!friend) return false;
    if (state.wsHello) return state.onlineUserIds.has(Number(friend.id));
    return !!friend.online;
  }

  async function loadFriends() {
    try {
      const data = await api('/api/friends');
      state.friends = (data.friends || []).map(f => ({ ...f, online: !!f.online }));
      renderFriends();
      if (!state.activeChatId) renderEmptyFriends();
    } catch (e) {
      console.error('loadFriends failed', e);
    }
  }

  function friendRowHtml(friend, online) {
    const name = friend.nickname || friend.username || 'User';
    const av = avatarHtml(friend.pfp_url, name, 'avatar');
    const lastSeen = state.presence.get(Number(friend.id)) || friend.last_seen;
    const status = online
      ? '<span class="friend-status online">Online now</span>'
      : `<span class="friend-status">${escapeHtml(formatLastSeen(lastSeen))}</span>`;
    return `
      <div class="friend-row" data-friend-id="${friend.id}">
        <div class="avatar-wrap">${av}${online ? '<span class="online-dot"></span>' : ''}</div>
        <div class="friend-row-info">
          <strong>${escapeHtml(name)}</strong>
          <span class="friend-username">@${escapeHtml(friend.username || '')}</span>
          ${status}
        </div>
        <div class="friend-row-actions">
          <button type="button" class="btn btn-white btn-small" data-friend-message="${friend.id}">Message</button>
        </div>
      </div>`;
  }

  function renderEmptyFriends() {
    if (!emptyFriendsList) return;
    const list = (state.friends || []).slice().sort((a, b) => {
      if (!!a.online !== !!b.online) return a.online ? -1 : 1;
      const an = (a.nickname || a.username || '').toLowerCase();
      const bn = (b.nickname || b.username || '').toLowerCase();
      return an.localeCompare(bn);
    });
    if (!list.length) {
      emptyState?.classList.remove('has-friends');
      emptyFriendsList.innerHTML = '<div class="empty-friends-empty">No friends yet. Follow people and accept requests to start chatting.</div>';
      return;
    }
    emptyState?.classList.add('has-friends');
    emptyFriendsList.innerHTML = `
      <div class="empty-friends-head"><span>Your friends</span><span class="muted small">${list.length}</span></div>
      ${list.map(f => {
        const name = f.nickname || f.username || 'User';
        const online = !!f.online;
        const status = online ? 'Online' : formatLastSeen(state.presence.get(Number(f.id)) || f.last_seen);
        return `
          <div class="empty-friend-row" data-empty-friend="${f.id}">
            <div class="avatar-wrap">${avatarHtml(f.pfp_url, name, 'avatar small')}${online ? '<span class="online-dot"></span>' : ''}</div>
            <div class="empty-friend-info">
              <strong>${escapeHtml(name)}</strong>
              <span>@${escapeHtml(f.username || '')} • ${escapeHtml(status)}</span>
            </div>
            <button type="button" class="btn btn-white btn-small" data-empty-message="${f.id}">Message</button>
          </div>`;
      }).join('')}`;
    emptyFriendsList.querySelectorAll('[data-empty-friend]').forEach(el => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-empty-message]')) return;
        openProfilePopup(Number(el.dataset.emptyFriend));
      });
    });
    emptyFriendsList.querySelectorAll('[data-empty-message]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        startDmWith(Number(btn.dataset.emptyMessage));
      });
    });
  }

  function renderFriends() {
    const onlineList = $('onlineFriendsList');
    const offlineList = $('offlineFriendsList');
    if (!onlineList || !offlineList) return;
    const online = [];
    const offline = [];
    for (const f of state.friends) (isFriendOnline(f) ? online : offline).push(f);
    const byName = (a, b) => (a.nickname || a.username || '').localeCompare(b.nickname || b.username || '', undefined, { sensitivity: 'base' });
    online.sort(byName);
    offline.sort(byName);
    $('onlineFriendsCount').textContent = String(online.length);
    $('offlineFriendsCount').textContent = String(offline.length);
    onlineList.innerHTML = online.length
      ? online.map(f => friendRowHtml(f, true)).join('')
      : '<div class="friends-empty">No online friends right now.</div>';
    offlineList.innerHTML = offline.length
      ? offline.map(f => friendRowHtml(f, false)).join('')
      : (state.friends.length ? '<div class="friends-empty">All your friends are online.</div>' : '<div class="friends-empty">No friends yet. Find people and follow them to connect.</div>');
    onlineList.querySelectorAll('.friend-row').forEach(el => {
      const id = Number(el.dataset.friendId);
      el.addEventListener('click', () => openProfilePopup(id));
    });
    offlineList.querySelectorAll('.friend-row').forEach(el => {
      const id = Number(el.dataset.friendId);
      el.addEventListener('click', () => openProfilePopup(id));
    });
    onlineList.querySelectorAll('[data-friend-message]').forEach(btn => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); openDmFromFriends(Number(btn.dataset.friendMessage)); });
    });
    offlineList.querySelectorAll('[data-friend-message]').forEach(btn => {
      btn.addEventListener('click', (e) => { e.stopPropagation(); openDmFromFriends(Number(btn.dataset.friendMessage)); });
    });
  }

  async function openDmFromFriends(userId) {
    showView('chats');
    await startDmWith(userId);
  }

  function chatItemHtml(chat) {
    const av = chatAvatar(chat);
    const active = chat.id === state.activeChatId ? 'active' : '';
    const time = chat.last_message?.created_at ? fmtTime(chat.last_message.created_at) : '';
    const unread = chat.unread_count > 0 ? `<span class="unread-badge">${chat.unread_count}</span>` : '';
    const lock = chat.locked ? ' (locked)' : '';
    const online = chat.type === 'dm' && chat.other_user?.id && isOnline(chat.other_user.id);
    const avatar = chat.type === 'dm'
      ? `<div class="avatar-wrap">${avatarHtml(av.url, av.name, 'avatar')}${online ? '<span class="online-dot"></span>' : ''}</div>`
      : avatarHtml(av.url, av.name, 'avatar');
    return `
      <div class="chat-item ${active}" data-chat-id="${chat.id}">
        ${avatar}
        <div class="chat-item-text">
          <div class="chat-item-top">
            <span class="chat-item-name">${escapeHtml(chatDisplayName(chat))}${lock}</span>
            <span class="chat-item-time">${escapeHtml(time)}</span>
          </div>
          <div class="chat-item-preview"><span>${escapeHtml(chatPreview(chat))}</span>${unread}</div>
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
    renderEmptyFriends();
    updateReplyPreview();
    applyChatTheme();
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
    const listChat = state.chats.find(c => c.id === chat.id);
    const name = listChat ? chatDisplayName(listChat) : (chat.type === 'group' ? chat.name : 'Direct Message');
    chatTitle.textContent = name;
    const headerInfo = chatTitle.closest('.chat-header-info');
    if (chat.type === 'group') {
      if (headerInfo) headerInfo.classList.remove('clickable');
      chatSubtitle.textContent = `${state.members.length} members`;
      chatHeaderAvatar.innerHTML = '<span>#</span>';
    } else {
      const other = state.members.find(m => m.id !== state.me.id) || listChat?.other_user || {};
      const online = other?.id && isOnline(other.id);
      const lastSeen = state.presence.get(Number(other?.id)) || other?.last_seen;
      chatSubtitle.textContent = online ? 'online' : formatLastSeen(lastSeen);
      const avatarInner = other.pfp_url ? `<img src="${escapeHtml(other.pfp_url)}" alt="">` : `<span>${escapeHtml(initials(name))}</span>`;
      chatHeaderAvatar.innerHTML = `<div class="chat-header-avatar-wrap"><div class="chat-header-avatar">${avatarInner}</div>${online ? '<span class="online-dot"></span>' : ''}</div>`;
      if (headerInfo) headerInfo.classList.toggle('clickable', !!other?.id);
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
    // PINs are kept in memory only for this tab session.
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
      // mark read after loading
      if (state.ws && state.ws.readyState === WebSocket.OPEN) {
        state.ws.send(JSON.stringify({ type: 'mark_read', chat_id: chatId }));
      }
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
    const composerFocused = document.activeElement === messageInput;
    if (!state.messages.length) {
      messagesEl.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">&lt;/&gt;</div>
          <h2>No messages yet</h2>
          <p>Say hello to start the conversation.</p>
        </div>`;
      if (composerFocused) keepComposerFocus();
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
    if (composerFocused) keepComposerFocus();
  }

  function messageHtml(msg) {
    const mine = msg.user_id === state.me.id;
    const name = msg.nickname || msg.username || 'User';
    const deleted = !!msg.deleted;
    const replyText = msg.reply_kind === 'image' ? 'Photo' : msg.reply_kind === 'video' ? 'Video' : msg.reply_kind === 'audio' ? 'Audio' : msg.reply_kind === 'voice' ? 'Voice note' : msg.reply_kind === 'file' ? (msg.reply_attachment_name || 'File') : msg.reply_kind === 'location' ? 'Location' : (msg.reply_content || '');
    const reply = msg.reply_to ? `<div class="reply-snippet"><strong>${escapeHtml(msg.reply_nickname || 'User')}</strong><span>${escapeHtml(String(replyText).slice(0, 120))}</span></div>` : '';
    const edited = msg.edited_at && !deleted ? '<div class="msg-edited">(edited)</div>' : '';
    const pin = msg.pinned ? '<div class="pin-tag">Pinned</div>' : '';
    const reactions = (msg.reactions || []).map(r => `
      <button class="reaction-chip ${r.mine ? 'mine' : ''}" data-react-msg="${msg.id}" data-emoji="${escapeHtml(r.emoji)}">
        ${escapeHtml(r.emoji)} ${r.count}
      </button>`).join('');

    let bodyHtml = '';
    if (deleted) {
      bodyHtml = `<div class="msg-content">This message was deleted.</div>`;
    } else if (msg.kind === 'image' && msg.attachment_url) {
      bodyHtml = `${msg.content ? `<div class="msg-content">${escapeHtml(msg.content)}</div>` : ''}<div class="msg-media"><img class="msg-image" src="${escapeHtml(msg.attachment_url)}" alt="${escapeHtml(msg.attachment_name || 'image')}" loading="lazy" /></div>`;
    } else if (msg.kind === 'video' && msg.attachment_url) {
      bodyHtml = `${msg.content ? `<div class="msg-content">${escapeHtml(msg.content)}</div>` : ''}<div class="msg-media"><video class="msg-video" controls preload="metadata" src="${escapeHtml(msg.attachment_url)}"></video></div>`;
    } else if ((msg.kind === 'audio' || msg.kind === 'voice') && msg.attachment_url) {
      const label = msg.kind === 'voice' ? 'Voice note' : (msg.attachment_name || 'Audio');
      bodyHtml = `<div class="msg-content">${escapeHtml(label)}</div><div class="msg-media"><audio class="msg-audio" controls preload="metadata" src="${escapeHtml(msg.attachment_url)}"></audio></div>`;
    } else if (msg.kind === 'file' && msg.attachment_url) {
      bodyHtml = `${msg.content ? `<div class="msg-content">${escapeHtml(msg.content)}</div>` : ''}<div class="msg-media"><a class="msg-file" href="${escapeHtml(msg.attachment_url)}" target="_blank" rel="noopener"><span class="msg-file-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7z"/><path d="M14 2v5h5"/></svg></span><span class="msg-file-name">${escapeHtml(msg.attachment_name || 'File')}</span></a></div>`;
    } else if (msg.kind === 'location') {
      let loc = null;
      try { loc = JSON.parse(msg.content || '{}'); } catch {}
      const lat = Number(loc?.lat); const lng = Number(loc?.lng);
      const has = Number.isFinite(lat) && Number.isFinite(lng);
      const href = has ? `https://www.openstreetmap.org/?mlat=${encodeURIComponent(lat)}&mlon=${encodeURIComponent(lng)}#map=16/${encodeURIComponent(lat)}/${encodeURIComponent(lng)}` : '#';
      const label = loc?.label || 'Shared location';
      bodyHtml = `<div class="msg-content">${escapeHtml(label)}</div>${has ? `<div class="msg-media"><a class="msg-location" href="${href}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" style="vertical-align:-2px"><path d="M21 10c0 7-9 12-9 12S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg> Open map (${lat.toFixed(5)}, ${lng.toFixed(5)})</a></div>` : ''}`;
    } else {
      bodyHtml = `<div class="msg-content">${escapeHtml(msg.content || '')}</div>`;
    }

    const seen = mine && !deleted && Number(msg.seen_count || 0) > 0 ? `<div class="msg-seen">Seen</div>` : '';

    return `
      <div class="msg ${mine ? 'me' : ''} ${deleted ? 'deleted' : ''} ${msg.pinned ? 'pinned' : ''}" data-msg-id="${msg.id}">
        <div class="msg-avatar" data-profile-user="${msg.user_id}" title="View profile" role="button" tabindex="0">${msg.pfp_url ? `<img src="${escapeHtml(msg.pfp_url)}" alt="">` : escapeHtml(initials(name))}</div>
        <div class="msg-body">
          <div class="msg-meta">
            <span class="msg-name">${escapeHtml(name)}</span>
            <span>${escapeHtml(fmtTime(msg.created_at))}</span>
          </div>
          ${pin}
          <div class="msg-bubble" data-bubble-id="${msg.id}">${reply}${bodyHtml}${edited}${seen}</div>
          ${reactions ? `<div class="reactions">${reactions}</div>` : ''}
        </div>
      </div>`;
  }

  function bindMessageEvents() {
    // profile avatar clicks (own or other user)
    messagesEl.querySelectorAll('[data-profile-user]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        openProfilePopup(Number(el.dataset.profileUser));
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openProfilePopup(Number(el.dataset.profileUser));
        }
      });
    });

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
    contextMenu.querySelector('[data-msg-action="edit"]').style.display = (mine && !msg.deleted && (msg.kind || 'text') === 'text') ? '' : 'none';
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
    replyPreviewContent.textContent = String(msgPreviewText(state.replyTo)).slice(0, 160);
  }
  $('cancelReplyBtn').addEventListener('click', () => { state.replyTo = null; updateReplyPreview(); });

  // Prevent mobile IME from treating Enter as "Done" and collapsing the keyboard.
  messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      sendTextMessage();
    }
  });

  let sendingText = false;
  async function sendTextMessage() {
    if (sendingText) return;
    const content = messageInput.value.trim();
    if (!content || !state.activeChatId) { keepComposerFocus(); return; }
    sendingText = true;
    messageInput.value = '';
    const payload = { content };
    if (state.replyTo) payload.reply_to = state.replyTo.id;
    keepComposerFocus(); // synchronously, inside the user gesture
    try {
      await api(`/api/chats/${state.activeChatId}/messages`, { method: 'POST', body: JSON.stringify(payload) });
      state.replyTo = null;
      updateReplyPreview();
      keepComposerFocus();
    } catch (err) {
      toast(err.message, 'error');
      messageInput.value = content;
      keepComposerFocus();
    } finally {
      sendingText = false;
      keepComposerFocus();
    }
  }

  composerForm.addEventListener('submit', (e) => {
    e.preventDefault();
    keepComposerFocus();
    sendTextMessage();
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
    if (!names.length) { typingIndicator.innerHTML = ''; return; }
    typingIndicator.innerHTML = `${escapeHtml(names.join(', '))} ${names.length === 1 ? 'is' : 'are'} typing <span class="typing-dots"><span></span><span></span><span></span></span>`;
  }

  // Emoji picker (composer)
  const emojis = ['😀','😁','😂','🤣','😊','😍','😎','😮','😢','😡','👍','👎','🔥','🎉','✅','❤️','🙏','💯','🤔','👀','✨','💡','🚀','📌'];
  const emojiPicker = $('emojiPicker');
  emojiPicker.innerHTML = emojis.map(e => `<button type="button" data-emoji="${e}">${e}</button>`).join('');
  $('emojiBtn').addEventListener('click', (e) => { e.stopPropagation(); emojiPicker.classList.toggle('hidden'); $('attachMenu').classList.add('hidden'); });
  emojiPicker.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-emoji]');
    if (!btn) return;
    messageInput.value += btn.dataset.emoji;
    messageInput.focus();
  });
  document.addEventListener('click', (e) => { if (!emojiPicker.contains(e.target) && e.target.id !== 'emojiBtn') emojiPicker.classList.add('hidden'); });

  // Attachments
  const attachMenu = $('attachMenu');
  const fileInputImageVideo = $('fileInputImageVideo');
  const fileInputAny = $('fileInputAny');
  const fileInputAudio = $('fileInputAudio');

  $('attachBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    if (!state.activeChatId) return toast('Open a chat first.', 'warn');
    attachMenu.classList.toggle('hidden');
    emojiPicker.classList.add('hidden');
  });
  document.addEventListener('click', (e) => { if (!attachMenu.contains(e.target) && e.target.id !== 'attachBtn') attachMenu.classList.add('hidden'); });

  async function uploadAttachment(file, kind='') {
    if (!state.activeChatId || !file) return;
    if (file.size > 25 * 1024 * 1024) return toast('File is too large (max 25MB).', 'error');
    const fd = new FormData();
    fd.append('file', file);
    if (kind) fd.append('kind', kind);
    if (state.replyTo) fd.append('reply_to', String(state.replyTo.id));
    const caption = messageInput.value.trim();
    if (caption) fd.append('content', caption);
    try {
      const res = await fetch(`/api/chats/${state.activeChatId}/messages`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        body: fd
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      messageInput.value = '';
      state.replyTo = null;
      updateReplyPreview();
    } catch (err) { toast(err.message, 'error'); }
    finally { keepComposerFocus(); }
  }

  attachMenu.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-attach]');
    if (!btn) return;
    attachMenu.classList.add('hidden');
    const type = btn.dataset.attach;
    if (type === 'image_video') fileInputImageVideo.click();
    if (type === 'file') fileInputAny.click();
    if (type === 'audio') fileInputAudio.click();
    if (type === 'voice') startVoiceRecording();
    if (type === 'location') shareLocation();
  });

  fileInputImageVideo.addEventListener('change', async () => { const f = fileInputImageVideo.files[0]; if (f) await uploadAttachment(f); fileInputImageVideo.value=''; });
  fileInputAny.addEventListener('change', async () => { const f = fileInputAny.files[0]; if (f) await uploadAttachment(f); fileInputAny.value=''; });
  fileInputAudio.addEventListener('change', async () => { const f = fileInputAudio.files[0]; if (f) await uploadAttachment(f, 'audio'); fileInputAudio.value=''; });

  async function shareLocation() {
    if (!state.activeChatId) return toast('Open a chat first.', 'warn');
    if (!navigator.geolocation) return toast('Location is not supported on this device.', 'error');
    toast('Getting your location...', 'success');
    navigator.geolocation.getCurrentPosition(async (pos) => {
      try {
        await api(`/api/chats/${state.activeChatId}/messages`, {
          method: 'POST',
          body: JSON.stringify({ kind: 'location', lat: pos.coords.latitude, lng: pos.coords.longitude, content: 'Shared location', reply_to: state.replyTo?.id || null })
        });
        state.replyTo = null; updateReplyPreview(); keepComposerFocus();
      } catch (err) { toast(err.message, 'error'); keepComposerFocus(); }
    }, (err) => { toast(err?.message || 'Could not get your location. Please allow location permission.', 'error'); keepComposerFocus(); }, { enableHighAccuracy: true, timeout: 10000 });
  }

  async function startVoiceRecording() {
    if (!state.activeChatId) return toast('Open a chat first.', 'warn');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('Voice recording is not supported here.', 'error');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks = [];
      const recorder = new MediaRecorder(stream);
      state.recording = { recorder, stream, chunks, cancelled: false };
      $('voiceRecordingBar').classList.remove('hidden');
      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        $('voiceRecordingBar').classList.add('hidden');
        const wasCancelled = state.recording?.cancelled;
        state.recording = null;
        if (wasCancelled) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const ext = (recorder.mimeType || '').includes('mp4') ? 'm4a' : (recorder.mimeType || '').includes('ogg') ? 'ogg' : 'webm';
        const file = new File([blob], `voice-note.${ext}`, { type: recorder.mimeType || 'audio/webm' });
        await uploadAttachment(file, 'voice');
      };
      recorder.start();
    } catch (err) {
      toast('Could not access microphone.', 'error');
    }
  }

  $('cancelVoiceBtn').addEventListener('click', () => {
    if (state.recording) { state.recording.cancelled = true; try { state.recording.recorder.stop(); } catch {} }
  });
  $('stopVoiceBtn').addEventListener('click', () => {
    if (state.recording) { try { state.recording.recorder.stop(); } catch {} }
  });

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
    if (msg.type === 'hello') {
      state.wsHello = true;
      state.onlineUserIds = new Set((msg.online_user_ids || []).map(Number));
      renderChatLists();
      updateChatHeader();
      renderFriends();
      if (profilePopupUserId && profileOverlay.classList.contains('show')) {
        const cached = state.profileCache.get(profilePopupUserId);
        if (cached) renderProfilePopup(cached);
      }
      return;
    }
    if (msg.type === 'presence') {
      const uid = Number(msg.user_id);
      if (msg.online) state.onlineUserIds.add(uid); else state.onlineUserIds.delete(uid);
      if (msg.last_seen) state.presence.set(uid, msg.last_seen);
      renderChatLists();
      updateChatHeader();
      renderFriends();
      if (profilePopupUserId && profileOverlay.classList.contains('show')) {
        const cached = state.profileCache.get(profilePopupUserId);
        if (cached) renderProfilePopup(cached);
      }
      return;
    }
    if (msg.type === 'chats_changed') {
      await loadChats();
      return;
    }
    if (msg.type === 'messages_seen') {
      if (state.activeChatId === msg.chat_id && Number(msg.user_id) !== Number(state.me?.id)) {
        if (!state.seenBy) state.seenBy = {};
        if (!state.seenBy[msg.chat_id]) state.seenBy[msg.chat_id] = new Set();
        state.seenBy[msg.chat_id].add(Number(msg.user_id));
        const count = state.seenBy[msg.chat_id].size;
        let changed = false;
        for (const m of state.messages) {
          if (m.user_id === state.me.id && !m.deleted && Number(m.seen_count || 0) < count) {
            m.seen_count = count;
            changed = true;
          }
        }
        if (changed) renderMessages();
      }
      return;
    }
    if (msg.type === 'follow_request') {
      loadFollowRequests();
      toast(`${msg.from?.nickname || msg.from?.username || 'Someone'} sent you a follow request.`, 'success');
      return;
    }
    if (msg.type === 'follow_accepted') {
      loadFollowRequests();
      state.profileCache.delete(Number(msg.user_id));
      loadChats();
      loadFriends();
      toast('You are now connected. You can message each other.', 'success');
      await refreshOpenProfile(msg.user_id);
      return;
    }
    if (msg.type === 'force_logout') {
      sessionStorage.removeItem('netlearn_token');
      sessionStorage.removeItem('netlearn_user');
      window.location.replace('/');
      return;
    }
    if (msg.type === 'message_new') {
      if (state.activeChatId === msg.chat_id) {
        if (state.activeChat && state.activeChat.locked && !sessionPinFor(msg.chat_id)) return;
        state.messages.push(msg.message);
        if (state.messages.length > 300) state.messages = state.messages.slice(-300);
        renderMessages();
        // mark as read
        if (state.ws && state.ws.readyState === WebSocket.OPEN) {
          state.ws.send(JSON.stringify({ type: 'mark_read', chat_id: msg.chat_id }));
        }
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
          renderMessages();
        } else {
          loadMessages(msg.chat_id);
        }
      } else {
        loadChats();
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
    openModal('Find people', `
      <p class="muted small" style="margin-top:0">Search for anyone, view their profile, and follow them. You can chat once they accept your follow request.</p>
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
              <button class="btn btn-white btn-small" data-view-user="${u.id}">View</button>
            </div>`).join('');
          wrap.querySelectorAll('[data-view-user]').forEach(btn => btn.addEventListener('click', () => {
            closeModal();
            openProfilePopup(Number(btn.dataset.viewUser));
          }));
        } catch (err) { toast(err.message, 'error'); }
      }, 250);
    });
    input.focus();
  });

  $('newGroupBtn').addEventListener('click', () => {
    openModal('Create a group', `
      <p class="muted small" style="margin-top:0">You can add people who follow you (or whom you follow) with an accepted follow request.</p>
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
          <button data-remove-member="${u.id}" style="color:#ff6b70" aria-label="Remove">Remove</button>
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
        ${wallpaper ? '<button class="btn btn-danger" id="removeWallpaperBtn">Remove wallpaper</button>' : ''}
        <button class="btn btn-ghost-dark" id="cancelChatTheme">Cancel</button>
        <button class="btn btn-white" id="saveChatTheme">Save</button>
      `);
      $('cancelChatTheme').onclick = closeModal;
      if ($('removeWallpaperBtn')) $('removeWallpaperBtn').onclick = async () => {
        try {
          await api(`/api/chats/${chatId}/settings`, { method: 'PUT', body: JSON.stringify({ chat_theme: 'dark', chat_wallpaper: '' }) });
          const d = await api(`/api/chats/${chatId}`); state.activeChat = d.chat;
          applyChatTheme();
          closeModal(); toast('Wallpaper removed.', 'success');
        } catch (err) { toast(err.message, 'error'); }
      };
      $('saveChatTheme').onclick = async () => {
        const chat_theme = $('chatThemeSelect').value;
        const file = $('chatWallpaperInput').files[0];
        try {
          let wallpaper = state.activeChat?.chat_wallpaper || '';
          if (file) {
            const fd = new FormData();
            fd.append('wallpaper', file);
            const r = await fetch(`/api/chats/${chatId}/wallpaper`, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
            const data = await r.json().catch(()=>({}));
            if (!r.ok) throw new Error(data.error || 'Upload failed');
            wallpaper = data.wallpaper || wallpaper;
            await api(`/api/chats/${chatId}/settings`, { method: 'PUT', body: JSON.stringify({ chat_theme: 'custom', chat_wallpaper: wallpaper }) });
          } else {
            await api(`/api/chats/${chatId}/settings`, { method: 'PUT', body: JSON.stringify({ chat_theme, chat_wallpaper: wallpaper }) });
          }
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
    // Paint wallpaper directly on the scrolling messages element so no parent/overlay
    // layer can cover it during scrolling or on mobile GPUs. Only touch styles when
    // they actually change, to avoid repaint flashes on presence updates.
    let image = '';
    let pos = '';
    let color = '';
    if (chat) {
      if (chat.chat_theme === 'light') color = '#f2f2f2';
      const wallpaper = chat.chat_wallpaper || '';
      if (chat.chat_theme === 'custom' && wallpaper) {
        const safe = wallpaper.replace(/'/g, "\\'");
        image = `linear-gradient(rgba(0,0,0,0.22), rgba(0,0,0,0.22)), url('${safe}')`;
        pos = 'center center';
      }
    }
    if (messagesEl.style.backgroundImage !== image) {
      messagesEl.style.backgroundImage = image;
      messagesEl.style.backgroundSize = image ? 'cover' : '';
      messagesEl.style.backgroundPosition = pos;
      messagesEl.style.backgroundAttachment = image ? 'scroll' : '';
      messagesEl.style.backgroundRepeat = image ? 'no-repeat' : '';
    }
    if (messagesEl.style.backgroundColor !== color) messagesEl.style.backgroundColor = color;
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
      const onlineHere = isOnline(u.id);
      $('manageUserUsername').textContent = u.is_deleted
        ? 'Deleted account'
        : (onlineHere ? 'online' : formatLastSeen(state.presence.get(Number(u.id)) || u.last_seen));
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

  // --- Profile display pop-up ---
  let profilePopupUserId = null;
  function closeProfilePopup() {
    profilePopupUserId = null;
    profileOverlay.classList.remove('show');
    profileOverlay.setAttribute('aria-hidden', 'true');
  }
  function renderProfilePopup(user) {
    const mine = Number(user.id) === Number(state.me?.id);
    const deleted = !!user.is_deleted && !mine;
    const me = state.me || {};
    const displayName = mine ? (me.nickname || me.username || 'You') : (user.nickname || 'Unknown user');
    $('profileName').textContent = displayName;
    $('profileUsername').textContent = deleted ? 'Deleted account' : '@' + (mine ? (me.username || '') : (user.username || ''));

    const bannerUrl = mine ? (me.banner_url || '') : (user.banner_url || '');
    const pfpUrl = mine ? (me.pfp_url || '') : (user.pfp_url || '');
    const bannerEl = $('profileBanner');
    bannerEl.style.backgroundImage = bannerUrl ? `url("${String(bannerUrl).replace(/"/g, '\\"')}")` : '';
    $('profileAvatar').innerHTML = pfpUrl ? `<img src="${escapeHtml(pfpUrl)}" alt="">` : `<span>${escapeHtml(initials(displayName))}</span>`;

    const statusEl = $('profileStatus');
    if (deleted) {
      statusEl.textContent = 'Deleted account';
    } else if (mine) {
      statusEl.textContent = me.status_text || 'Online';
    } else if (isOnline(user.id)) {
      statusEl.innerHTML = '<span class="online-dot"></span><span>Online</span>';
    } else {
      statusEl.textContent = formatLastSeen(state.presence.get(Number(user.id)) || user.last_seen);
    }

    const pronouns = mine ? (me.pronouns || '') : (user.pronouns || '');
    const pronounsEl = $('profilePronouns');
    if (pronouns && !deleted) { pronounsEl.textContent = pronouns; pronounsEl.classList.remove('hidden'); }
    else pronounsEl.classList.add('hidden');

    const bio = mine ? (me.bio || '') : (user.bio || '');
    const bioEl = $('profileBio');
    if (bio && !deleted) { bioEl.textContent = bio; bioEl.style.display = ''; }
    else bioEl.style.display = 'none';

    $('profileFollowersCount').textContent = String(user.followers_count ?? 0);
    $('profileFollowingCount').textContent = String(user.following_count ?? 0);
    const canViewFollows = mine || !!user.can_view_follows;
    $('profileFollowersBtn').disabled = !canViewFollows;
    $('profileFollowingBtn').disabled = !canViewFollows;
    $('profileFollowersBtn').title = canViewFollows ? '' : 'Follow each other to view';
    $('profileFollowingBtn').title = canViewFollows ? '' : 'Follow each other to view';
    $('profileFollowersBtn').onclick = () => { if (canViewFollows) openFollowList(user.id, 'followers'); };
    $('profileFollowingBtn').onclick = () => { if (canViewFollows) openFollowList(user.id, 'following'); };

    const actionsEl = $('profileActions');
    actionsEl.innerHTML = '';
    const rel = user.relation || { iFollow: 'none', theyFollow: 'none' };
    const btn = (id, label, cls) => `<button type="button" class="btn ${cls} btn-small" id="${id}">${label}</button>`;
    if (mine) {
      actionsEl.innerHTML = btn('profileEditBtn', 'Edit profile', 'btn-ghost-dark');
      $('profileEditBtn').onclick = () => { closeProfilePopup(); openSettings('profile'); };
    } else if (!deleted) {
      if (rel.theyFollow === 'pending') {
        actionsEl.innerHTML = btn('profileAcceptBtn', 'Accept follow', 'btn-white') + btn('profileIgnoreBtn', 'Ignore', 'btn-ghost-dark');
        $('profileAcceptBtn').onclick = () => setFollowAction(user.id, 'accept');
        $('profileIgnoreBtn').onclick = () => setFollowAction(user.id, 'ignore');
      } else if (rel.iFollow === 'pending') {
        actionsEl.innerHTML = btn('profileCancelReqBtn', 'Cancel request', 'btn-ghost-dark');
        $('profileCancelReqBtn').onclick = () => setFollowAction(user.id, 'unfollow');
      } else if (rel.iFollow === 'accepted') {
        actionsEl.innerHTML = btn('profileUnfollowBtn', 'Following', 'btn-ghost-dark') + btn('profileMessageBtn', 'Message', 'btn-white');
        $('profileUnfollowBtn').onclick = () => setFollowAction(user.id, 'unfollow');
        $('profileMessageBtn').onclick = () => startDmWith(user.id);
      } else if (rel.theyFollow === 'accepted') {
        actionsEl.innerHTML = btn('profileFollowBackBtn', 'Follow back', 'btn-white') + btn('profileMessageBtn', 'Message', 'btn-ghost-dark');
        $('profileFollowBackBtn').onclick = () => setFollowAction(user.id, 'request');
        $('profileMessageBtn').onclick = () => startDmWith(user.id);
      } else {
        actionsEl.innerHTML = btn('profileFollowBtn', 'Follow', 'btn-white');
        $('profileFollowBtn').onclick = () => setFollowAction(user.id, 'request');
      }
    }
  }

  async function openProfilePopup(userId) {
    const id = Number(userId);
    if (!id) return;
    profilePopupUserId = id;
    profileOverlay.classList.add('show');
    profileOverlay.setAttribute('aria-hidden', 'false');
    $('profileBanner').style.backgroundImage = '';
    $('profileAvatar').innerHTML = '<span>...</span>';
    $('profileName').textContent = 'Loading...';
    $('profileUsername').textContent = '';
    $('profileStatus').textContent = '';
    $('profilePronouns').classList.add('hidden');
    $('profileBio').style.display = 'none';
    $('profileActions').innerHTML = '';
    try {
      let user = state.profileCache.get(id);
      if (!user) {
        const data = await api(`/api/users/${id}/profile`);
        user = data.user;
        state.profileCache.set(id, user);
      }
      if (profilePopupUserId !== id) return;
      renderProfilePopup(user);
    } catch (err) {
      if (profilePopupUserId === id) { toast(err.message, 'error'); closeProfilePopup(); }
    }
  }

  $('profileClose').addEventListener('click', closeProfilePopup);
  profileOverlay.addEventListener('click', (e) => { if (e.target === profileOverlay) closeProfilePopup(); });

  chatTitle.closest('.chat-header-info').addEventListener('click', () => {
    if (state.activeChat?.type !== 'dm') return;
    const listChat = state.chats.find(c => c.id === state.activeChatId);
    const other = state.members.find(m => m.id !== state.me.id) || listChat?.other_user;
    if (other?.id) openProfilePopup(other.id);
  });

  async function refreshOpenProfile(userId) {
    if (profilePopupUserId !== Number(userId)) return;
    try {
      const data = await api(`/api/users/${userId}/profile`);
      state.profileCache.set(Number(userId), data.user);
      if (profilePopupUserId === Number(userId)) renderProfilePopup(data.user);
    } catch {}
  }

  async function setFollowAction(userId, action) {
    const id = Number(userId);
    try {
      await api(`/api/follows/${id}/${action}`, { method: 'POST' });
      state.profileCache.delete(id);
      await Promise.all([loadFollowRequests(), loadChats(), loadFriends()]);
      const messages = {
        request: 'Follow request sent.',
        accept: 'Follow request accepted. You can now message.',
        ignore: 'Follow request ignored.',
        unfollow: 'Unfollowed.'
      };
      toast(messages[action] || 'Done.', 'success');
      await refreshOpenProfile(id);
    } catch (err) { toast(err.message, 'error'); }
  }

  async function startDmWith(userId) {
    try {
      const r = await api('/api/chats/dm', { method: 'POST', body: JSON.stringify({ user_id: Number(userId) }) });
      closeProfilePopup();
      closeNotifications();
      await loadChats(r.chat_id);
    } catch (err) { toast(err.message, 'error'); }
  }

  async function openFollowList(userId, type) {
    const title = type === 'followers' ? 'Followers' : 'Following';
    openModal(title, '<p class="muted small">Loading...</p>');
    try {
      const data = await api(`/api/users/${userId}/follows?type=${type}`);
      if (!data.users.length) { modalBody.innerHTML = `<p class="muted small" style="margin:0">No ${title.toLowerCase()} yet.</p>`; return; }
      modalBody.innerHTML = data.users.map(u => `
        <div class="follow-list-row">
          ${avatarHtml(u.pfp_url, u.nickname || u.username, 'avatar')}
          <div class="follow-list-info">
            <strong>${escapeHtml(u.nickname || u.username)}</strong>
            <span>@${escapeHtml(u.username)}</span>
          </div>
          <button type="button" class="btn btn-ghost-dark btn-small" data-view-follow="${u.id}">View</button>
        </div>`).join('');
      modalBody.querySelectorAll('[data-view-follow]').forEach(b => b.addEventListener('click', () => {
        closeModal();
        openProfilePopup(Number(b.dataset.viewFollow));
      }));
    } catch (err) { toast(err.message, 'error'); modalBody.innerHTML = `<p class="muted small">${escapeHtml(err.message)}</p>`; }
  }

  // --- Notifications & follow back ---
  function notifRow(u, sub, actions) {
    return `
      <div class="notif-row" data-notif-user="${u.id}">
        ${avatarHtml(u.pfp_url, u.nickname || u.username, 'avatar')}
        <div class="notif-row-info" data-notif-view="${u.id}">
          <strong>${escapeHtml(u.nickname || u.username)}</strong>
          <span>@${escapeHtml(u.username)}${sub ? '\n' + escapeHtml(sub) : ''}</span>
        </div>
        <div class="notif-actions">${actions}</div>
      </div>`;
  }

  function renderNotificationsView() {
    const reqs = state.followRequests || [];
    const back = state.followBack || [];
    if (notifsRequestsCount) notifsRequestsCount.textContent = String(reqs.length);
    if (notifsRequestsList) {
      notifsRequestsList.innerHTML = reqs.length
        ? reqs.map(u => notifRow(u, 'wants to follow you',
            `<button type="button" class="btn btn-white btn-small" data-notif-action="accept_follow_back" data-user-id="${u.id}">Accept &amp; follow back</button>
             <button type="button" class="btn btn-ghost-dark btn-small" data-notif-action="ignore" data-user-id="${u.id}">Ignore</button>`)).join('')
        : '<div class="notifs-empty">No pending follow requests right now.</div>';
    }
    if (notifsFollowBackList) {
      notifsFollowBackList.innerHTML = back.length
        ? back.map(u => notifRow(u, 'follows you — follow back to become friends',
            `<button type="button" class="btn btn-white btn-small" data-notif-action="follow_back" data-user-id="${u.id}">Follow back</button>
             <button type="button" class="btn btn-ghost-dark btn-small" data-notif-view="${u.id}">View</button>`)).join('')
        : '<div class="notifs-empty">Everyone who follows you is already followed back.</div>';
    }
    document.querySelectorAll('[data-notif-action]').forEach(b => b.addEventListener('click', () => handleNotifAction(Number(b.dataset.userId), b.dataset.notifAction)));
    document.querySelectorAll('[data-notif-view]').forEach(el => el.addEventListener('click', () => openProfilePopup(Number(el.dataset.notifView))));
  }

  async function loadFollowBack() {
    if (!state.me) return;
    try {
      const data = await api(`/api/users/${encodeURIComponent(state.me.id)}/follows?type=followers`);
      const followers = data.users || [];
      const checked = await Promise.all(followers.slice(0, 30).map(async (u) => {
        try {
          const p = await api('/api/users/' + encodeURIComponent(u.id) + '/profile');
          return p.user?.relation?.iFollow === 'none' ? u : null;
        } catch { return null; }
      }));
      state.followBack = checked.filter(Boolean);
    } catch { state.followBack = []; }
    renderNotificationsView();
  }

  function renderFollowRequests() {
    const reqs = state.followRequests || [];
    const count = reqs.length;
    for (const el of [notifBadge, bottomNavNotifBadge]) {
      if (!el) continue;
      el.textContent = count > 99 ? '99+' : String(count);
      el.classList.toggle('hidden', count === 0);
    }
    renderNotificationsView();
    if (!notificationsOverlay.classList.contains('show')) return;
    if (!count) { notificationsBody.innerHTML = '<p class="muted small" style="margin:0">No pending follow requests.</p>'; return; }
    notificationsBody.innerHTML = reqs.map(u => `
      <div class="notif-row" data-notif-user="${u.id}">
        ${avatarHtml(u.pfp_url, u.nickname || u.username, 'avatar')}
        <div class="notif-row-info" data-notif-view="${u.id}">
          <strong>${escapeHtml(u.nickname || u.username)}</strong>
          <span>wants to follow you</span>
        </div>
        <div class="notif-actions">
          <button type="button" class="btn btn-white btn-small" data-notif-accept="${u.id}">Accept</button>
          <button type="button" class="btn btn-ghost-dark btn-small" data-notif-ignore="${u.id}">Ignore</button>
        </div>
      </div>`).join('');
    notificationsBody.querySelectorAll('[data-notif-accept]').forEach(b => b.addEventListener('click', () => handleFollowRequest(Number(b.dataset.notifAccept), 'accept')));
    notificationsBody.querySelectorAll('[data-notif-ignore]').forEach(b => b.addEventListener('click', () => handleFollowRequest(Number(b.dataset.notifIgnore), 'ignore')));
    notificationsBody.querySelectorAll('[data-notif-view]').forEach(el => {
      el.addEventListener('click', () => { closeNotifications(); openProfilePopup(Number(el.dataset.notifView)); });
    });
  }

  async function loadFollowRequests() {
    try {
      const data = await api('/api/follows/requests');
      state.followRequests = data.requests || [];
      renderFollowRequests();
    } catch {}
  }

  function openNotifications() {
    showView('notifications');
  }
  function closeNotifications() {
    notificationsOverlay.classList.remove('show');
    notificationsOverlay.setAttribute('aria-hidden', 'true');
  }
  async function handleNotifAction(userId, action) {
    const id = Number(userId);
    try {
      const endpoint = action === 'ignore' ? 'ignore' : 'request';
      await api(`/api/follows/${id}/${endpoint}`, { method: 'POST' });
      state.followRequests = state.followRequests.filter(x => Number(x.id) !== id);
      state.followBack = state.followBack.filter(x => Number(x.id) !== id);
      state.profileCache.delete(id);
      renderFollowRequests();
      await Promise.all([loadChats(), loadFriends()]);
      if (state.currentView === 'notifications') await loadFollowBack();
      const msg = action === 'ignore' ? 'Follow request ignored.'
        : action === 'accept_follow_back' ? 'Accepted and followed back — you are now friends!'
        : 'Followed back — you are now friends!';
      toast(msg, 'success');
      await refreshOpenProfile(id);
    } catch (err) { toast(err.message, 'error'); }
  }
  async function handleFollowRequest(userId, action) {
    if (action === 'accept') { await handleNotifAction(userId, 'accept_follow_back'); return; }
    await handleNotifAction(userId, action);
  }

  $('openNotificationsBtn').addEventListener('click', openNotifications);
  $('notificationsClose')?.addEventListener('click', closeNotifications);
  notificationsOverlay.addEventListener('click', (e) => { if (e.target === notificationsOverlay) closeNotifications(); });
  $('notifsRefreshBtn')?.addEventListener('click', async () => {
    await Promise.all([loadFollowRequests(), loadFollowBack()]);
    toast('Notifications refreshed.', 'success');
  });

  // --- App navigation (Home / Chats / Profile / Settings) ---
  function setActiveNav(name) {
    document.querySelectorAll('.bottom-nav-item[data-nav]').forEach(btn => {
      const active = btn.dataset.nav === name;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function showView(name) {
    state.currentView = name;
    const showChats = name === 'chats';
    const sidebar = $('sidebar');
    const main = document.querySelector('main.main');
    const home = $('homeView');
    const friends = $('friendsView');
    const notifications = $('notificationsView');
    const profile = $('profileView');
    if (sidebar) sidebar.classList.toggle('hidden', !showChats);
    if (main) main.classList.toggle('hidden', !showChats);
    if (home) home.classList.toggle('hidden', name !== 'home');
    if (friends) friends.classList.toggle('hidden', name !== 'friends');
    if (notifications) notifications.classList.toggle('hidden', name !== 'notifications');
    if (profile) profile.classList.toggle('hidden', name !== 'profile');
    if (!showChats) {
      sidebar?.classList.remove('open');
      $('sidebarOverlay')?.classList.remove('show');
    }
    if (name === 'profile') renderProfilePage();
    if (name === 'home') refreshHomeStats();
    if (name === 'friends') loadFriends();
    if (name === 'notifications') { loadFollowRequests(); loadFollowBack(); }
    setActiveNav(name);
  }

  async function refreshHomeStats() {
    await loadFollowRequests().catch(() => {});
    renderProfilePage();
  }

  function renderProfilePage() {
    const me = state.me;
    if (!me) return;
    applyMe();
    api('/api/users/' + encodeURIComponent(me.id) + '/profile').then(data => {
      const u = data.user || {};
      const f = $('profilePageFollowersCount'); if (f) f.textContent = String(u.followers_count ?? 0);
      const g = $('profilePageFollowingCount'); if (g) g.textContent = String(u.following_count ?? 0);
      const fb = $('profilePageFollowersBtn');
      const gb = $('profilePageFollowingBtn');
      if (fb) fb.onclick = () => openFollowList(me.id, 'followers');
      if (gb) gb.onclick = () => openFollowList(me.id, 'following');
    }).catch(() => {});
  }

  function bindNavigation() {
    document.querySelectorAll('.bottom-nav-item[data-nav]').forEach(btn => {
      btn.addEventListener('click', () => {
        const nav = btn.dataset.nav;
        if (nav === 'settings') {
          setActiveNav('settings');
          openSettings('profile');
          return;
        }
        showView(nav);
      });
    });
    const openChatsAction = (btnId) => {
      showView('chats');
      if (window.innerWidth <= 900) openSidebar();
      $(btnId)?.click();
    };
    $('homeFindPeopleBtn')?.addEventListener('click', () => openChatsAction('newDmBtn'));
    $('friendsFindPeopleBtn')?.addEventListener('click', () => openChatsAction('newDmBtn'));
    $('homeNewDmBtn')?.addEventListener('click', () => openChatsAction('newDmBtn'));
    $('homeNewGroupBtn')?.addEventListener('click', () => openChatsAction('newGroupBtn'));
    $('homeNotificationsBtn')?.addEventListener('click', () => showView('notifications'));
    $('profileEditBtn')?.addEventListener('click', () => openSettings('profile'));
    $('profilePageSettingsBtn')?.addEventListener('click', () => openSettings('profile'));
    $('profilePageShareBtn')?.addEventListener('click', async () => {
      const name = state.me?.username ? '@' + state.me.username : '';
      try { await navigator.clipboard.writeText(name); toast('Username copied.', 'success'); }
      catch { window.prompt('Copy username:', name); }
    });
  }

  // --- Settings ---
  function openSettings(tab='profile') {
    settingsOverlay.classList.add('show');
    settingsOverlay.setAttribute('aria-hidden', 'false');
    switchSettingsTab(tab);
    loadBlockedUsers();
    loadDeleteQuestions();
  }
  function closeSettings() {
    settingsOverlay.classList.remove('show');
    settingsOverlay.setAttribute('aria-hidden', 'true');
    setActiveNav(state.currentView || 'chats');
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
  $('openProfileQuick').addEventListener('click', () => openProfilePopup(state.me.id));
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

  async function loadDeleteQuestions() {
    const wrap = $('deleteAccountQuestions');
    if (!wrap) return;
    wrap.innerHTML = '<p class="muted small">Loading recovery questions...</p>';
    try {
      const data = await api('/api/auth/recovery-questions?username=' + encodeURIComponent(state.me.username));
      if (!data.questions.length) {
        wrap.innerHTML = '<p class="muted small">No recovery questions found.</p>';
        return;
      }
      wrap.innerHTML = data.questions.map(q => `
        <div class="field">
          <label>${escapeHtml(q.question)}</label>
          <input type="text" data-del-qid="${q.id}" placeholder="Your answer" />
        </div>`).join('');
    } catch (e) {
      wrap.innerHTML = '<p class="muted small">Could not load recovery questions.</p>';
    }
  }

  $('deleteAccountBtn').addEventListener('click', async () => {
    const answers = Array.from(document.querySelectorAll('[data-del-qid]')).map(inp => ({
      id: Number(inp.dataset.delQid),
      answer: inp.value.trim()
    }));
    if (answers.length < 2 || answers.some(a => !a.answer)) return toast('Answer both recovery questions to delete your account.', 'warn');
    if (!confirm('Are you sure you want to delete your account? This cannot be undone.')) return;
    try {
      await api('/api/users/me/delete', { method: 'POST', body: JSON.stringify({ answers }) });
      sessionStorage.removeItem('netlearn_token');
      sessionStorage.removeItem('netlearn_user');
      window.location.replace('/');
    } catch (err) { toast(err.message, 'error'); }
  });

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
      closeProfilePopup();
      closeNotifications();
      hideContextMenu();
      chatMenu.classList.remove('show');
      emojiPicker.classList.add('hidden');
    }
  });

  // --- Init ---
  async function init() {
    bindNavigation();
    showView('home'); // land on Home instantly

    // Render cached user immediately so UI feels instant while fresh data loads.
    const cached = sessionStorage.getItem('netlearn_user');
    if (cached) {
      try {
        state.me = JSON.parse(cached);
        applyMe();
        applyTheme(state.me.theme_pref || 'dark');
      } catch {}
    }

    // Load fresh session/data in background (never block Home).
    const mePromise = loadMe().then(() => {
      renderProfilePage();
      Promise.allSettled([loadFollowRequests(), loadFriends(), loadDeleteQuestions()]);
    }).catch(() => { /* loadMe handles redirect on invalid session */ });

    connectWs();
    loadChats().catch((e) => console.error('loadChats failed', e));
    // Keep Home visible regardless of background load timing.
    await mePromise;
    if (state.currentView !== 'home' && !state.activeChatId) showView('home');
  }

  // chat theme applied in updateChatHeader()

  init().catch(err => {
    console.error(err);
    // Don't block the UI; Home is already visible.
  });

})();
