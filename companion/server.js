import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const HOST = '127.0.0.1';
const PORT = Number(process.env.GOD_PORT) || 43123;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 256 * 1024;
const SHELL_BIN = process.env.GOD_SHELL || (fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh');
const X11_DISPLAY = process.env.DISPLAY || ':0';
const WAYLAND_DISPLAY = process.env.WAYLAND_DISPLAY || '';
const IS_WAYLAND = Boolean(WAYLAND_DISPLAY) || process.env.XDG_SESSION_TYPE === 'wayland';
const DISPLAY_SERVER = IS_WAYLAND ? 'wayland' : 'x11';

const CONFIG_DIR = path.join(os.homedir(), '.config', 'gemini-on-duty');
const TOKEN_FILE = path.join(CONFIG_DIR, 'token');
const BACKUP_DIR = path.join(CONFIG_DIR, 'backups');
const MAX_BACKUPS = 25;
const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
const MAX_BACKUP_DIR_ENTRIES = 200;
const jobs = new Map();
const liveExecs = new Map();
const activeProcs = new Set();
const fsBackups = [];

function initBackupDir() {
  try {
    fs.rmSync(BACKUP_DIR, { recursive: true, force: true });
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  } catch {}
}
initBackupDir();

function loadOrCreateToken(rotate = false) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  if (!rotate && fs.existsSync(TOKEN_FILE)) {
    const existing = fs.readFileSync(TOKEN_FILE, 'utf8').trim().toUpperCase();
    if (existing.length >= 8) return existing;
  }
  const fresh = crypto.randomBytes(8).toString('hex').toUpperCase();
  fs.writeFileSync(TOKEN_FILE, `${fresh}\n`, { mode: 0o600 });
  return fresh;
}

const PAIRING_CODE = loadOrCreateToken(process.argv.includes('--rotate-token'));

function baseEnv() {
  return { ...process.env, DISPLAY: X11_DISPLAY, TERM: 'dumb' };
}

