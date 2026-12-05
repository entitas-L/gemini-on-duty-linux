const DEFAULT_URL = 'http://127.0.0.1:43123';

let runSeq = 0;
let activeController = null;

async function getConfig() {
  const {
    serverUrl,
    pairingCode,
    defaultCwd,
    autoPilot,
    maxAutoSteps,
    screenshotFormat,
    screenshotQuality,
    guardBlockPatterns,
    guardAllowPatterns,
  } = await chrome.storage.local.get([
    'serverUrl',
    'pairingCode',
    'defaultCwd',
    'autoPilot',
    'maxAutoSteps',
    'screenshotFormat',
    'screenshotQuality',
    'guardBlockPatterns',
    'guardAllowPatterns',
  ]);
  const stepsNum = Number(maxAutoSteps);
  const qualNum = Number(screenshotQuality);
  return {
    serverUrl: (serverUrl || DEFAULT_URL).replace(/\/+$/, ''),
    pairingCode: (pairingCode || '').trim().toUpperCase(),
    defaultCwd: (defaultCwd || '').trim(),
    autoPilot: Boolean(autoPilot),
    maxAutoSteps: Number.isFinite(stepsNum) ? Math.min(50, Math.max(1, Math.round(stepsNum))) : 12,
    screenshotFormat: screenshotFormat === 'png' ? 'png' : 'jpg',
    screenshotQuality: Number.isFinite(qualNum) ? Math.min(10, Math.max(1, Math.round(qualNum))) : 7,
    guardBlockPatterns: String(guardBlockPatterns || ''),
    guardAllowPatterns: String(guardAllowPatterns || ''),
  };
}

