#!/usr/bin/env bash
set -euo pipefail

# NetLearn installer — SQLite (durable data) + Redis (sessions, presence, realtime pub/sub)
# Works on: Ubuntu/Debian, proot-distro (Termux), Docker, and most Linux environments.
# Usage: sudo bash install.sh   (or run as root in containers/proot)

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_NAME="netlearn"
APP_PORT_DEFAULT=8000
REDIS_PORT_DEFAULT=8001
DATA_DIR="$APP_DIR/data"
SQLITE_PATH="$DATA_DIR/netlearn.sqlite"
REDIS_DATA_DIR="$DATA_DIR/redis"
REDIS_CONF="$DATA_DIR/redis-netlearn.conf"
REDIS_PID="$DATA_DIR/redis-netlearn.pid"
REDIS_LOG="$APP_DIR/logs/redis.log"
CLOUDFLARED_PID="$DATA_DIR/cloudflared.pid"
CLOUDFLARED_LOG="$APP_DIR/logs/cloudflared.log"

# ---------- colors / ui ----------
if [[ -t 1 ]] && command -v tput >/dev/null 2>&1; then
  BOLD="$(tput bold)"; DIM="$(tput dim)"; RESET="$(tput sgr0)"
  CYAN="$(tput setaf 6)"; GREEN="$(tput setaf 2)"; YELLOW="$(tput setaf 3)"; RED="$(tput setaf 1)"; MAGENTA="$(tput setaf 5)"
else
  BOLD=""; DIM=""; RESET=""; CYAN=""; GREEN=""; YELLOW=""; RED=""; MAGENTA=""
fi

