#!/usr/bin/env bash
set -euo pipefail

# NetLearn auto installer (Ubuntu/Debian VPS)
# Usage: sudo bash install.sh
# Menu options: Install / Update / Delete
# Direct: sudo bash install.sh install|update|delete

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_NAME="netlearn"
APP_PORT_DEFAULT=8000
DB_PORT_DEFAULT=8001
DB_NAME="netlearn"
DB_USER="netlearn"
DB_PASSWORD="netlearn_$(openssl rand -hex 8 2>/dev/null || echo 'change_me_1234')"
SERVICE_NAME="netlearn"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

log() { echo -e "${GREEN}[NetLearn]${NC} $*"; }
warn() { echo -e "${YELLOW}[NetLearn]${NC} $*"; }
err() { echo -e "${RED}[NetLearn]${NC} $*" >&2; }

ACTION="${1:-menu}" 

need_root() {
  if [[ "${EUID}" -ne 0 ]]; then
    err "Please run as root: sudo bash install.sh"
    exit 1
  fi
}

have_cmd() { command -v "$1" >/dev/null 2>&1; }

port_in_use() {
  local port="$1"
  if have_cmd ss; then
    ss -ltnH "sport = :$port" | grep -q . && return 0 || return 1
  elif have_cmd netstat; then
    netstat -ltn 2>/dev/null | awk '{print $4}' | grep -q ":$port$" && return 0 || return 1
  else
    # fallback: try python
    python3 - "$port" <<'PY' >/dev/null 2>&1 && return 0 || return 1
import socket, sys
p=int(sys.argv[1])
s=socket.socket()
s.settimeout(0.2)
try:
    s.bind(('127.0.0.1', p))
except Exception:
    sys.exit(0)
else:
    s.close()
    sys.exit(1)
PY
  fi
}

find_free_port() {
  local port="$1"
  while port_in_use "$port"; do
    warn "Port $port is in use, trying $((port+1))..."
    port=$((port+1))
    if [[ "$port" -gt 65530 ]]; then
      err "No free port found."
      exit 1
    fi
  done
  echo "$port"
}

detect_pkg_mgr() {
  if have_cmd apt-get; then echo "apt"; return; fi
  if have_cmd dnf; then echo "dnf"; return; fi
  if have_cmd yum; then echo "yum"; return; fi
  echo "unknown"
}

install_packages() {
  local mgr="$1"
  log "Installing system packages (nodejs, postgresql, openssl, curl)..."
  case "$mgr" in
    apt)
      export DEBIAN_FRONTEND=noninteractive
      apt-get update -y
      apt-get install -y curl ca-certificates gnupg openssl lsof
      # Node.js 20 if not present or too old
      if ! have_cmd node || [[ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 18 ]]; then
        log "Installing Node.js 20.x..."
        curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
        apt-get install -y nodejs
      else
        apt-get install -y nodejs npm || true
      fi
      apt-get install -y postgresql postgresql-contrib
      ;;
    dnf|yum)
      $mgr install -y curl ca-certificates openssl lsof
      if ! have_cmd node || [[ "$(node -v | sed 's/v//' | cut -d. -f1)" -lt 18 ]]; then
        curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
        $mgr install -y nodejs
      fi
      $mgr install -y postgresql-server postgresql-contrib || $mgr install -y postgresql postgresql-server
      ;;
    *)
      err "Unsupported package manager. Please install Node.js 18+ and PostgreSQL manually."
      exit 1
      ;;
  esac
}

ensure_postgres_running() {
  local mgr="$1"
  if have_cmd systemctl; then
    systemctl enable postgresql >/dev/null 2>&1 || true
    systemctl start postgresql >/dev/null 2>&1 || true
    # Debian/Ubuntu may use postgresql@cluster services
    systemctl start postgresql@* >/dev/null 2>&1 || true
  fi
}

