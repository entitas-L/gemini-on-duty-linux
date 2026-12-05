const statusEl = document.getElementById('status');
const codeEl = document.getElementById('code');
const cwdEl = document.getElementById('cwd');
const autoEl = document.getElementById('autoPilot');
const maxStepsEl = document.getElementById('maxSteps');
const shotFormatEl = document.getElementById('shotFormat');
const shotQualityEl = document.getElementById('shotQuality');
const guardBlockEl = document.getElementById('guardBlock');
const guardAllowEl = document.getElementById('guardAllow');
const msgEl = document.getElementById('msg');
const pairBtn = document.getElementById('pairBtn');

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function syncQualityState() {
  shotQualityEl.disabled = shotFormatEl.value === 'png';
}

async function saveSettings(showMsg = true) {
  const maxAutoSteps = clamp(maxStepsEl.value, 1, 50, 12);
  const screenshotFormat = shotFormatEl.value === 'png' ? 'png' : 'jpg';
  const screenshotQuality = clamp(shotQualityEl.value, 1, 10, 7);
  maxStepsEl.value = String(maxAutoSteps);
  shotFormatEl.value = screenshotFormat;
  shotQualityEl.value = String(screenshotQuality);
  syncQualityState();
  const guardBlockPatterns = guardBlockEl.value.trim();
  const guardAllowPatterns = guardAllowEl.value.trim();
  await chrome.storage.local.set({
    maxAutoSteps,
    screenshotFormat,
    screenshotQuality,
    guardBlockPatterns,
    guardAllowPatterns,
  });
  if (showMsg) msgEl.textContent = 'Pengaturan disimpan.';
}

async function init() {
  const saved = await chrome.storage.local.get([
    'pairingCode',
    'defaultCwd',
    'autoPilot',
    'maxAutoSteps',
    'screenshotFormat',
    'screenshotQuality',
    'guardBlockPatterns',
    'guardAllowPatterns',
  ]);
  if (saved.pairingCode) codeEl.value = saved.pairingCode;
  if (saved.defaultCwd) cwdEl.value = saved.defaultCwd;
  autoEl.checked = Boolean(saved.autoPilot);
  maxStepsEl.value = String(clamp(saved.maxAutoSteps, 1, 50, 12));
  shotFormatEl.value = saved.screenshotFormat === 'png' ? 'png' : 'jpg';
  shotQualityEl.value = String(clamp(saved.screenshotQuality, 1, 10, 7));
  guardBlockEl.value = saved.guardBlockPatterns || '';
  guardAllowEl.value = saved.guardAllowPatterns || '';
  syncQualityState();

  chrome.runtime.sendMessage({ type: 'HEALTH' }, (res) => {
    if (res?.ok) {
      statusEl.textContent = `v${res.data.version || '1'} online`;
      statusEl.className = 'badge ok';
      const caps = res.data.capabilities || {};
      document.querySelectorAll('.cap').forEach((el) => {
        if (caps[el.dataset.cap]) el.classList.add('on');
      });
    } else {
      statusEl.textContent = 'offline';
      statusEl.className = 'badge err';
    }
  });
}

autoEl.addEventListener('change', () => {
  chrome.runtime.sendMessage({ type: 'SET_AUTOPILOT', enabled: autoEl.checked }, () => {
    msgEl.textContent = autoEl.checked ? 'Auto-Pilot AKTIF (hati-hati).' : 'Auto-Pilot dimatikan.';
  });
});

maxStepsEl.addEventListener('change', () => saveSettings(true));
shotFormatEl.addEventListener('change', () => saveSettings(true));
shotQualityEl.addEventListener('change', () => saveSettings(true));
guardBlockEl.addEventListener('change', () => saveSettings(true));
guardAllowEl.addEventListener('change', () => saveSettings(true));

pairBtn.addEventListener('click', async () => {
  await saveSettings(false);
  const pairingCode = codeEl.value.trim().toUpperCase();
  const defaultCwd = cwdEl.value.trim();

  if (!pairingCode) {
    msgEl.textContent = 'Isi pairing code dulu.';
    return;
  }

  msgEl.textContent = 'Menghubungkan...';
  chrome.runtime.sendMessage({ type: 'PAIR', pairingCode, defaultCwd }, (res) => {
    if (res?.ok) {
      msgEl.textContent = `Terhubung ke ${res.data.os}`;
      statusEl.textContent = 'paired';
      statusEl.className = 'badge ok';
    } else {
      msgEl.textContent = `Gagal: ${res?.error || 'Server tidak merespons'}`;
    }
  });
});

init();