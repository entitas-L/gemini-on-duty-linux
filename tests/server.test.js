import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(__dirname, '../companion/server.js');
const TEST_PORT = 43199;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

let tmpHome;
let serverProc;
let token;

async function req(urlPath, { method = 'GET', body, auth = true } = {}) {
  const headers = {};
  if (auth) headers['X-Pairing-Code'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function waitForHealth(timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Server did not become healthy in time');
}

describe('companion/server.js smoke tests', () => {
  before(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'god-test-home-'));
    serverProc = spawn(process.execPath, [SERVER_PATH], {
      env: {
        ...process.env,
        HOME: tmpHome,
        GOD_PORT: String(TEST_PORT),
      },
      stdio: 'ignore',
    });
    await waitForHealth();
    token = fs.readFileSync(path.join(tmpHome, '.config', 'gemini-on-duty', 'token'), 'utf8').trim();
    assert.ok(token.length >= 8, 'Generated token should be at least 8 chars');
  });

  after(async () => {
    if (serverProc && !serverProc.killed) {
      await new Promise((resolve) => {
        serverProc.once('close', resolve);
        serverProc.kill('SIGTERM');
        setTimeout(() => { try { serverProc.kill('SIGKILL'); } catch {} resolve(); }, 3000);
      });
    }
    if (tmpHome) fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('GET /health returns online status and capabilities', async () => {
    const { status, data } = await req('/health', { auth: false });
    assert.equal(status, 200);
    assert.equal(data.status, 'online');
    assert.equal(data.platform, 'linux');
    assert.equal(data.capabilities.shell, true);
    assert.equal(data.capabilities.fs, true);
  });

  it('rejects requests without valid pairing code', async () => {
    const { status } = await req('/pair', { method: 'POST', auth: false });
    assert.equal(status, 401);
  });

  it('POST /pair succeeds with valid token', async () => {
    const { status, data } = await req('/pair', { method: 'POST' });
    assert.equal(status, 200);
    assert.equal(data.paired, true);
  });

  it('POST /execute runs shell commands', async () => {
    const { status, data } = await req('/execute', {
      method: 'POST',
      body: { command: 'echo hello-god-linux', cwd: '~' },
    });
    assert.equal(status, 200);
    assert.equal(data.ok, true);
    assert.equal(data.exitCode, 0);
    assert.match(data.stdout, /hello-god-linux/);
  });

  it('POST /fs handles write, read, stat, patch, search, list, and delete', async () => {
    const filePath = '~/demo/sample.txt';

    const w = await req('/fs', { method: 'POST', body: { action: 'write', path: filePath, content: 'line1\nhello world\nline3' } });
    assert.equal(w.status, 200);
    assert.equal(w.data.ok, true);

    const r = await req('/fs', { method: 'POST', body: { action: 'read', path: filePath } });
    assert.equal(r.data.totalLines, 3);
    assert.match(r.data.content, /hello world/);

    const st = await req('/fs', { method: 'POST', body: { action: 'stat', path: filePath } });
    assert.equal(st.data.exists, true);
    assert.equal(st.data.type, 'file');

    const p = await req('/fs', { method: 'POST', body: { action: 'patch', path: filePath, oldText: 'hello world', newText: 'hello $& linux' } });
    assert.equal(p.data.ok, true);

    const s = await req('/fs', { method: 'POST', body: { action: 'search', path: '~/demo', pattern: '$&' } });
    assert.equal(s.data.totalMatches, 1);
    assert.equal(s.data.matches[0].line, 2);

    const l = await req('/fs', { method: 'POST', body: { action: 'list', path: '~/demo' } });
    assert.ok(l.data.entries.some((e) => e.name === 'sample.txt'));

    const d = await req('/fs', { method: 'POST', body: { action: 'delete', path: '~/demo', recursive: true } });
    assert.equal(d.data.ok, true);

    const stAfter = await req('/fs', { method: 'POST', body: { action: 'stat', path: filePath } });
    assert.equal(stAfter.data.exists, false);
  });

  it('POST /fs blocks empty path and deleting $HOME', async () => {
    const empty = await req('/fs', { method: 'POST', body: { action: 'stat' } });
    assert.equal(empty.status, 400);
    assert.equal(empty.data.ok, false);

    const delHome = await req('/fs', { method: 'POST', body: { action: 'delete', path: '~', recursive: true } });
    assert.equal(delHome.status, 400);
    assert.equal(delHome.data.ok, false);
  });

  it('background jobs can be listed and killed', async () => {
    const start = await req('/execute', {
      method: 'POST',
      body: { command: 'sleep 30', background: true },
    });
    assert.equal(start.status, 200);
    assert.ok(start.data.jobId);

    const list = await req('/jobs');
    assert.ok(list.data.jobs.some((j) => j.jobId === start.data.jobId));

    const kill = await req('/jobs/kill', {
      method: 'POST',
      body: { jobId: start.data.jobId },
    });
    assert.equal(kill.status, 200);
    assert.equal(kill.data.ok, true);
  });

  it('auto-backups FS mutations and restores via POST /fs/undo', async () => {
    const filePath = '~/undo-demo/note.txt';

    const wNew = await req('/fs', { method: 'POST', body: { action: 'write', path: filePath, content: 'v1' } });
    assert.equal(wNew.status, 200);
    assert.ok(wNew.data.backupId);

    const p1 = await req('/fs', { method: 'POST', body: { action: 'patch', path: filePath, oldText: 'v1', newText: 'v2' } });
    assert.equal(p1.status, 200);
    assert.ok(p1.data.backupId);

    const del = await req('/fs', { method: 'POST', body: { action: 'delete', path: '~/undo-demo', recursive: true } });
    assert.equal(del.status, 200);
    assert.ok(del.data.backupId);

    const list = await req('/fs/backups');
    assert.equal(list.status, 200);
    assert.ok(list.data.backups.length >= 3);

    const undoBatch = await req('/fs/undo', {
      method: 'POST',
      body: { backupIds: [p1.data.backupId, del.data.backupId] },
    });
    assert.equal(undoBatch.status, 200);
    assert.equal(undoBatch.data.count, 2);

    const rAfterBatch = await req('/fs', { method: 'POST', body: { action: 'read', path: filePath } });
    assert.equal(rAfterBatch.data.content, 'v1');

    const undoCreate = await req('/fs/undo', { method: 'POST', body: { backupId: wNew.data.backupId } });
    assert.equal(undoCreate.status, 200);
    const stAfterCreateUndo = await req('/fs', { method: 'POST', body: { action: 'stat', path: filePath } });
    assert.equal(stAfterCreateUndo.data.exists, false);

    const doubleUndo = await req('/fs/undo', { method: 'POST', body: { backupId: wNew.data.backupId } });
    assert.equal(doubleUndo.status, 400);
  });

  it('tracks live exec output via GET /exec/live and clears finished jobs via POST /jobs/clear', async () => {
    const execPromise = req('/execute', {
      method: 'POST',
      body: { command: 'echo live-step-1; sleep 0.6; echo live-step-2', cwd: '~' },
    });

    let observedLine = '';
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 60));
      const live = await req('/exec/live');
      if (live.status === 200 && live.data.execs.length > 0 && live.data.execs[0].lastLine) {
        observedLine = live.data.execs[0].lastLine;
        break;
      }
    }
    assert.match(observedLine, /live-step-1/);

    const done = await execPromise;
    assert.equal(done.status, 200);
    assert.equal(done.data.ok, true);

    const cleared = await req('/jobs/clear', { method: 'POST', body: {} });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.ok, true);
    assert.ok(cleared.data.cleared >= 1);
  });
});