function expandPath(p) {
  if (!p || p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return path.resolve(p);
}

function hasCommand(cmd) {
  if (!cmd) return false;
  if (cmd.includes('/')) {
    try {
      fs.accessSync(cmd, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    try {
      fs.accessSync(path.join(dir, cmd), fs.constants.X_OK);
      return true;
    } catch {}
  }
  return false;
}

function installHint(pkg) {
  if (hasCommand('pacman')) return `sudo pacman -S ${pkg}`;
  if (hasCommand('apt-get')) return `sudo apt install ${pkg}`;
  if (hasCommand('dnf')) return `sudo dnf install ${pkg}`;
  if (hasCommand('zypper')) return `sudo zypper install ${pkg}`;
  if (hasCommand('apk')) return `sudo apk add ${pkg}`;
  return `pasang paket '${pkg}' lewat package manager distro Anda`;
}

function copyToClipboard(text) {
  let cmd = null;
  let args = [];
  if (IS_WAYLAND && hasCommand('wl-copy')) {
    cmd = 'wl-copy';
  } else if (hasCommand('xclip')) {
    cmd = 'xclip';
    args = ['-selection', 'clipboard'];
  } else if (hasCommand('xsel')) {
    cmd = 'xsel';
    args = ['--clipboard', '--input'];
  }
  if (!cmd) return false;
  const proc = spawn(cmd, args, {
    stdio: ['pipe', 'ignore', 'ignore'],
    detached: true,
    env: baseEnv(),
  });
  proc.on('error', () => {});
  proc.stdin.write(text);
  proc.stdin.end();
  proc.unref();
  return true;
}

function readFromClipboard(timeoutMs = 5_000) {
  return new Promise((resolve, reject) => {
    let cmd = null;
    let args = [];
    if (IS_WAYLAND && hasCommand('wl-paste')) {
      cmd = 'wl-paste';
      args = ['--no-newline'];
    } else if (hasCommand('xclip')) {
      cmd = 'xclip';
      args = ['-o', '-selection', 'clipboard'];
    } else if (hasCommand('xsel')) {
      cmd = 'xsel';
      args = ['--clipboard', '--output'];
    }
    if (!cmd) {
      return reject(new Error(IS_WAYLAND
        ? `Tool 'wl-paste' belum terpasang. Jalankan: ${installHint('wl-clipboard')}`
        : `Tool 'xclip' atau 'xsel' belum terpasang. Jalankan: ${installHint('xclip')}`));
    }

    const child = spawn(cmd, args, {
      detached: true,
      env: baseEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const entry = { child, aborted: false };
    activeProcs.add(entry);

    let stdout = '';
    let stderr = '';
    let truncated = false;
    child.stdout.on('data', (d) => {
      if (Buffer.byteLength(stdout) >= MAX_OUTPUT_BYTES) {
        truncated = true;
        return;
      }
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    const timer = setTimeout(() => killProcessGroup(child.pid, 'SIGKILL'), timeoutMs);
    const cleanup = () => {
      activeProcs.delete(entry);
      clearTimeout(timer);
    };

    child.on('error', (err) => {
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      cleanup();
      if (entry.aborted) return reject(new Error('Dihentikan pengguna (ABORT)'));
      if (code !== 0) {
        const errMsg = stderr.trim();
        if (/target .* not available|nothing is copied|no selection/i.test(errMsg)) {
          return resolve({ text: '', truncated: false });
        }
        return reject(new Error(errMsg || `${cmd} exit ${code}`));
      }
      resolve({ text: stdout, truncated });
    });
  });
}

async function handleClipboard(body = {}) {
  const action = body.action || 'read';
  if (action === 'read') {
    const { text, truncated } = await readFromClipboard();
    return { ok: true, action: 'read', text, bytes: Buffer.byteLength(text), truncated };
  }
  if (action === 'write') {
    const text = String(body.text ?? '');
    if (!copyToClipboard(text)) {
      throw new Error(IS_WAYLAND
        ? `Tool 'wl-copy' belum terpasang. Jalankan: ${installHint('wl-clipboard')}`
        : `Tool 'xclip' atau 'xsel' belum terpasang. Jalankan: ${installHint('xclip')}`);
    }
    return { ok: true, action: 'write', bytes: Buffer.byteLength(text) };
  }
  throw new Error(`Action clipboard tidak dikenal: ${action}`);
}

function log(...args) {
  const ts = new Date().toTimeString().slice(0, 8);
  console.log(`[${ts}]`, ...args);
}

function extractLastLine(text) {
  const clean = String(text || '')
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\r/g, '\n');
  const lines = clean.split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 ? lines[lines.length - 1].slice(0, 160) : '';
}

function killProcessGroup(pid, signal = 'SIGKILL') {
  if (!pid) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  }
}

function abortAll() {
  let killed = 0;
  for (const entry of activeProcs) {
    entry.aborted = true;
    if (killProcessGroup(entry.child.pid, 'SIGKILL')) killed += 1;
  }
  activeProcs.clear();

  for (const job of jobs.values()) {
    if (job.running) {
      if (killProcessGroup(job.pid, 'SIGKILL')) killed += 1;
      job.running = false;
    }
  }
  log(`[ABORT] Menghentikan paksa ${killed} proses aktif.`);
  return killed;
}

// --- 1. SHELL & BACKGROUND JOBS ---
function runCommand(command, cwd = os.homedir(), timeoutMs = DEFAULT_TIMEOUT_MS, background = false) {
  const workdir = expandPath(cwd);

  if (background) {
    const jobId = crypto.randomBytes(3).toString('hex');
    const logFile = path.join(os.tmpdir(), `god-job-${jobId}.log`);
    const outFd = fs.openSync(logFile, 'a');

    const child = spawn(SHELL_BIN, ['-c', command], {
      cwd: workdir,
      detached: true,
      stdio: ['ignore', outFd, outFd],
      env: baseEnv(),
    });

    const meta = {
      jobId,
      pid: child.pid,
      command,
      cwd: workdir,
      logFile,
      startedAt: new Date().toISOString(),
      running: true,
      exitCode: null,
    };
    jobs.set(jobId, meta);

    child.on('close', (code) => {
      meta.running = false;
      meta.exitCode = code;
      try { fs.closeSync(outFd); } catch {}
    });

    child.unref();
    return Promise.resolve({ ok: true, background: true, ...meta });
  }

  return new Promise((resolve) => {
    const child = spawn(SHELL_BIN, ['-c', command], {
      cwd: workdir,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: baseEnv(),
    });

    const execId = crypto.randomBytes(3).toString('hex');
    const entry = { child, aborted: false };
    const live = {
      execId,
      pid: child.pid,
      command,
      cwd: workdir,
      startedAt: new Date().toISOString(),
      lastLine: '',
      tail: '',
    };
    activeProcs.add(entry);
    liveExecs.set(execId, live);

    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;

    const append = (current, chunk) => {
      const str = chunk.toString('utf8');
      live.tail = (live.tail + str).slice(-2000);
      const ll = extractLastLine(str);
      if (ll) live.lastLine = ll;
      if (Buffer.byteLength(current) >= MAX_OUTPUT_BYTES) {
        truncated = true;
        return current;
      }
      return current + str;
    };

    child.stdout.on('data', (d) => { stdout = append(stdout, d); });
    child.stderr.on('data', (d) => { stderr = append(stderr, d); });

    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      killProcessGroup(child.pid, 'SIGTERM');
      setTimeout(() => killProcessGroup(child.pid, 'SIGKILL'), 2000);
    }, timeoutMs) : null;

    const finish = (res) => {
      activeProcs.delete(entry);
      liveExecs.delete(execId);
      if (timer) clearTimeout(timer);
      resolve(res);
    };

    child.on('error', (err) => {
      finish({ ok: false, exitCode: -1, stdout, stderr: err.message, timedOut, truncated, aborted: entry.aborted });
    });

    child.on('close', (code) => {
      finish({
        ok: code === 0 && !timedOut && !entry.aborted,
        exitCode: code,
        stdout,
        stderr,
        timedOut,
        truncated,
        aborted: entry.aborted,
      });
    });
  });
}

// --- 2. FILE SYSTEM API & AUTO-BACKUP ---
function measureDirForBackup(dirPath, state = { entries: 0, bytes: 0 }) {
  let list;
  try { list = fs.readdirSync(dirPath, { withFileTypes: true }); } catch { return false; }
  for (const item of list) {
    state.entries += 1;
    if (state.entries > MAX_BACKUP_DIR_ENTRIES) return false;
    const full = path.join(dirPath, item.name);
    if (item.isSymbolicLink()) return false;
    if (item.isDirectory()) {
      if (!measureDirForBackup(full, state)) return false;
    } else if (item.isFile()) {
      let st;
      try { st = fs.statSync(full); } catch { return false; }
      state.bytes += st.size;
      if (state.bytes > MAX_BACKUP_BYTES) return false;
    }
  }
  return true;
}

function createFsBackup(target, action) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
    const id = crypto.randomBytes(4).toString('hex');
    const exists = fs.existsSync(target);
    let kind = 'none';
    let backupPath = null;

    if (exists) {
      const st = fs.lstatSync(target);
      if (st.isFile()) {
        if (st.size > MAX_BACKUP_BYTES) return null;
        kind = 'file';
        backupPath = path.join(BACKUP_DIR, id);
        fs.copyFileSync(target, backupPath);
      } else if (st.isDirectory()) {
        if (!measureDirForBackup(target)) return null;
        kind = 'dir';
        backupPath = path.join(BACKUP_DIR, id);
        fs.cpSync(target, backupPath, { recursive: true });
      } else {
        return null;
      }
    }

    fsBackups.unshift({
      id,
      action,
      path: target,
      existed: exists,
      kind,
      backupPath,
      createdAt: new Date().toISOString(),
      restored: false,
    });

    while (fsBackups.length > MAX_BACKUPS) {
      const evicted = fsBackups.pop();
      if (evicted?.backupPath) {
        try { fs.rmSync(evicted.backupPath, { recursive: true, force: true }); } catch {}
      }
    }
    return id;
  } catch {
    return null;
  }
}

function restoreSingleBackup(backupId) {
  const id = String(backupId || '').trim();
  if (!id) throw new Error('Field backupId wajib diisi');
  const rec = fsBackups.find((b) => b.id === id);
  if (!rec) throw new Error(`Backup '${id}' tidak ditemukan atau sudah kedaluwarsa`);
  if (rec.restored) throw new Error(`Backup '${id}' sudah pernah di-undo`);

  if (!rec.existed) {
    fs.rmSync(rec.path, { recursive: true, force: true });
  } else if (rec.kind === 'file') {
    if (!rec.backupPath || !fs.existsSync(rec.backupPath)) {
      throw new Error(`File backup '${id}' hilang dari disk`);
    }
    fs.mkdirSync(path.dirname(rec.path), { recursive: true });
    fs.copyFileSync(rec.backupPath, rec.path);
  } else if (rec.kind === 'dir') {
    if (!rec.backupPath || !fs.existsSync(rec.backupPath)) {
      throw new Error(`Folder backup '${id}' hilang dari disk`);
    }
    fs.mkdirSync(path.dirname(rec.path), { recursive: true });
    fs.rmSync(rec.path, { recursive: true, force: true });
    fs.cpSync(rec.backupPath, rec.path, { recursive: true });
  }

  rec.restored = true;
  rec.restoredAt = new Date().toISOString();
  return { id: rec.id, path: rec.path, action: rec.action, existed: rec.existed, kind: rec.kind };
}

function handleFsUndo(body = {}) {
  if (Array.isArray(body.backupIds) && body.backupIds.length > 0) {
    const ordered = [...body.backupIds].reverse();
    const restored = [];
    for (const id of ordered) {
      restored.push(restoreSingleBackup(id));
    }
    return { ok: true, count: restored.length, restored };
  }
  const single = restoreSingleBackup(body.backupId);
  return { ok: true, count: 1, restored: [single], ...single };
}

function handleFs(body) {
  const { action } = body;
  if (!body.path || typeof body.path !== 'string' || !body.path.trim()) {
    throw new Error('Field path wajib diisi');
  }
  const target = expandPath(body.path.trim());

  if (action === 'read') {
    const content = fs.readFileSync(target, 'utf8');
    const lines = content.split('\n');
    const start = Math.max(0, Number(body.startLine || 1) - 1);
    const end = body.endLine ? Number(body.endLine) : lines.length;
    return { ok: true, path: target, totalLines: lines.length, content: lines.slice(start, end).join('\n') };
  }

  if (action === 'write') {
    const backupId = createFsBackup(target, 'write');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, String(body.content ?? ''), 'utf8');
    return { ok: true, path: target, bytes: Buffer.byteLength(String(body.content ?? '')), ...(backupId ? { backupId } : {}) };
  }

  if (action === 'append') {
    const backupId = createFsBackup(target, 'append');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.appendFileSync(target, String(body.content ?? ''), 'utf8');
    return { ok: true, path: target, ...(backupId ? { backupId } : {}) };
  }

  if (action === 'patch') {
    const current = fs.readFileSync(target, 'utf8');
    const oldText = String(body.oldText ?? '');
    const newText = String(body.newText ?? '');
    if (!oldText || !current.includes(oldText)) throw new Error('oldText tidak ditemukan di file target');
    const backupId = createFsBackup(target, 'patch');
    const updated = body.replaceAll ? current.replaceAll(oldText, () => newText) : current.replace(oldText, () => newText);
    fs.writeFileSync(target, updated, 'utf8');
    return { ok: true, path: target, ...(backupId ? { backupId } : {}) };
  }

  if (action === 'list') {
    const entries = fs.readdirSync(target, { withFileTypes: true }).map((d) => ({
      name: d.name,
      type: d.isDirectory() ? 'dir' : d.isSymbolicLink() ? 'link' : 'file',
    }));
    return { ok: true, path: target, entries };
  }

  if (action === 'delete') {
    if (target === '/' || target === os.homedir()) {
      throw new Error('Menghapus root (/) atau $HOME diblokir demi keamanan');
    }
    const backupId = fs.existsSync(target) ? createFsBackup(target, 'delete') : null;
    fs.rmSync(target, { recursive: Boolean(body.recursive), force: true });
    return { ok: true, deleted: target, ...(backupId ? { backupId } : {}) };
  }

  if (action === 'stat') {
    if (!fs.existsSync(target)) {
      return { ok: true, path: target, exists: false };
    }
    const st = fs.lstatSync(target);
    return {
      ok: true,
      path: target,
      exists: true,
      type: st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'link' : 'file',
      size: st.size,
      mtime: st.mtime.toISOString(),
      mode: (st.mode & 0o777).toString(8),
    };
  }

  if (action === 'search') {
    const pattern = String(body.pattern ?? '');
    if (!pattern) throw new Error('Field pattern wajib diisi untuk fs search');
    const flags = body.caseSensitive ? '' : 'i';
    const matcher = body.regex
      ? new RegExp(pattern, flags)
      : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, (ch) => '\\' + ch), flags);
    const maxResults = Math.min(Math.max(Number(body.maxResults) || 100, 1), 500);
    const maxDepth = Math.min(Math.max(Number(body.maxDepth) || 6, 1), 20);
    const ignoreDirs = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.cache']);
    const matches = [];
    let truncated = false;

    const searchFile = (filePath) => {
      let st;
      try { st = fs.statSync(filePath); } catch { return; }
      if (!st.isFile() || st.size > 2 * 1024 * 1024) return;
      let buf;
      try { buf = fs.readFileSync(filePath); } catch { return; }
      if (buf.subarray(0, 1024).includes(0)) return;
      const lines = buf.toString('utf8').split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (matcher.test(lines[i])) {
          matches.push({ file: filePath, line: i + 1, text: lines[i].slice(0, 240) });
          if (matches.length >= maxResults) {
            truncated = true;
            return;
          }
        }
      }
    };

    const walk = (dir, depth) => {
      if (truncated || depth > maxDepth) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (truncated) return;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!ignoreDirs.has(entry.name)) walk(full, depth + 1);
        } else if (entry.isFile()) {
          searchFile(full);
        }
      }
    };

    const rootStat = fs.statSync(target);
    if (rootStat.isFile()) {
      searchFile(target);
    } else {
      walk(target, 0);
    }

    return { ok: true, path: target, pattern, totalMatches: matches.length, truncated, matches };
  }

  throw new Error(`Action fs tidak dikenal: ${action}`);
}

