cat << 'EOF' > ~/gemini-on-duty-linux/panic.sh
#!/usr/bin/env bash
systemctl --user restart gemini-on-duty.service
pkill -9 -x xdotool 2>/dev/null || true
pkill -9 -x maim 2>/dev/null || true
if command -v notify-send >/dev/null 2>&1; then
  notify-send -u critical "Gemini on Duty" "PANIC STOP: Semua aksi dihentikan & server di-restart."
fi
EOF
chmod +x ~/gemini-on-duty-linux/panic.sh