setup_postgres_debian() {
  local db_port="$1"
  # Use pg_lsclusters if available (Debian/Ubuntu)
  if have_cmd pg_lsclusters; then
    local version cluster
    version=$(pg_lsclusters --no-header | awk '{print $1}' | head -n1)
    cluster=$(pg_lsclusters --no-header | awk '{print $2}' | head -n1)
    if [[ -z "$version" || -z "$cluster" ]]; then
      # create a cluster
      version=$(ls /usr/lib/postgresql/ 2>/dev/null | sort -V | tail -n1 || true)
      if [[ -z "$version" ]]; then
        err "PostgreSQL version not found."
        exit 1
      fi
      cluster="main"
      pg_createcluster "$version" "$cluster" -p "$db_port" --start || true
    fi
    log "Configuring PostgreSQL cluster ${version}/${cluster} on port ${db_port}..."
    local conf="/etc/postgresql/${version}/${cluster}/postgresql.conf"
    local hba="/etc/postgresql/${version}/${cluster}/pg_hba.conf"
    if [[ -f "$conf" ]]; then
      if grep -qE '^#?port\s*=' "$conf"; then
        sed -i "s/^#\?port\s*=.*/port = ${db_port}/" "$conf"
      else
        echo "port = ${db_port}" >> "$conf"
      fi
      # listen locally (app connects locally). keep localhost
      if grep -qE "^#?listen_addresses\s*=" "$conf"; then
        sed -i "s/^#\?listen_addresses\s*=.*/listen_addresses = '127.0.0.1,localhost'/" "$conf"
      fi
    fi
    # ensure local password auth for our user
    if [[ -f "$hba" ]]; then
      if ! grep -q "netlearn_local_auth" "$hba"; then
        cat >> "$hba" <<HBA

# netlearn_local_auth
local   ${DB_NAME}   ${DB_USER}                                scram-sha-256
host    ${DB_NAME}   ${DB_USER}   127.0.0.1/32                 scram-sha-256
host    ${DB_NAME}   ${DB_USER}   ::1/128                      scram-sha-256
HBA
      fi
    fi
    systemctl restart "postgresql@${version}-${cluster}" || systemctl restart postgresql || true
    sleep 2
    PG_PORT="$db_port"
    export PG_PORT
  else
    # Generic fallback
    warn "pg_lsclusters not found; attempting generic PostgreSQL setup on port ${db_port}."
    local conf
    conf=$(find /etc/postgresql -name postgresql.conf 2>/dev/null | head -n1 || true)
    if [[ -n "$conf" ]]; then
      sed -i "s/^#\?port\s*=.*/port = ${db_port}/" "$conf"
      sed -i "s/^#\?listen_addresses\s*=.*/listen_addresses = '127.0.0.1,localhost'/" "$conf"
    fi
    systemctl restart postgresql || true
    sleep 2
    PG_PORT="$db_port"
  fi
}

setup_postgres_generic() {
  local db_port="$1"
  # try to find config
  local conf hba
  conf=$(find /etc/postgresql /var/lib/pgsql -name postgresql.conf 2>/dev/null | head -n1 || true)
  hba=$(find /etc/postgresql /var/lib/pgsql -name pg_hba.conf 2>/dev/null | head -n1 || true)
  if [[ -n "$conf" ]]; then
    sed -i "s/^#\?port\s*=.*/port = ${db_port}/" "$conf" || true
    sed -i "s/^#\?listen_addresses\s*=.*/listen_addresses = '127.0.0.1,localhost'/" "$conf" || true
  fi
  if [[ -n "$hba" ]] && ! grep -q "netlearn_local_auth" "$hba"; then
    cat >> "$hba" <<HBA

# netlearn_local_auth
local   ${DB_NAME}   ${DB_USER}                                scram-sha-256
host    ${DB_NAME}   ${DB_USER}   127.0.0.1/32                 scram-sha-256
host    ${DB_NAME}   ${DB_USER}   ::1/128                      scram-sha-256
HBA
  fi
  systemctl restart postgresql >/dev/null 2>&1 || systemctl restart postgresql* >/dev/null 2>&1 || true
  sleep 2
  PG_PORT="$db_port"
}