// --- 3. X11 GUI CONTROL (async + abortable) ---
function runTool(bin, args, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    if (!hasCommand(bin)) return reject(new Error(`Tool '${bin}' belum terpasang`));

    const child = spawn(bin, args, {
      detached: true,
      env: baseEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const entry = { child, aborted: false };
    activeProcs.add(entry);

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    const timer = setTimeout(() => killProcessGroup(child.pid, 'SIGKILL'), timeoutMs);

    const cleanup = () => {
      activeProcs.delete(entry);
      clearTimeout(timer);
    };

    child.on('error', (err) => {
      cleanup();
      reject(err);
    });

    child.on('close', (code) => {
      cleanup();
      if (entry.aborted) return reject(new Error('Dihentikan pengguna (ABORT)'));
      if (code !== 0) return reject(new Error((stderr || stdout || `${bin} exit ${code}`).trim()));
      resolve(stdout.trim());
    });
  });
}

async function handleGuiWayland(body) {
  const { action } = body;
  if (!hasCommand('ydotool')) {
    throw new Error(`Tool 'ydotool' belum terpasang untuk sesi Wayland. Jalankan: ${installHint('ydotool')}`);
  }
  switch (action) {
    case 'move':
      await runTool('ydotool', ['mousemove', '--absolute', '-x', String(body.x), '-y', String(body.y)]);
      return { ok: true };
    case 'click': {
      const btnMap = { 1: '0xC0', 2: '0xC2', 3: '0xC1' };
      const code = btnMap[Number(body.button) || 1] || '0xC0';
      await runTool('ydotool', ['mousemove', '--absolute', '-x', String(body.x), '-y', String(body.y)]);
      await runTool('ydotool', ['click', code]);
      return { ok: true };
    }
    case 'doubleclick':
      await runTool('ydotool', ['mousemove', '--absolute', '-x', String(body.x), '-y', String(body.y)]);
      await runTool('ydotool', ['click', '--repeat', '2', '--next-delay', '80', '0xC0']);
      return { ok: true };
    case 'rightclick':
      await runTool('ydotool', ['mousemove', '--absolute', '-x', String(body.x), '-y', String(body.y)]);
      await runTool('ydotool', ['click', '0xC1']);
      return { ok: true };
    case 'scroll': {
      const amt = Math.abs(Number(body.amount) || 3);
      const dy = body.direction === 'up' ? amt : -amt;
      if (body.x != null && body.y != null) {
        await runTool('ydotool', ['mousemove', '--absolute', '-x', String(body.x), '-y', String(body.y)]);
      }
      await runTool('ydotool', ['mousemove', '--wheel', '--', '0', String(dy)]);
      return { ok: true };
    }
    case 'type':
      await runTool('ydotool', ['type', '--key-delay', String(body.delay ?? 12), '--', String(body.text ?? '')]);
      return { ok: true };
    case 'key':
      await runTool('ydotool', ['key', String(body.keys)]);
      return { ok: true };
    default:
      throw new Error(`Action gui '${action}' belum didukung di backend Wayland (ydotool)`);
  }
}

