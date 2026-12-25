# NetLearn (Coding Learning Platform + Real-time Chat)

NetLearn looks like a coding learning platform on the public homepage, but after login it opens a real-time chat workspace (DMs + groups) built with Node.js, Express, WebSockets, and MySQL/MariaDB.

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
- **Reinstall** — repair packages, DB user, `.env`, dependencies, and service while keeping data
- **Fix** — auto-repair common port/DB/dependency/permission issues
- **Factory reset** — erase all users/chats/uploads and start clean (asks for `RESET`)
- **Delete** — remove service, app files, and optionally the database
- **Status** — show detected environment, ports, and health

Direct commands also work: `bash install.sh install|update|reinstall|fix|factory-reset|delete|status`.

Environment support:
- Ubuntu/Debian (`apt`) with `systemd` or manual/background service mode
- Fedora/RHEL (`dnf`/`yum`), Alpine (`apk`), Arch (`pacman`)
- `proot-distro` / Termux containers without systemd
- Docker containers with or without systemd (uses background process mode when systemd is unavailable)

The installer will:
- install Node.js 18+ and MariaDB/MySQL when missing
- pick free ports (defaults: app `8000`, DB `8001`)
- configure MariaDB/MySQL to listen on the selected DB port
- create DB/user and `.env`
- install npm dependencies
- create/start a `systemd` service when available, or run as a managed background process otherwise
- print the app URL

## Manual Run (for development)

1. Create `.env` from `.env.example` and set DB credentials/ports.
2. Ensure MariaDB/MySQL is running and accessible.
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