async function callCompanion(path, method = 'GET', body = null, overrideCode = null, signal = null) {
  const cfg = await getConfig();
  const code = (overrideCode ?? cfg.pairingCode).trim().toUpperCase();

  const headers = { 'Content-Type': 'application/json' };
  if (code) headers['X-Pairing-Code'] = code;

  const res = await fetch(`${cfg.serverUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: signal || undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function runSingleAction(action, cfg, signal) {
  const type = action.type;
  if (type === 'sleep') {
    const ms = Math.min(Math.max(Number(action.ms) || 500, 50), 30_000);
    await abortableSleep(ms, signal);
    return { type, ok: true, sleptMs: ms };
  }
  if (type === 'exec') {
    const payload = {
      command: action.command,
      cwd: action.cwd || cfg.defaultCwd || undefined,
      timeoutMs: action.timeoutMs,
      background: action.background,
    };
    return { type, ...(await callCompanion('/execute', 'POST', payload, null, signal)) };
  }
  if (type === 'fs') {
    return { type, action: action.action, ...(await callCompanion('/fs', 'POST', action, null, signal)) };
  }
  if (type === 'gui') {
    return { type, action: action.action, ...(await callCompanion('/gui', 'POST', action, null, signal)) };
  }
  if (type === 'screenshot') {
    const payload = {
      format: cfg.screenshotFormat,
      quality: cfg.screenshotQuality,
      ...action,
    };
    return { type, ...(await callCompanion('/screenshot', 'POST', payload, null, signal)) };
  }
  if (type === 'clipboard') {
    return { type, action: action.action || 'read', ...(await callCompanion('/clipboard', 'POST', action, null, signal)) };
  }
  if (type === 'jobs') {
    return { type, ...(await callCompanion('/jobs', 'GET', null, null, signal)) };
  }
  if (type === 'jobs_kill') {
    return { type, ...(await callCompanion('/jobs/kill', 'POST', { jobId: action.jobId }, null, signal)) };
  }
  if (type === 'fs_undo') {
    const payload = Array.isArray(action.backupIds)
      ? { backupIds: action.backupIds }
      : { backupId: action.backupId };
    return { type, ...(await callCompanion('/fs/undo', 'POST', payload, null, signal)) };
  }
  if (type === 'jobs_clear') {
    return { type, ...(await callCompanion('/jobs/clear', 'POST', {}, null, signal)) };
  }
  throw new Error(`Tipe aksi tidak dikenal: ${type}`);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      const cfg = await getConfig();

      if (msg.type === 'HEALTH') {
        return sendResponse({ ok: true, data: await callCompanion('/health', 'GET') });
      }

      if (msg.type === 'PAIR') {
        const code = (msg.pairingCode || '').trim().toUpperCase();
        const data = await callCompanion('/pair', 'POST', {}, code);
        await chrome.storage.local.set({
          pairingCode: code,
          defaultCwd: (msg.defaultCwd || '').trim(),
        });
        return sendResponse({ ok: true, data });
      }

      if (msg.type === 'GET_STATE') {
        return sendResponse({
          ok: true,
          data: {
            autoPilot: cfg.autoPilot,
            paired: Boolean(cfg.pairingCode),
            maxAutoSteps: cfg.maxAutoSteps,
            guardBlockPatterns: cfg.guardBlockPatterns,
            guardAllowPatterns: cfg.guardAllowPatterns,
          },
        });
      }

      if (msg.type === 'SET_AUTOPILOT') {
        const autoPilot = Boolean(msg.enabled);
        await chrome.storage.local.set({ autoPilot });
        return sendResponse({ ok: true, data: { autoPilot } });
      }

      if (msg.type === 'ABORT') {
        runSeq += 1;
        if (activeController) {
          activeController.abort();
          activeController = null;
        }
        await chrome.storage.local.set({ autoPilot: false });
        let serverRes = { aborted: 0 };
        if (cfg.pairingCode) {
          serverRes = await callCompanion('/abort', 'POST', {}).catch(() => ({ aborted: 0 }));
        }
        return sendResponse({ ok: true, data: serverRes });
      }

      if (!cfg.pairingCode) {
        throw new Error('Belum terhubung. Masukkan Pairing Code di popup ekstensi.');
      }

      if (msg.type === 'EXECUTE') {
        const payload = { command: msg.command, cwd: msg.cwd || cfg.defaultCwd || undefined };
        return sendResponse({ ok: true, data: await callCompanion('/execute', 'POST', payload) });
      }

      if (msg.type === 'SCREENSHOT') {
        const payload = {
          format: cfg.screenshotFormat,
          quality: cfg.screenshotQuality,
          ...(msg.options || {}),
        };
        return sendResponse({ ok: true, data: await callCompanion('/screenshot', 'POST', payload) });
      }

      if (msg.type === 'UNDO_BACKUP') {
        const payload = Array.isArray(msg.backupIds)
          ? { backupIds: msg.backupIds }
          : { backupId: msg.backupId };
        return sendResponse({ ok: true, data: await callCompanion('/fs/undo', 'POST', payload) });
      }

      if (msg.type === 'GET_LIVE_EXEC') {
        return sendResponse({ ok: true, data: await callCompanion('/exec/live', 'GET') });
      }

      if (msg.type === 'GET_JOBS') {
        return sendResponse({ ok: true, data: await callCompanion('/jobs', 'GET') });
      }

      if (msg.type === 'KILL_JOB') {
        return sendResponse({ ok: true, data: await callCompanion('/jobs/kill', 'POST', { jobId: msg.jobId }) });
      }

      if (msg.type === 'CLEAR_JOBS') {
        return sendResponse({ ok: true, data: await callCompanion('/jobs/clear', 'POST', {}) });
      }

      if (msg.type === 'RUN_ACTIONS') {
        const myRun = ++runSeq;
        if (activeController) activeController.abort();
        const controller = new AbortController();
        activeController = controller;

        const list = Array.isArray(msg.actions) ? msg.actions : [msg.actions];
        const results = [];
        let lastScreenshot = null;
        let lastScreenshotMime = 'image/jpeg';
        const tabId = sender?.tab?.id;

        try {
          for (let i = 0; i < list.length; i++) {
            const step = list[i];
            if (controller.signal.aborted || myRun !== runSeq) {
              return sendResponse({ ok: false, aborted: true, error: 'Dihentikan pengguna (STOP)', data: { results } });
            }
            if (tabId != null) {
              chrome.tabs.sendMessage(tabId, {
                type: 'PROGRESS',
                index: i + 1,
                total: list.length,
                actionType: step.type,
                subAction: step.action || '',
              }).catch(() => {});
            }
            const res = await runSingleAction(step, cfg, controller.signal);
            if (step.type === 'screenshot' && res.base64) {
              lastScreenshot = res.base64;
              lastScreenshotMime = res.mime || 'image/jpeg';
              results.push({ type: 'screenshot', ok: true, mime: lastScreenshotMime, bytes: res.bytes, attached: true });
            } else {
              results.push(res);
            }
          }
          return sendResponse({ ok: true, data: { results, screenshotBase64: lastScreenshot, screenshotMime: lastScreenshotMime } });
        } catch (err) {
          if (err.name === 'AbortError' || controller.signal.aborted) {
            return sendResponse({ ok: false, aborted: true, error: 'Dihentikan pengguna (STOP)', data: { results } });
          }
          throw err;
        } finally {
          if (activeController === controller) activeController = null;
        }
      }

      sendResponse({ ok: false, error: 'Tipe pesan tidak dikenal' });
    } catch (err) {
      sendResponse({ ok: false, error: err.message || 'Gagal terhubung ke companion server' });
    }
  })();

  return true;
});