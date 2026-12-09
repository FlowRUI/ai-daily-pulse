#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

find_node() {
  if [[ -n "${NODE_BIN:-}" && -x "${NODE_BIN}" ]]; then
    echo "${NODE_BIN}"
    return 0
  fi
  local cand
  for cand in \
    "$(command -v node 2>/dev/null || true)" \
    "/opt/homebrew/bin/node" \
    "/usr/local/bin/node" \
    "${HOME}/.volta/bin/node" \
    "${HOME}/.asdf/shims/node" \
    "${HOME}/.local/share/mise/shims/node" \
    "${HOME}/.valos/runtime/node/bin/node"
  do
    if [[ -n "${cand}" && -x "${cand}" ]]; then
      echo "${cand}"
      return 0
    fi
  done
  # Search nvm / fnm installed versions (pick newest)
  local nvm_node
  nvm_node="$(ls -1 "${HOME}/.nvm/versions/node/"*/bin/node "${HOME}/.fnm/node-versions/"*/installation/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
  if [[ -n "${nvm_node}" && -x "${nvm_node}" ]]; then
    echo "${nvm_node}"
    return 0
  fi
  return 1
}

NODE_EXECUTABLE="$(find_node || true)"
if [[ -z "${NODE_EXECUTABLE}" ]]; then
  echo "[ai-daily-pulse] node (>= 18) binary not found in PATH or common version managers" >&2
  exit 1
fi

exec "${NODE_EXECUTABLE}" "${PLUGIN_ROOT}/server/index.mjs" "$@"
