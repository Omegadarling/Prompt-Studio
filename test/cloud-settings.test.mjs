import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { createProviderManager, connectionFingerprint } from '../settings.mjs';
import { makeServer } from '../server.mjs';

const envNames = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
const selected = kind => ({ kind, model: kind === 'openai' ? 'gpt-synthetic' : 'claude-synthetic' });

async function setup(t, env = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-cloud-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  const options = {
    path: join(directory, 'settings.json'), env,
    providerFactory: ({ env: providerEnv, settings }) => ({
      model: settings.model,
      async status() {
        calls.push({ action: 'status', kind: settings.kind, key: providerEnv[envNames[settings.kind]], model: settings.model });
        return { available: true, label: settings.kind, model: settings.model, models: [settings.model] };
      },
      async complete() {
        calls.push({ action: 'complete', kind: settings.kind, key: providerEnv[envNames[settings.kind]] });
        return { text: 'synthetic text', provider: settings.kind, model: settings.model };
      },
    }),
  };
  return { directory, options, calls, credentialDir: join(directory, 'credentials'), manager: await createProviderManager(options) };
}

function assertNoSecret(value, ...secrets) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) assert.ok(!serialized.includes(secret), 'public response or settings file must not contain a key');
}

for (const kind of ['openai', 'anthropic']) {
  test(`${kind} refresh uses the supplied key without persisting or activating it`, async t => {
    const { manager, options, credentialDir, calls } = await setup(t);
    const before = manager.settings;
    const fingerprint = manager.connectionFingerprint;
    const key = `test-${kind}-unsaved-secret`;
    const result = await manager.test({ ...selected(kind), model: '', apiKey: key, prompt: 'never persist this' });
    assert.equal(calls.at(-1).key, key);
    assert.equal(calls.at(-1).kind, kind);
    assertNoSecret(result, key);
    assert.deepEqual(manager.settings, before);
    assert.equal(manager.connectionFingerprint, fingerprint);
    await assert.rejects(readFile(options.path), { code: 'ENOENT' });
    await assert.rejects(readdir(credentialDir), { code: 'ENOENT' });
    assert.equal(calls.filter(call => call.action === 'complete').length, 0);
  });

  test(`${kind} configured environment defaults and blank keys use the environment credential`, async t => {
    const key = `test-${kind}-environment-secret`;
    const model = selected(kind).model;
    const { manager, options, calls } = await setup(t, {
      H3_PROVIDER: kind, [envNames[kind]]: key, [`H3_${kind.toUpperCase()}_MODEL`]: model,
    });
    assert.equal(manager.settings.kind, kind);
    assert.equal(manager.settings.model, model);
    assert.equal(manager.settings.hasApiKey, true);
    assert.equal(manager.settings.credentialSource, 'environment');
    const fingerprint = manager.connectionFingerprint;
    const result = await manager.configure({ ...selected(kind), apiKey: '' });
    assert.equal(calls.at(-1).key, key);
    assert.equal(manager.connectionFingerprint, fingerprint);
    assertNoSecret(result, key);
    assertNoSecret(await readFile(options.path, 'utf8'), key);
    assert.equal((await manager.test({ ...selected(kind) })).settings.credentialSource, 'environment');
    assert.equal(calls.at(-1).key, key);
  });
}

test('both cloud keys survive restart and provider switches without leaking into settings', async t => {
  const { manager, options, credentialDir, calls } = await setup(t);
  const keys = { openai: 'test-openai-saved-secret', anthropic: 'test-anthropic-saved-secret' };
  for (const kind of ['openai', 'anthropic']) {
    const result = await manager.configure({ ...selected(kind), apiKey: keys[kind] });
    assert.equal(result.settings.hasApiKey, true);
    assert.equal(result.settings.credentialSource, 'saved on server');
    assertNoSecret(result, ...Object.values(keys));
  }
  await manager.configure({ kind: 'ollama', model: 'synthetic-local', apiKey: 'ignore-local-secret' });
  const saved = JSON.parse(await readFile(options.path, 'utf8'));
  assert.deepEqual(Object.keys(saved.credentialRefs).sort(), ['anthropic', 'openai']);
  assertNoSecret(saved, ...Object.values(keys), 'ignore-local-secret');
  assert.equal((await readdir(credentialDir)).length, 2);
  const restarted = await createProviderManager({ ...options, env: { OPENAI_API_KEY: 'environment-must-not-replace-saved' } });
  for (const kind of ['openai', 'anthropic']) {
    const result = await restarted.configure({ ...selected(kind), apiKey: '' });
    assert.equal(calls.at(-1).key, keys[kind]);
    assertNoSecret(result, ...Object.values(keys));
    await restarted.complete([]);
    assert.equal(calls.at(-1).key, keys[kind]);
  }
});

