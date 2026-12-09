#!/usr/bin/env bash
set -euo pipefail

# AI Daily Pulse (今日有多忙) — One-command portable installer
# Supports:
#   1) Remote one-liner: curl -fsSL https://raw.githubusercontent.com/FlowRUI/ai-daily-pulse/main/install.sh | bash
#   2) Local clone:      ./install.sh

REPO_URL="${AI_DAILY_PULSE_REPO:-https://github.com/FlowRUI/ai-daily-pulse.git}"
PLUGIN_DIR="${HOME}/.gemini/config/plugins/ai-daily-pulse"
DATA_DIR="${HOME}/.gemini/antigravity/plugin_data/ai-daily-pulse"

info() { printf "\033[1;34m[ai-daily-pulse]\033[0m %s\n" "$*"; }
ok()   { printf "\033[1;32m[ai-daily-pulse]\033[0m %s\n" "$*"; }
err()  { printf "\033[1;31m[ai-daily-pulse]\033[0m %s\n" "$*" >&2; }

# 1. Check runtimes
if ! command -v node >/dev/null 2>&1; then
  err "Node.js (>= 18) is required. Please install Node.js first."
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  err "npm is required. Please install Node.js / npm first."
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  err "Python 3 (>= 3.8) is required."
  exit 1
fi

# 2. Detect whether running inside a local git checkout or via curl | bash
SCRIPT_SRC=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [[ -f "${SCRIPT_DIR}/plugin.json" && -f "${SCRIPT_DIR}/package.json" ]]; then
    SCRIPT_SRC="${SCRIPT_DIR}"
  fi
fi

mkdir -p "$(dirname "${PLUGIN_DIR}")" "${DATA_DIR}"

if [[ -n "${SCRIPT_SRC}" ]]; then
  if [[ "${SCRIPT_SRC}" != "${PLUGIN_DIR}" ]]; then
    info "Installing plugin from local directory: ${SCRIPT_SRC} -> ${PLUGIN_DIR}"
    mkdir -p "${PLUGIN_DIR}"
    rsync -a --delete \
      --exclude '.git' \
      --exclude 'node_modules' \
      --exclude 'ui/dist' \
      --exclude '.DS_Store' \
      "${SCRIPT_SRC}/" "${PLUGIN_DIR}/"
  else
    info "Building in-place inside ${PLUGIN_DIR}"
  fi
else
  if ! command -v git >/dev/null 2>&1; then
    err "git is required for remote installation."
    exit 1
  fi
  if [[ -d "${PLUGIN_DIR}/.git" ]]; then
    info "Updating existing installation in ${PLUGIN_DIR}..."
    git -C "${PLUGIN_DIR}" pull --ff-only
  else
    if [[ -d "${PLUGIN_DIR}" ]]; then
      BACKUP_DIR="${PLUGIN_DIR}.backup-$(date +%Y%m%d-%H%M%S)"
      info "Backing up existing ${PLUGIN_DIR} to ${BACKUP_DIR}"
      mv "${PLUGIN_DIR}" "${BACKUP_DIR}"
    fi
    info "Cloning ${REPO_URL} -> ${PLUGIN_DIR}"
    git clone --depth 1 "${REPO_URL}" "${PLUGIN_DIR}"
  fi
fi

# 3. Install dependencies and build single-file MCP App UI bundle
info "Installing dependencies & building interactive dashboard..."
cd "${PLUGIN_DIR}"
npm install --no-audit --no-fund
npm run build:ui
chmod +x bin/start-server.sh bin/export-html.mjs collector/collect.py install.sh

# 4. Hot-refresh Antigravity MCP servers if running inside Antigravity terminal
if [[ -n "${ANTIGRAVITY_CSRF_TOKEN:-}" ]]; then
  info "Refreshing Antigravity MCP server..."
  curl -sf -X POST \
    "http://${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}/exa.language_server_pb.LanguageServerService/RefreshMcpServers" \
    -H "Content-Type: application/json" \
    -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
    -d '{"serverName": "ai-daily-pulse_ai-daily-pulse"}' >/dev/null 2>&1 || true
fi

ok "Installation complete!"
echo ""
echo "  Plugin path : ${PLUGIN_DIR}"
echo "  Quick test  : node ${PLUGIN_DIR}/bin/export-html.mjs --open"
echo "  Antigravity : Open '今日有多忙' from the left sidebar / '+' pane, or ask:"
echo "                \"打开今天有多忙看板，帮我总结今天的 AI 工作\""
