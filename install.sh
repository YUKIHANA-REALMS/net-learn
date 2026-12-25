#!/usr/bin/env bash
set -euo pipefail

# NetLearn installer
# Works on: Ubuntu/Debian, proot-distro (Debian/Ubuntu), Docker containers, and most Linux environments.
# Usage: sudo bash install.sh   (or run as root in containers/proot)

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_NAME="netlearn"
SERVICE_NAME="netlearn"
DB_NAME="netlearn"
DB_USER="netlearn"
APP_PORT_DEFAULT=8000
DB_PORT_DEFAULT=8001

# ---------- colors / ui ----------
if [[ -t 1 ]] && command -v tput >/dev/null 2>&1; then
  BOLD="$(tput bold)"; DIM="$(tput dim)"; RESET="$(tput sgr0)"
  CYAN="$(tput setaf 6)"; GREEN="$(tput setaf 2)"; YELLOW="$(tput setaf 3)"; RED="$(tput setaf 1)"; MAGENTA="$(tput setaf 5)"; WHITE="$(tput setaf 7)"
else
  BOLD=""; DIM=""; RESET=""; CYAN=""; GREEN=""; YELLOW=""; RED=""; MAGENTA=""; WHITE=""
fi

hr()      { printf '%s\n' "${DIM}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${RESET}"; }
hr2()     { printf '%s\n' "${DIM}────────────────────────────────────────────────────────────${RESET}"; }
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

