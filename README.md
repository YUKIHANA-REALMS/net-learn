# NetLearn (Coding Learning Platform + Real-time Chat)

NetLearn looks like a coding learning platform on the public homepage, but after login it opens a real-time chat workspace (DMs + groups) built with Node.js, Express, WebSockets, **SQLite** (durable storage), and **Redis** (session cache, presence, realtime pub/sub).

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

## Quick Install (VPS / proot / Docker)

```bash
sudo bash install.sh
```

In containers or proot-distro where you are already root, run:

```bash
bash install.sh
```

The interactive menu supports:
- **Install** — fresh setup with automatic port selection
- **Update** — pull latest code and restart
- **Reinstall** — repair packages, Redis, `.env`, dependencies, and service while keeping SQLite data
- **Fix** — auto-repair common port/Redis/dependency/permission issues
- **Factory reset** — erase all users/chats/uploads and start clean (asks for `RESET`)
- **Delete** — remove service, app files, and optionally the SQLite database
- **Status** — show detected environment, ports, and health

Direct commands also work: `bash install.sh install|update|reinstall|fix|factory-reset|delete|status`.

Environment support:
- Ubuntu/Debian (`apt`) with `systemd` or manual/background process mode
- Fedora/RHEL (`dnf`/`yum`), Alpine (`apk`), Arch (`pacman`)
- `proot-distro` / Termux containers without systemd
- Docker containers with or without systemd

The installer will:
- install Node.js 18+ and Redis when missing (plus build tools for `better-sqlite3` if needed)
- pick free ports (defaults: app `8000`, Redis `8001`)
- start Redis on the selected port (systemd unit or background process in proot)
- create `.env` with `DB_PATH` and Redis settings
- install npm dependencies
- create/start a `systemd` service when available, or run as a managed background process otherwise
- print the app URL

## Manual Run (for development)

1. Create `.env` from `.env.example` and set `DB_PATH` and Redis host/port.
2. Ensure Redis is running and accessible.
3. Install deps and start:

```bash
npm install
npm start
```

SQLite creates `data/netlearn.sqlite` automatically on first start. Sessions are stored durably in SQLite and cached in Redis; if Redis is temporarily unavailable, the app falls back to SQLite + local WebSocket delivery.

## Cloudflare Tunnel

Point your tunnel to:

```text
http://127.0.0.1:8000
```

(or whichever app port `install.sh` selected). WebSockets are served on the same port (`/ws`).

In proot/no-systemd environments, `cloudflared service install <token>` installs a SysV script that may not stay running. `install.sh` detects `/etc/cloudflared/token` (or `/etc/cloudflared/config.yml`) and restarts the tunnel in background mode after the app is healthy. If the browser shows `502 Bad Gateway`, run `bash install.sh status` to confirm the app's health/port and check `logs/cloudflared.log`; make sure your tunnel's public hostname is routed to that same app port.

## Notes

- App port default: `8000` (auto-fallback if busy)
- Redis port default: `8001` (auto-fallback if busy; `DB_PORT` is kept as a legacy alias)
- SQLite database default: `data/netlearn.sqlite`
- Uploads are stored in `public/uploads/`
- For production, run behind HTTPS (Cloudflare Tunnel is fine).