create_db() {
  local db_port="$1"
  log "Creating database and user..."
  # Use postgres superuser via local socket
  local psql_cmd="psql -p ${db_port} -v ON_ERROR_STOP=1"
  # try as postgres user
  sudo -u postgres $psql_cmd <<SQL || true
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${DB_USER}') THEN
    CREATE ROLE ${DB_USER} LOGIN PASSWORD '${DB_PASSWORD}';
  ELSE
    ALTER ROLE ${DB_USER} WITH PASSWORD '${DB_PASSWORD}';
  END IF;
END
\$\$;
SQL

  # create db if not exists
  local exists
  exists=$(sudo -u postgres psql -p "$db_port" -tAc "SELECT 1 FROM pg_database WHERE datname='${DB_NAME}'" || true)
  if [[ "$exists" != "1" ]]; then
    sudo -u postgres psql -p "$db_port" -c "CREATE DATABASE ${DB_NAME} OWNER ${DB_USER};"
  else
    sudo -u postgres psql -p "$db_port" -c "ALTER DATABASE ${DB_NAME} OWNER TO ${DB_USER};" || true
  fi
  sudo -u postgres psql -p "$db_port" -c "GRANT ALL PRIVILEGES ON DATABASE ${DB_NAME} TO ${DB_USER};" || true
}

