import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProviderManager } from '../settings.mjs';

const nodeA = 'http://192.168.1.21:1234';
const nodeB = 'http://192.168.1.22:1234';
const connection = (baseUrl, apiKey = '', model = 'synthetic-local-model') => ({ kind: 'lmstudio', baseUrl, apiKey, model });

async function setup(t, env = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'prompt-lmstudio-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  const options = {
    path: join(directory, 'settings.json'), env,
    providerFactory: ({ env: providerEnv, settings }) => ({
      model: settings.model,
      async status() {
        calls.push({ action: 'status', settings, key: providerEnv.LMSTUDIO_API_KEY });
        return { available: Boolean(settings.model), label: settings.kind, model: settings.model, models: ['synthetic-local-model'] };
      },
      async complete() {
        calls.push({ action: 'complete', settings, key: providerEnv.LMSTUDIO_API_KEY });
        return { text: 'synthetic output', provider: settings.kind, model: settings.model };
      },
    }),
  };
  return { options, calls, credentialDir: join(directory, 'credentials'), manager: await createProviderManager(options) };
}

function noSecrets(value, ...secrets) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  for (const secret of secrets) assert.ok(!serialized.includes(secret), 'public data must not expose a server token');
}

test('LM Studio environment defaults allow model discovery without a token or guessed model', async t => {
  const { manager, calls, options } = await setup(t, { H3_PROVIDER: 'lmstudio' });
  assert.equal(manager.settings.kind, 'lmstudio');
  assert.equal(manager.settings.baseUrl, 'http://127.0.0.1:1234');
  assert.equal(manager.settings.model, '');
  assert.equal(manager.settings.hasApiKey, false);
  await manager.status();
  assert.equal(calls.at(-1).key, '');
  const configured = await createProviderManager({ ...options, env: {
    H3_PROVIDER: 'lmstudio', H3_LMSTUDIO_URL: `${nodeA}/v1/`, H3_LMSTUDIO_MODEL: 'configured-model',
  } });
  assert.equal(configured.settings.baseUrl, nodeA);
  assert.equal(configured.settings.model, 'configured-model');
});

test('saved LM Studio tokens are isolated by canonical node address across switches and restarts', async t => {
  const { manager, options, calls, credentialDir } = await setup(t);
  const keyA = 'test-node-A-private-token';
  const keyB = 'test-node-B-private-token';
  const savedA = await manager.configure(connection(`${nodeA}/v1/`, keyA));
  const fingerprintA = manager.connectionFingerprint;
  assert.equal(savedA.settings.baseUrl, nodeA);
  assert.equal(calls.at(-1).key, keyA);
  noSecrets(savedA, keyA);
  const testedB = await manager.test(connection(nodeB));
  assert.equal(calls.at(-1).key, '');
  assert.equal(testedB.settings.hasApiKey, false);
  assert.equal(testedB.settings.credentialRevision, '');
  assert.equal(manager.connectionFingerprint, fingerprintA);
  await manager.configure(connection(nodeB));
  assert.equal(calls.at(-1).key, '');
  await manager.complete([]);
  assert.equal(calls.at(-1).key, '');
  await manager.configure(connection(nodeB, keyB));
  await manager.configure(connection(nodeA));
  assert.equal(manager.connectionFingerprint, fingerprintA);
  assert.equal(calls.at(-1).key, keyA);
  const stored = JSON.parse(await readFile(options.path, 'utf8'));
  noSecrets(stored, keyA, keyB);
  assert.equal(Object.keys(stored.credentialRefs).length, 2);
  assert.ok(Object.keys(stored.credentialRefs).every(scope => /^lmstudio:[a-f0-9]{64}$/.test(scope)));
  assert.equal((await readdir(credentialDir)).length, 2);
  const restarted = await createProviderManager(options);
  assert.equal(restarted.connectionFingerprint, fingerprintA);
  for (const [url, key] of [[`${nodeB}/v1`, keyB], [`${nodeA}/`, keyA]]) {
    const result = await restarted.configure(connection(url));
    assert.equal(result.settings.hasApiKey, true);
    assert.equal(result.settings.credentialSource, 'saved on server');
    assert.equal(calls.at(-1).key, key);
    noSecrets(result, keyA, keyB);
  }
});

test('LM Studio environment token applies only to its configured node including /v1 aliases', async t => {
  const key = 'test-scoped-environment-token';
  const { manager, calls } = await setup(t, { LMSTUDIO_API_KEY: key, H3_LMSTUDIO_URL: `${nodeA}/v1` });
  for (const url of [nodeA, `${nodeA}/`, `${nodeA}/v1/`]) {
    const result = await manager.test(connection(url));
    assert.equal(calls.at(-1).key, key);
    assert.equal(result.settings.credentialSource, 'environment');
    assert.equal(result.settings.hasApiKey, true);
    noSecrets(result, key);
  }
  for (const url of [nodeB, 'http://127.0.0.1:1234', 'http://192.168.1.21:1235']) {
    const result = await manager.configure(connection(url));
    assert.equal(calls.at(-1).key, '');
    assert.equal(result.settings.hasApiKey, false);
    assert.equal(result.settings.credentialRevision, '');
  }
});