async function handleGui(body) {
  if (IS_WAYLAND) return handleGuiWayland(body);
  const { action } = body;

  switch (action) {
    case 'mouse_pos':
      return { ok: true, output: await runTool('xdotool', ['getmouselocation']) };
    case 'move':
      await runTool('xdotool', ['mousemove', '--sync', String(body.x), String(body.y)]);
      return { ok: true };
    case 'click':
      await runTool('xdotool', ['mousemove', '--sync', String(body.x), String(body.y), 'click', String(body.button || 1)]);
      return { ok: true };
    case 'doubleclick':
      await runTool('xdotool', ['mousemove', '--sync', String(body.x), String(body.y), 'click', '--repeat', '2', '--delay', '80', '1']);
      return { ok: true };
    case 'rightclick':
      await runTool('xdotool', ['mousemove', '--sync', String(body.x), String(body.y), 'click', '3']);
      return { ok: true };
    case 'drag':
      await runTool('xdotool', [
        'mousemove', '--sync', String(body.x1), String(body.y1),
        'mousedown', '1',
        'mousemove', '--sync', String(body.x2), String(body.y2),
        'mouseup', '1',
      ]);
      return { ok: true };
    case 'scroll': {
      const btn = body.direction === 'up' ? '4' : '5';
      const args = [];
      if (body.x != null && body.y != null) args.push('mousemove', '--sync', String(body.x), String(body.y));
      args.push('click', '--repeat', String(body.amount || 3), btn);
      await runTool('xdotool', args);
      return { ok: true };
    }
    case 'type':
      await runTool('xdotool', ['type', '--clearmodifiers', '--delay', String(body.delay ?? 12), '--', String(body.text ?? '')]);
      return { ok: true };
    case 'key':
      await runTool('xdotool', ['key', '--clearmodifiers', String(body.keys)]);
      return { ok: true };
    case 'windows':
      if (hasCommand('wmctrl')) return { ok: true, windows: await runTool('wmctrl', ['-lpG']) };
      return { ok: true, windows: await runTool('xdotool', ['search', '--onlyvisible', '--name', '.']) };
    case 'focus':
      if (hasCommand('wmctrl')) {
        await runTool('wmctrl', ['-ia', String(body.windowId)]);
      } else {
        await runTool('xdotool', ['windowactivate', String(body.windowId)]);
      }
      return { ok: true };
    case 'screen_size':
      return { ok: true, size: await runTool('xdotool', ['getdisplaygeometry']) };
    default:
      throw new Error(`Action gui tidak dikenal: ${action}`);
  }
}