hr()  { printf '%s\n' "${DIM}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"; }
hr2() { printf '%s\n' "${DIM}────────────────────────────────────────────────────────────${RESET}"; }
banner() {
  clear 2>/dev/null || true
  printf '%s\n' "${CYAN}${BOLD}"
  cat <<'ART'
    _   __     __  __
   / | / /__  / /_/ /   ___  ____ __________
  /  |/ / _ \/ __/ /   / _ \/ __ `/ ___/ __ \
 / /|  /  __/ /_/ /___/  __/ /_/ / /  / / / /
/_/ |_/\___/\__/_____/\___/\__,_/_/  /_/ /_/
ART
  printf '%s\n' "${RESET}"
  printf '%s\n' "${DIM}  Coding learning platform + real-time chat workspace${RESET}"
  printf '%s\n' "${DIM}  SQLite + Redis${RESET}"
  hr
}
log()  { printf '%s\n' "${GREEN}${BOLD}  ✔${RESET} $*"; }
info() { printf '%s\n' "${CYAN}${BOLD}  ➜${RESET} $*"; }
warn() { printf '%s\n' "${YELLOW}${BOLD}  !${RESET} $*"; }
err()  { printf '%s\n' "${RED}${BOLD}  ✖${RESET} $*" >&2; }
step() { printf '\n%s\n' "${MAGENTA}${BOLD}  ● $*${RESET}"; }
pause() { printf '\n%s' "${DIM}  Press Enter to continue...${RESET}"; read -r _ || true; }

have_cmd() { command -v "$1" >/dev/null 2>&1; }
is_root() { [[ "${EUID:-$(id -u)}" -eq 0 ]]; }

SUDO=""
if ! is_root && have_cmd sudo; then SUDO="sudo"; fi
run_root() {
  if is_root; then "$@"; else $SUDO "$@"; fi
}

need_root_or_warn() {
  if is_root; then return 0; fi
  warn "Not running as root. Some steps (package install, systemd) may fail."
  warn "Recommended: sudo bash install.sh"
  if [[ -n "${PROOT_DISTRO:-}" ]] || [[ -n "${TERMUX_VERSION:-}" ]]; then
    info "proot/Termux detected: running as the distro user is usually fine."
    return 0
  fi
  printf '%s' "  Continue anyway? [y/N]: "
  read -r ans || true
  [[ "$ans" =~ ^[Yy]$ ]] || exit 1
}

detect_env() {
  ENV_TYPE="linux"
  IN_CONTAINER="false"
  IN_PROOT="false"
  HAS_SYSTEMD="false"

  if [[ -f /.dockerenv ]] || grep -qaE '(docker|containerd|kubepods|lxc)' /proc/1/cgroup 2>/dev/null; then
    IN_CONTAINER="true"; ENV_TYPE="container"
  fi
  if [[ -n "${PROOT_DISTRO:-}" ]] || [[ -n "${TERMUX_VERSION:-}" ]] || [[ "${PREFIX:-}" == *"proot-distro"* ]] || grep -qa 'proot' /proc/self/status 2>/dev/null; then
    IN_PROOT="true"; ENV_TYPE="proot"
  fi
  if have_cmd systemctl && [[ -d /run/systemd/system ]]; then
    HAS_SYSTEMD="true"
  fi
  if grep -qi microsoft /proc/version 2>/dev/null; then
    ENV_TYPE="wsl"
  fi
}

detect_pkg_mgr() {
  if have_cmd apt-get; then echo "apt"; return; fi
  if have_cmd dnf; then echo "dnf"; return; fi
  if have_cmd yum; then echo "yum"; return; fi
  if have_cmd apk; then echo "apk"; return; fi
  if have_cmd pacman; then echo "pacman"; return; fi
  echo "unknown"
}

port_in_use() {
  local port; port="$(sanitize_port "${1:-}")"
  [[ -n "$port" ]] || return 1
  if have_cmd ss; then
    ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "(^|:)${port}$" && return 0
  fi
  if have_cmd netstat; then
    netstat -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "(^|:)${port}$" && return 0
  fi
  if have_cmd python3; then
    python3 - "$port" <<'PY' >/dev/null 2>&1 && return 0 || return 1
import socket, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    s.bind(('127.0.0.1', int(sys.argv[1])))
except OSError:
    sys.exit(0)
else:
    s.close(); sys.exit(1)
PY
  fi
  return 1
}

find_free_port() {
  local port="$1"
  local max=$((port+200))
  while [[ "$port" -le "$max" ]]; do
    port_in_use "$port" || { echo "$port"; return 0; }
    port=$((port+1))
  done
  err "No free port found near $1"; exit 1
}

random_secret() {
  if have_cmd openssl; then openssl rand -hex 24; return; fi
  tr -dc 'a-f0-9' </dev/urandom 2>/dev/null | head -c 48
}

strip_ansi() {
  printf '%s' "${1:-}" | sed -E $'s/\x1b\\[[0-9;?]*[ -/]*[@-~]//g; s/\x1b\\([A-Za-z0-9]//g'
}

read_env_value() {
  local key="$1" file="$2" val
  [[ -f "$file" ]] || return 0
  val="$(grep -E "^${key}=" "$file" | tail -n1 | cut -d= -f2- | tr -d '\r' || true)"
  # Only return the first line; ignore stray newlines and ANSI color codes from
  # older .env files that captured colorized installer output.
  val="${val%%$'\n'*}"
  strip_ansi "$val"
}

# Return a safe non-privileged port, or nothing if the value is invalid.
sanitize_port() {
  local raw="${1:-}" clean
  clean="$(printf '%s' "$raw" | tr -cd '0-9')"
  if [[ "$clean" =~ ^[0-9]+$ ]] && (( clean >= 1024 && clean <= 65535 )); then
    echo "$clean"
  fi
}

read_env_port() {
  local key="$1" file="$2"
  sanitize_port "$(read_env_value "$key" "$file")"
}

# REDIS_PORT takes priority. DB_PORT is only a Redis alias in SQLite+Redis .env
# files (no DB_NAME); in old MySQL .env files DB_PORT was the MySQL port.
read_redis_port() {
  local env_file="$1" p
  p="$(read_env_port REDIS_PORT "$env_file")"
  [[ -n "$p" ]] && { echo "$p"; return 0; }
  if [[ -z "$(read_env_value DB_NAME "$env_file")" ]]; then
    read_env_port DB_PORT "$env_file"
  fi
}

install_packages() {
  local mgr="$1"
  step "Installing system packages"
  case "$mgr" in
    apt)
      run_root apt-get update -y
      run_root apt-get install -y curl ca-certificates openssl git lsof procps iproute2 redis-server python3 gcc make g++
      ;;
    dnf|yum)
      run_root "$mgr" install -y curl ca-certificates openssl git lsof procps-ng iproute redis python3 gcc gcc-c++ make
      ;;
    apk)
      run_root apk add --no-cache curl ca-certificates openssl git lsof procps iproute2 redis python3 gcc g++ make
      ;;
    pacman)
      run_root pacman -Sy --noconfirm curl ca-certificates openssl git lsof procps-ng iproute2 redis python3 gcc make || true
      ;;
    *)
      err "Unsupported package manager. Install manually: redis-server, git, curl, openssl, python3."
      exit 1
      ;;
  esac

  if ! have_cmd redis-server || ! have_cmd redis-cli; then
    err "Redis installation failed. Please install redis-server and re-run."
    exit 1
  fi
  log "Packages ready (Redis $(redis-server --version | awk '{print $3}'))"
}

redis_ping() {
  local port="$1"
  [[ "$(redis-cli -h 127.0.0.1 -p "$port" PING 2>/dev/null || true)" == "PONG" ]]
}

# Older versions of NetLearn started MariaDB/PostgreSQL on the database port,
# which is now used by Redis. Stop any leftover legacy DB daemon holding it.
stop_legacy_db_on_port() {
  local port="$1" pid cmd cmdfile
  for cmdfile in /proc/[0-9]*/cmdline; do
    pid="${cmdfile#/proc/}"; pid="${pid%/cmdline}"
    [[ "$pid" == "$$" ]] && continue
    cmd="$(tr '\0' ' ' < "$cmdfile" 2>/dev/null || true)"
    local exe="${cmd%% *}"; exe="${exe##*/}"
    if [[ "$exe" =~ ^(mariadbd|mysqld|postgres)$ ]] && [[ "$cmd" == *"${port}"* ]]; then
      info "Stopping leftover database process (pid ${pid}) on port ${port}..."
      [[ -x /etc/init.d/mariadb ]] && /etc/init.d/mariadb stop >/dev/null 2>&1 || true
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
      kill -9 "$pid" 2>/dev/null || true
    fi
  done
}

stop_redis() {
  local port="$1"
  if [[ -f "$REDIS_PID" ]]; then
    local pid; pid="$(cat "$REDIS_PID" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
    fi
    rm -f "$REDIS_PID"
  fi
  if redis_ping "$port"; then
    redis-cli -h 127.0.0.1 -p "$port" SHUTDOWN NOSAVE >/dev/null 2>&1 || true
  fi
}

start_redis() {
  local port; port="$(sanitize_port "${1:-}")"
  if [[ -z "$port" ]]; then
    err "Invalid Redis port in .env (got '${1:-}'). Set REDIS_PORT to a number between 1024 and 65535."
    return 1
  fi
  step "Configuring and starting Redis on port ${port}"

  mkdir -p "$DATA_DIR" "$REDIS_DATA_DIR" "$APP_DIR/logs"
  stop_legacy_db_on_port "$port"
  stop_redis "$port"

  cat > "$REDIS_CONF" <<CONF
bind 127.0.0.1
port ${port}
dir ${REDIS_DATA_DIR}
pidfile ${REDIS_PID}
logfile ${REDIS_LOG}
daemonize yes
save 900 1
save 300 10
appendonly yes
appendfsync everysec
maxmemory 64mb
maxmemory-policy allkeys-lru
CONF

  redis-server "$REDIS_CONF" >/dev/null 2>&1 || true
  # daemonize returns before Redis binds the port; give it a moment before fallback.
  for _ in $(seq 1 10); do
    redis_ping "$port" && break
    sleep 0.2
  done

  if ! redis_ping "$port"; then
    warn "Redis daemonize mode failed; trying background process mode..."
    rm -f "$REDIS_PID"
    nohup redis-server "$REDIS_CONF" --daemonize no >>"$REDIS_LOG" 2>&1 &
    echo $! > "$REDIS_PID"
  else
    if [[ ! -f "$REDIS_PID" ]]; then
      redis-cli -h 127.0.0.1 -p "$port" INFO server 2>/dev/null | grep -E '^process_id:' | cut -d: -f2 | tr -d '\r' > "$REDIS_PID" || true
    fi
  fi

  for _ in $(seq 1 30); do
    if redis_ping "$port"; then
      log "Redis is ready on 127.0.0.1:${port}"
      return 0
    fi
    sleep 1
  done

  err "Redis did not start on port ${port}. Last Redis log lines:"
  tail -n 40 "$REDIS_LOG" 2>/dev/null || true
  return 1
}

write_env_file() {
  local app_port redis_port keep_secret="${3:-}"
  app_port="$(sanitize_port "${1:-}")"
  redis_port="$(sanitize_port "${2:-}")"
  [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  [[ -z "$redis_port" ]] && redis_port="$REDIS_PORT_DEFAULT"
  if [[ "$redis_port" == "$app_port" ]]; then
    redis_port="$(find_free_port "$((app_port+1))")"
  fi

  local env_file="$APP_DIR/.env"
  local secret="$keep_secret"
  [[ -z "$secret" ]] && secret="$(read_env_value SESSION_SECRET "$env_file")"
  [[ -z "$secret" ]] && secret="$(random_secret)"
  # Strip any line breaks / carriage returns from the secret.
  secret="$(printf '%s' "$secret" | tr -d '\r\n')"
  [[ -z "$secret" ]] && secret="$(random_secret)"

  if [[ -f "$env_file" ]]; then
    cp "$env_file" "$env_file.bak.$(date +%s 2>/dev/null || echo old)" 2>/dev/null || true
  fi

  cat > "$env_file" <<ENV
PORT=${app_port}
DB_PATH=./data/netlearn.sqlite
REDIS_HOST=127.0.0.1
REDIS_PORT=${redis_port}
DB_PORT=${redis_port}
SESSION_SECRET=${secret}
RUST_LOG=info
ENV
  chmod 600 "$env_file" 2>/dev/null || true
  log ".env configured (app:${app_port} redis:${redis_port})"
}

prepare_server_binary() {
  step "Preparing NetLearn Rust server"
  cd "$APP_DIR"
  mkdir -p "$APP_DIR/bin"
  local arch binary prebuilt
  arch="$(uname -m)"
  binary="$APP_DIR/bin/netlearn-server"
  prebuilt="$APP_DIR/bin/prebuilt/netlearn-server-${arch}.gz"

  if [[ -f "$prebuilt" ]]; then
    if ! have_cmd gzip; then
      err "gzip is required to unpack the prebuilt server binary."
      return 1
    fi
    gzip -dc "$prebuilt" > "$binary.tmp" && mv "$binary.tmp" "$binary" && chmod +x "$binary"
    log "Using prebuilt Rust server binary (${arch})"
    return 0
  fi

  export PATH="$HOME/.cargo/bin:$PATH"
  if ! have_cmd cargo; then
    info "No prebuilt binary for ${arch}; installing Rust toolchain (one-time)..."
    if have_cmd curl; then
      curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs -o /tmp/netlearn-rustup.sh || true
      if [[ -f /tmp/netlearn-rustup.sh ]]; then
        sh /tmp/netlearn-rustup.sh -y --default-toolchain stable --profile minimal >/tmp/netlearn-rustup.log 2>&1 || true
        export PATH="$HOME/.cargo/bin:$PATH"
      fi
    fi
  fi

  if have_cmd cargo; then
    info "Building Rust server (release). This may take a few minutes..."
    if cargo build --release >/tmp/netlearn-cargo.log 2>&1; then
      cp "$APP_DIR/target/release/netlearn-server" "$binary"
      chmod +x "$binary"
      log "Built Rust server binary"
      return 0
    fi
    warn "Cargo build failed. Last lines:"
    tail -n 40 /tmp/netlearn-cargo.log || true
  fi

  err "No runnable NetLearn server binary for architecture ${arch}. Provide ${prebuilt} or install Rust 1.75+ and retry."
  return 1
}

stop_app_process() {
  local pidfile="$APP_DIR/.netlearn.pid"
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root && have_cmd systemctl; then
    run_root systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
  fi
  if [[ -f "$pidfile" ]]; then
    local pid; pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      sleep 1
      kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$pidfile"
  fi
  if have_cmd pkill; then
    pkill -f "${APP_DIR}/bin/netlearn-server" 2>/dev/null || true
    pkill -f "${APP_DIR}/server/index.js" 2>/dev/null || true
  fi
}

start_app_process() {
  stop_app_process
  cd "$APP_DIR"
  mkdir -p "$APP_DIR/logs"
  if [[ ! -x "$APP_DIR/bin/netlearn-server" ]]; then
    err "Server binary missing at $APP_DIR/bin/netlearn-server"
    return 1
  fi
  nohup "$APP_DIR/bin/netlearn-server" >> "$APP_DIR/logs/app.log" 2>&1 &
  echo $! > "$APP_DIR/.netlearn.pid"
  sleep 2
  if kill -0 "$(cat "$APP_DIR/.netlearn.pid" 2>/dev/null)" 2>/dev/null; then
    log "App started (pid $(cat "$APP_DIR/.netlearn.pid"))"
  else
    err "App failed to start. Last log lines:"
    tail -n 40 "$APP_DIR/logs/app.log" || true
    return 1
  fi
}

install_systemd_service() {
  cat > "/tmp/${SERVICE_NAME}.service" <<SERVICE
[Unit]
Description=NetLearn Chat App (Rust + SQLite + Redis)
After=network.target
Wants=network.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
ExecStart=${APP_DIR}/bin/netlearn-server
Restart=always
RestartSec=3
Environment=RUST_LOG=info
User=root
Group=root
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
SERVICE
  run_root mv "/tmp/${SERVICE_NAME}.service" "/etc/systemd/system/${SERVICE_NAME}.service"
  run_root systemctl daemon-reload
  run_root systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
  run_root systemctl restart "$SERVICE_NAME"
  log "systemd service '${SERVICE_NAME}' installed and started"
}

stop_cloudflared() {
  local pidfiles=("$CLOUDFLARED_PID" "/var/run/cloudflared.pid")
  local f pid
  for f in "${pidfiles[@]}"; do
    [[ -f "$f" ]] || continue
    pid="$(cat "$f" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 10); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
    fi
    rm -f "$f" 2>/dev/null || true
  done
}

# In proot/docker there is no systemd, so a SysV cloudflared service may not
# survive. Restart the tunnel directly using the token/config written by
# `cloudflared service install <token>`.
start_cloudflared() {
  have_cmd cloudflared || return 0
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root && have_cmd systemctl && [[ -f /etc/systemd/system/cloudflared.service ]]; then
    run_root systemctl restart cloudflared >/dev/null 2>&1 || warn "Could not restart cloudflared systemd service."
    return 0
  fi
  local token_file="/etc/cloudflared/token" cfg="/etc/cloudflared/config.yml"
  if [[ ! -f "$token_file" && ! -f "$cfg" && ! -f /etc/init.d/cloudflared ]]; then
    return 0
  fi
  stop_cloudflared
  if [[ -f /etc/init.d/cloudflared ]]; then
    /etc/init.d/cloudflared stop >/dev/null 2>&1 || true
  fi
  mkdir -p "$APP_DIR/logs"
  local cmd=(cloudflared --pidfile "$CLOUDFLARED_PID" --no-autoupdate)
  if [[ -f "$token_file" ]]; then
    cmd+=(tunnel run --token-file "$token_file")
  elif [[ -f "$cfg" ]]; then
    cmd+=(tunnel run --config "$cfg")
  else
    return 0
  fi
  nohup "${cmd[@]}" >>"$CLOUDFLARED_LOG" 2>&1 &
  echo $! > "$CLOUDFLARED_PID"
  sleep 2
  if kill -0 "$(cat "$CLOUDFLARED_PID" 2>/dev/null)" 2>/dev/null; then
    log "Cloudflare Tunnel started (pid $(cat "$CLOUDFLARED_PID"))"
  else
    warn "Cloudflare Tunnel did not stay running. Check ${CLOUDFLARED_LOG}"
    tail -n 10 "$CLOUDFLARED_LOG" 2>/dev/null || true
  fi
}

start_app() {
  step "Starting NetLearn app"
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root; then
    stop_app_process
    install_systemd_service
  else
    info "No systemd detected (or not root for service install). Using background process mode."
    start_app_process
    warn "In proot/docker without systemd, the app won't auto-start after reboot."
    info "Start manually: cd $APP_DIR && ./bin/netlearn-server"
  fi
}

open_firewall() {
  local app_port="$1"
  if have_cmd ufw && ufw status 2>/dev/null | grep -q "Status: active"; then
    run_root ufw allow "$app_port"/tcp >/dev/null 2>&1 || true
    log "Firewall (ufw): allowed port ${app_port}"
  fi
  if have_cmd firewall-cmd && firewall-cmd --state >/dev/null 2>&1; then
    run_root firewall-cmd --permanent --add-port="$app_port"/tcp >/dev/null 2>&1 || true
    run_root firewall-cmd --reload >/dev/null 2>&1 || true
    log "Firewall (firewalld): allowed port ${app_port}"
  fi
}

health_check() {
  local app_port="$1"
  for _ in $(seq 1 15); do
    if curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; then
      log "Health check: OK"
      return 0
    fi
    sleep 1
  done
  err "Health check failed. Last app log lines:"
  tail -n 40 "$APP_DIR/logs/app.log" 2>/dev/null || true
  return 1
}

print_summary() {
  local app_port redis_port
  app_port="$(sanitize_port "${1:-}")"; [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  redis_port="$(sanitize_port "${2:-}")"; [[ -z "$redis_port" ]] && redis_port="$REDIS_PORT_DEFAULT"
  local ip
  ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  [[ -z "$ip" ]] && ip="YOUR_SERVER_IP"
  echo ""
  hr
  printf '%s\n' "${GREEN}${BOLD}  NetLearn is ready!${RESET}"
  hr
  printf "  %-22s %s\n" "${BOLD}Local URL${RESET}" "http://127.0.0.1:${app_port}"
  printf "  %-22s %s\n" "${BOLD}Network URL${RESET}" "http://${ip}:${app_port}"
  printf "  %-22s %s\n" "${BOLD}App port${RESET}" "${app_port}"
  printf "  %-22s %s\n" "${BOLD}Redis port${RESET}" "${redis_port}"
  printf "  %-22s %s\n" "${BOLD}SQLite database${RESET}" "${SQLITE_PATH}"
  printf "  %-22s %s\n" "${BOLD}Environment${RESET}" "${ENV_TYPE} (systemd: ${HAS_SYSTEMD})"
  hr2
  printf '%s\n' "${DIM}  Cloudflare Tunnel: point to http://127.0.0.1:${app_port}${RESET}"
  printf '%s\n' "${DIM}  WebSockets are served on the same port (/ws).${RESET}"
  hr2
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root; then
    printf '%s\n' "${DIM}  Manage: systemctl status|restart|logs -u ${SERVICE_NAME}${RESET}"
  else
    printf '%s\n' "${DIM}  Manage: cd ${APP_DIR} && ./bin/netlearn-server${RESET}"
    printf '%s\n' "${DIM}  Logs:   tail -f ${APP_DIR}/logs/app.log${RESET}"
  fi
  hr
}

resolve_ports() {
  local requested_app requested_redis
  requested_app="$(sanitize_port "${1:-}")"
  requested_redis="$(sanitize_port "${2:-}")"
  local env_file="$APP_DIR/.env"
  local app_port redis_port cur_port

  app_port="${requested_app:-$(read_env_port PORT "$env_file")}"
  redis_port="${requested_redis:-$(read_redis_port "$env_file")}"
  [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  [[ -z "$redis_port" ]] && redis_port="$REDIS_PORT_DEFAULT"

  cur_port="$(read_env_port PORT "$env_file")"
  if [[ -n "$cur_port" ]] && [[ "$app_port" == "$cur_port" ]]; then
    if port_in_use "$app_port" && { ! have_cmd curl || ! curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; }; then
      warn "Configured app port ${app_port} is taken by another process; choosing a free port."
      app_port="$(find_free_port "$((app_port+1))")"
    fi
  else
    app_port="$(find_free_port "$app_port")"
  fi

  stop_legacy_db_on_port "$redis_port"

  # Keep our own running Redis on its configured port; otherwise pick a free one.
  if ! ([[ -f "$REDIS_PID" ]] && kill -0 "$(cat "$REDIS_PID" 2>/dev/null)" 2>/dev/null); then
    if port_in_use "$redis_port" && ! redis_ping "$redis_port"; then
      warn "Configured Redis port ${redis_port} is taken by another process; choosing a free port."
      redis_port="$(find_free_port "$((redis_port+1))")"
    fi
  fi
  if [[ "$redis_port" == "$app_port" ]]; then redis_port="$(find_free_port "$((app_port+1))")"; fi
  echo "$app_port $redis_port"
}

do_install() {
  banner
  detect_env
  info "Environment: ${BOLD}${ENV_TYPE}${RESET}  |  systemd: ${HAS_SYSTEMD}  |  container: ${IN_CONTAINER}  |  proot: ${IN_PROOT}"
  need_root_or_warn

  local mgr; mgr="$(detect_pkg_mgr)"
  info "Package manager: ${mgr}"
  install_packages "$mgr"

  stop_app_process
  local ports app_port redis_port
  ports="$(resolve_ports)"
  app_port="$(echo "$ports" | awk '{print $1}' | tr -cd '0-9')"
  redis_port="$(echo "$ports" | awk '{print $2}' | tr -cd '0-9')"

  start_redis "$redis_port" || { err "Redis failed to start. Check ${REDIS_LOG}"; exit 1; }
  write_env_file "$app_port" "$redis_port"
  prepare_server_binary || exit 1
  open_firewall "$app_port"
  start_app || exit 1
  health_check "$app_port" || { err "App is not responding on port ${app_port}. Check ${APP_DIR}/logs/app.log"; exit 1; }
  start_cloudflared || true
  print_summary "$app_port" "$redis_port"
}

do_update() {
  banner
  detect_env
  need_root_or_warn
  step "Updating NetLearn"

  if [[ ! -d "$APP_DIR/.git" ]]; then
    err "This folder is not a git repo. Update needs a git clone."
    warn "Manual update: replace files, then run Reinstall/Fix from this menu."
    return 1
  fi

  local mgr; mgr="$(detect_pkg_mgr)"
  if ! have_cmd git; then
    info "Installing git..."
    case "$mgr" in
      apt) run_root apt-get update -y && run_root apt-get install -y git ;;
      dnf|yum) run_root "$mgr" install -y git ;;
      apk) run_root apk add --no-cache git ;;
      pacman) run_root pacman -Sy --noconfirm git ;;
    esac
  fi

  cd "$APP_DIR"
  local branch
  branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"
  info "Pulling latest code (${branch})..."
  git fetch --all --prune
  if ! git rev-parse --verify --quiet "origin/${branch}" >/dev/null; then
    err "Branch origin/${branch} not found after fetch."
    return 1
  fi

  # Sync tracked files to upstream. Git-ignored files (.env, data/, logs/,
  # bin/netlearn-server) are untouched, so accounts, messages and settings stay.
  # A plain "git pull" can abort when an old install has local edits to files
  # that upstream deleted (for example package-lock.json from the Node.js era).
  info "Syncing code to origin/${branch} (settings and SQLite data are preserved)..."
  git reset --hard "origin/${branch}" >/dev/null || {
    err "Could not sync tracked files to origin/${branch}."
    return 1
  }
  rm -rf "$APP_DIR/node_modules" "$APP_DIR/package-lock.json" "$APP_DIR/package.json" "$APP_DIR/server"

  # Bash keeps executing the script it loaded at startup, so after syncing the
  # running process may still contain logic from the previous version (for example
  # an old Node.js install flow). Hand off to the freshly pulled Rust installer.
  if [[ -f "$APP_DIR/install.sh" ]]; then
    info "Reloading updated installer..."
    exec bash "$APP_DIR/install.sh" reinstall
  fi

  stop_app_process
  local ports app_port redis_port secret
  ports="$(resolve_ports)"
  app_port="$(echo "$ports" | awk '{print $1}' | tr -cd '0-9')"
  redis_port="$(echo "$ports" | awk '{print $2}' | tr -cd '0-9')"
  secret="$(read_env_value SESSION_SECRET "$APP_DIR/.env")"

  install_packages "$mgr"
  start_redis "$redis_port" || { err "Redis failed to start. Check ${REDIS_LOG}"; exit 1; }
  write_env_file "$app_port" "$redis_port" "$secret"
  prepare_server_binary || exit 1
  start_app || exit 1
  health_check "$app_port" || { err "App is not responding on port ${app_port}. Check ${APP_DIR}/logs/app.log"; exit 1; }
  start_cloudflared || true
  print_summary "$app_port" "$redis_port"
}

do_reinstall() {
  banner
  detect_env
  need_root_or_warn
  step "Reinstalling NetLearn (keeping SQLite data and .env settings where possible)"

  local mgr; mgr="$(detect_pkg_mgr)"
  install_packages "$mgr"

  stop_app_process
  local ports app_port redis_port secret
  ports="$(resolve_ports)"
  app_port="$(echo "$ports" | awk '{print $1}' | tr -cd '0-9')"
  redis_port="$(echo "$ports" | awk '{print $2}' | tr -cd '0-9')"
  secret="$(read_env_value SESSION_SECRET "$APP_DIR/.env")"

  start_redis "$redis_port" || { err "Redis failed to start. Check ${REDIS_LOG}"; exit 1; }
  write_env_file "$app_port" "$redis_port" "$secret"
  prepare_server_binary || exit 1
  open_firewall "$app_port"
  start_app || exit 1
  health_check "$app_port" || { err "App is not responding on port ${app_port}. Check ${APP_DIR}/logs/app.log"; exit 1; }
  start_cloudflared || true
  print_summary "$app_port" "$redis_port"
}

do_fix() {
  banner
  detect_env
  need_root_or_warn
  step "Fixing common NetLearn issues"

  local env_file="$APP_DIR/.env"
  if [[ ! -f "$env_file" ]]; then
    warn "No .env found. Running install flow..."
    do_install
    return
  fi

  local mgr; mgr="$(detect_pkg_mgr)"
  if ! have_cmd redis-server || ! have_cmd redis-cli; then
    install_packages "$mgr"
  fi

  local app_port redis_port secret
  app_port="$(read_env_port PORT "$env_file")"; [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  redis_port="$(read_redis_port "$env_file")"
  [[ -z "$redis_port" ]] && redis_port="$REDIS_PORT_DEFAULT"
  secret="$(read_env_value SESSION_SECRET "$env_file")"

  stop_app_process

  if port_in_use "$app_port" && { ! have_cmd curl || ! curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; }; then
    warn "Port ${app_port} is busy and not NetLearn. Picking a free port..."
    app_port="$(find_free_port "$((app_port+1))")"
  fi

  info "Ensuring directories..."
  mkdir -p "$DATA_DIR" "$REDIS_DATA_DIR" "$APP_DIR/public/uploads" "$APP_DIR/logs"
  chmod 755 "$APP_DIR/public/uploads" 2>/dev/null || true

  start_redis "$redis_port" || { err "Redis failed to start. Check ${REDIS_LOG}"; exit 1; }
  write_env_file "$app_port" "$redis_port" "$secret"
  prepare_server_binary || exit 1
  start_app || exit 1
  health_check "$app_port" || { err "App is not responding on port ${app_port}. Check ${APP_DIR}/logs/app.log"; exit 1; }
  start_cloudflared || true
  print_summary "$app_port" "$redis_port"
}

do_factory_reset() {
  banner
  detect_env
  need_root_or_warn
  step "Factory reset"
  printf '%s\n' "${RED}${BOLD}  WARNING:${RESET} This will erase chat data, users, uploads, Redis cache, and local app settings."
  printf '%s\n' "${DIM}  The source code will NOT be deleted.${RESET}"
  echo ""
  printf "  Type %s to confirm: " "${BOLD}RESET${RESET}"
  read -r confirm || true
  if [[ "$confirm" != "RESET" ]]; then
    warn "Factory reset cancelled."
    return 0
  fi

  local env_file="$APP_DIR/.env"
  local app_port redis_port
  app_port="$(read_env_port PORT "$env_file")"; [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  redis_port="$(read_redis_port "$env_file")"; [[ -z "$redis_port" ]] && redis_port="$REDIS_PORT_DEFAULT"

  info "Stopping app..."
  stop_app_process || true

  info "Erasing SQLite data and Redis cache..."
  rm -f "$SQLITE_PATH" "$SQLITE_PATH"-wal "$SQLITE_PATH"-shm
  stop_redis "$redis_port"
  rm -rf "$REDIS_DATA_DIR"
  mkdir -p "$REDIS_DATA_DIR"

  info "Clearing uploads..."
  mkdir -p "$APP_DIR/public/uploads"
  find "$APP_DIR/public/uploads" -mindepth 1 -maxdepth 1 -type f ! -name '.gitkeep' -delete 2>/dev/null || true
  rm -f "$APP_DIR/.env.bak" "$APP_DIR"/.env.bak.* 2>/dev/null || true

  write_env_file "$app_port" "$redis_port" ""
  start_redis "$redis_port" || { err "Redis failed to start. Check ${REDIS_LOG}"; exit 1; }
  prepare_server_binary || exit 1
  start_app || exit 1
  health_check "$app_port" || { err "App is not responding on port ${app_port}. Check ${APP_DIR}/logs/app.log"; exit 1; }
  start_cloudflared || true
  print_summary "$app_port" "$redis_port"
  log "Factory reset complete. Fresh install state is ready."
}

do_delete() {
  banner
  detect_env
  need_root_or_warn
  step "Delete / Uninstall"
  printf '%s\n' "${YELLOW}  This removes the NetLearn service/process.${RESET}"
  printf "  Remove NetLearn from this machine? [y/N]: "
  read -r confirm || true
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    warn "Delete cancelled."
    return 0
  fi

  stop_app_process || true
  stop_cloudflared || true

  local redis_port
  redis_port="$(read_redis_port "$APP_DIR/.env")"
  [[ -z "$redis_port" ]] && redis_port="$REDIS_PORT_DEFAULT"
  stop_redis "$redis_port"

  printf "  Also delete SQLite database and Redis data? [y/N]: "
  read -r dataconfirm || true
  if [[ "$dataconfirm" =~ ^[Yy]$ ]]; then
    rm -rf "$DATA_DIR"
    log "SQLite database and Redis data removed."
  fi

  printf "  Delete project files in '${APP_DIR}' (including uploads/.env)? [y/N]: "
  read -r fileconfirm || true
  if [[ "$fileconfirm" =~ ^[Yy]$ ]]; then
    cd /
    rm -rf "$APP_DIR"
    log "Project files deleted."
    exit 0
  else
    rm -f "$APP_DIR/.netlearn.pid" 2>/dev/null || true
    log "Project files kept at $APP_DIR"
  fi

  log "NetLearn removal complete."
}

show_status() {
  banner
  detect_env
  local env_file="$APP_DIR/.env"
  local app_port redis_port
  app_port="$(read_env_port PORT "$env_file")"; [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  redis_port="$(read_redis_port "$env_file")"
  [[ -z "$redis_port" ]] && redis_port="$REDIS_PORT_DEFAULT"

  printf '%s\n' "${BOLD}  Environment${RESET}"
  printf "  %-18s %s\n" "Type:" "$ENV_TYPE"
  printf "  %-18s %s\n" "Systemd:" "$HAS_SYSTEMD"
  printf "  %-18s %s\n" "Container:" "$IN_CONTAINER"
  printf "  %-18s %s\n" "Proot:" "$IN_PROOT"
  hr2
  printf '%s\n' "${BOLD}  Services${RESET}"
  printf "  %-18s %s\n" "App port:" "$app_port"
  printf "  %-18s %s\n" "Redis port:" "$redis_port"
  printf "  %-18s %s\n" "Redis:" "$(redis_ping "$redis_port" && echo "${GREEN}PONG${RESET}" || echo "${YELLOW}not responding${RESET}")"
  if [[ -f "$SQLITE_PATH" ]]; then
    printf "  %-18s %s\n" "SQLite:" "${GREEN}${SQLITE_PATH}${RESET}"
  else
    printf "  %-18s %s\n" "SQLite:" "${YELLOW}not created yet${RESET}"
  fi
  if [[ -f "$env_file" ]]; then
    printf "  %-18s %s\n" "Config:" "present (.env)"
  else
    printf "  %-18s %s\n" "Config:" "missing (.env)"
  fi
  if curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; then
    printf "  %-18s %s\n" "Health:" "${GREEN}OK${RESET}"
  else
    printf "  %-18s %s\n" "Health:" "${YELLOW}not responding${RESET}"
  fi
  if have_cmd cloudflared; then
    local cf_pid=""
    [[ -f "$CLOUDFLARED_PID" ]] && cf_pid="$(cat "$CLOUDFLARED_PID" 2>/dev/null || true)"
    if [[ -n "$cf_pid" ]] && kill -0 "$cf_pid" 2>/dev/null; then
      printf "  %-18s %s\n" "Tunnel:" "${GREEN}running (pid ${cf_pid})${RESET}"
    elif ! is_root; then
      printf "  %-18s %s\n" "Tunnel:" "${YELLOW}not running${RESET}"
    elif [[ -f /var/run/cloudflared.pid ]] && kill -0 "$(cat /var/run/cloudflared.pid 2>/dev/null)" 2>/dev/null; then
      printf "  %-18s %s\n" "Tunnel:" "${GREEN}running (SysV pid $(cat /var/run/cloudflared.pid))${RESET}"
    else
      printf "  %-18s %s\n" "Tunnel:" "${YELLOW}not running${RESET}"
    fi
  fi
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root && have_cmd systemctl; then
    printf "  %-18s %s\n" "Service:" "$(systemctl is-active "$SERVICE_NAME" 2>/dev/null || echo 'unknown')"
  else
    local pidfile="$APP_DIR/.netlearn.pid"
    if [[ -f "$pidfile" ]] && kill -0 "$(cat "$pidfile" 2>/dev/null)" 2>/dev/null; then
      printf "  %-18s %s\n" "Process:" "running (pid $(cat "$pidfile"))"
    else
      printf "  %-18s %s\n" "Process:" "not running"
    fi
  fi
  hr
}

show_menu() {
  while true; do
    banner
    detect_env
    printf '%s\n' "${BOLD}  Select an action${RESET}"
    echo ""
    printf "  ${CYAN}${BOLD}1)${RESET} Install            ${DIM}Fresh setup (auto ports, Redis, service)${RESET}\n"
    printf "  ${CYAN}${BOLD}2)${RESET} Update             ${DIM}Pull latest code + restart safely${RESET}\n"
    printf "  ${CYAN}${BOLD}3)${RESET} Reinstall          ${DIM}Repair install, keep SQLite data/.env${RESET}\n"
    printf "  ${CYAN}${BOLD}4)${RESET} Fix                ${DIM}Auto-fix ports, Redis, deps, permissions${RESET}\n"
    printf "  ${CYAN}${BOLD}5)${RESET} Factory reset      ${DIM}Wipe data/uploads and start fresh${RESET}\n"
    printf "  ${CYAN}${BOLD}6)${RESET} Delete             ${DIM}Remove service/app/database${RESET}\n"
    printf "  ${CYAN}${BOLD}7)${RESET} Status             ${DIM}Show environment and health${RESET}\n"
    printf "  ${CYAN}${BOLD}0)${RESET} Exit\n"
    echo ""
    hr2
    printf '%s\n' "${DIM}  Tip: works on Ubuntu/Debian, proot-distro, Docker, and VPS.${RESET}"
    printf "  %s " "${BOLD}Choose [0-7]:${RESET}"
    read -r choice || true
    case "${choice:-}" in
      1) do_install; pause ;;
      2) do_update; pause ;;
      3) do_reinstall; pause ;;
      4) do_fix; pause ;;
      5) do_factory_reset; pause ;;
      6) do_delete; pause ;;
      7) show_status; pause ;;
      0) echo ""; log "Bye."; exit 0 ;;
      *) warn "Invalid option: ${choice}"; sleep 1 ;;
    esac
  done
}

main() {
  local action="${1:-menu}"
  case "$action" in
    menu|"" ) show_menu ;;
    install) do_install ;;
    update) do_update ;;
    reinstall) do_reinstall ;;
    fix|repair) do_fix ;;
    factory-reset|reset) do_factory_reset ;;
    delete|uninstall|remove) do_delete ;;
    status) show_status ;;
    *)
      err "Unknown option: $action"
      echo "Usage: bash install.sh [install|update|reinstall|fix|factory-reset|delete|status]"
      exit 1
      ;;
  esac
}

main "${1:-menu}"
