# NetLearn (Coding Learning Platform + Real-time Chat)

NetLearn looks like a coding learning platform on the public homepage, but after login it opens a real-time chat workspace (DMs + groups) built with Node.js, Express, WebSockets, and PostgreSQL.

## Features

- Public landing page styled as a coding-learning platform
- Login/Register modal (username, nickname, password, recovery questions)
- Password recovery using recovery questions/answers
- Real-time chat via WebSocket (DMs and groups)
- Session closes on browser tab close (sessionStorage) so users must re-login
- Discord-style layout: left sidebar (DMs/groups), chat area, profile bar + settings
- Chat management (3-dot menu): clear chat, lock/unlock with 4-digit PIN, chat theme (dark/light/custom image), user management
- User management: block, report, friend nickname override
- Message actions (right-click or long-press): reply, react, pin/unpin, edit, delete
- Profile settings: avatar, banner, nickname, pronouns, bio, status, theme
- Account/privacy settings: change password, blocked users list
- Responsive/minimal dark UI (black/white base, red/yellow/green for status actions)

## Quick Install (VPS)

```bash
sudo bash install.sh
```

The installer will:
- install Node.js + PostgreSQL (Ubuntu/Debian apt, or dnf/yum)
- pick free ports (defaults: app `8000`, DB `8001`)
- configure PostgreSQL to listen on the selected DB port
- create DB/user and `.env`
- install npm dependencies
- create/start a `systemd` service (`netlearn`)
- print the app URL

## Manual Run (for development)

1. Create `.env` from `.env.example` and set DB credentials/ports.
2. Ensure PostgreSQL is running and accessible.
3. Install deps and start:

```bash
npm install
npm start
```

## Cloudflare Tunnel

Point your tunnel to:

```text
http://127.0.0.1:8000
```

(or whichever app port `install.sh` selected). WebSockets are served on the same port (`/ws`).

## Notes

- App port default: `8000` (auto-fallback if busy)
- DB port default: `8001` (auto-fallback if busy)
- Uploads are stored in `public/uploads/`
- For production, run behind HTTPS (Cloudflare Tunnel is fine).