// --- 4. SCREENSHOT (X11: maim/scrot/import | Wayland: grim/spectacle/gnome-screenshot) ---
function detectScreenshotTool() {
  if (IS_WAYLAND) {
    if (hasCommand('grim')) return 'grim';
    if (hasCommand('spectacle')) return 'spectacle';
    if (hasCommand('gnome-screenshot')) return 'gnome-screenshot';
    return null;
  }
  if (hasCommand('maim')) return 'maim';
  if (hasCommand('scrot')) return 'scrot';
  if (hasCommand('import')) return 'import';
  return null;
}

function takeScreenshot(body = {}) {
  return new Promise((resolve, reject) => {
    const tool = detectScreenshotTool();
    if (!tool) {
      return reject(new Error(IS_WAYLAND
        ? `Tool screenshot Wayland belum terpasang (grim/spectacle/gnome-screenshot). Jalankan: ${installHint('grim')}`
        : `Tool screenshot X11 belum terpasang (maim/scrot). Jalankan: ${installHint('maim')}`));
    }

    const fmt = body.format === 'png' ? 'png' : 'jpg';
    let mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
    let bin = tool;
    let args = [];
    let tmpFile = null;

    if (tool === 'grim') {
      args = ['-t', fmt === 'png' ? 'png' : 'jpeg'];
      if (fmt === 'jpg') {
        const rawQ = Number(body.quality) || 7;
        const grimQ = rawQ <= 10 ? Math.min(100, Math.max(10, rawQ * 10)) : Math.min(100, Math.max(1, rawQ));
        args.push('-q', String(grimQ));
      }
      if (body.geometry) args.push('-g', String(body.geometry));
      args.push('-');
    } else if (tool === 'spectacle') {
      tmpFile = path.join(os.tmpdir(), `god-shot-${crypto.randomBytes(4).toString('hex')}.${fmt}`);
      args = ['-b', '-n', '-f', '-o', tmpFile];
    } else if (tool === 'gnome-screenshot') {
      mime = 'image/png';
      tmpFile = path.join(os.tmpdir(), `god-shot-${crypto.randomBytes(4).toString('hex')}.png`);
      args = ['-f', tmpFile];
    } else if (tool === 'maim') {
      args = [`--format=${fmt}`];
      if (fmt === 'jpg') {
        const q = Math.min(10, Math.max(1, Number(body.quality) || 7));
        args.push(`--quality=${q}`);
      }
      if (body.geometry) args.push('-g', String(body.geometry));
      if (body.windowId) args.push('-i', String(body.windowId));
      if (body.hideCursor) args.push('-u');
    } else if (tool === 'scrot') {
      tmpFile = path.join(os.tmpdir(), `god-shot-${crypto.randomBytes(4).toString('hex')}.${fmt}`);
      if (fmt === 'jpg') {
        const rawQ = Number(body.quality) || 7;
        const scrotQ = rawQ <= 10 ? Math.min(100, Math.max(10, rawQ * 10)) : Math.min(100, Math.max(1, rawQ));
        args.push('-q', String(scrotQ));
      }
      args.push(tmpFile);
    } else if (tool === 'import') {
      tmpFile = path.join(os.tmpdir(), `god-shot-${crypto.randomBytes(4).toString('hex')}.${fmt}`);
      args = ['-window', body.windowId ? String(body.windowId) : 'root', tmpFile];
    }

    const child = spawn(bin, args, { detached: true, env: baseEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    const entry = { child, aborted: false };
    activeProcs.add(entry);

    const chunks = [];
    let errText = '';
    let timedOut = false;
    if (!tmpFile) child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => { errText += d.toString('utf8'); });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child.pid, 'SIGKILL');
    }, 15_000);

    const cleanup = () => {
      activeProcs.delete(entry);
      clearTimeout(timer);
    };

    child.on('error', (err) => {
      cleanup();
      if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch {} }
      reject(err);
    });

    child.on('close', (code) => {
      cleanup();
      if (entry.aborted) {
        if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch {} }
        return reject(new Error('Dihentikan pengguna (ABORT)'));
      }
      if (timedOut) {
        if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch {} }
        return reject(new Error(`${bin} timeout setelah 15 detik`));
      }
      if (code !== 0) {
        if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch {} }
        return reject(new Error(errText.trim() || `${bin} exit ${code}`));
      }
      try {
        const buf = tmpFile ? fs.readFileSync(tmpFile) : Buffer.concat(chunks);
        if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch {} }
        resolve({ ok: true, tool, mime, bytes: buf.length, base64: buf.toString('base64') });
      } catch (err) {
        reject(err);
      }
    });
  });
}