need_root_or_warn() {
  if is_root; then return 0; fi
  warn "Not running as root. Some steps may fail."
  warn "Recommended: sudo bash install.sh"
  if have_cmd proot-distro || [[ -n "${PROOT_DISTRO:-}" ]] || [[ -f /system/build.prop ]]; then
    info "proot/Termux detected: running without sudo is usually fine inside the distro."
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
    IN_CONTAINER="true"
    ENV_TYPE="container"
  fi
  if [[ -n "${PROOT_DISTRO:-}" ]] || [[ -n "${TERMUX_VERSION:-}" ]] || [[ "${PREFIX:-}" == *"proot-distro"* ]] || grep -qa 'proot' /proc/self/status 2>/dev/null; then
    IN_PROOT="true"
    ENV_TYPE="proot"
  fi
  if have_cmd systemctl && [[ -d /run/systemd/system ]]; then
    HAS_SYSTEMD="true"
  fi

  # WSL note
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

SUDO=""
if ! is_root && have_cmd sudo; then SUDO="sudo"; fi
run_root() {
  if is_root; then "$@"; else $SUDO "$@"; fi
}

port_in_use() {
  local port="$1"
  if have_cmd ss; then
    ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "(^|:)${port}$" && return 0
  fi
  if have_cmd netstat; then
    netstat -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "(^|:)${port}$" && return 0
  fi
  if have_cmd lsof; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1 && return 0
  fi
  # fallback: try python
  if have_cmd python3; then
    python3 - "$port" <<'PY' >/dev/null 2>&1 && return 0 || return 1
import socket, sys
p=int(sys.argv[1])
s=socket.socket()
try:
    s.bind(('127.0.0.1', p))
except Exception:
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
    if port_in_use "$port"; then
      port=$((port+1))
    else
      echo "$port"; return 0
    fi
  done
  err "No free port found near $1"; exit 1
}

random_secret() {
  if have_cmd openssl; then openssl rand -hex 24; return; fi
  if have_cmd node; then node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"; return; fi
  tr -dc 'a-f0-9' </dev/urandom 2>/dev/null | head -c 48
}

read_env_value() {
  local key="$1" file="$2"
  [[ -f "$file" ]] || return 0
  grep -E "^${key}=" "$file" | tail -n1 | cut -d= -f2- || true
}

ensure_node() {
  if have_cmd node && have_cmd npm; then
    local major
    major="$(node -v | sed 's/v//' | cut -d. -f1)"
    if [[ "$major" -ge 18 ]]; then
      log "Node.js $(node -v) detected"
      return 0
    fi
    warn "Node.js $(node -v) is too old (need 18+)."
  fi
  return 1
}

install_packages() {
  local mgr="$1"
  step "Installing system packages"
  case "$mgr" in
    apt)
      run_root apt-get update -y
      run_root apt-get install -y curl ca-certificates openssl git lsof procps iproute2
      if ! ensure_node; then
        info "Installing Node.js 20.x (NodeSource)..."
        if ! curl -fsSL https://deb.nodesource.com/setup_20.x | run_root bash -; then
          warn "NodeSource setup failed; falling back to distro nodejs packages."
        fi
        run_root apt-get install -y nodejs npm || run_root apt-get install -y nodejs
      fi
      run_root apt-get install -y mariadb-server mariadb-client || run_root apt-get install -y default-mysql-server default-mysql-client || run_root apt-get install -y mysql-server mysql-client || true
      ;;
    dnf)
      run_root dnf install -y curl ca-certificates openssl git lsof procps-ng iproute
      if ! ensure_node; then
        curl -fsSL https://rpm.nodesource.com/setup_20.x | run_root bash - || true
        run_root dnf install -y nodejs npm || run_root dnf install -y nodejs
      fi
      run_root dnf install -y mariadb-server mariadb || run_root dnf install -y mysql-server mysql || true
      ;;
    yum)
      run_root yum install -y curl ca-certificates openssl git lsof procps-ng iproute
      if ! ensure_node; then
        curl -fsSL https://rpm.nodesource.com/setup_20.x | run_root bash - || true
        run_root yum install -y nodejs npm || run_root yum install -y nodejs
      fi
      run_root yum install -y mariadb-server mariadb || run_root yum install -y mysql-server mysql || true
      ;;
    apk)
      run_root apk add --no-cache curl ca-certificates openssl git lsof procps iproute2 nodejs npm mariadb mariadb-client || run_root apk add --no-cache curl ca-certificates openssl git lsof procps iproute2 nodejs npm mysql mysql-client
      ;;
    pacman)
      run_root pacman -Sy --noconfirm curl ca-certificates openssl git lsof procps-ng iproute2 nodejs npm mariadb || true
      ;;
    *)
      err "Unsupported package manager. Install manually: Node.js 18+, MariaDB/MySQL, git, curl, openssl."
      exit 1
      ;;
  esac

  if ! have_cmd node || ! have_cmd npm; then
    err "Node.js/npm installation failed. Please install Node.js 18+ and re-run."
    exit 1
  fi
  if ! have_cmd mariadb && ! have_cmd mysql && ! have_cmd mariadbd && ! have_cmd mysqld; then
    err "MariaDB/MySQL installation failed. Please install MariaDB or MySQL and re-run."
    exit 1
  fi
  # Some partial installs leave clients without server binaries; ensure server binary exists.
  if [[ -z "$(mysqld_cmd 2>/dev/null || true)" ]]; then
    warn "MariaDB server binary not found. Attempting to (re)install server packages..."
    case "$mgr" in
      apt) run_root apt-get install -y --reinstall mariadb-server mariadb-server-core mariadb-client mariadb-client-core || run_root apt-get install -y mariadb-server mariadb-client || true ;;
      dnf) run_root dnf install -y mariadb-server mariadb || true ;;
      yum) run_root yum install -y mariadb-server mariadb || true ;;
      apk) run_root apk add --no-cache mariadb mariadb-client || true ;;
      pacman) run_root pacman -Sy --noconfirm mariadb || true ;;
    esac
  fi
  if [[ -z "$(mysqld_cmd 2>/dev/null || true)" ]]; then
    err "MariaDB/MySQL server binary (mariadbd/mysqld) not found after install."
    err "On Ubuntu/Debian try: apt-get install --reinstall mariadb-server mariadb-server-core"
    exit 1
  fi
  log "Packages ready"
}

db_data_dir() {
  for d in /var/lib/mysql /var/lib/mariadb /var/lib/mysql/data; do
    if [[ -d "$d" ]]; then echo "$d"; return 0; fi
  done
  echo "/var/lib/mysql"
}

db_socket() {
  for sock in /run/mysqld/mysqld.sock /var/run/mysqld/mysqld.sock /run/mariadb/mariadb.sock /var/lib/mysql/mysql.sock /tmp/mysql.sock; do
    [[ -S "$sock" ]] && { echo "$sock"; return 0; }
  done
  echo ""
}

mysql_cmd() {
  # prefer mariadb client, fallback to mysql
  if have_cmd mariadb; then echo "mariadb"; return 0; fi
  if have_cmd mysql; then echo "mysql"; return 0; fi
  echo "mysql"
}

mysqld_cmd() {
  if have_cmd mariadbd; then echo "mariadbd"; return 0; fi
  if have_cmd mysqld; then echo "mysqld"; return 0; fi
  # common distro paths
  for b in /usr/sbin/mariadbd /usr/sbin/mysqld /usr/bin/mariadbd /usr/bin/mysqld; do
    [[ -x "$b" ]] && { echo "$b"; return 0; }
  done
  echo ""
}