test('unconfigured LM Studio environment token is scoped to default localhost only', async t => {
  const key = 'test-localhost-only-token';
  const { manager, calls } = await setup(t, { LMSTUDIO_API_KEY: key });
  const remote = await manager.test(connection(nodeA));
  assert.equal(calls.at(-1).key, '');
  assert.equal(remote.settings.hasApiKey, false);
  const local = await manager.test(connection('http://127.0.0.1:1234/v1'));
  assert.equal(calls.at(-1).key, key);
  assert.equal(local.settings.credentialSource, 'environment');
});

test('transient LM Studio token checks never replace saved node tokens or write settings', async t => {
  const { manager, options, calls, credentialDir } = await setup(t);
  await manager.configure(connection(nodeA, 'test-node-A-saved'));
  const before = await readFile(options.path, 'utf8');
  const originalFiles = await readdir(credentialDir);
  const fingerprint = manager.connectionFingerprint;
  for (const url of [nodeA, nodeB]) {
    const result = await manager.test(connection(url, 'test-transient-node-token', ''));
    assert.equal(calls.at(-1).key, 'test-transient-node-token');
    assert.equal(result.settings.credentialSource, 'entered for test');
    assert.equal(result.settings.credentialRevision, 'unsaved');
    noSecrets(result, 'test-transient-node-token', 'test-node-A-saved');
    assert.equal(await readFile(options.path, 'utf8'), before);
    assert.deepEqual(await readdir(credentialDir), originalFiles);
    assert.equal(manager.connectionFingerprint, fingerprint);
  }
  await manager.complete([]);
  assert.equal(calls.at(-1).key, 'test-node-A-saved');
  await manager.test(connection(nodeB));
  assert.equal(calls.at(-1).key, '');
});

test('LM Studio token rotation changes its fingerprint and leaves another node credential intact', async t => {
  const { manager, options, calls, credentialDir } = await setup(t);
  await manager.configure(connection(nodeA, 'test-A-first'));
  const oldRevision = manager.settings.credentialRevision;
  const oldFingerprint = manager.connectionFingerprint;
  await manager.configure(connection(nodeB, 'test-B-untouched'));
  const otherFingerprint = manager.connectionFingerprint;
  await manager.configure(connection(`${nodeA}/v1`, 'test-A-second'));
  assert.notEqual(manager.connectionFingerprint, oldFingerprint);
  await assert.rejects(readFile(join(credentialDir, `${oldRevision}.json`)), { code: 'ENOENT' });
  assert.equal((await readdir(credentialDir)).length, 2);
  const restarted = await createProviderManager(options);
  assert.equal(restarted.connectionFingerprint, manager.connectionFingerprint);
  await restarted.configure(connection(nodeB));
  assert.equal(restarted.connectionFingerprint, otherFingerprint);
  assert.equal(calls.at(-1).key, 'test-B-untouched');
});

test('failed LM Studio settings replacement retains the old node token and removes its staged replacement', async t => {
  const { manager, options, calls, credentialDir } = await setup(t);
  await manager.configure(connection(nodeA, 'test-before-write-failure'));
  const original = await readFile(options.path, 'utf8');
  const files = await readdir(credentialDir);
  const fingerprint = manager.connectionFingerprint;
  const backup = `${options.path}.backup`;
  await rename(options.path, backup);
  await mkdir(options.path);
  try {
    await assert.rejects(manager.configure(connection(nodeA, 'test-after-write-failure')), /previous connection is unchanged/i);
    assert.equal(manager.connectionFingerprint, fingerprint);
    assert.deepEqual(await readdir(credentialDir), files);
    await manager.complete([]);
    assert.equal(calls.at(-1).key, 'test-before-write-failure');
  } finally {
    await rm(options.path, { recursive: true, force: true });
    await rename(backup, options.path);
  }
  assert.equal(await readFile(options.path, 'utf8'), original);
  const restarted = await createProviderManager(options);
  await restarted.complete([]);
  assert.equal(calls.at(-1).key, 'test-before-write-failure');
});

test('saved LM Studio credential records must match their canonical node scope', async t => {
  const { manager, options, credentialDir } = await setup(t);
  await manager.configure(connection(nodeA, 'test-bound-node-token'));
  const before = await readFile(options.path, 'utf8');
  const keyPath = join(credentialDir, `${manager.settings.credentialRevision}.json`);
  const record = JSON.parse(await readFile(keyPath, 'utf8'));
  assert.equal(record.baseUrl, nodeA);
  await writeFile(keyPath, JSON.stringify({ ...record, baseUrl: nodeB }));
  await assert.rejects(createProviderManager(options), /saved API key could not be read/i);
  assert.equal(await readFile(options.path, 'utf8'), before);
});
