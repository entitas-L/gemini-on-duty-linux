# gemini-on-duty-linux

An unofficial Linux (X11) local companion and Chromium Manifest V3 extension that bridges **Gemini Web (`gemini.google.com`)** to your local Linux desktop—with zero API keys and zero npm dependencies.

> **Original Project Credit:** Inspired by **[McFlurry76/gemini-on-duty](https://github.com/McFlurry76/gemini-on-duty)** (originally built for Windows). This repository is an independent Linux remake rewritten from scratch for Arch/CachyOS and X11 desktop environments.

## Features

- **Zero-Dependency Local Companion (`companion/server.js`):** Pure Node.js HTTP server bound strictly to `127.0.0.1:43123` with persistent token authentication (`~/.config/gemini-on-duty/token`, `chmod 600`).
- **Shell & Background Jobs:** Run shell commands with configurable timeouts or detached background jobs with log inspection and kill support.
- **Direct File System API:** `read`, `write`, `append`, `patch`, `list`, and `delete` local files cleanly without shell escaping issues.
- **X11 GUI & Desktop Vision:** Control mouse, keyboard, and windows (`xdotool` / `wmctrl`), capture desktop screenshots (`maim`), and attach them directly into the Gemini Web chat input.
- **3-Layer Safety Guard:**
  1. **Hybrid Auto-Pilot Guard:** Automatically pauses and asks for explicit confirmation on risky actions (`sudo`, `rm -rf`, `pacman`, `systemctl`, `fs:delete`, writes outside `$HOME`, or sensitive dotfiles).
  2. **Hard Kill Switch:** Click **STOP** in the browser HUD or press `Esc` twice quickly to abort queued actions and `SIGKILL` active companion process groups.
  3. **OS-Level Panic Hotkey (`panic.sh`):** Bind to your desktop environment's global shortcut to restart the companion service and terminate any running `xdotool`/`maim` process immediately.

## Requirements

- **OS:** Linux with an X11 session (tested on CachyOS with LXQt)
- **Runtime:** Node.js 18+
- **Browser:** Chromium-based browser (Chrome, Brave, Vivaldi, Edge, etc.)
- **X11 Utilities:** `xdotool`, `maim`, `xclip` (optional: `wmctrl`, `libnotify` for desktop alerts)

## Installation

### 1. Install dependencies

**Arch Linux / CachyOS:**
```bash
sudo pacman -S --needed nodejs xdotool maim xclip wmctrl
```

**Debian / Ubuntu:**
```bash
sudo apt install nodejs xdotool maim xclip wmctrl
```

### 2. Clone & start the companion server

```bash
git clone https://github.com/entitas-L/gemini-on-duty-linux.git
cd gemini-on-duty-linux
```

**Option A — Run manually:**
```bash
chmod +x start.sh
./start.sh
```

**Option B — Run silently in the background via `systemd --user`:**
```bash
chmod +x scripts/install-systemd.sh
./scripts/install-systemd.sh
```

Copy the generated pairing token printed in the terminal (stored at `~/.config/gemini-on-duty/token`).

### 3. Load the browser extension

1. Open `chrome://extensions` (or `brave://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.
4. Click the extension icon, paste your pairing token, and click **Pair & Simpan**.
5. Open or refresh `https://gemini.google.com`.

### 4. (Recommended) Bind the OS Panic Hotkey

Bind a global shortcut (for example `Ctrl+Alt+K` or `Super+Escape`) in your desktop environment's shortcut settings to the absolute path of `panic.sh`:

```text
/path/to/gemini-on-duty-linux/panic.sh
```

## Usage

- **Manual Shell Blocks:** Click **Run on Linux** below any code block in Gemini Web to review/edit and run it.
- **Agent Mode (JSON Actions):** Paste the prompt template in [`docs/GEM_PROMPT.md`](docs/GEM_PROMPT.md) into a Gemini Gem or new chat so Gemini emits structured `{"god": true, "actions": [...]}` blocks.
- **HUD Controls (bottom-right of Gemini Web):**
  - `Screen` — Captures your desktop and attaches the PNG to the chat box.
  - `Manual` / `Hybrid` — Toggles guarded auto-execution.
  - `STOP` — Immediately aborts running tasks and kills child processes.

## Security Notes

- The companion binds to `127.0.0.1` only and restricts CORS to browser extension origins.
- Your pairing token lives outside the repository at `~/.config/gemini-on-duty/token`. Never commit or share it.
- Rotate your token anytime with `npm run rotate-token` (then restart the service and re-pair).
- Keep the Hybrid Guard active and review every paused command carefully.

## Credits & Acknowledgments

- Original concept and Windows implementation by **[McFlurry76](https://github.com/McFlurry76)** in **[McFlurry76/gemini-on-duty](https://github.com/McFlurry76/gemini-on-duty)**.
- Linux X11 companion rewrite, Manifest V3 extension, Vision/GUI pipeline, and safety controls developed independently in this repository.

## License

Licensed under the [MIT License](LICENSE).
