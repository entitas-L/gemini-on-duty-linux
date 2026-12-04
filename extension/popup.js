const statusEl = document.getElementById('status');
const codeEl = document.getElementById('code');
const cwdEl = document.getElementById('cwd');
const autoEl = document.getElementById('autoPilot');
const msgEl = document.getElementById('msg');
const pairBtn = document.getElementById('pairBtn');

async function init() {
  const saved = await chrome.storage.local.get(['pairingCode', 'defaultCwd', 'autoPilot']);
  if (saved.pairingCode) codeEl.value = saved.pairingCode;
  if (saved.defaultCwd) cwdEl.value = saved.defaultCwd;
  autoEl.checked = Boolean(saved.autoPilot);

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

pairBtn.addEventListener('click', () => {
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