test('same-model key rotation changes fingerprints, removes the old key, and persists its new identity', async t => {
  const { manager, options, credentialDir, calls } = await setup(t);
  await manager.configure({ ...selected('openai'), apiKey: 'test-rotation-first-secret' });
  const oldFingerprint = manager.connectionFingerprint;
  const oldRevision = manager.settings.credentialRevision;
  await manager.configure({ ...selected('openai'), apiKey: '' });
  assert.equal(manager.connectionFingerprint, oldFingerprint);
  await manager.configure({ ...selected('openai'), apiKey: 'test-rotation-second-secret' });
  assert.notEqual(manager.connectionFingerprint, oldFingerprint);
  assert.notEqual(manager.settings.credentialRevision, oldRevision);
  await assert.rejects(readFile(join(credentialDir, `${oldRevision}.json`)), { code: 'ENOENT' });
  assert.equal((await readdir(credentialDir)).length, 1);
  const restarted = await createProviderManager(options);
  assert.equal(restarted.connectionFingerprint, manager.connectionFingerprint);
  await restarted.complete([]);
  assert.equal(calls.at(-1).key, 'test-rotation-second-secret');
});

test('invalid credentials and settings preserve active credentials and persisted bytes', async t => {
  const { manager, options, calls, credentialDir } = await setup(t);
  await manager.configure({ ...selected('anthropic'), apiKey: 'test-valid-secret' });
  const before = await readFile(options.path, 'utf8');
  const fingerprint = manager.connectionFingerprint;
  for (const raw of [
    { ...selected('anthropic'), apiKey: 'embedded space' },
    { ...selected('anthropic'), apiKey: 'embedded\nnewline' },
    { ...selected('anthropic'), apiKey: {} },
    { ...selected('anthropic'), apiKey: 'x'.repeat(2049) },
    { ...selected('anthropic'), model: 'bad model', apiKey: 'test-unused-secret' },
    { kind: 'invalid', apiKey: 'test-unused-secret' },
  ]) {
    await assert.rejects(manager.configure(raw));
    await assert.rejects(manager.test(raw));
    assert.equal(await readFile(options.path, 'utf8'), before);
    assert.equal(manager.connectionFingerprint, fingerprint);
  }
  assert.equal((await readdir(credentialDir)).length, 1);
  await manager.complete([]);
  assert.equal(calls.at(-1).key, 'test-valid-secret');
});

test('failed settings replacement removes the staged key and keeps the previous active connection valid', async t => {
  const { manager, options, calls, credentialDir } = await setup(t);
  await manager.configure({ ...selected('openai'), apiKey: 'test-before-failed-write' });
  const original = await readFile(options.path, 'utf8');
  const originalFiles = await readdir(credentialDir);
  const fingerprint = manager.connectionFingerprint;
  const backup = `${options.path}.backup`;
  await rename(options.path, backup);
  await mkdir(options.path);
  try {
    await assert.rejects(manager.configure({ ...selected('openai'), apiKey: 'test-after-failed-write' }), /previous connection is unchanged/i);
    assert.equal(manager.connectionFingerprint, fingerprint);
    assert.deepEqual(await readdir(credentialDir), originalFiles);
    await manager.complete([]);
    assert.equal(calls.at(-1).key, 'test-before-failed-write');
  } finally {
    await rm(options.path, { recursive: true, force: true });
    await rename(backup, options.path);
  }
  assert.equal(await readFile(options.path, 'utf8'), original);
  const restarted = await createProviderManager(options);
  await restarted.complete([]);
  assert.equal(calls.at(-1).key, 'test-before-failed-write');
});