// --- HTTP SERVER ---
function sendJson(res, status, data, origin) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Pairing-Code',
  };
  if (origin && (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://'))) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('error', fail);
    req.on('data', (chunk) => {
      if (settled) return;
      raw += chunk;
      if (raw.length > 10 * 1024 * 1024) {
        fail(new Error('Payload terlalu besar'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch { reject(new Error('JSON tidak valid')); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || '';
  if (req.method === 'OPTIONS') return sendJson(res, 204, {}, origin);

  if (origin && !origin.startsWith('chrome-extension://') && !origin.startsWith('moz-extension://')) {
    return sendJson(res, 403, { error: 'Origin ditolak' }, origin);
  }

  if (req.method === 'GET' && req.url === '/health') {
    return sendJson(res, 200, {
      status: 'online',
      version: '2.9.0',
      platform: 'linux',
      displayServer: DISPLAY_SERVER,
      shell: SHELL_BIN,
      display: IS_WAYLAND ? WAYLAND_DISPLAY : X11_DISPLAY,
      activeProcs: activeProcs.size,
      runningJobs: [...jobs.values()].filter((j) => j.running).length,
      capabilities: {
        shell: true,
        liveExec: true,
        fs: true,
        fsUndo: true,
        gui: IS_WAYLAND ? hasCommand('ydotool') : hasCommand('xdotool'),
        screenshot: Boolean(detectScreenshotTool()),
        screenshotTool: detectScreenshotTool(),
        clipboard: IS_WAYLAND ? hasCommand('wl-copy') : (hasCommand('xclip') || hasCommand('xsel')),
      },
    }, origin);
  }

  const token = (req.headers['x-pairing-code'] || '').toString().trim().toUpperCase();
  if (token !== PAIRING_CODE) {
    return sendJson(res, 401, { error: 'Pairing code salah' }, origin);
  }

  try {
    if (req.method === 'POST' && req.url === '/pair') {
      return sendJson(res, 200, { paired: true, version: '2.9.0', os: `${os.type()} ${os.release()}` }, origin);
    }

    if (req.method === 'POST' && req.url === '/abort') {
      const killed = abortAll();
      return sendJson(res, 200, { ok: true, aborted: killed }, origin);
    }

    if (req.method === 'POST' && req.url === '/execute') {
      const { command, cwd, timeoutMs, background } = await readBody(req);
      if (!command || typeof command !== 'string') {
        return sendJson(res, 400, { error: 'Field command wajib diisi' }, origin);
      }
      log(`[EXEC${background ? ':BG' : ''}] (${cwd || '~'}) $ ${command}`);
      const result = await runCommand(command, cwd, timeoutMs ?? DEFAULT_TIMEOUT_MS, Boolean(background));
      return sendJson(res, 200, result, origin);
    }

    if (req.method === 'POST' && req.url === '/fs') {
      const body = await readBody(req);
      log(`[FS:${body.action}] ${body.path}`);
      return sendJson(res, 200, handleFs(body), origin);
    }

    if (req.method === 'GET' && req.url === '/fs/backups') {
      const list = fsBackups.map(({ backupPath, ...rest }) => rest);
      return sendJson(res, 200, { ok: true, backups: list }, origin);
    }

    if (req.method === 'POST' && req.url === '/fs/undo') {
      const body = await readBody(req);
      log(`[FS:UNDO]`, JSON.stringify(body));
      return sendJson(res, 200, handleFsUndo(body), origin);
    }

    if (req.method === 'POST' && req.url === '/gui') {
      const body = await readBody(req);
      log(`[GUI:${body.action}]`, JSON.stringify(body));
      return sendJson(res, 200, await handleGui(body), origin);
    }

    if (req.method === 'POST' && req.url === '/screenshot') {
      const body = await readBody(req);
      log('[SCREENSHOT]');
      return sendJson(res, 200, await takeScreenshot(body), origin);
    }

    if (req.method === 'POST' && req.url === '/clipboard') {
      const body = await readBody(req);
      log(`[CLIPBOARD:${body.action || 'read'}]`);
      return sendJson(res, 200, await handleClipboard(body), origin);
    }

    if (req.method === 'GET' && req.url === '/jobs') {
      const list = [...jobs.values()].map((j) => {
        let tail = '';
        try { tail = fs.readFileSync(j.logFile, 'utf8').slice(-2000); } catch {}
        return { ...j, tail };
      });
      return sendJson(res, 200, { ok: true, jobs: list }, origin);
    }

    if (req.method === 'GET' && req.url === '/exec/live') {
      const runningJobs = [...jobs.values()].filter((j) => j.running).length;
      return sendJson(res, 200, { ok: true, execs: [...liveExecs.values()], runningJobs }, origin);
    }

    if (req.method === 'POST' && req.url === '/jobs/kill') {
      const { jobId } = await readBody(req);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: 'Job tidak ditemukan' }, origin);
      killProcessGroup(job.pid, 'SIGTERM');
      job.running = false;
      return sendJson(res, 200, { ok: true, killed: jobId }, origin);
    }

    if (req.method === 'POST' && req.url === '/jobs/clear') {
      let cleared = 0;
      for (const [id, job] of jobs.entries()) {
        if (!job.running) {
          try { fs.unlinkSync(job.logFile); } catch {}
          jobs.delete(id);
          cleared += 1;
        }
      }
      return sendJson(res, 200, { ok: true, cleared }, origin);
    }

    return sendJson(res, 404, { error: 'Endpoint tidak ditemukan' }, origin);
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: err.message }, origin);
  }
});

server.listen(PORT, HOST, () => {
  const copied = copyToClipboard(PAIRING_CODE);
  console.log('===============================================');
  console.log('  Gemini on Duty v2.9 — Guarded Linux Agent');
  console.log('===============================================');
  console.log(`Server       : http://${HOST}:${PORT}`);
  console.log(`Display      : ${DISPLAY_SERVER.toUpperCase()} (${IS_WAYLAND ? WAYLAND_DISPLAY : X11_DISPLAY})`);
  console.log(`Pairing Code : ${PAIRING_CODE} ${copied ? '(tersalin ke clipboard)' : ''}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`[SHUTDOWN] Menerima ${signal}, membersihkan proses aktif...`);
  abortAll();
  const forceTimer = setTimeout(() => {
    log('[SHUTDOWN] Paksa keluar setelah timeout.');
    process.exit(0);
  }, 3000);
  forceTimer.unref();
  server.close(() => {
    clearTimeout(forceTimer);
    log('[SHUTDOWN] Server berhenti dengan rapi.');
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));