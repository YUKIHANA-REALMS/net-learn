(() => {
  const token = sessionStorage.getItem('netlearn_token');
  // If already logged in, go to app
  if (token) {
    // quick validate
    fetch('/api/auth/me', { headers: { Authorization: 'Bearer ' + token } })
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(() => { window.location.href = '/app'; })
      .catch(() => { sessionStorage.removeItem('netlearn_token'); sessionStorage.removeItem('netlearn_user'); });
  }

  const modal = document.getElementById('authModal');
  const openers = ['openLoginNav','openLoginCta','openLoginFooter','openLoginFooterBtn','openRegisterFooter'].map(id => document.getElementById(id)).filter(Boolean);
  const closeBtn = document.getElementById('closeAuth');
  const tabs = Array.from(document.querySelectorAll('.auth-tab'));
  const forms = {
    login: document.getElementById('loginForm'),
    register: document.getElementById('registerForm'),
    recover: document.getElementById('recoverForm')
  };
  const msg = document.getElementById('authMessage');
  const title = document.getElementById('authTitle');
  const sub = document.getElementById('authSub');

  function showMsg(text, type='error') {
    msg.textContent = text;
    msg.className = 'auth-message show ' + type;
  }
  function clearMsg() { msg.textContent = ''; msg.className = 'auth-message'; }

  function openModal(tab='login') {
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    switchTab(tab);
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    modal.classList.remove('show');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    clearMsg();
  }
  function switchTab(tab) {
    tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    Object.keys(forms).forEach(k => forms[k].classList.toggle('hidden', k !== tab));
    clearMsg();
    if (tab === 'login') { title.textContent = 'Welcome back'; sub.textContent = 'Log in to continue your learning space.'; }
    if (tab === 'register') { title.textContent = 'Create your account'; sub.textContent = 'Join NetLearn and start building real skills.'; }
    if (tab === 'recover') { title.textContent = 'Recover access'; sub.textContent = 'Answer your recovery questions to set a new password.'; }
  }

  openers.forEach(el => el.addEventListener('click', (e) => {
    e.preventDefault();
    openModal(el.id === 'openRegisterFooter' ? 'register' : 'login');
  }));
  closeBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  tabs.forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
  document.getElementById('toRecover').addEventListener('click', () => switchTab('recover'));

  // Mobile menu
  const menuToggle = document.getElementById('menuToggle');
  const navLinks = document.getElementById('navLinks');
  menuToggle.addEventListener('click', () => {
    const open = navLinks.classList.toggle('show');
    menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  navLinks.querySelectorAll('a').forEach(a => a.addEventListener('click', () => {
    navLinks.classList.remove('show');
    menuToggle.setAttribute('aria-expanded', 'false');
  }));

  // Practice demo
  document.getElementById('practiceDemoBtn').addEventListener('click', () => {
    showMsg('Demo mode: create an account to access the full learning space.', 'success');
    openModal('register');
  });

  async function api(path, opts={}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers||{}) },
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  function completeAuth(data) {
    sessionStorage.setItem('netlearn_token', data.token);
    sessionStorage.setItem('netlearn_user', JSON.stringify(data.user));
    window.location.href = '/app';
  }

  forms.login.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMsg();
    const fd = new FormData(forms.login);
    try {
      const data = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({
        username: fd.get('username').trim(),
        password: fd.get('password')
      })});
      completeAuth(data);
    } catch (err) { showMsg(err.message); }
  });

  forms.register.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMsg();
    const fd = new FormData(forms.register);
    const payload = {
      username: fd.get('username').trim(),
      nickname: fd.get('nickname').trim(),
      password: fd.get('password'),
      questions: [
        { question: fd.get('q1').trim(), answer: fd.get('a1').trim() },
        { question: fd.get('q2').trim(), answer: fd.get('a2').trim() }
      ]
    };
    try {
      const data = await api('/api/auth/register', { method: 'POST', body: JSON.stringify(payload) });
      completeAuth(data);
    } catch (err) { showMsg(err.message); }
  });

  // Recovery
  document.getElementById('loadQuestionsBtn').addEventListener('click', async () => {
    clearMsg();
    const username = document.getElementById('recoverUsername').value.trim();
    if (!username) return showMsg('Enter your username first.');
    try {
      const data = await api('/api/auth/recovery-questions?username=' + encodeURIComponent(username));
      const wrap = document.getElementById('recoveryQuestionsWrap');
      wrap.innerHTML = '';
      if (!data.questions.length) {
        wrap.innerHTML = '<p class="form-hint" style="text-align:left">No recovery questions found. Check the username.</p>';
        return;
      }
      data.questions.forEach(q => {
        const div = document.createElement('div');
        div.className = 'recovery-q';
        div.innerHTML = `<div class="q-text"></div><input type="text" data-qid="${q.id}" placeholder="Your answer" required />`;
        div.querySelector('.q-text').textContent = q.question;
        wrap.appendChild(div);
      });
    } catch (err) { showMsg(err.message); }
  });

  forms.recover.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMsg();
    const username = document.getElementById('recoverUsername').value.trim();
    const newPassword = new FormData(forms.recover).get('newPassword');
    const answers = Array.from(document.querySelectorAll('#recoveryQuestionsWrap [data-qid]')).map(inp => ({
      id: Number(inp.dataset.qid),
      answer: inp.value.trim()
    }));
    if (answers.length < 2) return showMsg('Load and answer your recovery questions first.');
    try {
      const data = await api('/api/auth/recover-login', { method: 'POST', body: JSON.stringify({ username, answers, newPassword }) });
      completeAuth(data);
    } catch (err) { showMsg(err.message); }
  });
})();
