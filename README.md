# gemini-on-duty-linux

Local Linux companion (X11 & Wayland) and Chromium Manifest V3 extension that connects **Gemini Web (`gemini.google.com`)** to your desktop—with zero API keys and zero npm dependencies.

> Inspired by [McFlurry76/gemini-on-duty](https://github.com/McFlurry76/gemini-on-duty) (Windows). Rewritten independently from scratch for Arch/CachyOS and modern Linux desktops.

## Features

- **Zero-Dependency Companion (`companion/server.js`)** — Pure Node.js HTTP server bound strictly to `127.0.0.1:43123` with persistent token auth (`~/.config/gemini-on-duty/token`, `chmod 600`), automatic X11/Wayland detection, and graceful shutdown.
- **Shell, Live Exec & Background Jobs** — Run foreground commands with live output streaming directly onto the HUD, or launch detached background jobs with real-time tail logs, kill, and cleanup controls.
- **Direct File System API + 1-Click Undo** — `read`, `write`, `append`, `patch`, `list`, `stat`, `search`, and `delete` without shell escaping hacks. Every file mutation automatically snapshots the previous state (last 25 edits/deletes) for 1-click rollback.
- **Diff Preview & Project Profiles** — Preview `- oldText` / `+ newText` diffs, new file snippets, and delete targets before execution (`👁️ Diff` and Hybrid Guard banner). Switch `defaultCwd` + Custom Guard Rules via Project Profiles and back up popup settings as JSON.
- **Desktop Vision, GUI & Clipboard (X11 & Wayland)** — Control mouse, keyboard, windows (`xdotool`/`wmctrl` on X11, `ydotool` on Wayland), and clipboard (`xclip`/`xsel` or `wl-clipboard`), plus configurable `JPG`/`PNG` screenshots attached straight to Gemini Web.
- **3-Layer Safety Guard**
  1. **Hybrid Auto-Pilot Guard** — Pauses, prefixes the tab title with `[⚠️ Butuh Izin] `, and requires confirmation on risky actions (`sudo`, `rm -rf`, package managers, `systemctl`, `fs:delete`, writes outside `$HOME`, sensitive dotfiles, or custom regex rules). Malformed GoD JSON blocks are blocked from falling back to shell execution.
  2. **Hard Kill Switch** — Click **STOP** in the HUD or double-tap `Esc` to abort queued actions, dismiss prompts, and `SIGKILL` active process groups.
  3. **OS-Level Panic Hotkey (`panic.sh`)** — Bind to a global desktop shortcut to restart the companion and kill running `xdotool`/`maim` processes immediately.

## Requirements

- **OS:** Linux with X11 or Wayland (Arch/CachyOS, Debian/Ubuntu, Fedora, openSUSE, Alpine, etc.)
- **Runtime & Browser:** Node.js 18+ and any Chromium-based browser (Chrome, Brave, Vivaldi, Edge)
- **X11 Tools:** `xdotool`, `maim` (fallback: `scrot`, `imagemagick`), `xclip` (or `xsel`), optional `wmctrl` & `libnotify`
- **Wayland Tools:** `grim` (wlroots) / `spectacle` (KDE) / `gnome-screenshot` (GNOME), `wl-clipboard`, optional `ydotool`

## Installation

### 1. Install system dependencies

| Distro | X11 Command |
| :--- | :--- |
| **Arch / CachyOS** | `sudo pacman -S --needed nodejs xdotool maim xclip wmctrl` |
| **Debian / Ubuntu** | `sudo apt install nodejs xdotool maim xclip wmctrl` |
| **Fedora** | `sudo dnf install nodejs xdotool maim xclip wmctrl` |
| **openSUSE** | `sudo zypper install nodejs xdotool maim xclip wmctrl` |
| **Alpine** | `sudo apk add nodejs xdotool maim xclip wmctrl` |

*Wayland users: install `wl-clipboard` plus `grim`, `spectacle`, or `gnome-screenshot` depending on your compositor (and optionally `ydotool` for input automation).*

### 2. Clone and start the companion

```bash
git clone [https://github.com/entitas-L/gemini-on-duty-linux.git](https://github.com/entitas-L/gemini-on-duty-linux.git)
cd gemini-on-duty-linux
```

Run manually:

```bash
chmod +x start.sh
./start.sh
```

Or install as a background `systemd --user` service:

```bash
chmod +x scripts/install-systemd.sh
./scripts/install-systemd.sh
```

Copy the pairing token printed in the terminal (stored at `~/.config/gemini-on-duty/token`).

### 3. Load the extension

1. Open `chrome://extensions` (or `brave://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder.
3. Open the extension popup, paste your pairing token, and click **Pair & Simpan**.
4. Open or refresh `https://gemini.google.com`.

### 4. Bind the OS Panic Hotkey (Recommended)

Map a global desktop shortcut (e.g. `Ctrl+Alt+K` or `Super+Escape`) to the absolute path of `panic.sh`:

```text
/path/to/gemini-on-duty-linux/panic.sh
```

## Usage

- **Manual Shell Blocks:** Click **Run on Linux** below any code block in Gemini Web to review, edit, and run it.
- **Agent Mode (JSON Actions):** Paste [`docs/GEM_PROMPT.md`](docs/GEM_PROMPT.md) into a Gemini Gem or new chat so Gemini outputs structured `{"god": true, "actions": [...]}` blocks.
- **Popup Settings & Profiles:** Manage **Project Profiles** (`defaultCwd` + Custom Guard Rules), **Export/Import JSON** config backups (omitting `pairingCode`), **Max Auto Steps** (`1–50`), **Screenshot Format** (`JPG`/`PNG`), **JPEG Quality** (`1–10`), and **Custom Guard Rules** (plain text or `/regex/i`). Changes sync live to open Gemini tabs.
- **Diff & File Preview:** Click `👁️ Diff` on any file-modifying agent block (or inspect inline inside the Hybrid Guard banner) before executing `patch`, `write`, or `delete`.

### Floating HUD Controls

| Control | Function |
| :--- | :--- |
| `⋮⋮` | Drag handle to reposition the HUD (saved in `localStorage`) |
| `Screen` | Capture desktop screenshot (`JPG`/`PNG`) and attach to chat input |
| `Manual` / `Hybrid` | Toggle guarded auto-execution; displays step progress and live `exec` output ticker |
| `📜` | Action History popover (last 15 actions) with **↩ Undo** buttons (`POST /fs/undo`) |
| `⚙️` | Live Exec & Background Jobs popover: inspect log tails, **Kill** active jobs, **Clear** finished jobs |
| `STOP` | Abort running tasks, kill child process groups, and dismiss active Guard prompts |
| `_` | Minimize HUD into a compact pill (click to expand); recover invalidated tabs via `🔄 Reload tab` |

## Companion API

All endpoints except `GET /health` require the `X-Pairing-Code` header.

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/health` | `GET` | Status, version, display server, active processes, running jobs, and capabilities |
| `/pair` | `POST` | Validate pairing token and return host OS info |
| `/execute` | `POST` | Run foreground or detached background shell commands |
| `/exec/live` | `GET` | Active foreground `exec` output (`lastLine` / `tail`) and running job count |
| `/fs` | `POST` | File operations: `read`, `write`, `append`, `patch`, `list`, `stat`, `search`, `delete` |
| `/fs/backups` | `GET` | List automatic session FS snapshots (up to 25 recent mutations) |
| `/fs/undo` | `POST` | Restore one (`backupId`) or multiple (`backupIds`) FS snapshots |
| `/gui` | `POST` | Mouse, keyboard, and window control (`xdotool`/`wmctrl` or `ydotool`) |
| `/screenshot` | `POST` | Capture desktop screenshot (`JPG`/`PNG`) as base64 |
| `/clipboard` | `POST` | Read or write the system clipboard |
| `/jobs` | `GET` | List background jobs with recent log tails |
| `/jobs/kill` | `POST` | Terminate a running background job by `jobId` |
| `/jobs/clear` | `POST` | Remove finished background jobs and clean up temporary log files |
| `/abort` | `POST` | Kill all active process groups and running background jobs |

## Testing

Run the zero-dependency smoke test suite locally (also runs on Ubuntu via GitHub Actions):

```bash
npm test
```

## Security

- Binds strictly to `127.0.0.1` and restricts CORS to browser extension origins.
- Pairing token is stored outside the repo at `~/.config/gemini-on-duty/token` (`chmod 600`). Rotate anytime with `npm run rotate-token`, then restart the service and re-pair.
- Automatic FS snapshots live at `~/.config/gemini-on-duty/backups` (`chmod 700`) and clear on companion restart.
- Popup JSON config exports omit `pairingCode` so settings backups are safe to store or share.
- Keep the Hybrid Guard enabled and review every paused command carefully.

## Credits & License

- Original Windows concept and implementation by **[McFlurry76](https://github.com/McFlurry76)** ([McFlurry76/gemini-on-duty](https://github.com/McFlurry76/gemini-on-duty)).
- Linux (X11 & Wayland) companion, Manifest V3 extension, Vision/GUI pipeline, and safety guards developed independently in this repository.
- Licensed under the [MIT License](LICENSE).
