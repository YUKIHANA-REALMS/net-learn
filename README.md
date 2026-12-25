# NetLearn (Coding Learning Platform + Real-time Chat)

NetLearn is a coding-learning community with beginner-friendly practice games and a real-time chat workspace (DMs + groups). The server is written in **Rust** (Axum + Tokio) with **SQLite** for durable storage and **Redis** for session cache, presence, and cross-process realtime pub/sub. The frontend is static HTML/CSS/JS served by the same Rust binary, so there is no Node.js runtime load in production.

## Features

- Public landing page with login/register, recovery questions, and password recovery
- **Learning games** on Home: beginner Python, JavaScript, HTML, and CSS quiz games with explanations, scoring, XP, best scores, and replay
- Real-time chat via WebSocket (DMs and groups) with presence indicators
- Friends and follow requests (accepted mutual follows appear in Friends)
- Session closes on browser tab close (sessionStorage) so users re-login when reopening
- Responsive UI with a compact mobile bottom nav and composer that sits flush above it
- Chat management: clear chat, lock/unlock with 4-digit PIN, themes, custom wallpapers, nickname overrides
- Message actions: reply, react, pin/unpin, edit, delete, attachments, and shared locations
- User management: block, unblock, report
- Profile settings: avatar, banner, nickname, pronouns, bio, status, theme, password change, account deletion
- Lightweight Rust server: one binary, SQLite WAL storage, Redis optional fallback to local realtime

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
- **Reinstall** — repair packages, Redis, `.env`, binary, and service while keeping SQLite data
- **Fix** — auto-repair common port/Redis/permissions/binary issues
- **Factory reset** — erase all users/chats/uploads and start clean (asks for `RESET`)
- **Delete** — remove service, app files, and optionally the SQLite database
- **Status** — show detected environment, ports, binary health, and tunnel state

Direct commands also work: `bash install.sh install|update|reinstall|fix|factory-reset|delete|status`.

Environment support:
- Ubuntu/Debian (`apt`) with `systemd` or manual/background process mode
- Fedora/RHEL (`dnf`/`yum`), Alpine (`apk`), Arch (`pacman`)
- `proot-distro` / Termux containers without systemd
- Docker containers with or without systemd

The installer will:
- install required system packages (Redis, curl, openssl, git, Python, and compilers only for source builds)
- unpack the prebuilt Rust binary for `x86_64` (`bin/prebuilt/netlearn-server-x86_64.gz`) or build from source with Cargo when no prebuilt binary matches the host
- pick free ports (defaults: app `8000`, Redis `8001`)
- start Redis on the selected port (systemd unit or background process in proot)
- create `.env` with `DB_PATH` and Redis settings
- create/start a `systemd` service when available, or run as a managed background process otherwise
- print the app URL

## Manual Run (for development)

1. Install Rust (1.75+) and ensure Redis is running.
2. Create `.env` from `.env.example` and set `DB_PATH` and Redis host/port.
3. Build and start:

```bash
cargo build --release
./target/release/netlearn-server
```

Or use `bash install.sh fix` which builds and manages the binary for you.

SQLite creates `data/netlearn.sqlite` automatically on first start. Sessions are stored durably in SQLite and cached in Redis; if Redis is temporarily unavailable, the app falls back to SQLite + local WebSocket delivery while reconnecting in the background.

## Configuration

```env
PORT=8000
DB_PATH=./data/netlearn.sqlite
REDIS_HOST=127.0.0.1
REDIS_PORT=8001
SESSION_SECRET=change_this_to_a_long_random_secret
RUST_LOG=info
```

- App port default: `8000` (auto-fallback if busy)
- Redis port default: `8001` (auto-fallback if busy; `DB_PORT` is kept as a legacy alias)
- SQLite database default: `data/netlearn.sqlite`
- Uploads are stored in `public/uploads/`
- WebSockets are served by the same server at `/ws?token=...`

## Cloudflare Tunnel

Point your tunnel to:

```text
http://127.0.0.1:8000
```

(or whichever app port `install.sh` selected). WebSockets are served on the same port (`/ws`).

In proot/no-systemd environments, `cloudflared service install <token>` installs a SysV script that may not stay running. `install.sh` detects `/etc/cloudflared/token` (or `/etc/cloudflared/config.yml`) and restarts the tunnel in background mode after the app is healthy. If the browser shows `502 Bad Gateway`, run `bash install.sh status` to confirm the app's health/port and check `logs/cloudflared.log`; make sure your tunnel's public hostname is routed to that app port.

## Notes

- No Node.js or npm is used anywhere: the server is a single Rust binary and the frontend is static HTML/CSS/JS.
- Updating through `install.sh` syncs tracked files to `origin/<branch>` (preserving `.env` and SQLite data), removes stale Node.js artifacts, and re-executes the freshly pulled installer so old update logic can never run again.
- For production, run behind HTTPS (Cloudflare Tunnel is fine).
