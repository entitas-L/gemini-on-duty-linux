#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE_BIN="$(command -v node || true)"
DISPLAY_VAL="${DISPLAY:-:0}"

if [ -z "$NODE_BIN" ]; then
  echo "Error: Node.js not found. Install Node.js 18+ first."
  exit 1
fi

mkdir -p "$HOME/.config/systemd/user"

cat << UNIT > "$HOME/.config/systemd/user/gemini-on-duty.service"
[Unit]
Description=Gemini on Duty Linux Companion
After=graphical-session.target

[Service]
Type=simple
WorkingDirectory=$REPO_DIR
Environment=DISPLAY=$DISPLAY_VAL
ExecStart=$NODE_BIN $REPO_DIR/companion/server.js
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now gemini-on-duty.service
sleep 1

echo "Service installed and running."
if [ -f "$HOME/.config/gemini-on-duty/token" ]; then
  echo "Pairing Token: $(cat "$HOME/.config/gemini-on-duty/token")"
fi
