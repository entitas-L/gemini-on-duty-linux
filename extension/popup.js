const statusEl = document.getElementById('status');
const codeEl = document.getElementById('code');
const profileSelectEl = document.getElementById('profileSelect');
const profileNameEl = document.getElementById('profileName');
const saveProfileBtn = document.getElementById('saveProfileBtn');
const deleteProfileBtn = document.getElementById('deleteProfileBtn');
const cwdEl = document.getElementById('cwd');
const autoEl = document.getElementById('autoPilot');
const maxStepsEl = document.getElementById('maxSteps');
const shotFormatEl = document.getElementById('shotFormat');
const shotQualityEl = document.getElementById('shotQuality');
const guardBlockEl = document.getElementById('guardBlock');
const guardAllowEl = document.getElementById('guardAllow');
const exportBtn = document.getElementById('exportBtn');
const importBtn = document.getElementById('importBtn');
const importFileEl = document.getElementById('importFile');
const msgEl = document.getElementById('msg');
const pairBtn = document.getElementById('pairBtn');

let projectProfiles = [];
let activeProfile = '';

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function syncQualityState() {
  shotQualityEl.disabled = shotFormatEl.value === 'png';
}

function normalizeProfiles(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      defaultCwd: String(item.defaultCwd || '').trim(),
      guardBlockPatterns: String(item.guardBlockPatterns || '').trim(),
      guardAllowPatterns: String(item.guardAllowPatterns || '').trim(),
    });
  }
  return out;
}

function renderProfiles() {
  profileSelectEl.innerHTML = '';
  const defOpt = document.createElement('option');
  defOpt.value = '';
  defOpt.textContent = '-- Default / Manual --';
  profileSelectEl.appendChild(defOpt);
  for (const prof of projectProfiles) {
    const opt = document.createElement('option');
    opt.value = prof.name;
    opt.textContent = prof.defaultCwd ? `${prof.name} (${prof.defaultCwd})` : prof.name;
    profileSelectEl.appendChild(opt);
  }
  const exists = projectProfiles.some((p) => p.name === activeProfile);
  profileSelectEl.value = exists ? activeProfile : '';
  if (!exists) activeProfile = '';
}

async function saveSettings(showMsg = true) {
  const defaultCwd = cwdEl.value.trim();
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
    defaultCwd,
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
    'projectProfiles',
    'activeProfile',
  ]);
  if (saved.pairingCode) codeEl.value = saved.pairingCode;
  if (saved.defaultCwd) cwdEl.value = saved.defaultCwd;
  autoEl.checked = Boolean(saved.autoPilot);
  maxStepsEl.value = String(clamp(saved.maxAutoSteps, 1, 50, 12));
  shotFormatEl.value = saved.screenshotFormat === 'png' ? 'png' : 'jpg';
  shotQualityEl.value = String(clamp(saved.screenshotQuality, 1, 10, 7));
  guardBlockEl.value = saved.guardBlockPatterns || '';
  guardAllowEl.value = saved.guardAllowPatterns || '';
  projectProfiles = normalizeProfiles(saved.projectProfiles);
  activeProfile = String(saved.activeProfile || '');
  renderProfiles();
  if (activeProfile) profileNameEl.value = activeProfile;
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

profileSelectEl.addEventListener('change', async () => {
  const selected = profileSelectEl.value;
  if (!selected) {
    activeProfile = '';
    profileNameEl.value = '';
    await chrome.storage.local.set({ activeProfile: '' });
    msgEl.textContent = 'Mode profil manual.';
    return;
  }
  const prof = projectProfiles.find((p) => p.name === selected);
  if (!prof) return;
  activeProfile = prof.name;
  profileNameEl.value = prof.name;
  cwdEl.value = prof.defaultCwd;
  guardBlockEl.value = prof.guardBlockPatterns;
  guardAllowEl.value = prof.guardAllowPatterns;
  await chrome.storage.local.set({
    activeProfile,
    defaultCwd: prof.defaultCwd,
    guardBlockPatterns: prof.guardBlockPatterns,
    guardAllowPatterns: prof.guardAllowPatterns,
  });
  msgEl.textContent = `Profil "${prof.name}" aktif.`;
});

