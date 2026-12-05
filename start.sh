#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 18+ belum terpasang. Pasang lewat package manager distro Anda (pacman/apt/dnf/zypper/apk)."
  exit 1
fi

exec node "$SCRIPT_DIR/companion/server.js"