mysql_install_db_cmd() {
  if have_cmd mariadb-install-db; then echo "mariadb-install-db"; return 0; fi
  if have_cmd mysql_install_db; then echo "mysql_install_db"; return 0; fi
  for b in /usr/bin/mariadb-install-db /usr/bin/mysql_install_db; do
    [[ -x "$b" ]] && { echo "$b"; return 0; }
  done
  echo ""
}

start_mysql() {
  local db_port="$1"
  step "Configuring and starting MariaDB/MySQL on port ${db_port}"

  local data_dir conf_dir conf_file run_dir sock
  data_dir="$(db_data_dir)"
  run_dir="/run/mysqld"
  [[ -d /run/mariadb ]] && run_dir="/run/mariadb"
  conf_dir="/etc/mysql/mariadb.conf.d"
  [[ -d "$conf_dir" ]] || conf_dir="/etc/mysql/conf.d"
  [[ -d "$conf_dir" ]] || conf_dir="/etc/my.cnf.d"
  [[ -d "$conf_dir" ]] || conf_dir="/etc/mysql"
  run_root mkdir -p "$conf_dir" "$run_dir" 2>/dev/null || true

  conf_file="$conf_dir/99-netlearn.cnf"
  run_root bash -c "cat > '$conf_file'" <<CONF
[mysqld]
bind-address = 127.0.0.1
port = ${db_port}
datadir = ${data_dir}
skip-name-resolve = 1
character-set-server = utf8mb4
collation-server = utf8mb4_unicode_ci
max_connections = 50
CONF

  # Ensure data dir exists and initialized
  run_root mkdir -p "$data_dir" "$run_dir" 2>/dev/null || true
  if [[ ! -d "$data_dir/mysql" ]]; then
    local init_cmd; init_cmd="$(mysql_install_db_cmd)"
    if [[ -n "$init_cmd" ]]; then
      info "Initializing MariaDB data directory..."
      rm -rf "$data_dir"/* 2>/dev/null || true
      mkdir -p "$data_dir" "$run_dir"
      if id -u mysql >/dev/null 2>&1; then
        run_root "$init_cmd" --user=mysql --datadir="$data_dir" --auth-root-authentication-method=normal --skip-test-db >/tmp/netlearn-mysql-init.log 2>&1 \
          || run_root "$init_cmd" --user=mysql --datadir="$data_dir" --auth-root-authentication-method=normal >/tmp/netlearn-mysql-init.log 2>&1 \
          || run_root "$init_cmd" --user=mysql --datadir="$data_dir" >/tmp/netlearn-mysql-init.log 2>&1 \
          || true
      else
        run_root "$init_cmd" --datadir="$data_dir" --auth-root-authentication-method=normal --skip-test-db >/tmp/netlearn-mysql-init.log 2>&1 \
          || run_root "$init_cmd" --datadir="$data_dir" --auth-root-authentication-method=normal >>/tmp/netlearn-mysql-init.log 2>&1 \
          || run_root "$init_cmd" --datadir="$data_dir" >>/tmp/netlearn-mysql-init.log 2>&1 \
          || true
      fi
      if [[ ! -d "$data_dir/mysql" ]]; then
        warn "mariadb-install-db may have failed; see /tmp/netlearn-mysql-init.log"
        tail -n 40 /tmp/netlearn-mysql-init.log 2>/dev/null || true
      fi
    else
      warn "No mariadb-install-db/mysql_install_db found; trying to start with existing data dir."
    fi
  fi
  # ownership
  if id -u mysql >/dev/null 2>&1; then
    run_root chown -R mysql:mysql "$data_dir" "$run_dir" 2>/dev/null || true
  else
    run_root chown -R "$(id -u)":"$(id -g)" "$data_dir" "$run_dir" 2>/dev/null || true
  fi

  if [[ "$HAS_SYSTEMD" == "true" ]]; then
    run_root systemctl enable mariadb >/dev/null 2>&1 || run_root systemctl enable mysql >/dev/null 2>&1 || run_root systemctl enable mysqld >/dev/null 2>&1 || true
    run_root systemctl restart mariadb >/dev/null 2>&1 || run_root systemctl restart mysql >/dev/null 2>&1 || run_root systemctl restart mysqld >/dev/null 2>&1 || true
  else
    # manual/background mode (proot/docker)
    local mysqld; mysqld="$(mysqld_cmd)"
    if [[ -z "$mysqld" ]]; then
      err "Could not find mysqld/mariadbd binary."
      exit 1
    fi
    # stop any existing instance we started
    if [[ -f /tmp/netlearn-mysql.pid ]]; then
      local oldpid; oldpid="$(cat /tmp/netlearn-mysql.pid 2>/dev/null || true)"
      [[ -n "$oldpid" ]] && kill "$oldpid" 2>/dev/null || true
      rm -f /tmp/netlearn-mysql.pid
    fi
    # also try to stop via mysqladmin (best effort)
    if have_cmd mysqladmin; then
      mysqladmin --protocol=tcp -h 127.0.0.1 -P "$db_port" -uroot shutdown >/dev/null 2>&1 || true
    fi

    # prepare log/pid
    rm -f /tmp/netlearn-mysql.log
    touch /tmp/netlearn-mysql.log /tmp/netlearn-mysql.pid 2>/dev/null || true
    chmod 666 /tmp/netlearn-mysql.log /tmp/netlearn-mysql.pid 2>/dev/null || true

    # start in background. Run as root when possible (common in proot/containers); pass --user=mysql only when started as root and mysql user exists.
    if [[ "$(id -u)" == "0" ]]; then
      if id -u mysql >/dev/null 2>&1; then
        nohup "$mysqld" --datadir="$data_dir" --port=${db_port} --bind-address=127.0.0.1 --socket="${run_dir}/mysqld.sock" --pid-file="${run_dir}/mysqld.pid" --user=mysql --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci >>/tmp/netlearn-mysql.log 2>&1 &
      else
        nohup "$mysqld" --datadir="$data_dir" --port=${db_port} --bind-address=127.0.0.1 --socket="${run_dir}/mysqld.sock" --pid-file="${run_dir}/mysqld.pid" --user=root --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci >>/tmp/netlearn-mysql.log 2>&1 &
      fi
      echo $! > /tmp/netlearn-mysql.pid
    else
      nohup "$mysqld" --datadir="$data_dir" --port=${db_port} --bind-address=127.0.0.1 --socket="${run_dir}/mysqld.sock" --pid-file="${run_dir}/mysqld.pid" --character-set-server=utf8mb4 --collation-server=utf8mb4_unicode_ci >>/tmp/netlearn-mysql.log 2>&1 &
      echo $! > /tmp/netlearn-mysql.pid
    fi
  fi

  # wait for readiness
  for i in $(seq 1 30); do
    if mysql_is_ready "$db_port"; then
      log "MariaDB/MySQL is ready"
      return 0
    fi
    sleep 1
  done
  warn "MariaDB/MySQL did not confirm readiness on port ${db_port}."
  warn "Last MariaDB log lines:"
  tail -n 40 /tmp/netlearn-mysql.log 2>/dev/null || true
  return 1
}

mysql_is_ready() {
  local port="$1"
  local client; client="$(mysql_cmd)"
  if have_cmd "$client"; then
    "$client" --protocol=tcp -h 127.0.0.1 -P "$port" -uroot -e "SELECT 1" >/dev/null 2>&1 && return 0
    local sock; sock="$(db_socket)"
    if [[ -n "$sock" ]]; then
      "$client" --socket="$sock" -uroot -e "SELECT 1" >/dev/null 2>&1 && return 0
    fi
    "$client" -uroot -e "SELECT 1" >/dev/null 2>&1 && return 0
  fi
  return 1
}

mysql_exec_root() {
  local port="$1"; shift
  local client; client="$(mysql_cmd)"
  local sock; sock="$(db_socket)"
  # Try TCP root no-pass first
  if "$client" --protocol=tcp -h 127.0.0.1 -P "$port" -uroot -e "SELECT 1" >/dev/null 2>&1; then
    "$client" --protocol=tcp -h 127.0.0.1 -P "$port" -uroot "$@"
    return $?
  fi
  # Try socket
  if [[ -n "$sock" ]] && "$client" --socket="$sock" -uroot -e "SELECT 1" >/dev/null 2>&1; then
    "$client" --socket="$sock" -uroot "$@"
    return $?
  fi
  # Last attempt: tcp (will show real error)
  "$client" --protocol=tcp -h 127.0.0.1 -P "$port" -uroot "$@"
}

create_db_and_user() {
  local db_port="$1" db_password="$2"
  step "Configuring database"
  local esc_pass
  esc_pass="${db_password//\'/\'\'}"

  # If root TCP access is unavailable but local socket root is, make TCP root usable for installer.
  local client sock
  client="$(mysql_cmd)"
  sock="$(db_socket)"
  if ! "$client" --protocol=tcp -h 127.0.0.1 -P "$db_port" -uroot -e "SELECT 1" >/dev/null 2>&1; then
    if [[ -n "$sock" ]] && "$client" --socket="$sock" -uroot -e "SELECT 1" >/dev/null 2>&1; then
      "$client" --socket="$sock" -uroot <<SQL >/dev/null 2>&1 || true
CREATE USER IF NOT EXISTS 'root'@'127.0.0.1' IDENTIFIED VIA mysql_native_password USING PASSWORD('');
ALTER USER 'root'@'127.0.0.1' IDENTIFIED VIA mysql_native_password USING PASSWORD('');
GRANT ALL PRIVILEGES ON *.* TO 'root'@'127.0.0.1' WITH GRANT OPTION;
FLUSH PRIVILEGES;
SQL
    fi
  fi

  mysql_exec_root "$db_port" <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${esc_pass}';
ALTER USER '${DB_USER}'@'127.0.0.1' IDENTIFIED BY '${esc_pass}';
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${esc_pass}';
ALTER USER '${DB_USER}'@'localhost' IDENTIFIED BY '${esc_pass}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'127.0.0.1';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL
  log "Database ${DB_NAME} ready"
}

write_env_file() {
  local app_port="$1" db_port="$2" db_password="$3" keep_secret="${4:-}"
  local env_file="$APP_DIR/.env"
  local secret="$keep_secret"
  [[ -z "$secret" ]] && secret="$(read_env_value SESSION_SECRET "$env_file")"
  [[ -z "$secret" ]] && secret="$(random_secret)"

  if [[ -f "$env_file" ]]; then
    cp "$env_file" "$env_file.bak.$(date +%s 2>/dev/null || echo old)" 2>/dev/null || true
  fi

  cat > "$env_file" <<ENV
PORT=${app_port}
DB_HOST=127.0.0.1
DB_PORT=${db_port}
DB_NAME=${DB_NAME}
DB_USER=${DB_USER}
DB_PASSWORD=${db_password}
SESSION_SECRET=${secret}
NODE_ENV=production
TRUST_PROXY=1
ENV
  chmod 600 "$env_file" 2>/dev/null || true
  log ".env configured (app:${app_port} db:${db_port})"
}

install_node_deps() {
  step "Installing Node.js dependencies"
  cd "$APP_DIR"
  # try with omit=dev, fallback for older npm
  if ! npm install --omit=dev 2>/tmp/netlearn-npm.err; then
    npm install --production 2>/tmp/netlearn-npm.err || npm install
  fi
  log "Dependencies installed"
}

stop_app_process() {
  local pidfile="$APP_DIR/.netlearn.pid"
  if [[ -f "$pidfile" ]]; then
    local pid
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      sleep 1
      kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$pidfile"
  fi
  # also kill by pattern (scoped to this app directory)
  if have_cmd pkill; then
    pkill -f "${APP_DIR}/server/index.js" 2>/dev/null || true
  fi
}

start_app_process() {
  local app_port="$1"
  stop_app_process
  cd "$APP_DIR"
  mkdir -p "$APP_DIR/logs"
  nohup node server/index.js >> "$APP_DIR/logs/app.log" 2>&1 &
  echo $! > "$APP_DIR/.netlearn.pid"
  sleep 2
  if kill -0 "$(cat "$APP_DIR/.netlearn.pid")" 2>/dev/null; then
    log "App started (pid $(cat "$APP_DIR/.netlearn.pid"))"
  else
    warn "App may have failed to start. Check logs: $APP_DIR/logs/app.log"
  fi
}

install_systemd_service() {
  local node_bin
  node_bin="$(command -v node)"
  cat > "/tmp/${SERVICE_NAME}.service" <<SERVICE
[Unit]
Description=NetLearn Chat App
After=network.target mariadb.service mysql.service mysqld.service
Wants=network.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
ExecStart=${node_bin} server/index.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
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

start_app() {
  local app_port="$1"
  step "Starting NetLearn app"
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root; then
    install_systemd_service
  else
    info "No systemd detected (or not root for service install). Using background process mode."
    start_app_process "$app_port"
    warn "In proot/docker without systemd, the app won't auto-start after reboot."
    info "Start manually: cd $APP_DIR && npm start"
  fi
}

open_firewall() {
  local app_port="$1"
  if have_cmd ufw; then
    if ufw status 2>/dev/null | grep -q "Status: active"; then
      run_root ufw allow "$app_port"/tcp >/dev/null 2>&1 || true
      log "Firewall (ufw): allowed port ${app_port}"
    fi
  fi
  if have_cmd firewall-cmd; then
    if firewall-cmd --state >/dev/null 2>&1; then
      run_root firewall-cmd --permanent --add-port="$app_port"/tcp >/dev/null 2>&1 || true
      run_root firewall-cmd --reload >/dev/null 2>&1 || true
      log "Firewall (firewalld): allowed port ${app_port}"
    fi
  fi
}

health_check() {
  local app_port="$1"
  sleep 2
  if have_cmd curl; then
    if curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; then
      log "Health check: OK"
      return 0
    fi
  fi
  warn "Health check did not confirm yet. The app may still be starting."
  return 1
}

print_summary() {
  local app_port="$1" db_port="$2" db_password="$3"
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
  printf "  %-22s %s\n" "${BOLD}Database port${RESET}" "${db_port}"
  printf "  %-22s %s\n" "${BOLD}Database${RESET}" "${DB_NAME} / ${DB_USER}"
  printf "  %-22s %s\n" "${BOLD}Environment${RESET}" "${ENV_TYPE} (systemd: ${HAS_SYSTEMD})"
  hr2
  printf '%s\n' "${DIM}  Cloudflare Tunnel: point to http://127.0.0.1:${app_port}${RESET}"
  printf '%s\n' "${DIM}  WebSockets are served on the same port (/ws).${RESET}"
  hr2
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root; then
    printf '%s\n' "${DIM}  Manage: systemctl status|restart|logs -u ${SERVICE_NAME}${RESET}"
  else
    printf '%s\n' "${DIM}  Manage: cd ${APP_DIR} && npm start${RESET}"
    printf '%s\n' "${DIM}  Logs:   tail -f ${APP_DIR}/logs/app.log${RESET}"
  fi
  hr
}

resolve_ports() {
  local requested_app="${1:-}" requested_db="${2:-}"
  local env_file="$APP_DIR/.env"
  local app_port db_port

  app_port="${requested_app:-$(read_env_value PORT "$env_file")}"
  db_port="${requested_db:-$(read_env_value DB_PORT "$env_file")}"
  [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  [[ -z "$db_port" ]] && db_port="$DB_PORT_DEFAULT"

  # if port is used by our own running service, keep it; else find free
  local cur_port
  cur_port="$(read_env_value PORT "$env_file")"
  if [[ -n "$cur_port" ]] && [[ "$app_port" == "$cur_port" ]]; then
    if port_in_use "$app_port" && { ! have_cmd curl || ! curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; }; then
      warn "Configured app port ${app_port} is taken by another process; choosing a free port."
      app_port="$(find_free_port "$((app_port+1))")"
    fi
  else
    app_port="$(find_free_port "$app_port")"
  fi
  if [[ -n "$(read_env_value DB_PORT "$env_file")" ]] && [[ "$db_port" == "$(read_env_value DB_PORT "$env_file")" ]]; then
    : # keep
  else
    db_port="$(find_free_port "$db_port")"
  fi
  if [[ "$db_port" == "$app_port" ]]; then db_port="$(find_free_port "$((app_port+1))")"; fi
  echo "$app_port $db_port"
}

do_install() {
  banner
  detect_env
  info "Environment: ${BOLD}${ENV_TYPE}${RESET}  |  systemd: ${HAS_SYSTEMD}  |  container: ${IN_CONTAINER}  |  proot: ${IN_PROOT}"
  need_root_or_warn

  local mgr
  mgr="$(detect_pkg_mgr)"
  info "Package manager: ${mgr}"

  install_packages "$mgr"

  local ports app_port db_port
  ports="$(resolve_ports)"
  app_port="$(echo "$ports" | awk '{print $1}')"
  db_port="$(echo "$ports" | awk '{print $2}')"

  start_mysql "$db_port" || { err "MariaDB/MySQL failed to start. Check /tmp/netlearn-mysql.log"; exit 1; }

  local db_password
  db_password="$(read_env_value DB_PASSWORD "$APP_DIR/.env")"
  [[ -z "$db_password" ]] && db_password="netlearn_$(random_secret | cut -c1-16)"

  create_db_and_user "$db_port" "$db_password"
  write_env_file "$app_port" "$db_port" "$db_password"
  install_node_deps
  open_firewall "$app_port"
  start_app "$app_port"
  health_check "$app_port" || true
  print_summary "$app_port" "$db_port" "$db_password"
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
      dnf) run_root dnf install -y git ;;
      yum) run_root yum install -y git ;;
      apk) run_root apk add --no-cache git ;;
      pacman) run_root pacman -Sy --noconfirm git ;;
    esac
  fi

  cd "$APP_DIR"
  local branch
  branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo main)"
  info "Pulling latest code (${branch})..."
  git fetch --all --prune
  git pull --ff-only origin "$branch" 2>/dev/null || git pull origin "$branch" || warn "Git pull had issues; continuing with local files."

  local ports app_port db_port
  ports="$(resolve_ports)"
  app_port="$(echo "$ports" | awk '{print $1}')"
  db_port="$(echo "$ports" | awk '{print $2}')"

  # keep db password/secret
  local db_password secret
  db_password="$(read_env_value DB_PASSWORD "$APP_DIR/.env")"
  secret="$(read_env_value SESSION_SECRET "$APP_DIR/.env")"
  [[ -z "$db_password" ]] && db_password="netlearn_$(random_secret | cut -c1-16)"

  start_mysql "$db_port" || { err "MariaDB/MySQL failed to start. Check /tmp/netlearn-mysql.log"; exit 1; }
  create_db_and_user "$db_port" "$db_password"
  write_env_file "$app_port" "$db_port" "$db_password" "$secret"
  install_node_deps
  start_app "$app_port"
  health_check "$app_port" || true
  print_summary "$app_port" "$db_port" "$db_password"
}

do_reinstall() {
  banner
  detect_env
  need_root_or_warn
  step "Reinstalling NetLearn (keeping DB data and .env settings where possible)"

  local mgr; mgr="$(detect_pkg_mgr)"
  install_packages "$mgr"

  local ports app_port db_port db_password secret
  ports="$(resolve_ports)"
  app_port="$(echo "$ports" | awk '{print $1}')"
  db_port="$(echo "$ports" | awk '{print $2}')"
  db_password="$(read_env_value DB_PASSWORD "$APP_DIR/.env")"
  secret="$(read_env_value SESSION_SECRET "$APP_DIR/.env")"
  [[ -z "$db_password" ]] && db_password="netlearn_$(random_secret | cut -c1-16)"

  start_mysql "$db_port" || { err "MariaDB/MySQL failed to start. Check /tmp/netlearn-mysql.log"; exit 1; }
  create_db_and_user "$db_port" "$db_password"
  write_env_file "$app_port" "$db_port" "$db_password" "$secret"
  install_node_deps
  open_firewall "$app_port"
  start_app "$app_port"
  health_check "$app_port" || true
  print_summary "$app_port" "$db_port" "$db_password"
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
  # ensure node/mysql exist
  if ! have_cmd node || { ! have_cmd mariadb && ! have_cmd mysql && ! have_cmd mariadbd && ! have_cmd mysqld; }; then
    install_packages "$mgr"
  fi

  local app_port db_port db_password secret
  app_port="$(read_env_value PORT "$env_file")"; [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  db_port="$(read_env_value DB_PORT "$env_file")"; [[ -z "$db_port" ]] && db_port="$DB_PORT_DEFAULT"
  db_password="$(read_env_value DB_PASSWORD "$env_file")"; [[ -z "$db_password" ]] && db_password="netlearn_$(random_secret | cut -c1-16)"
  secret="$(read_env_value SESSION_SECRET "$env_file")"

  # fix port conflicts (only if something else holds it and we can't reach health)
  if port_in_use "$app_port" && { ! have_cmd curl || ! curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; }; then
    warn "Port ${app_port} is busy and not NetLearn. Picking a free port..."
    app_port="$(find_free_port "$((app_port+1))")"
  fi

  info "Ensuring uploads directory..."
  mkdir -p "$APP_DIR/public/uploads"
  chmod 755 "$APP_DIR/public/uploads" 2>/dev/null || true

  start_mysql "$db_port" || { err "MariaDB/MySQL failed to start. Check /tmp/netlearn-mysql.log"; exit 1; }
  create_db_and_user "$db_port" "$db_password"
  write_env_file "$app_port" "$db_port" "$db_password" "$secret"

  info "Reinstalling dependencies..."
  install_node_deps

  # clear stale pid/service mismatch
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root; then
    run_root systemctl restart "$SERVICE_NAME" 2>/dev/null || start_app "$app_port"
  else
    start_app "$app_port"
  fi

  health_check "$app_port" || true
  print_summary "$app_port" "$db_port" "$db_password"
}

do_factory_reset() {
  banner
  detect_env
  need_root_or_warn
  step "Factory reset"
  printf '%s\n' "${RED}${BOLD}  WARNING:${RESET} This will erase chat data, users, uploads, and local app settings."
  printf '%s\n' "${DIM}  The source code will NOT be deleted.${RESET}"
  echo ""
  printf "  Type %s to confirm: " "${BOLD}RESET${RESET}"
  read -r confirm || true
  if [[ "$confirm" != "RESET" ]]; then
    warn "Factory reset cancelled."
    return 0
  fi

  local env_file="$APP_DIR/.env"
  local app_port db_port db_password
  app_port="$(read_env_value PORT "$env_file")"; [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  db_port="$(read_env_value DB_PORT "$env_file")"; [[ -z "$db_port" ]] && db_port="$DB_PORT_DEFAULT"
  db_password="netlearn_$(random_secret | cut -c1-16)"

  info "Stopping app..."
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root; then
    run_root systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
  fi
  stop_app_process || true

  start_mysql "$db_port" || { err "MariaDB/MySQL failed to start. Check /tmp/netlearn-mysql.log"; exit 1; }

  info "Resetting database..."
  mysql_exec_root "$db_port" <<SQL || true
DROP DATABASE IF EXISTS \`${DB_NAME}\`;
DROP USER IF EXISTS '${DB_USER}'@'127.0.0.1';
DROP USER IF EXISTS '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL
  create_db_and_user "$db_port" "$db_password"

  info "Clearing uploads..."
  mkdir -p "$APP_DIR/public/uploads"
  find "$APP_DIR/public/uploads" -mindepth 1 -maxdepth 1 -type f ! -name '.gitkeep' -delete 2>/dev/null || true
  rm -f "$APP_DIR/.env.bak" "$APP_DIR"/.env.bak.* 2>/dev/null || true

  info "Writing fresh configuration..."
  write_env_file "$app_port" "$db_port" "$db_password" ""

  install_node_deps
  start_app "$app_port"
  health_check "$app_port" || true
  print_summary "$app_port" "$db_port" "$db_password"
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

  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root; then
    run_root systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
    run_root systemctl disable "$SERVICE_NAME" >/dev/null 2>&1 || true
    run_root rm -f "/etc/systemd/system/${SERVICE_NAME}.service" 2>/dev/null || true
    run_root systemctl daemon-reload >/dev/null 2>&1 || true
  fi
  stop_app_process || true

  printf "  Also delete MariaDB/MySQL database '${DB_NAME}' and user '${DB_USER}'? [y/N]: "
  read -r dbconfirm || true
  if [[ "$dbconfirm" =~ ^[Yy]$ ]]; then
    local db_port
    db_port="$(read_env_value DB_PORT "$APP_DIR/.env")"; [[ -z "$db_port" ]] && db_port="$DB_PORT_DEFAULT"
    mysql_exec_root "$db_port" <<SQL >/dev/null 2>&1 || warn "Could not drop database/user."
DROP DATABASE IF EXISTS \\`${DB_NAME}\\`;
DROP USER IF EXISTS '${DB_USER}'@'127.0.0.1';
DROP USER IF EXISTS '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL
    log "Database/user removed (if present)."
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
  local app_port db_port
  app_port="$(read_env_value PORT "$env_file")"; [[ -z "$app_port" ]] && app_port="$APP_PORT_DEFAULT"
  db_port="$(read_env_value DB_PORT "$env_file")"; [[ -z "$db_port" ]] && db_port="$DB_PORT_DEFAULT"

  printf '%s\n' "${BOLD}  Environment${RESET}"
  printf "  %-18s %s\n" "Type:" "$ENV_TYPE"
  printf "  %-18s %s\n" "Systemd:" "$HAS_SYSTEMD"
  printf "  %-18s %s\n" "Container:" "$IN_CONTAINER"
  printf "  %-18s %s\n" "Proot:" "$IN_PROOT"
  hr2
  printf '%s\n' "${BOLD}  App${RESET}"
  printf "  %-18s %s\n" "App port:" "$app_port"
  printf "  %-18s %s\n" "DB port:" "$db_port"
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
  if [[ "$HAS_SYSTEMD" == "true" ]] && is_root && have_cmd systemctl; then
    local svc_state
    svc_state="$(systemctl is-active "$SERVICE_NAME" 2>/dev/null || echo 'unknown')"
    printf "  %-18s %s\n" "Service:" "$svc_state"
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
    printf "  ${CYAN}${BOLD}1)${RESET} Install            ${DIM}Fresh setup (auto ports, DB, service)${RESET}\n"
    printf "  ${CYAN}${BOLD}2)${RESET} Update             ${DIM}Pull latest code + restart safely${RESET}\n"
    printf "  ${CYAN}${BOLD}3)${RESET} Reinstall          ${DIM}Repair install, keep data/.env${RESET}\n"
    printf "  ${CYAN}${BOLD}4)${RESET} Fix                ${DIM}Auto-fix ports, DB, deps, permissions${RESET}\n"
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