write_env() {
  local app_port="$1"
  local db_port="$2"
  local env_file="$APP_DIR/.env"
  local secret
  secret=$(openssl rand -hex 32 2>/dev/null || node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  if [[ -f "$env_file" ]]; then
    log "Existing .env found, backing up to .env.bak"
    cp "$env_file" "$env_file.bak"
    # keep existing DB password/secret if present
    local existing_pw existing_secret
    existing_pw=$(grep -E '^DB_PASSWORD=' "$env_file" | tail -n1 | cut -d= -f2- || true)
    existing_secret=$(grep -E '^SESSION_SECRET=' "$env_file" | tail -n1 | cut -d= -f2- || true)
    if [[ -n "$existing_pw" ]]; then DB_PASSWORD="$existing_pw"; fi
    if [[ -n "$existing_secret" ]]; then secret="$existing_secret"; fi
    sed -i "s/^PORT=.*/PORT=${app_port}/" "$env_file" || true
    sed -i "s/^DB_PORT=.*/DB_PORT=${db_port}/" "$env_file" || true
    sed -i "s/^DB_NAME=.*/DB_NAME=${DB_NAME}/" "$env_file" || true
    sed -i "s/^DB_USER=.*/DB_USER=${DB_USER}/" "$env_file" || true
    if grep -q '^DB_PASSWORD=' "$env_file"; then sed -i "s/^DB_PASSWORD=.*/DB_PASSWORD=${DB_PASSWORD}/" "$env_file"; else echo "DB_PASSWORD=${DB_PASSWORD}" >> "$env_file"; fi
    if grep -q '^SESSION_SECRET=' "$env_file"; then sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=${secret}/" "$env_file"; else echo "SESSION_SECRET=${secret}" >> "$env_file"; fi
    if ! grep -q '^DB_HOST=' "$env_file"; then echo "DB_HOST=127.0.0.1" >> "$env_file"; fi
    if ! grep -q '^TRUST_PROXY=' "$env_file"; then echo "TRUST_PROXY=1" >> "$env_file"; fi
  else
    cat > "$env_file" <<ENV
PORT=${app_port}
DB_HOST=127.0.0.1
DB_PORT=${db_port}
DB_NAME=${DB_NAME}
DB_USER=${DB_USER}
DB_PASSWORD=${DB_PASSWORD}
SESSION_SECRET=${secret}
NODE_ENV=production
TRUST_PROXY=1
ENV
  fi
  chmod 600 "$env_file"
  log ".env written."
}

install_app_deps() {
  log "Installing Node.js dependencies..."
  cd "$APP_DIR"
  if have_cmd npm; then
    npm install --omit=dev
  else
    err "npm not found. Node.js installation may have failed."
    exit 1
  fi
}

setup_service() {
  local app_port="$1"
  if ! have_cmd systemctl; then
    warn "systemctl not found; skipping systemd service. You can run: cd $APP_DIR && npm start"
    return
  fi
  local node_bin
  node_bin=$(command -v node)
  cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<SERVICE
[Unit]
Description=NetLearn Chat App
After=network.target postgresql.service
Wants=postgresql.service

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
ExecStart=${node_bin} server/index.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
User=root
Group=root
# Hardening (light)
NoNewPrivileges=true
AmbientCapabilities=

[Install]
WantedBy=multi-user.target
SERVICE

  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || true
  systemctl restart "$SERVICE_NAME"
}

open_firewall() {
  local app_port="$1"
  if have_cmd ufw; then
    if ufw status 2>/dev/null | grep -q "Status: active"; then
      ufw allow "$app_port"/tcp >/dev/null 2>&1 || true
      log "Opened port $app_port in ufw."
    fi
  fi
  if have_cmd firewall-cmd; then
    if firewall-cmd --state >/dev/null 2>&1; then
      firewall-cmd --permanent --add-port="$app_port"/tcp >/dev/null 2>&1 || true
      firewall-cmd --reload >/dev/null 2>&1 || true
      log "Opened port $app_port in firewalld."
    fi
  fi
}

do_install() {
  need_root
  log "Starting NetLearn installation..."
  log "App directory: $APP_DIR"

  local mgr
  mgr=$(detect_pkg_mgr)
  install_packages "$mgr"
  ensure_postgres_running "$mgr"

  local app_port db_port
  app_port=$(find_free_port "$APP_PORT_DEFAULT")
  db_port=$(find_free_port "$DB_PORT_DEFAULT")
  # avoid collision
  if [[ "$db_port" == "$app_port" ]]; then db_port=$(find_free_port "$((app_port+1))"); fi
  log "Selected app port: $app_port"
  log "Selected DB port: $db_port"

  if [[ "$mgr" == "apt" ]]; then
    setup_postgres_debian "$db_port"
  else
    setup_postgres_generic "$db_port"
  fi

  # wait for postgres to accept connections
  log "Waiting for PostgreSQL..."
  for i in $(seq 1 20); do
    if sudo -u postgres psql -p "$db_port" -c "SELECT 1" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  # If existing .env has DB password, reuse it so DB and app stay in sync
  if [[ -f "$APP_DIR/.env" ]]; then
    existing_pw=$(grep -E '^DB_PASSWORD=' "$APP_DIR/.env" | tail -n1 | cut -d= -f2- || true)
    if [[ -n "$existing_pw" ]]; then DB_PASSWORD="$existing_pw"; fi
  fi
  create_db "$db_port"
  write_env "$app_port" "$db_port"
  install_app_deps
  setup_service "$app_port"
  open_firewall "$app_port"

  # final health check
  sleep 2
  local ok=false
  if have_cmd curl; then
    if curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; then ok=true; fi
  fi

  echo ""
  echo "=========================================="
  echo -e "${GREEN} NetLearn installed successfully!${NC}"
  echo "=========================================="
  echo " App URL (local):    http://127.0.0.1:${app_port}"
  echo " App URL (public):   http://YOUR_SERVER_IP:${app_port}"
  echo " App port:           ${app_port}"
  echo " Database port:      ${db_port}"
  echo " Database name:      ${DB_NAME}"
  echo " Database user:      ${DB_USER}"
  echo " Service:            ${SERVICE_NAME} (systemd)"
  echo ""
  echo " Useful commands:"
  echo "   sudo systemctl status ${SERVICE_NAME}"
  echo "   sudo systemctl restart ${SERVICE_NAME}"
  echo "   sudo journalctl -u ${SERVICE_NAME} -f"
  echo ""
  echo " Cloudflare Tunnel:"
  echo "   Point your tunnel to http://127.0.0.1:${app_port}"
  echo "   (WebSockets are supported on the same port.)"
  echo "=========================================="
  if [[ "$ok" == true ]]; then
    echo -e "${GREEN}Health check: OK${NC}"
  else
    warn "Health check did not confirm yet. Check logs: journalctl -u ${SERVICE_NAME} -f"
  fi
}

do_update() {
  need_root
  log "Updating NetLearn..."
  if [[ ! -d "$APP_DIR/.git" ]]; then
    err "This folder is not a git repository. Update works when installed via git clone."
    err "Tip: clone the repo and run install.sh from inside it."
    exit 1
  fi

  if ! have_cmd git; then
    local mgr
    mgr=$(detect_pkg_mgr)
    install_packages "$mgr"
  fi

  cd "$APP_DIR"
  local branch
  branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "main")

  # preserve local env/uploads
  log "Pulling latest code (branch: $branch)..."
  git fetch --all --prune
  git pull --ff-only origin "$branch" || {
    warn "Fast-forward pull failed. Trying regular pull..."
    git pull origin "$branch"
  }

  log "Installing/updating dependencies..."
  install_app_deps

  # keep DB port/password from env if present; restart service
  if have_cmd systemctl; then
    systemctl daemon-reload || true
    systemctl restart "$SERVICE_NAME" || true
  fi

  # health check
  local app_port
  app_port=$(grep -E '^PORT=' "$APP_DIR/.env" 2>/dev/null | tail -n1 | cut -d= -f2- || echo "$APP_PORT_DEFAULT")
  sleep 2
  if have_cmd curl && curl -fsS "http://127.0.0.1:${app_port}/api/health" >/dev/null 2>&1; then
    log "Update complete. Health check: OK (port ${app_port})"
  else
    warn "Update complete, but health check could not be confirmed. Check: journalctl -u ${SERVICE_NAME} -f"
  fi
}