saveProfileBtn.addEventListener('click', async () => {
  const name = profileNameEl.value.trim();
  if (!name) {
    msgEl.textContent = 'Isi nama profil dulu.';
    return;
  }
  const entry = {
    name,
    defaultCwd: cwdEl.value.trim(),
    guardBlockPatterns: guardBlockEl.value.trim(),
    guardAllowPatterns: guardAllowEl.value.trim(),
  };
  const idx = projectProfiles.findIndex((p) => p.name === name);
  if (idx >= 0) projectProfiles[idx] = entry;
  else projectProfiles.push(entry);
  activeProfile = name;
  renderProfiles();
  await saveSettings(false);
  await chrome.storage.local.set({ projectProfiles, activeProfile });
  msgEl.textContent = `Profil "${name}" disimpan.`;
});

deleteProfileBtn.addEventListener('click', async () => {
  const target = profileSelectEl.value || profileNameEl.value.trim();
  if (!target || !projectProfiles.some((p) => p.name === target)) {
    msgEl.textContent = 'Pilih profil yang ingin dihapus.';
    return;
  }
  projectProfiles = projectProfiles.filter((p) => p.name !== target);
  if (activeProfile === target) activeProfile = '';
  profileNameEl.value = '';
  renderProfiles();
  await chrome.storage.local.set({ projectProfiles, activeProfile });
  msgEl.textContent = `Profil "${target}" dihapus.`;
});

exportBtn.addEventListener('click', async () => {
  await saveSettings(false);
  const payload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    defaultCwd: cwdEl.value.trim(),
    maxAutoSteps: clamp(maxStepsEl.value, 1, 50, 12),
    screenshotFormat: shotFormatEl.value === 'png' ? 'png' : 'jpg',
    screenshotQuality: clamp(shotQualityEl.value, 1, 10, 7),
    guardBlockPatterns: guardBlockEl.value.trim(),
    guardAllowPatterns: guardAllowEl.value.trim(),
    projectProfiles,
    activeProfile,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'gemini-on-duty-config.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  msgEl.textContent = 'Config diekspor (tanpa pairing code).';
});

importBtn.addEventListener('click', () => importFileEl.click());

importFileEl.addEventListener('change', async () => {
  const file = importFileEl.files?.[0];
  importFileEl.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Format JSON tidak valid');
    }
    const updates = {};
    if (typeof parsed.defaultCwd === 'string') {
      cwdEl.value = parsed.defaultCwd.trim();
      updates.defaultCwd = cwdEl.value;
    }
    if (parsed.maxAutoSteps !== undefined) {
      const n = clamp(parsed.maxAutoSteps, 1, 50, 12);
      maxStepsEl.value = String(n);
      updates.maxAutoSteps = n;
    }
    if (parsed.screenshotFormat === 'png' || parsed.screenshotFormat === 'jpg') {
      shotFormatEl.value = parsed.screenshotFormat;
      updates.screenshotFormat = parsed.screenshotFormat;
    }
    if (parsed.screenshotQuality !== undefined) {
      const q = clamp(parsed.screenshotQuality, 1, 10, 7);
      shotQualityEl.value = String(q);
      updates.screenshotQuality = q;
    }
    if (typeof parsed.guardBlockPatterns === 'string') {
      guardBlockEl.value = parsed.guardBlockPatterns.trim();
      updates.guardBlockPatterns = guardBlockEl.value;
    }
    if (typeof parsed.guardAllowPatterns === 'string') {
      guardAllowEl.value = parsed.guardAllowPatterns.trim();
      updates.guardAllowPatterns = guardAllowEl.value;
    }
    if (Array.isArray(parsed.projectProfiles)) {
      projectProfiles = normalizeProfiles(parsed.projectProfiles);
      updates.projectProfiles = projectProfiles;
    }
    if (typeof parsed.activeProfile === 'string') {
      activeProfile = projectProfiles.some((p) => p.name === parsed.activeProfile)
        ? parsed.activeProfile
        : '';
      updates.activeProfile = activeProfile;
    }
    renderProfiles();
    profileNameEl.value = activeProfile;
    syncQualityState();
    await chrome.storage.local.set(updates);
    msgEl.textContent = `Config diimpor (${projectProfiles.length} profil).`;
  } catch (err) {
    msgEl.textContent = `Gagal impor: ${err?.message || 'file rusak'}`;
  }
});

autoEl.addEventListener('change', () => {
  chrome.runtime.sendMessage({ type: 'SET_AUTOPILOT', enabled: autoEl.checked }, () => {
    msgEl.textContent = autoEl.checked ? 'Auto-Pilot AKTIF (hati-hati).' : 'Auto-Pilot dimatikan.';
  });
});

cwdEl.addEventListener('change', () => saveSettings(true));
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
