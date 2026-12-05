(() => {
  const STYLE_ID = 'god-v2-style';
  const HUD_ID = 'god-v2-hud';
  let maxAutoSteps = 12;

  let autoPilot = false;
  let autoSteps = 0;
  let busy = false;
  let abortEpoch = 0;
  let lastEscAt = 0;
  let activeAbortCallback = null;
  const EXEC_STORAGE_KEY = 'god_executed_hashes_v2';
  const HISTORY_STORAGE_KEY = 'god_action_history_v1';
  const MAX_HISTORY_ITEMS = 15;
  let actionHistory = (() => {
    try {
      const raw = sessionStorage.getItem(HISTORY_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  })();

  function persistHistory() {
    try {
      sessionStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(actionHistory));
    } catch {}
  }

  function recordHistory(label, status, detail = '', extra = {}) {
    const time = new Date().toTimeString().slice(0, 8);
    const entry = { time, label, status, detail: String(detail || '').slice(0, 120) };
    if (Array.isArray(extra.backupIds) && extra.backupIds.length > 0) {
      entry.backupIds = extra.backupIds;
      entry.undone = false;
    }
    actionHistory.unshift(entry);
    if (actionHistory.length > MAX_HISTORY_ITEMS) actionHistory = actionHistory.slice(0, MAX_HISTORY_ITEMS);
    persistHistory();
    document.getElementById(HUD_ID)?._renderHistory?.();
  }

  function summarizeActions(actions) {
    if (!Array.isArray(actions) || actions.length === 0) return 'agent';
    const names = actions.slice(0, 3).map((a) => (a.action ? `${a.type}:${a.action}` : a.type));
    return actions.length > 3 ? `${names.join(', ')} +${actions.length - 3}` : names.join(', ');
  }
  const executedHashes = new Set(
    (() => {
      try {
        const raw = sessionStorage.getItem(EXEC_STORAGE_KEY);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    })()
  );

  function markExecuted(hash) {
    executedHashes.add(hash);
    try {
      const arr = [...executedHashes].slice(-200);
      sessionStorage.setItem(EXEC_STORAGE_KEY, JSON.stringify(arr));
    } catch {}
  }

  // Aturan rem otomatis untuk Hybrid Auto-Pilot
  const SHELL_DANGER_RULES = [
    { re: /\b(sudo|su|doas|pkexec)\b/, label: 'Hak akses root (sudo/su/doas)' },
    { re: /\brm\s+[^\n]*(-[a-zA-Z]*[rf]|--recursive|--force|--no-preserve-root)|\b(shred|wipefs)\b/, label: 'Hapus paksa file/folder (rm -rf / shred)' },
    { re: /\b(mkfs(\.\w+)?|fdisk|parted|cfdisk|dd|mount|umount)\b|>\s*\/dev\//, label: 'Operasi disk/partisi/device' },
    { re: /\b(shutdown|reboot|poweroff|halt|systemctl|killall|pkill)\b/, label: 'Kontrol sistem/service/kill proses' },
    { re: /\b(pacman|paru|yay|apt|apt-get|dpkg|dnf|yum|zypper|apk|flatpak|snap)\b/, label: 'Manajemen paket sistem (pacman/apt/dnf/dll)' },
    { re: /\b(chmod|chown)\s+[^\n]*-R\b/, label: 'Ubah izin/kepemilikan rekursif' },
    { re: /\|\s*(ba|z|fi)?sh\b/, label: 'Eksekusi skrip via pipe ke shell' },
  ];

  const SENSITIVE_PATH_RE = /(\.ssh|\.gnupg|\.bashrc|\.zshrc|\.profile|\.config\/(systemd|fish|autostart|gemini-on-duty))/i;
  let customBlockMatchers = [];
  let customAllowMatchers = [];

  function parseCustomPatterns(rawText) {
    return String(rawText || '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => {
        const rxMatch = line.match(/^\/(.+)\/([gimsuy]*)$/);
        if (rxMatch) {
          try {
            return { raw: line, test: (txt) => new RegExp(rxMatch[1], rxMatch[2]).test(txt) };
          } catch {}
        }
        const lower = line.toLowerCase();
        return { raw: line, test: (txt) => txt.toLowerCase().includes(lower) };
      });
  }

  function isAllowedByCustomRule(text) {
    return customAllowMatchers.some((m) => m.test(text));
  }

  function getRiskReasons(actions) {
    const reasons = new Set();
    for (const step of actions) {
      if (step.type === 'fs') {
        const p = String(step.path || '');
        if (isAllowedByCustomRule(p)) continue;
        if (step.action === 'delete') {
          reasons.add(`Hapus file/folder: ${p}`);
        }
        if (['write', 'append', 'patch'].includes(step.action)) {
          if (p.includes('..')) reasons.add(`Path mengandung '..': ${p}`);
          if (p.startsWith('/') && !p.startsWith('/home/') && !p.startsWith('/tmp/')) {
            reasons.add(`Menulis di luar $HOME: ${p}`);
          }
          if (SENSITIVE_PATH_RE.test(p)) {
            reasons.add(`Mengubah file konfigurasi/kredensial sensitif: ${p}`);
          }
        }
        for (const m of customBlockMatchers) {
          if (m.test(p)) reasons.add(`Custom Guard: ${m.raw}`);
        }
      }
      if (step.type === 'exec') {
        const cmd = String(step.command || '');
        if (isAllowedByCustomRule(cmd)) continue;
        for (const rule of SHELL_DANGER_RULES) {
          if (rule.re.test(cmd)) reasons.add(rule.label);
        }
        for (const m of customBlockMatchers) {
          if (m.test(cmd)) reasons.add(`Custom Guard: ${m.raw}`);
        }
      }
    }
    return [...reasons];
  }

  function hashText(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .god-bar {
        display: flex; align-items: center; gap: 8px; margin: 6px 0 10px;
        font-family: system-ui, -apple-system, sans-serif; font-size: 12px; flex-wrap: wrap;
      }
      .god-btn {
        padding: 4px 10px; border-radius: 6px; border: 1px solid #3f3f46;
        background: #18181b; color: #e4e4e7; cursor: pointer; font-size: 12px;
        transition: background 0.12s ease, opacity 0.12s ease, transform 0.08s ease;
      }
      .god-btn:active { transform: scale(0.97); }
      .god-btn:hover { background: #27272a; }
      .god-btn.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
      .god-btn.primary:hover { background: #1d4ed8; }
      .god-btn.warn { background: #b45309; border-color: #d97706; color: #fff; }
      .god-btn.warn:hover { background: #92400e; }
      .god-btn.danger { background: #dc2626; border-color: #ef4444; color: #fff; font-weight: 600; }
      .god-btn.danger:hover { background: #b91c1c; }
      .god-panel {
        margin: 6px 0 12px; padding: 10px; border-radius: 8px;
        border: 1px solid #3f3f46; background: #141417; color: #e4e4e7;
        font-family: system-ui, -apple-system, sans-serif; font-size: 12px;
      }
      .god-guard {
        margin: 6px 0 12px; padding: 10px 12px; border-radius: 8px;
        border: 1px solid #d97706; background: rgba(120, 53, 15, 0.28); color: #fde68a;
        font-family: system-ui, -apple-system, sans-serif; font-size: 12px;
      }
      .god-guard ul { margin: 6px 0 10px 18px; padding: 0; }
      .god-guard li { margin: 2px 0; }
      .god-textarea {
        width: 100%; min-height: 54px; padding: 8px; margin: 6px 0 8px;
        border-radius: 6px; border: 1px solid #3f3f46; background: #09090b;
        color: #f4f4f5; font-family: ui-monospace, monospace; font-size: 12px;
        resize: vertical; box-sizing: border-box;
      }
      .god-out {
        margin-top: 8px; padding: 8px; border-radius: 6px; background: #09090b;
        border: 1px solid #27272a; font-family: ui-monospace, monospace;
        font-size: 11.5px; white-space: pre-wrap; max-height: 240px; overflow: auto;
      }
      .god-meta { color: #a1a1aa; font-size: 11px; }
      #${HUD_ID} {
        position: fixed; right: 16px; bottom: 16px; z-index: 99999;
        display: flex; align-items: center; gap: 6px; padding: 6px 8px;
        border-radius: 10px; background: rgba(17, 17, 20, 0.94);
        border: 1px solid #2e2e36; backdrop-filter: blur(8px);
        font-family: system-ui, -apple-system, sans-serif; font-size: 11.5px; color: #e4e4e7;
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
        user-select: none;
        transition: opacity 0.15s ease;
      }
      .god-hud-drag {
        cursor: move; display: flex; align-items: center; padding: 0 4px 0 2px;
        color: #71717a; font-weight: bold; font-size: 14px;
      }
      .god-hud-drag:hover { color: #a1a1aa; }
      .god-hud-minimize-btn {
        background: none; border: none; color: #71717a; cursor: pointer;
        font-size: 12px; padding: 2px 6px; border-radius: 4px; display: flex; align-items: center;
      }
      .god-hud-minimize-btn:hover { background: #27272a; color: #e4e4e7; }
      .god-hud-full-content {
        display: flex; align-items: center; gap: 6px;
      }
      .god-hud-collapsed-content {
        display: none; align-items: center; gap: 6px; font-weight: bold; cursor: pointer;
      }
      #${HUD_ID}.minimized .god-hud-full-content { display: none; }
      #${HUD_ID}.minimized .god-hud-collapsed-content { display: flex; }
      #${HUD_ID}.minimized { padding: 4px 8px; border-radius: 20px; }
      .god-history-popover {
        position: fixed; right: 16px; bottom: 60px; z-index: 99999;
        width: 310px; max-height: 280px; display: none; flex-direction: column;
        border-radius: 10px; background: rgba(17, 17, 20, 0.96);
        border: 1px solid #2e2e36; backdrop-filter: blur(8px);
        font-family: system-ui, -apple-system, sans-serif; font-size: 11.5px; color: #e4e4e7;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5); overflow: hidden;
      }
      .god-history-popover.open { display: flex; }
      .god-history-head {
        display: flex; align-items: center; justify-content: space-between;
        padding: 7px 10px; border-bottom: 1px solid #27272a; font-weight: 600;
      }
      .god-history-list { overflow-y: auto; padding: 6px 8px; display: flex; flex-direction: column; gap: 5px; }
      .god-history-item {
        padding: 5px 7px; border-radius: 6px; background: #18181b; border: 1px solid #27272a;
        display: flex; flex-direction: column; gap: 2px;
      }
      .god-history-row { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
      .god-history-label { font-family: ui-monospace, monospace; font-size: 11px; color: #f4f4f5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .god-history-time { color: #71717a; font-size: 10px; flex-shrink: 0; }
      .god-history-detail { color: #a1a1aa; font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .god-history-actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; margin-top: 3px; }
      .god-history-undo {
        padding: 1px 7px; border-radius: 4px; border: 1px solid #3f3f46;
        background: #27272a; color: #fde68a; cursor: pointer; font-size: 10px; font-weight: 600;
      }
      .god-history-undo:hover { background: #3f3f46; }
      .god-history-undo:disabled { opacity: 0.5; cursor: default; }
      .god-history-undone { color: #86efac; font-size: 10px; font-weight: 600; }
      .god-history-item.ok { border-left: 3px solid #22c55e; }
      .god-history-item.err { border-left: 3px solid #ef4444; }
      .god-history-item.abort { border-left: 3px solid #f59e0b; }
      .god-diff-wrap {
        margin: 8px 0 10px; display: flex; flex-direction: column; gap: 6px;
        max-height: 280px; overflow-y: auto;
      }
      .god-diff-card {
        border-radius: 6px; border: 1px solid #2e2e36; background: #0c0c0f;
        overflow: hidden; font-family: ui-monospace, monospace; font-size: 11px;
      }
      .god-diff-head {
        display: flex; align-items: center; justify-content: space-between; gap: 8px;
        padding: 4px 8px; background: #18181b; border-bottom: 1px solid #27272a; color: #e4e4e7;
      }
      .god-diff-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .god-diff-badge {
        font-size: 9.5px; font-weight: 700; padding: 1px 6px; border-radius: 4px;
        text-transform: uppercase; flex-shrink: 0;
      }
      .god-diff-badge.patch { background: #1e3a8a; color: #93c5fd; }
      .god-diff-badge.write { background: #14532d; color: #86efac; }
      .god-diff-badge.delete { background: #7f1d1d; color: #fca5a5; }
      .god-diff-badge.exec { background: #3f3f46; color: #e4e4e7; }
      .god-diff-body {
        margin: 0; padding: 6px 8px; white-space: pre-wrap; word-break: break-word;
        line-height: 1.4; max-height: 160px; overflow-y: auto;
      }
      .god-diff-line { display: block; padding: 0 4px; border-radius: 2px; }
      .god-diff-line.del { background: rgba(239, 68, 68, 0.16); color: #fca5a5; }
      .god-diff-line.add { background: rgba(34, 197, 94, 0.15); color: #86efac; }
      .god-diff-line.cmd { color: #fde68a; }
      .god-diff-line.meta { color: #71717a; font-style: italic; }
      #${HUD_ID} .god-meta {
        max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        font-family: ui-monospace, monospace; font-size: 11px;
      }
      .god-jobs-popover {
        position: fixed; right: 16px; bottom: 60px; z-index: 99999;
        width: 340px; max-height: 320px; display: none; flex-direction: column;
        border-radius: 10px; background: rgba(17, 17, 20, 0.96);
        border: 1px solid #2e2e36; backdrop-filter: blur(8px);
        font-family: system-ui, -apple-system, sans-serif; font-size: 11.5px; color: #e4e4e7;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.5); overflow: hidden;
      }
      .god-jobs-popover.open { display: flex; }
      .god-jobs-head-btns { display: flex; gap: 4px; align-items: center; }
      .god-job-card {
        padding: 6px 8px; border-radius: 6px; background: #18181b; border: 1px solid #27272a;
        display: flex; flex-direction: column; gap: 4px;
      }
      .god-job-card.running { border-left: 3px solid #3b82f6; }
      .god-job-card.live { border-left: 3px solid #22c55e; }
      .god-job-card.done { border-left: 3px solid #52525b; }
      .god-job-cmd {
        font-family: ui-monospace, monospace; font-size: 11px; color: #f4f4f5;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      }
      .god-job-tail {
        margin: 0; padding: 5px 6px; border-radius: 4px; background: #09090b;
        border: 1px solid #27272a; color: #a1a1aa; font-family: ui-monospace, monospace;
        font-size: 10.5px; white-space: pre-wrap; word-break: break-word;
        max-height: 84px; overflow-y: auto;
      }
      .god-btn.jobs-active { border-color: #2563eb; color: #93c5fd; }
    `;
    document.head.appendChild(style);
  }

  function getEditor() {
    return (
      document.querySelector('rich-textarea [contenteditable="true"]') ||
      document.querySelector('.ql-editor[contenteditable="true"]') ||
      document.querySelector('div[contenteditable="true"][role="textbox"]')
    );
  }

  function insertTextIntoGemini(text) {
    const editor = getEditor();
    if (!editor) {
      navigator.clipboard?.writeText(text);
      return false;
    }
    editor.focus();
    const ok = document.execCommand('insertText', false, text);
    if (!ok) {
      editor.textContent = text;
      editor.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
    return true;
  }

  function base64ToFile(base64, filename = 'desktop.jpg', mime = 'image/jpeg') {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], filename, { type: mime });
  }

  async function attachScreenshotToGemini(base64, mime = 'image/jpeg') {
    const editor = getEditor();
    if (!editor || !base64) return false;
    const ext = mime === 'image/png' ? 'png' : 'jpg';
    const file = base64ToFile(base64, `screen-${Date.now()}.${ext}`, mime);
    const dt = new DataTransfer();
    dt.items.add(file);

    editor.focus();
    const pasteEvent = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    editor.dispatchEvent(pasteEvent);
    return true;
  }

  function countAttachments() {
    const area = getEditor()?.closest('input-area-v2, .input-area, form') || document;
    return area.querySelectorAll('img[src^="blob:"], img[src^="data:"], .file-preview, [data-test-id*="image-preview"], [aria-label*="Remove file" i], [aria-label*="Hapus file" i]').length;
  }

  function waitForCondition(predicate, timeoutMs = 1000, intervalMs = 50) {
    return new Promise((resolve) => {
      if (predicate()) return resolve(true);
      const start = Date.now();
      const id = setInterval(() => {
        if (predicate()) {
          clearInterval(id);
          resolve(true);
        } else if (Date.now() - start >= timeoutMs) {
          clearInterval(id);
          resolve(false);
        }
      }, intervalMs);
    });
  }

  function isGeminiGenerating() {
    return Boolean(
      document.querySelector('button[aria-label*="Stop" i]') ||
      document.querySelector('button[aria-label*="Berhenti" i]') ||
      document.querySelector('mat-icon[fonticon="stop"]')
    );
  }

  function findEnabledSendButton() {
    const root = getEditor()?.closest('input-area-v2, .input-area, form') || document;
    const selectors = [
      'button.send-button',
      'button[aria-label*="Kirim pesan" i]',
      'button[aria-label*="Send message" i]',
      'button[aria-label*="Kirim" i]',
      'button[aria-label*="Send" i]',
      'button:has(mat-icon[fonticon="send"])',
      'button:has(mat-icon[data-mat-icon-name="send"])',
    ];
    for (const sel of selectors) {
      let btn = null;
      try { btn = root.querySelector(sel) || document.querySelector(sel); } catch {}
      if (
        btn &&
        btn.offsetParent !== null &&
        !btn.disabled &&
        btn.getAttribute('aria-disabled') !== 'true'
      ) {
        return btn;
      }
    }
    return null;
  }

  function clickSendButton() {
    const btn = findEnabledSendButton();
    if (!btn) return false;
    btn.click();
    return true;
  }

  async function submitGeminiPrompt(myEpoch) {
    refreshHud('📤 Mengirim...');
    for (let attempt = 0; attempt < 5; attempt++) {
      if (myEpoch !== abortEpoch) return false;
      await waitForCondition(() => Boolean(findEnabledSendButton()), 600, 50);
      if (myEpoch !== abortEpoch) return false;

      const clicked = clickSendButton();
      if (!clicked) {
        const editor = getEditor();
        if (editor) {
          editor.focus();
          editor.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
          }));
        }
      }

      const sent = await waitForCondition(() => {
        const ed = getEditor();
        return isGeminiGenerating() || !ed || ed.innerText.trim().length === 0;
      }, 450, 50);

      if (sent) {
        refreshHud('');
        return true;
      }
    }
    refreshHud('');
    return false;
  }

  function parseGodPayload(text) {
    const trimmed = text.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && obj.god === true && Array.isArray(obj.actions) && obj.actions.length > 0) {
        return obj;
      }
    } catch {}
    return null;
  }

  function isInsideUserMessage(el) {
    return Boolean(el.closest('user-query, .user-query, [data-message-author-role="user"]'));
  }

  function isInLatestModelResponse(el) {
    const responses = document.querySelectorAll('model-response, [data-message-author-role="model"]');
    if (responses.length === 0) return true;
    return responses[responses.length - 1].contains(el);
  }

  function refreshHud(note = '') {
    document.getElementById(HUD_ID)?._refresh?.(note);
  }

  let contextInvalidated = false;
  let domObserver = null;

  function isContextValid() {
    try {
      return !contextInvalidated && Boolean(chrome?.runtime?.id);
    } catch {
      return false;
    }
  }

  function handleContextInvalidated() {
    if (contextInvalidated) return;
    contextInvalidated = true;
    busy = false;
    autoPilot = false;
    autoSteps = 0;
    try { domObserver?.disconnect(); } catch {}
    const hud = document.getElementById(HUD_ID);
    if (hud) {
      hud.innerHTML = '';
      const reloadBtn = document.createElement('button');
      reloadBtn.type = 'button';
      reloadBtn.className = 'god-btn danger';
      reloadBtn.textContent = '🔄 Reload tab (ekstensi diperbarui)';
      reloadBtn.addEventListener('click', () => location.reload());
      hud.appendChild(reloadBtn);
    }
  }

  function safeSendMessage(payload, callback) {
    if (!isContextValid()) {
      handleContextInvalidated();
      callback?.({ ok: false, error: 'Ekstensi di-reload — silakan refresh tab.' });
      return false;
    }
    try {
      chrome.runtime.sendMessage(payload, (res) => {
        let lastErr = null;
        try { lastErr = chrome.runtime?.lastError; } catch {}
        if (lastErr && /Extension context invalidated/i.test(lastErr.message || '')) {
          handleContextInvalidated();
          callback?.({ ok: false, error: 'Ekstensi di-reload — silakan refresh tab.' });
          return;
        }
        callback?.(res);
      });
      return true;
    } catch (err) {
      if (!isContextValid() || /Extension context invalidated/i.test(String(err?.message || err))) {
        handleContextInvalidated();
        callback?.({ ok: false, error: 'Ekstensi di-reload — silakan refresh tab.' });
      } else {
        callback?.({ ok: false, error: err?.message || 'Gagal menghubungi ekstensi' });
      }
      return false;
    }
  }

  const GUARD_TITLE_PREFIX = '[⚠️ Butuh Izin] ';

  function setGuardTitle(active, force = false) {
    if (active) {
      if (!document.title.startsWith(GUARD_TITLE_PREFIX)) {
        document.title = GUARD_TITLE_PREFIX + document.title;
      }
    } else if (force || !document.querySelector('.god-guard')) {
      if (document.title.startsWith(GUARD_TITLE_PREFIX)) {
        document.title = document.title.slice(GUARD_TITLE_PREFIX.length);
      }
    }
  }

  function triggerAbort(source = 'STOP') {
    abortEpoch += 1;
    busy = false;
    stopLiveExecPolling();
    autoPilot = false;
    autoSteps = 0;
    if (activeAbortCallback) {
      const cb = activeAbortCallback;
      activeAbortCallback = null;
      cb();
    }
    document.querySelectorAll('.god-guard').forEach((el) => el.remove());
    setGuardTitle(false, true);
    refreshHud(`🛑 ${source}...`);
    safeSendMessage({ type: 'ABORT' }, (res) => {
      const n = res?.data?.aborted ?? 0;
      refreshHud(n > 0 ? `🛑 Killed (${n})` : '🛑 Dihentikan');
      setTimeout(() => refreshHud(''), 2500);
    });
  }

  function createHud() {
    if (document.getElementById(HUD_ID)) return;
    const hud = document.createElement('div');
    hud.id = HUD_ID;

    // Restore position
    const savedPos = localStorage.getItem('god_hud_pos');
    if (savedPos) {
      try {
        const { left, top, right, bottom } = JSON.parse(savedPos);
        if (left !== undefined) hud.style.left = left;
        if (top !== undefined) hud.style.top = top;
        if (right !== undefined) hud.style.right = right;
        if (bottom !== undefined) hud.style.bottom = bottom;
        if (left !== undefined || top !== undefined) {
          hud.style.right = 'auto';
          hud.style.bottom = 'auto';
        }
      } catch {}
    }

    // Restore minimized state
    const isMinimized = localStorage.getItem('god_hud_minimized') === 'true';
    if (isMinimized) {
      hud.classList.add('minimized');
    }

    // Drag functionality
    const dragHandle = document.createElement('div');
    dragHandle.className = 'god-hud-drag';
    dragHandle.textContent = '⋮⋮';
    dragHandle.title = 'Geser HUD';

    let isDragging = false;
    let startX, startY, startLeft, startTop;

    dragHandle.addEventListener('mousedown', (e) => {
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = hud.getBoundingClientRect();
      startLeft = rect.left;
      startTop = rect.top;
      hud.style.left = `${startLeft}px`;
      hud.style.top = `${startTop}px`;
      hud.style.right = 'auto';
      hud.style.bottom = 'auto';
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
      e.preventDefault();
    });

    function onMouseMove(e) {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const newLeft = Math.max(0, Math.min(window.innerWidth - hud.offsetWidth, startLeft + dx));
      const newTop = Math.max(0, Math.min(window.innerHeight - hud.offsetHeight, startTop + dy));
      hud.style.left = `${newLeft}px`;
      hud.style.top = `${newTop}px`;
    }

    function onMouseUp() {
      if (!isDragging) return;
      isDragging = false;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      localStorage.setItem('god_hud_pos', JSON.stringify({
        left: hud.style.left,
        top: hud.style.top
      }));
    }

    const fullContent = document.createElement('div');
    fullContent.className = 'god-hud-full-content';

    const shotBtn = document.createElement('button');
    shotBtn.type = 'button';
    shotBtn.className = 'god-btn';
    shotBtn.textContent = '📸 Screen';

    const modeBtn = document.createElement('button');
    modeBtn.type = 'button';
    modeBtn.className = 'god-btn';

    const stopBtn = document.createElement('button');
    stopBtn.type = 'button';
    stopBtn.className = 'god-btn danger';
    stopBtn.title = 'Kill Switch: hentikan proses & matikan Auto-Pilot (atau tekan Esc 2x)';
    stopBtn.textContent = '🛑 STOP';

    const histBtn = document.createElement('button');
    histBtn.type = 'button';
    histBtn.className = 'god-btn';
    histBtn.textContent = '📜';
    histBtn.title = 'Riwayat Aksi (15 terakhir)';

    const noteEl = document.createElement('span');
    noteEl.className = 'god-meta';
    noteEl.style.display = 'none';

    const minimizeBtn = document.createElement('button');
    minimizeBtn.type = 'button';
    minimizeBtn.className = 'god-hud-minimize-btn';
    minimizeBtn.textContent = '_';
    minimizeBtn.title = 'Sembunyikan HUD';

    const histPopover = document.createElement('div');
    histPopover.className = 'god-history-popover';
    const histHead = document.createElement('div');
    histHead.className = 'god-history-head';
    const histTitle = document.createElement('span');
    histTitle.textContent = '📜 Riwayat Aksi';
    const histClear = document.createElement('button');
    histClear.type = 'button';
    histClear.className = 'god-btn';
    histClear.style.padding = '2px 7px';
    histClear.style.fontSize = '10.5px';
    histClear.textContent = 'Clear';
    histHead.append(histTitle, histClear);
    const histList = document.createElement('div');
    histList.className = 'god-history-list';
    histPopover.append(histHead, histList);
    document.body.appendChild(histPopover);

    const renderHistory = () => {
      histList.innerHTML = '';
      if (actionHistory.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'god-meta';
        empty.style.padding = '8px 4px';
        empty.textContent = 'Belum ada aksi di sesi ini.';
        histList.appendChild(empty);
        return;
      }
      for (const item of actionHistory) {
        const row = document.createElement('div');
        row.className = `god-history-item ${item.status}`;
        const top = document.createElement('div');
        top.className = 'god-history-row';
        const lbl = document.createElement('span');
        lbl.className = 'god-history-label';
        lbl.textContent = `${item.status === 'ok' ? '✔' : item.status === 'abort' ? '🛑' : '✖'} ${item.label}`;
        const tm = document.createElement('span');
        tm.className = 'god-history-time';
        tm.textContent = item.time;
        top.append(lbl, tm);
        row.appendChild(top);
        if (item.detail) {
          const det = document.createElement('div');
          det.className = 'god-history-detail';
          det.textContent = item.detail;
          row.appendChild(det);
        }
        if (Array.isArray(item.backupIds) && item.backupIds.length > 0) {
          const foot = document.createElement('div');
          foot.className = 'god-history-actions';
          if (item.undone) {
            const doneTag = document.createElement('span');
            doneTag.className = 'god-history-undone';
            doneTag.textContent = '↩ Sudah di-undo';
            foot.appendChild(doneTag);
          } else {
            const undoBtn = document.createElement('button');
            undoBtn.type = 'button';
            undoBtn.className = 'god-history-undo';
            const countLabel = item.backupIds.length > 1 ? ` (${item.backupIds.length})` : '';
            undoBtn.textContent = `↩ Undo${countLabel}`;
            undoBtn.title = 'Pulihkan file ke kondisi sebelum aksi ini';
            undoBtn.addEventListener('click', () => {
              undoBtn.disabled = true;
              undoBtn.textContent = '↩ Memulihkan...';
              safeSendMessage({ type: 'UNDO_BACKUP', backupIds: item.backupIds }, (res) => {
                if (res?.ok) {
                  item.undone = true;
                  persistHistory();
                  const n = res.data?.count || item.backupIds.length;
                  recordHistory('fs:undo', 'ok', `${n} perubahan dipulihkan`);
                  refreshHud(`↩ Undo (${n})`);
                  setTimeout(() => refreshHud(''), 2500);
                } else {
                  undoBtn.disabled = false;
                  undoBtn.textContent = `↩ Undo${countLabel}`;
                  recordHistory('fs:undo', 'err', res?.error || 'Undo gagal');
                  refreshHud('✖ Undo gagal');
                  setTimeout(() => refreshHud(''), 2500);
                }
              });
            });
            foot.appendChild(undoBtn);
          }
          row.appendChild(foot);
        }
        histList.appendChild(row);
      }
    };
    renderHistory();
    hud._renderHistory = renderHistory;

    const jobsBtn = document.createElement('button');
    jobsBtn.type = 'button';
    jobsBtn.className = 'god-btn';
    jobsBtn.textContent = '⚙️';
    jobsBtn.title = 'Live Exec & Background Jobs';

    const jobsPopover = document.createElement('div');
    jobsPopover.className = 'god-jobs-popover';
    const jobsHead = document.createElement('div');
    jobsHead.className = 'god-history-head';
    const jobsTitle = document.createElement('span');
    jobsTitle.textContent = '⚙️ Live Exec & Jobs';
    const jobsHeadBtns = document.createElement('div');
    jobsHeadBtns.className = 'god-jobs-head-btns';
    const jobsRefreshBtn = document.createElement('button');
    jobsRefreshBtn.type = 'button';
    jobsRefreshBtn.className = 'god-btn';
    jobsRefreshBtn.style.padding = '2px 7px';
    jobsRefreshBtn.style.fontSize = '10.5px';
    jobsRefreshBtn.textContent = '↻';
    jobsRefreshBtn.title = 'Refresh daftar jobs';
    const jobsClearBtn = document.createElement('button');
    jobsClearBtn.type = 'button';
    jobsClearBtn.className = 'god-btn';
    jobsClearBtn.style.padding = '2px 7px';
    jobsClearBtn.style.fontSize = '10.5px';
    jobsClearBtn.textContent = 'Clear';
    jobsClearBtn.title = 'Bersihkan background jobs yang sudah selesai';
    jobsHeadBtns.append(jobsRefreshBtn, jobsClearBtn);
    jobsHead.append(jobsTitle, jobsHeadBtns);
    const jobsList = document.createElement('div');
    jobsList.className = 'god-history-list';
    jobsPopover.append(jobsHead, jobsList);
    document.body.appendChild(jobsPopover);

    let jobsPollTimer = null;

    const setJobsBadge = (runningCount) => {
      const n = Number(runningCount) || 0;
      jobsBtn.textContent = n > 0 ? `⚙️ ${n}` : '⚙️';
      jobsBtn.classList.toggle('jobs-active', n > 0);
    };
    hud._setJobsBadge = setJobsBadge;

    const refreshJobsBadge = () => {
      safeSendMessage({ type: 'GET_LIVE_EXEC' }, (res) => {
        if (res?.ok) setJobsBadge(res.data?.runningJobs || 0);
      });
    };
    hud._refreshJobsBadge = refreshJobsBadge;

    const renderJobsPanel = () => {
      safeSendMessage({ type: 'GET_LIVE_EXEC' }, (liveRes) => {
        safeSendMessage({ type: 'GET_JOBS' }, (jobsRes) => {
          jobsList.innerHTML = '';
          const execs = liveRes?.ok ? (liveRes.data?.execs || []) : [];
          const jobsArr = jobsRes?.ok ? (jobsRes.data?.jobs || []) : [];
          const runningCount = jobsArr.filter((j) => j.running).length;
          setJobsBadge(runningCount);

          if (!liveRes?.ok && !jobsRes?.ok) {
            const errEl = document.createElement('div');
            errEl.className = 'god-meta';
            errEl.style.padding = '8px 4px';
            errEl.textContent = liveRes?.error || jobsRes?.error || 'Companion server tidak merespons.';
            jobsList.appendChild(errEl);
            return;
          }

          if (execs.length === 0 && jobsArr.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'god-meta';
            empty.style.padding = '8px 4px';
            empty.textContent = 'Tidak ada proses exec atau background job.';
            jobsList.appendChild(empty);
            return;
          }

          for (const ex of execs) {
            const card = document.createElement('div');
            card.className = 'god-job-card live';
            const top = document.createElement('div');
            top.className = 'god-history-row';
            const cmd = document.createElement('span');
            cmd.className = 'god-job-cmd';
            cmd.textContent = `▶ ${ex.command}`;
            cmd.title = ex.command;
            const badge = document.createElement('span');
            badge.className = 'god-history-time';
            badge.style.color = '#4ade80';
            badge.textContent = `LIVE · PID ${ex.pid}`;
            top.append(cmd, badge);
            card.appendChild(top);
            if (ex.tail) {
              const pre = document.createElement('pre');
              pre.className = 'god-job-tail';
              pre.textContent = ex.tail.slice(-600);
              card.appendChild(pre);
              pre.scrollTop = pre.scrollHeight;
            }
            jobsList.appendChild(card);
          }

          for (const job of [...jobsArr].reverse()) {
            const card = document.createElement('div');
            card.className = `god-job-card ${job.running ? 'running' : 'done'}`;
            const top = document.createElement('div');
            top.className = 'god-history-row';
            const cmd = document.createElement('span');
            cmd.className = 'god-job-cmd';
            cmd.textContent = `${job.running ? '🟢' : '⚪'} [${job.jobId}] ${job.command}`;
            cmd.title = `${job.command} (${job.cwd})`;
            const meta = document.createElement('span');
            meta.className = 'god-history-time';
            meta.textContent = job.running ? `PID ${job.pid}` : `exit=${job.exitCode ?? '?'}`;
            const rightWrap = document.createElement('span');
            rightWrap.style.display = 'inline-flex';
            rightWrap.style.alignItems = 'center';
            rightWrap.style.gap = '6px';
            rightWrap.style.flexShrink = '0';
            rightWrap.appendChild(meta);
            if (job.running) {
              const killBtn = document.createElement('button');
              killBtn.type = 'button';
              killBtn.className = 'god-history-undo';
              killBtn.style.color = '#fca5a5';
              killBtn.textContent = '🛑 Kill';
              killBtn.addEventListener('click', () => {
                killBtn.disabled = true;
                killBtn.textContent = 'Stopping...';
                safeSendMessage({ type: 'KILL_JOB', jobId: job.jobId }, () => renderJobsPanel());
              });
              rightWrap.appendChild(killBtn);
            }
            top.append(cmd, rightWrap);
            card.appendChild(top);

            if (job.tail) {
              const pre = document.createElement('pre');
              pre.className = 'god-job-tail';
              pre.textContent = job.tail.slice(-600);
              card.appendChild(pre);
              pre.scrollTop = pre.scrollHeight;
            }
            jobsList.appendChild(card);
          }
        });
      });
    };

    const closeJobsPopover = () => {
      jobsPopover.classList.remove('open');
      if (jobsPollTimer) {
        clearInterval(jobsPollTimer);
        jobsPollTimer = null;
      }
    };

    const positionPopover = (pop) => {
      const rect = hud.getBoundingClientRect();
      pop.style.right = `${Math.max(12, window.innerWidth - rect.right)}px`;
      pop.style.bottom = `${Math.max(12, window.innerHeight - rect.top + 8)}px`;
    };

    histBtn.addEventListener('click', () => {
      closeJobsPopover();
      positionPopover(histPopover);
      histPopover.classList.toggle('open');
      renderHistory();
    });

    jobsBtn.addEventListener('click', () => {
      histPopover.classList.remove('open');
      if (jobsPopover.classList.contains('open')) {
        closeJobsPopover();
        return;
      }
      positionPopover(jobsPopover);
      jobsPopover.classList.add('open');
      renderJobsPanel();
      jobsPollTimer = setInterval(renderJobsPanel, 2000);
    });

    jobsRefreshBtn.addEventListener('click', () => renderJobsPanel());

    jobsClearBtn.addEventListener('click', () => {
      safeSendMessage({ type: 'CLEAR_JOBS' }, () => renderJobsPanel());
    });

    histClear.addEventListener('click', () => {
      actionHistory = [];
      try { sessionStorage.removeItem(HISTORY_STORAGE_KEY); } catch {}
      renderHistory();
    });

    minimizeBtn.addEventListener('click', () => {
      histPopover.classList.remove('open');
      closeJobsPopover();
      hud.classList.add('minimized');
      localStorage.setItem('god_hud_minimized', 'true');
    });

    fullContent.append(dragHandle, shotBtn, modeBtn, histBtn, jobsBtn, stopBtn, noteEl, minimizeBtn);

    // Collapsed/Minimized View
    const collapsedContent = document.createElement('div');
    collapsedContent.className = 'god-hud-collapsed-content';
    collapsedContent.title = 'Klik untuk menampilkan kembali HUD';

    const collapsedIcon = document.createElement('span');
    collapsedIcon.textContent = '⚡';
    const collapsedText = document.createElement('span');
    collapsedText.textContent = 'GoD';

    collapsedContent.append(collapsedIcon, collapsedText);
    collapsedContent.addEventListener('click', () => {
      hud.classList.remove('minimized');
      localStorage.setItem('god_hud_minimized', 'false');
    });

    hud.append(fullContent, collapsedContent);
    document.body.appendChild(hud);

    const clampHudToViewport = () => {
      if (!hud.style.left && !hud.style.top) return;
      const maxLeft = Math.max(0, window.innerWidth - hud.offsetWidth);
      const maxTop = Math.max(0, window.innerHeight - hud.offsetHeight);
      if (hud.style.left && hud.style.left !== 'auto') {
        const left = parseFloat(hud.style.left);
        if (Number.isFinite(left)) hud.style.left = `${Math.max(0, Math.min(maxLeft, left))}px`;
      }
      if (hud.style.top && hud.style.top !== 'auto') {
        const top = parseFloat(hud.style.top);
        if (Number.isFinite(top)) hud.style.top = `${Math.max(0, Math.min(maxTop, top))}px`;
      }
    };
    requestAnimationFrame(clampHudToViewport);
    window.addEventListener('resize', clampHudToViewport);

    const updateHud = (note = '') => {
      const activeStatus = autoPilot
        ? `⚡ (${autoSteps}/${maxAutoSteps})`
        : 'Manual';
      collapsedText.textContent = activeStatus;
      modeBtn.textContent = autoPilot
        ? `⚡ Hybrid (${autoSteps}/${maxAutoSteps})`
        : 'Manual';
      modeBtn.className = autoPilot ? 'god-btn primary' : 'god-btn';
      stopBtn.style.opacity = busy || autoPilot ? '1' : '0.65';
      if (note) {
        noteEl.textContent = note;
        noteEl.style.display = 'inline';
      } else {
        noteEl.style.display = 'none';
      }
    };

    shotBtn.addEventListener('click', () => {
      shotBtn.disabled = true;
      shotBtn.textContent = '📸 ...';
      safeSendMessage({ type: 'SCREENSHOT' }, async (res) => {
        shotBtn.disabled = false;
        shotBtn.textContent = '📸 Screen';
        if (res?.ok && res.data?.base64) {
          recordHistory('screenshot', 'ok', `${Math.round((res.data.bytes || 0) / 1024)} KB`);
          await attachScreenshotToGemini(res.data.base64, res.data.mime);
        } else {
          recordHistory('screenshot', 'err', res?.error || 'Server offline');
          alert(`Screenshot gagal: ${res?.error || 'Server offline'}`);
        }
      });
    });

    modeBtn.addEventListener('click', () => {
      autoPilot = !autoPilot;
      autoSteps = 0;
      safeSendMessage({ type: 'SET_AUTOPILOT', enabled: autoPilot });
      updateHud();
    });

    stopBtn.addEventListener('click', () => triggerAbort('STOP'));

    chrome.storage.onChanged.addListener((changes) => {
      let dirty = false;
      if (changes.autoPilot) {
        autoPilot = Boolean(changes.autoPilot.newValue);
        if (!autoPilot) autoSteps = 0;
        dirty = true;
      }
      if (changes.maxAutoSteps) {
        const n = Number(changes.maxAutoSteps.newValue);
        maxAutoSteps = Number.isFinite(n) ? Math.min(50, Math.max(1, Math.round(n))) : 12;
        dirty = true;
      }
      if (changes.guardBlockPatterns) {
        customBlockMatchers = parseCustomPatterns(changes.guardBlockPatterns.newValue);
      }
      if (changes.guardAllowPatterns) {
        customAllowMatchers = parseCustomPatterns(changes.guardAllowPatterns.newValue);
      }
      if (dirty) updateHud();
    });

    safeSendMessage({ type: 'GET_STATE' }, (res) => {
      if (res?.ok) {
        autoPilot = Boolean(res.data.autoPilot);
        const n = Number(res.data.maxAutoSteps);
        if (Number.isFinite(n)) maxAutoSteps = Math.min(50, Math.max(1, Math.round(n)));
        customBlockMatchers = parseCustomPatterns(res.data.guardBlockPatterns);
        customAllowMatchers = parseCustomPatterns(res.data.guardAllowPatterns);
        if (res.data.paired) refreshJobsBadge();
      }
      updateHud();
    });

    hud._refresh = updateHud;
  }

  // Kill Switch cepat via keyboard: tekan Esc 2x dalam 500ms
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const now = Date.now();
    if (now - lastEscAt < 500 && (busy || autoPilot || Boolean(document.querySelector('.god-guard')))) {
      lastEscAt = 0;
      triggerAbort('ESC×2');
    } else {
      lastEscAt = now;
    }
  }, true);

  let currentStepPrefix = '';
  let livePollTimer = null;

  function stopLiveExecPolling() {
    if (livePollTimer) {
      clearInterval(livePollTimer);
      livePollTimer = null;
    }
    currentStepPrefix = '';
  }

  function startLiveExecPolling(initialPrefix = 'Menjalankan...') {
    stopLiveExecPolling();
    currentStepPrefix = initialPrefix;
    let inFlight = false;
    livePollTimer = setInterval(() => {
      if (inFlight || !isContextValid()) return;
      inFlight = true;
      safeSendMessage({ type: 'GET_LIVE_EXEC' }, (res) => {
        inFlight = false;
        if (!livePollTimer || !res?.ok) return;
        const execs = res.data?.execs || [];
        document.getElementById(HUD_ID)?._setJobsBadge?.(res.data?.runningJobs || 0);
        if (execs.length > 0 && execs[0].lastLine) {
          const prefix = currentStepPrefix || 'exec';
          refreshHud(`${prefix} · ${execs[0].lastLine}`);
        }
      });
    }, 450);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'PROGRESS' && busy) {
      const label = msg.subAction ? `${msg.actionType} ${msg.subAction}` : msg.actionType;
      currentStepPrefix = `⚡ ${msg.index}/${msg.total}: ${label}`;
      refreshHud(currentStepPrefix);
    }
  });

  function executeGodBlock(payload, onDone, autoSend = false) {
    if (busy) return;
    const myEpoch = abortEpoch;
    busy = true;
    refreshHud('Menjalankan...');
    const hasForegroundExec = payload.actions.some((a) => a.type === 'exec' && !a.background);
    if (hasForegroundExec) startLiveExecPolling('Menjalankan...');

    const histLabel = summarizeActions(payload.actions);
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      activeAbortCallback = null;
      stopLiveExecPolling();
      document.getElementById(HUD_ID)?._refreshJobsBadge?.();
      const backupIds = Array.isArray(out.results)
        ? out.results.map((r) => r?.backupId).filter(Boolean)
        : [];
      const extra = backupIds.length > 0 ? { backupIds } : {};
      if (out.ok) {
        const detail = backupIds.length > 0
          ? `${payload.actions.length} aksi selesai · ${backupIds.length} backup`
          : `${payload.actions.length} aksi selesai`;
        recordHistory(histLabel, 'ok', detail, extra);
      } else if (out.aborted) {
        recordHistory(histLabel, 'abort', out.error || 'Dihentikan', extra);
      } else {
        recordHistory(histLabel, 'err', out.error || 'Gagal', extra);
      }
      onDone?.(out);
    };
    activeAbortCallback = () => finish({ ok: false, aborted: true, error: 'Dihentikan pengguna' });

    safeSendMessage({ type: 'RUN_ACTIONS', actions: payload.actions }, async (res) => {
      if (myEpoch !== abortEpoch) {
        finish({ ok: false, aborted: true, error: 'Dihentikan pengguna' });
        return;
      }
      busy = false;
      refreshHud('');

      if (!res?.ok) {
        finish({
          ok: false,
          aborted: Boolean(res?.aborted),
          error: res?.error || 'Tidak ada respons',
          results: res?.data?.results,
        });
        return;
      }

      const { results, screenshotBase64, screenshotMime } = res.data;
      const summary = `[GOD_RESULT]\n\`\`\`json\n${JSON.stringify(results, null, 2)}\n\`\`\``;
      finish({ ok: true, results, screenshotBase64, screenshotMime, summary });

      if (autoSend) {
        if (screenshotBase64) {
          const before = countAttachments();
          await attachScreenshotToGemini(screenshotBase64, screenshotMime);
          await waitForCondition(() => countAttachments() > before, 1200, 60);
          await new Promise((r) => setTimeout(r, 150));
        }
        if (myEpoch !== abortEpoch) return;
        insertTextIntoGemini(summary);
        await new Promise((r) => setTimeout(r, 150));
        if (myEpoch !== abortEpoch) return;
        await submitGeminiPrompt(myEpoch);
      }
    });
  }

  function appendDiffLines(container, text, prefix, cls, maxLines = 18, maxChars = 1200) {
    const raw = String(text ?? '');
    const clipped = raw.length > maxChars ? raw.slice(0, maxChars) : raw;
    const lines = clipped.split('\n');
    const shown = lines.slice(0, maxLines);
    for (const line of shown) {
      const span = document.createElement('span');
      span.className = `god-diff-line ${cls}`;
      span.textContent = `${prefix}${line}`;
      container.appendChild(span);
    }
    if (lines.length > maxLines || raw.length > maxChars) {
      const more = document.createElement('span');
      more.className = 'god-diff-line meta';
      const extraLines = Math.max(0, raw.split('\n').length - shown.length);
      more.textContent = extraLines > 0
        ? `... (+${extraLines} baris lainnya disembunyikan)`
        : '... (konten dipotong untuk pratinjau)';
      container.appendChild(more);
    }
  }

  function buildActionPreview(actions, { includeExec = true } = {}) {
    const cards = [];
    for (const step of actions) {
      if (step.type === 'fs' && ['patch', 'write', 'append', 'delete'].includes(step.action)) {
        const card = document.createElement('div');
        card.className = 'god-diff-card';
        const head = document.createElement('div');
        head.className = 'god-diff-head';
        const pathEl = document.createElement('span');
        pathEl.className = 'god-diff-path';
        pathEl.textContent = String(step.path || '(tanpa path)');
        const badge = document.createElement('span');
        badge.className = `god-diff-badge ${step.action === 'delete' ? 'delete' : step.action === 'patch' ? 'patch' : 'write'}`;
        badge.textContent = step.action === 'patch' && step.replaceAll ? 'PATCH ALL' : step.action;
        head.append(pathEl, badge);

        const body = document.createElement('pre');
        body.className = 'god-diff-body';
        if (step.action === 'patch') {
          appendDiffLines(body, step.oldText, '- ', 'del', 14, 900);
          appendDiffLines(body, step.newText, '+ ', 'add', 14, 900);
        } else if (step.action === 'write' || step.action === 'append') {
          appendDiffLines(body, step.content, '+ ', 'add', 20, 1400);
        } else if (step.action === 'delete') {
          appendDiffLines(body, `Menghapus target: ${step.path || '(kosong)'}`, '- ', 'del', 4, 300);
        }
        card.append(head, body);
        cards.push(card);
      } else if (includeExec && step.type === 'exec') {
        const card = document.createElement('div');
        card.className = 'god-diff-card';
        const head = document.createElement('div');
        head.className = 'god-diff-head';
        const cwdEl = document.createElement('span');
        cwdEl.className = 'god-diff-path';
        cwdEl.textContent = step.cwd ? `cwd: ${step.cwd}` : 'cwd: $HOME (default)';
        const badge = document.createElement('span');
        badge.className = 'god-diff-badge exec';
        badge.textContent = step.background ? 'EXEC BG' : 'EXEC';
        head.append(cwdEl, badge);

        const body = document.createElement('pre');
        body.className = 'god-diff-body';
        appendDiffLines(body, step.command, '$ ', 'cmd', 12, 800);
        card.append(head, body);
        cards.push(card);
      }
    }
    if (cards.length === 0) return null;
    const wrap = document.createElement('div');
    wrap.className = 'god-diff-wrap';
    wrap.append(...cards);
    return wrap;
  }

function attachToCodeBlock(pre) {
    if (isInsideUserMessage(pre)) return;

    const codeEl = pre.querySelector('code') || pre;
    const rawText = codeEl.innerText.trim();
    if (!rawText) return;
    if (rawText.startsWith('[GOD_RESULT]') || rawText.startsWith('=== TES KONEKSI')) return;

    const godPayload = parseGodPayload(rawText);
    const malformedGod = !godPayload && rawText.startsWith('{') && /"god"\s*:\s*true/.test(rawText) && /"actions"\s*:/.test(rawText);

    if (pre.dataset.godAttached === 'agent') return;
    if (pre.dataset.godAttached === 'invalid-god') {
      if (!godPayload) return;
      const nextEl = pre.nextElementSibling;
      if (nextEl?.classList.contains('god-bar')) nextEl.remove();
    }
    if (pre.dataset.godAttached === 'bash') {
      if (!godPayload && !malformedGod) return;
      const nextEl = pre.nextElementSibling;
      if (nextEl?.classList.contains('god-bar')) nextEl.remove();
    }

    if (malformedGod) {
      pre.dataset.godAttached = 'invalid-god';
      const warnBar = document.createElement('div');
      warnBar.className = 'god-bar';
      const warnMsg = document.createElement('span');
      warnMsg.className = 'god-meta';
      warnMsg.style.color = '#fbbf24';
      warnMsg.textContent = '⚠️ Blok JSON GoD tidak valid (gagal parse) — eksekusi dinonaktifkan';
      warnBar.appendChild(warnMsg);
      pre.insertAdjacentElement('afterend', warnBar);
      return;
    }

    pre.dataset.godAttached = godPayload ? 'agent' : 'bash';
    const bar = document.createElement('div');
    bar.className = 'god-bar';

    if (godPayload) {
      const hash = hashText(rawText);
      const riskReasons = getRiskReasons(godPayload.actions);

      const runAgentBtn = document.createElement('button');
      runAgentBtn.type = 'button';
      runAgentBtn.className = riskReasons.length ? 'god-btn warn' : 'god-btn primary';
      runAgentBtn.textContent = riskReasons.length
        ? `⚠️ Review & Run (${godPayload.actions.length} aksi)`
        : `⚡ Run Agent (${godPayload.actions.length} aksi)`;

      const hasFileChanges = godPayload.actions.some(
        (a) => a.type === 'fs' && ['patch', 'write', 'append', 'delete'].includes(a.action)
      );
      let previewPanel = null;
      let previewBtn = null;
      if (hasFileChanges) {
        previewBtn = document.createElement('button');
        previewBtn.type = 'button';
        previewBtn.className = 'god-btn';
        previewBtn.textContent = '👁️ Diff';
        previewBtn.title = 'Tampilkan pratinjau perubahan file';
        previewBtn.addEventListener('click', () => {
          if (previewPanel) {
            previewPanel.remove();
            previewPanel = null;
            previewBtn.textContent = '👁️ Diff';
            return;
          }
          const diffEl = buildActionPreview(godPayload.actions, { includeExec: false });
          if (!diffEl) return;
          previewPanel = document.createElement('div');
          previewPanel.className = 'god-panel';
          const head = document.createElement('div');
          head.className = 'god-meta';
          head.textContent = 'Pratinjau perubahan file sebelum dieksekusi:';
          previewPanel.append(head, diffEl);
          bar.insertAdjacentElement('afterend', previewPanel);
          previewBtn.textContent = '🙈 Tutup Diff';
        });
      }

      const statusSpan = document.createElement('span');
      statusSpan.className = 'god-meta';
      if (previewBtn) bar.append(runAgentBtn, previewBtn, statusSpan);
      else bar.append(runAgentBtn, statusSpan);
      pre.insertAdjacentElement('afterend', bar);

      let guardBox = null;

      const triggerRun = (autoSend) => {
        markExecuted(hash);
        if (guardBox) { guardBox.remove(); guardBox = null; setGuardTitle(false); }
        runAgentBtn.disabled = true;
        runAgentBtn.textContent = 'Menjalankan...';
        statusSpan.textContent = '';

        executeGodBlock(
          godPayload,
          async (out) => {
            runAgentBtn.disabled = false;
            runAgentBtn.textContent = riskReasons.length
              ? `⚠️ Review & Run (${godPayload.actions.length} aksi)`
              : `⚡ Run Agent (${godPayload.actions.length} aksi)`;

            if (!out.ok) {
              statusSpan.textContent = out.aborted ? '🛑 Dihentikan' : `Error: ${out.error}`;
              return;
            }
            statusSpan.textContent = 'Selesai';
            if (!autoSend) {
              if (out.screenshotBase64) await attachScreenshotToGemini(out.screenshotBase64, out.screenshotMime);
              insertTextIntoGemini(out.summary);
            }
          },
          autoSend
        );
      };

      runAgentBtn.addEventListener('click', () => triggerRun(autoPilot));

      if (autoPilot && !executedHashes.has(hash) && isInLatestModelResponse(pre) && !isGeminiGenerating() && autoSteps < maxAutoSteps) {
        if (riskReasons.length > 0) {
          // Rem otomatis Hybrid: jeda & minta konfirmasi eksplisit
          markExecuted(hash);
          guardBox = document.createElement('div');
          guardBox.className = 'god-guard';
          guardBox.innerHTML = `<strong>⚠️ Hybrid Auto-Pilot dijeda — butuh izin manual:</strong>`;
          const ul = document.createElement('ul');
          for (const r of riskReasons) {
            const li = document.createElement('li');
            li.textContent = r;
            ul.appendChild(li);
          }
          const btnRow = document.createElement('div');
          btnRow.style.display = 'flex';
          btnRow.style.gap = '8px';

          const allowOnceBtn = document.createElement('button');
          allowOnceBtn.type = 'button';
          allowOnceBtn.className = 'god-btn warn';
          allowOnceBtn.textContent = 'Allow Sekali & Lanjut';
          allowOnceBtn.addEventListener('click', () => {
            autoSteps += 1;
            refreshHud();
            triggerRun(true);
          });

          const skipBtn = document.createElement('button');
          skipBtn.type = 'button';
          skipBtn.className = 'god-btn';
          skipBtn.textContent = 'Tolak (Skip)';
          skipBtn.addEventListener('click', () => {
            guardBox.remove();
            guardBox = null;
            setGuardTitle(false);
            statusSpan.textContent = 'Ditolak pengguna';
          });

          btnRow.append(allowOnceBtn, skipBtn);
          const guardPreview = buildActionPreview(godPayload.actions, { includeExec: true });
          if (guardPreview) guardBox.append(ul, guardPreview, btnRow);
          else guardBox.append(ul, btnRow);
          bar.insertAdjacentElement('afterend', guardBox);
          setGuardTitle(true);
        } else {
          autoSteps += 1;
          refreshHud();
          triggerRun(true);
        }
      }
      return;
    }

    // Fallback: tombol manual untuk blok kode biasa
    const runTrigger = document.createElement('button');
    runTrigger.type = 'button';
    runTrigger.className = 'god-btn';
    runTrigger.textContent = '▶ Run on Linux';
    bar.appendChild(runTrigger);

    let panel = null;
    runTrigger.addEventListener('click', () => {
      if (panel) { panel.remove(); panel = null; return; }

      const rawCmd = (pre.querySelector('code') || pre).innerText.trim();
      panel = document.createElement('div');
      panel.className = 'god-panel';

      const meta = document.createElement('div');
      meta.className = 'god-meta';
      meta.textContent = 'Tinjau atau edit perintah sebelum dieksekusi:';

      const textarea = document.createElement('textarea');
      textarea.className = 'god-textarea';
      textarea.value = rawCmd;

      const actions = document.createElement('div');
      actions.style.display = 'flex';
      actions.style.gap = '8px';

      const allowBtn = document.createElement('button');
      allowBtn.type = 'button';
      allowBtn.className = 'god-btn primary';
      allowBtn.textContent = 'Allow & Run';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'god-btn';
      cancelBtn.textContent = 'Tutup';

      const resultBox = document.createElement('div');
      actions.append(allowBtn, cancelBtn);
      panel.append(meta, textarea, actions, resultBox);
      bar.insertAdjacentElement('afterend', panel);

      cancelBtn.addEventListener('click', () => { panel.remove(); panel = null; });

      allowBtn.addEventListener('click', () => {
        const command = textarea.value.trim();
        if (!command) return;
        allowBtn.disabled = true;
        allowBtn.textContent = 'Menjalankan...';
        resultBox.innerHTML = '';

        startLiveExecPolling('▶ exec');
        safeSendMessage({ type: 'EXECUTE', command }, (res) => {
          stopLiveExecPolling();
          refreshHud('');
          allowBtn.disabled = false;
          allowBtn.textContent = 'Allow & Run';
          if (!res?.ok) {
            recordHistory('exec (manual)', 'err', res?.error || command.split('\n')[0]);
            const errPre = document.createElement('pre');
            errPre.className = 'god-out';
            errPre.style.color = '#f87171';
            errPre.textContent = `Error: ${res?.error || 'Tidak ada respons'}`;
            resultBox.appendChild(errPre);
            return;
          }
          const { exitCode, stdout, stderr, timedOut, truncated } = res.data;
          recordHistory('exec (manual)', exitCode === 0 ? 'ok' : 'err', `exit=${exitCode} · ${command.split('\n')[0]}`);
          const combined = [
            stdout ? stdout.trimEnd() : '',
            stderr ? `[stderr]\n${stderr.trimEnd()}` : '',
          ].filter(Boolean).join('\n\n') || '(tidak ada output)';

          const statusText = `exit=${exitCode}${timedOut ? ' (TIMEOUT)' : ''}${truncated ? ' (truncated)' : ''}`;
          const outPre = document.createElement('pre');
          outPre.className = 'god-out';
          outPre.textContent = `[${statusText}]\n${combined}`;

          const sendBtn = document.createElement('button');
          sendBtn.type = 'button';
          sendBtn.className = 'god-btn';
          sendBtn.style.marginTop = '8px';
          sendBtn.textContent = 'Kirim Output ke Gemini';
          sendBtn.addEventListener('click', () => {
            const formatted = `Output perintah \`${command.split('\n')[0]}\` (${statusText}):\n\`\`\`text\n${combined}\n\`\`\``;
            const pasted = insertTextIntoGemini(formatted);
            sendBtn.textContent = pasted ? 'Ditempel ke chat' : 'Disalin ke clipboard';
          });
          resultBox.append(outPre, sendBtn);
        });
      });
    });

    pre.insertAdjacentElement('afterend', bar);
  }

  function scan() {
    if (!isContextValid()) {
      handleContextInvalidated();
      return;
    }
    if (isGeminiGenerating()) return;
    document.querySelectorAll('pre').forEach(attachToCodeBlock);
  }

  injectStyle();
  createHud();
  scan();

  let timer = null;
  domObserver = new MutationObserver(() => {
    if (!isContextValid()) {
      handleContextInvalidated();
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(scan, 250);
  });
  domObserver.observe(document.body, { childList: true, subtree: true });
})();