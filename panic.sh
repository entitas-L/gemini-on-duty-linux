#!/usr/bin/env bash
set -euo pipefail

if systemctl --user is-active --quiet gemini-on-duty.service 2>/dev/null; then
  systemctl --user restart gemini-on-duty.service
else
  pkill -f "companion/server.js" 2>/dev/null || true
fi

pkill -9 -x xdotool 2>/dev/null || true
pkill -9 -x ydotool 2>/dev/null || true
pkill -9 -x maim 2>/dev/null || true
pkill -9 -x grim 2>/dev/null || true

if command -v notify-send >/dev/null 2>&1; then
  notify-send -u critical "Gemini on Duty" "PANIC STOP: Semua aksi dihentikan & server di-reset."
fi
