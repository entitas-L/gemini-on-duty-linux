# gemini-on-duty-linux

An unofficial Linux (X11 & Wayland) local companion and Chromium Manifest V3 extension that bridges **Gemini Web (`gemini.google.com`)** to your local Linux desktop—with zero API keys and zero npm dependencies.

> **Original Project Credit:** Inspired by **[McFlurry76/gemini-on-duty](https://github.com/McFlurry76/gemini-on-duty)** (originally built for Windows). This repository is an independent Linux remake rewritten from scratch for Arch/CachyOS and modern Linux desktop environments.

## Features

- **Zero-Dependency Local Companion (`companion/server.js`):** Pure Node.js HTTP server bound strictly to `127.0.0.1:43123` with persistent token authentication (`~/.config/gemini-on-duty/token`, `chmod 600`), automatic X11/Wayland detection, timestamped logs, and graceful shutdown.
- **Shell & Background Jobs:** Run shell commands with configurable timeouts or detached background jobs with log inspection and kill support.
- **Direct File System API:** `read`, `write`, `append`, `patch`, `list`, `stat`, `search`, and `delete` local files cleanly without shell escaping issues.
- **Clipboard API (`/clipboard`):** Read and write the system clipboard (`xclip` or `xsel` on X11, `wl-clipboard` on Wayland) directly from agent actions.
- **GUI & Desktop Vision (All-Linux X11 & Wayland):** Control mouse, keyboard, and windows (`xdotool` / `wmctrl` on X11, `ydotool` on Wayland), capture configurable `JPG` or `PNG` desktop screenshots with automatic multi-compositor fallback (`maim` → `scrot` → `import` on X11; `grim` → `spectacle` → `gnome-screenshot` on Wayland), and attach them directly into the Gemini Web chat input.
- **Draggable HUD, Live Exec Ticker, Background Jobs, 1-Click Undo, Diff Preview & Project Profiles:** Reposition or minimize the floating browser HUD (persisted in `localStorage`), watch real-time output lines on the HUD during long `exec` commands, monitor/kill/clear background jobs via the `⚙️` popover, inspect the last 15 actions via `📜` with **1-Click Undo (`↩`)** backed by automatic companion FS snapshots (last 25 edits/deletes), review visual file diffs (`👁️ Diff` & Hybrid Guard banner) before `patch`/`write`/`delete`, switch **Project Profiles** (`defaultCwd` + **Custom Guard Rules**) in one click, export/import popup settings as JSON, guard against malformed GoD JSON blocks, and recover cleanly with `🔄 Reload tab`.
- **3-Layer Safety Guard:**
  1. **Hybrid Auto-Pilot Guard:** Automatically pauses, prefixes the browser tab title with `[⚠️ Butuh Izin] `, and asks for explicit confirmation on risky actions (`sudo`, `rm -rf`, `pacman`/`apt`/`dnf`/`zypper`/`apk`/`flatpak`/`snap`, `systemctl`, `fs:delete`, writes outside `$HOME`, or sensitive dotfiles).
  2. **Hard Kill Switch:** Click **STOP** in the browser HUD or press `Esc` twice quickly to abort queued actions, dismiss active Guard prompts, and `SIGKILL` active companion process groups.
  3. **OS-Level Panic Hotkey (`panic.sh`):** Bind to your desktop environment's global shortcut to restart the companion service and terminate any running `xdotool`/`maim` process immediately.

## Requirements

- **OS:** Any modern Linux distro with X11 or Wayland (Arch/CachyOS, Ubuntu/Debian, Fedora, openSUSE, Alpine, etc.)
- **Runtime:** Node.js 18+
- **Browser:** Chromium-based browser (Chrome, Brave, Vivaldi, Edge, etc.)
- **X11 Utilities:** `xdotool`, `maim` (or `scrot` / `imagemagick`), `xclip` (or `xsel`), optional `wmctrl` & `libnotify`
- **Wayland Utilities:** `grim` (wlroots) / `spectacle` (KDE) / `gnome-screenshot` (GNOME), `wl-clipboard`, optional `ydotool`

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

**Fedora:**
```bash
sudo dnf install nodejs xdotool maim xclip wmctrl
```

**openSUSE:**
```bash
sudo zypper install nodejs xdotool maim xclip wmctrl
```

**Alpine Linux:**
```bash
sudo apk add nodejs xdotool maim xclip wmctrl
```
*(For Wayland sessions, install `wl-clipboard` plus `grim`, `spectacle`, or `gnome-screenshot` depending on your compositor.)*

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
- **Popup Settings & Profiles:** Click the extension icon to manage **Project Profiles** (1-click switching for `defaultCwd` + Custom Guard Rules), **Export/Import JSON** config backups (excluding `pairingCode`), **Max Auto Steps** (`1–50`), default **Screenshot Format** (`JPG` / `PNG`), **JPEG Quality** (`1–10`), and **Custom Guard Rules** (extra pause patterns and allowlist, one per line, supporting plain text or `/regex/i`)—changes sync immediately to active Gemini tabs.
- **Diff & File Preview:** Click `👁️ Diff` on any file-modifying agent block (or inspect automatically inside the Hybrid Guard banner) to preview `- oldText` / `+ newText` diffs, new file snippets, and delete targets before allowing execution.
- **HUD Controls (floating overlay on Gemini Web):**
  - `⋮⋮` — Drag handle to reposition the HUD anywhere on screen (saved in `localStorage`).
  - `Screen` — Captures your desktop using your popup's default format/quality (`JPG` or `PNG`) and attaches it to the chat box.
  - `Manual` / `Hybrid` — Toggles guarded auto-execution and shows live step progress.
  - `📜` — Opens the Action History popover showing the last 15 actions with timestamps, status (`✔` / `✖` / `🛑`), and **↩ Undo** buttons to restore automatic FS backups (`POST /fs/undo`).
  - `⚙️` — Opens the Live Exec & Background Jobs popover to inspect live output tails, kill running jobs, and clear finished jobs (`GET /exec/live`, `POST /jobs/clear`); long foreground `exec` commands also stream their latest output line directly onto the HUD.
  - `STOP` — Immediately aborts running tasks, kills child processes, and dismisses active Guard prompts.
  - `_` — Minimizes the HUD into a compact status pill (click the pill to expand).

## Testing

Run the zero-dependency smoke test suite locally (also executed automatically on Ubuntu via GitHub Actions):

```bash
npm test
```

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