test('missing or corrupt saved keys fail startup without overwriting settings', async t => {
  const { manager, options, credentialDir } = await setup(t);
  await manager.configure({ ...selected('anthropic'), apiKey: 'test-unreadable-secret' });
  const before = await readFile(options.path, 'utf8');
  const keyPath = join(credentialDir, `${manager.settings.credentialRevision}.json`);
  await writeFile(keyPath, '{corrupt');
  await assert.rejects(createProviderManager(options), /saved API key could not be read/i);
  assert.equal(await readFile(options.path, 'utf8'), before);
  await rm(keyPath);
  await assert.rejects(createProviderManager(options), /saved API key could not be read/i);
  assert.equal(await readFile(options.path, 'utf8'), before);
});

test('HTTP refresh/save/status redact keys and same-model rotation blocks stale generation', async t => {
  const { manager, options, calls } = await setup(t);
  const server = makeServer({ provider: manager });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, body) => {
    const response = await fetch(origin + path, body === undefined ? {} : {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  const firstKey = 'test-http-first-secret';
  const secondKey = 'test-http-second-secret';
  const tested = await request('/api/connection/test', { ...selected('openai'), apiKey: firstKey });
  assert.equal(tested.status, 200);
  assertNoSecret(tested, firstKey);
  await assert.rejects(readFile(options.path), { code: 'ENOENT' });
  const saved = await request('/api/settings', { ...selected('openai'), apiKey: firstKey });
  assert.equal(saved.status, 200);
  assertNoSecret(saved, firstKey);
  const oldFingerprint = saved.body.connectionFingerprint;
  assert.equal(oldFingerprint, connectionFingerprint(saved.body.settings));
  const changed = await request('/api/settings', { ...selected('openai'), apiKey: secondKey });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.body.connectionFingerprint, oldFingerprint);
  assertNoSecret(changed, firstKey, secondKey);
  const status = await request('/api/status?refresh=1');
  assert.equal(status.status, 200);
  assertNoSecret(status, firstKey, secondKey);
  assert.equal(status.body.connectionFingerprint, changed.body.connectionFingerprint);
  const stale = await request('/api/rewrite', { prompt: 'A red cube turns once.', connectionFingerprint: oldFingerprint });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, 'connection_changed');
  assert.equal(calls.filter(call => call.action === 'complete').length, 0);
});


test('OpenRouter entered, saved and rotated keys use private storage and survive restart', async t => {
  const { manager, options, calls, credentialDir } = await setup(t, { OPENROUTER_API_KEY: 'test-environment-key' });
  const selected = { kind: 'openrouter', model: 'vendor/model' };
  const entered = 'test-openrouter-entered-key';
  const tested = await manager.test({ ...selected, apiKey: entered });
  assert.equal(calls.at(-1).key, entered);
  assert.equal(tested.settings.credentialSource, 'entered for test');
  assertNoSecret(tested, entered);
  await assert.rejects(readFile(options.path), { code: 'ENOENT' });
  const saved = await manager.configure({ ...selected, apiKey: entered });
  assert.equal(saved.settings.credentialSource, 'saved on server');
  assertNoSecret(saved, entered);
  assertNoSecret(await readFile(options.path, 'utf8'), entered);
  const fingerprint = saved.connectionFingerprint;
  const restarted = await createProviderManager(options);
  await restarted.complete([]);
  assert.equal(calls.at(-1).key, entered);
  await restarted.configure({ ...selected, apiKey: '' });
  assert.equal(restarted.connectionFingerprint, fingerprint);
  const rotated = await restarted.configure({ ...selected, apiKey: 'test-openrouter-rotated-key' });
  assert.notEqual(rotated.connectionFingerprint, fingerprint);
  assert.equal((await readdir(credentialDir)).length, 1);
  assertNoSecret(rotated, entered, 'test-openrouter-rotated-key');
  await restarted.complete([]);
  assert.equal(calls.at(-1).key, 'test-openrouter-rotated-key');
});