do_delete() {
  need_root
  echo ""
  echo "This will remove the NetLearn app service and optionally the database/data."
  read -r -p "Delete NetLearn app service/files config? [y/N]: " confirm
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    log "Delete cancelled."
    exit 0
  fi

  if have_cmd systemctl; then
    systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
    systemctl disable "$SERVICE_NAME" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/${SERVICE_NAME}.service"
    systemctl daemon-reload || true
  fi

  read -r -p "Also delete PostgreSQL database '${DB_NAME}' and user '${DB_USER}'? [y/N]: " dbconfirm
  if [[ "$dbconfirm" =~ ^[Yy]$ ]]; then
    local db_port
    db_port=$(grep -E '^DB_PORT=' "$APP_DIR/.env" 2>/dev/null | tail -n1 | cut -d= -f2- || echo "$DB_PORT_DEFAULT")
    if have_cmd psql; then
      sudo -u postgres psql -p "$db_port" -c "DROP DATABASE IF EXISTS ${DB_NAME};" >/dev/null 2>&1 || warn "Could not drop database (maybe port/config differs)."
      sudo -u postgres psql -p "$db_port" -c "DROP ROLE IF EXISTS ${DB_USER};" >/dev/null 2>&1 || warn "Could not drop DB user."
      log "Database/user delete attempted."
    else
      warn "psql not found; skipped DB deletion."
    fi
  fi

  read -r -p "Delete project files in '$APP_DIR' (including uploads/.env)? [y/N]: " fileconfirm
  if [[ "$fileconfirm" =~ ^[Yy]$ ]]; then
    cd /
    rm -rf "$APP_DIR"
    log "Project files deleted."
  else
    log "Project files kept at $APP_DIR"
  fi

  log "NetLearn removal complete."
}

show_menu() {
  echo ""
  echo "=============================="
  echo "   NetLearn Installer"
  echo "=============================="
  echo "1) Install"
  echo "2) Update"
  echo "3) Delete"
  echo "4) Exit"
  echo "=============================="
  read -r -p "Choose an option [1-4]: " choice
  case "$choice" in
    1) do_install ;;
    2) do_update ;;
    3) do_delete ;;
    4) exit 0 ;;
    *) err "Invalid option."; exit 1 ;;
  esac
}

main() {
  case "${ACTION}" in
    menu|"") show_menu ;;
    install) do_install ;;
    update) do_update ;;
    delete|uninstall|remove) do_delete ;;
    *)
      err "Unknown option: ${ACTION}"
      echo "Usage: sudo bash install.sh [install|update|delete]"
      exit 1
      ;;
  esac
}

main "$@"
