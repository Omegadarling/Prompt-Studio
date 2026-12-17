import test from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeServer, APP_ID, VERSION, isPrivateClient } from '../server.mjs';
import { createProvider } from '../provider.mjs';
import { createProviderManager } from '../settings.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';
import { combineStoryboardText } from '../storyboard.mjs';

const input = { prompt: 'A claymation fox opens a green door.' };
const formatted = 'integrated_multimodal_description: [Shot 1] Claymation, a small fox opens a green door. The camera holds a static shot.\n\noverall_soundscape: The hinge creaks as the door opens.\n\nnon_diegetic_music: N/A';
const storyboardInput = {
  outputFormat: 'storyboard', prompt: 'A small red robot opens a door. No music.',
  assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }],
  storyboard: { secondsPerChunk: 10, chunkCount: 1 }, music: 'none',
};
const storyboardInputs = {
  shared_continuity: 'Keep the same small red robot and green door throughout.',
  script: '[chunk 1]\nsubject_definitions: <Subject 1> is the small red robot from <Picture 1>.\n\nsummary: [reference generation] <Subject 1> opens a green door.\n\nretention_analysis: <Subject 1> (appears in [Shot 1]): fully_preserved - robot identity is retained.\n\ndetailed_description: The visual style follows the reference. [Shot 1] <Subject 1>, the small red robot, stands beside the green door. From 1.000 to 8.000 seconds, the robot opens the door.\n\noverall_soundscape: The hinge creaks as the door opens.\n\nnon_diegetic_music: N/A',
};
const storyboardText = `[shared]\n${storyboardInputs.shared_continuity}\n\n${storyboardInputs.script}`;

function fakeProvider(overrides = {}) {
  const calls = { status: 0, complete: [] };
  return {
    calls,
    async status() { calls.status++; return { available: true, label: 'Synthetic test provider', model: 'synthetic/test' }; },
    async complete(messages) {
      calls.complete.push(messages);
      return { text: formatted, model: 'synthetic/test', usage: { total_tokens: 42 } };
    },
    ...overrides,
  };
}

async function start(t, provider = fakeProvider()) {
  const server = makeServer({ provider });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  const { port } = server.address();
  const host = `127.0.0.1:${port}`;
  function request(path = '/api/health', { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path, method, agent: false,
        headers: { Host: host, ...(method === 'POST' ? { Origin: `http://${host}`, 'Content-Type': 'application/json' } : {}), ...headers },
      }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data;
          try { data = JSON.parse(text); } catch { data = text; }
          resolve({ status: response.statusCode, headers: response.headers, data });
        });
      });
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('Synthetic local HTTP test timed out.')));
      req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
    });
  }
  return { server, provider, request, host, port };
}

test('server starts on ephemeral loopback and health does not contact a provider', async (t) => {
  const { server, provider, request } = await start(t);
  assert.equal(server.address().address, '127.0.0.1');
  const response = await request();
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { app: APP_ID, version: VERSION, pid: process.pid });
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.match(response.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(response.headers['content-security-policy'], /media-src 'self' blob:/);
  assert.match(response.headers['content-security-policy'], /img-src 'self' data: blob:/);
  assert.equal(provider.calls.status, 0);
  assert.equal(provider.calls.complete.length, 0);
});

test('browser voice catalog is served as JavaScript without inference', async (t) => {
  const { provider, request } = await start(t);
  const response = await request('/voices.mjs');
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /text\/javascript/);
  assert.match(response.data, /export const VOICE_PRESETS/);
  assert.equal(provider.calls.complete.length, 0);
});

test('project and timeline browser modules are served without inference', async (t) => {
  const { provider, request } = await start(t);
  for (const path of ['/projects.mjs', '/project-store.mjs', '/timeline.mjs', '/timeline-editor.js', '/completion-sounds.js']) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /text\/javascript/);
    assert.match(response.data, /export (?:async )?function/);
  }
  assert.equal(provider.calls.complete.length, 0);
});

test('LAN deployment blocks forwarded requests and distinguishes private clients', async (t) => {
  const { request, provider } = await start(t);
  assert.equal((await request('/api/status', { headers: { 'X-Forwarded-For': '192.168.1.20' } })).status, 403);
  assert.equal(provider.calls.status, 0);
  for (const ip of ['192.168.1.9', '10.0.0.2', '172.16.2.3', '127.0.0.1', '::ffff:192.168.1.2', '::1']) assert.equal(isPrivateClient(ip), true);
  for (const ip of ['8.8.8.8', '172.32.0.1', '192.168.999.1', '0.0.0.0', 'garbage']) assert.equal(isPrivateClient(ip), false);
});

test('settings routes check origin, save only explicitly, and never request completion', async (t) => {
  let saves = 0, tests = 0;
  const config = { kind: 'ollama', baseUrl: 'http://192.168.1.20:11434', model: 'qwen3.5:latest' };
  const provider = fakeProvider({
    settings: config,
    async configure(raw) { saves++; return { settings: raw, provider: await this.status() }; },
    async test(raw) { tests++; return { settings: raw, provider: await this.status() }; }
  });
  const { request } = await start(t, provider);
  assert.equal((await request('/api/settings', { method: 'POST', headers: { Origin: 'http://elsewhere' }, body: config })).status, 403);
  assert.equal(saves, 0);
  assert.equal((await request('/api/connection/test', { method: 'POST', body: config })).status, 200);
  assert.equal(tests, 1); assert.equal(saves, 0);
  assert.equal((await request('/api/settings', { method: 'POST', body: config })).status, 200);
  assert.equal(saves, 1); assert.equal(provider.calls.complete.length, 0);
  assert.deepEqual((await request('/api/status')).data.settings, config);
});

test('shared manager rejects missing or stale connection fingerprints before any provider work', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'h3-shared-connection-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = { status: 0, complete: [] };
  const manager = await createProviderManager({ env: {}, path: join(directory, 'settings.json'),
    providerFactory: ({ settings }) => ({
      model: settings.model,
      async status() { calls.status++; return { available: true, label: settings.kind, model: settings.model }; },
      async complete() { calls.complete.push(settings); return { text: formatted, provider: settings.kind, model: settings.model }; },
    }),
  });
  const { request } = await start(t, manager);
  const oldTab = (await request('/api/status')).data;
  assert.equal(oldTab.settings.kind, 'ollama');
  assert.match(oldTab.connectionFingerprint, /^[a-f0-9]{64}$/);
  const changed = await request('/api/settings', { method: 'POST', body: { kind: 'openrouter', model: 'synthetic/cloud' } });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.data.connectionFingerprint, oldTab.connectionFingerprint);
  const statusCalls = calls.status;
  for (const connectionFingerprint of [undefined, oldTab.connectionFingerprint]) {
    const stale = await request('/api/rewrite', { method: 'POST', body: { ...input, connectionFingerprint } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.code, 'connection_changed');
    assert.match(stale.data.error, /No model request was sent/);
    const staleRepair = await request('/api/repair', { method: 'POST', body: { ...input, text: formatted, connectionFingerprint } });
    assert.equal(staleRepair.status, 409);
    assert.equal(staleRepair.data.code, 'connection_changed');
  }
  assert.deepEqual(calls.complete, []);
  assert.equal(calls.status, statusCalls, 'a rejected rewrite does not even contact provider status');
  const reviewed = await request('/api/rewrite', { method: 'POST', body: { ...input, connectionFingerprint: changed.data.connectionFingerprint } });
  assert.equal(reviewed.status, 200);
  assert.equal(reviewed.data.provider, 'openrouter');
  assert.equal(calls.complete.length, 1);
  const repaired = await request('/api/repair', { method: 'POST', body: { ...input, text: formatted, connectionFingerprint: changed.data.connectionFingerprint } });
  assert.equal(repaired.status, 200);
  assert.equal(repaired.data.provider, 'openrouter');
  assert.equal(repaired.data.repair.reason, 'unchanged');
  assert.equal(calls.complete.length, 2, 'Manual repair uses only the reviewed connection once');
});

test('a delayed old status remains paired with old settings and cannot overwrite the new cache', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'h3-status-snapshot-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let releaseOld;
  let enteredOld;
  let oldCheck = true;
  let statusCalls = 0;
  const started = new Promise((resolve) => { enteredOld = resolve; });
  const delayed = new Promise((resolve) => { releaseOld = resolve; });
  const manager = await createProviderManager({ env: {}, path: join(directory, 'settings.json'),
    providerFactory: ({ settings }) => ({
      model: settings.model,
      async status() {
        statusCalls++;
        if (oldCheck) { oldCheck = false; enteredOld(); await delayed; }
        return { available: true, label: settings.kind, model: settings.model };
      },
      async complete() { assert.fail('Status race must not generate anything.'); },
    }),
  });
  const { request } = await start(t, manager);
  t.after(() => releaseOld());
  const pending = request('/api/status?refresh=1');
  await started;
  const changed = await request('/api/settings', { method: 'POST', body: { kind: 'ollama', baseUrl: 'http://192.168.1.20:11434', model: 'synthetic-new' } });
  assert.equal(changed.status, 200);
  releaseOld();
  const oldResponse = (await pending).data;
  assert.equal(oldResponse.settings.model, 'qwen3.5:latest');
  assert.equal(oldResponse.provider.model, 'qwen3.5:latest');
  assert.notEqual(oldResponse.connectionFingerprint, changed.data.connectionFingerprint);
  const current = (await request('/api/status')).data;
  assert.equal(current.settings.model, 'synthetic-new');
  assert.equal(current.provider.model, 'synthetic-new');
  assert.equal(current.connectionFingerprint, changed.data.connectionFingerprint);
  assert.equal(statusCalls, 2, 'the completed old request did not invalidate the new status cache');
});

test('Host allowlist rejects foreign hosts before reading health or contacting a provider', async (t) => {
  const { request, provider, port } = await start(t);
  for (const host of [`attacker.example:${port}`, '127.0.0.1', `127.0.0.1.attacker.example:${port}`]) {
    const response = await request('/api/status', { headers: { Host: host } });
    assert.equal(response.status, 403, host);
  }
  assert.equal((await request('/api/health', { headers: { Host: `localhost:${port}` } })).status, 200);
  assert.equal(provider.calls.status, 0);
  assert.equal(provider.calls.complete.length, 0);
});

test('cross-origin and missing-origin POSTs are rejected before paid provider use', async (t) => {
  const { request, provider } = await start(t);
  for (const origin of ['https://attacker.example', 'null', '']) {
    const response = await request('/api/rewrite', { method: 'POST', headers: { Origin: origin }, body: input });
    assert.equal(response.status, 403, origin);
  }
  assert.equal(provider.calls.complete.length, 0);
});

test('POST content-type, JSON, and input validation failures never call the provider', async (t) => {
  const { request, provider } = await start(t);
  assert.equal((await request('/api/rewrite', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: input })).status, 415);
  assert.equal((await request('/api/rewrite', { method: 'POST', body: '{broken' })).status, 400);
  for (const body of [{}, null, [], { prompt: ' ' }, { ...input, duration: -1 }, { ...input, mode: 'reference' }]) {
    const response = await request('/api/rewrite', { method: 'POST', body });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(typeof response.data.error, 'string');
  }
  assert.equal(provider.calls.complete.length, 0);
});

test('local validation reports guide errors without consuming provider usage', async (t) => {
  const { request, provider } = await start(t);
  const good = await request('/api/validate', { method: 'POST', body: { ...input, text: formatted } });
  assert.equal(good.status, 200);
  assert.deepEqual(good.data.errors, []);
  assert.ok(good.data.warnings.length);
  const bad = await request('/api/validate', { method: 'POST', body: { ...input, text: 'A fox.' } });
  assert.equal(bad.status, 200);
  assert.ok(bad.data.errors.length);
  assert.equal((await request('/api/validate', { method: 'POST', body: { ...input, text: 42 } })).status, 400);
  assert.equal(provider.calls.complete.length, 0);
  assert.equal(provider.calls.status, 0);
});

test('one rewrite returns the formatted result, metadata and independent validation', async (t) => {
  const { request, provider } = await start(t);
  const response = await request('/api/rewrite', { method: 'POST', body: input });
  assert.equal(response.status, 200);
  assert.equal(response.data.text, formatted);
  assert.equal(response.data.storyboardInputs, undefined);
  assert.equal(response.data.model, 'synthetic/test');
  assert.deepEqual(response.data.validation.errors, []);
  assert.deepEqual(response.data.usage, { total_tokens: 42 });
  assert.equal(provider.calls.complete.length, 1);
  assert.deepEqual(provider.calls.complete[0].map((message) => message.role), ['system', 'user']);
  assert.equal(JSON.parse(provider.calls.complete[0][1].content).prompt, input.prompt);
});

test('storyboard rewrite returns separate node inputs alongside the compatible canonical text', async (t) => {
  const provider = fakeProvider({ async complete(messages) {
    this.calls.complete.push(messages);
    return { text: JSON.stringify(robotPlan(1, { speech: false })), model: 'synthetic/test' };
  } });
  const { request } = await start(t, provider);
  const response = await request('/api/rewrite', { method: 'POST', body: storyboardInput });
  assert.equal(response.status, 200);
  assert.equal(response.data.text, combineStoryboardText(response.data.storyboardInputs));
  assert.equal(response.data.storyboardInputs.shared_continuity, storyboardInputs.shared_continuity);
  assert.match(response.data.storyboardInputs.script, /\[Shot 1\]/);
  assert.deepEqual(response.data.validation.errors, []);
  assert.doesNotMatch(response.data.storyboardInputs.script, /\[shared\]/);
  assert.doesNotMatch(response.data.storyboardInputs.shared_continuity, /\[shared\]|\[chunk/);
  assert.match(response.data.storyboardReport, /shared_continuity/);
  assert.equal(provider.calls.complete.length, 1, 'Splitting a generated result requires no extra inference');
});

test('storyboard validation accepts separate inputs including empty continuity without provider usage', async (t) => {
  const { request, provider } = await start(t);
  const canonical = await request('/api/validate', { method: 'POST', body: { ...storyboardInput, text: storyboardText } });
  const separated = await request('/api/validate', { method: 'POST', body: { ...storyboardInput, storyboardInputs } });
  assert.equal(canonical.status, 200);
  assert.equal(separated.status, 200);
  assert.deepEqual(separated.data, canonical.data, 'Both representations validate the same output');
  assert.deepEqual(separated.data.errors || separated.data.validation?.errors, []);
  const empty = await request('/api/validate', { method: 'POST', body: { ...storyboardInput, storyboardInputs: { ...storyboardInputs, shared_continuity: '' } } });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data.errors || empty.data.validation?.errors, []);
  assert.equal(provider.calls.complete.length, 0);
  assert.equal(provider.calls.status, 0);
});

test('repair HTTP preflight rejects invalid current drafts and guidance before provider work', async (t) => {
  const { request, provider } = await start(t);
  for (const body of [input, { ...input, text: '' }, { ...input, text: 123 }, { ...input, text: 'x'.repeat(80001) },
    ...[null, 42, [], 'x'.repeat(6001)].map(repairGuidance => ({ ...input, text: formatted, repairGuidance })),
    { ...input, storyboardInputs }, { ...storyboardInput, storyboardInputs: {} },
    { ...storyboardInput, text: storyboardText, storyboardInputs }]) {
    const response = await request('/api/repair', { method: 'POST', body });
    assert.equal(response.status, 400);
    assert.equal(typeof response.data.error, 'string');
  }
  assert.equal((await request('/api/repair', { method: 'POST', headers: { Origin: 'http://elsewhere' }, body: { ...input, text: formatted } })).status, 403);
  assert.equal((await request('/api/repair', { method: 'POST', headers: { 'X-Forwarded-For': '127.0.0.1' }, body: { ...input, text: formatted } })).status, 403);
  assert.equal((await request('/api/repair', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: { ...input, text: formatted } })).status, 415);
  assert.equal((await request('/api/repair', { method: 'POST', body: '{broken' })).status, 400);
  assert.equal((await request('/api/repair', { method: 'POST', body: { ...input, text: 'x'.repeat(170000) } })).status, 413);
  assert.equal(provider.calls.complete.length, 0);
  assert.equal(provider.calls.status, 0);
});

test('repair HTTP returns recomputed issues, accepted output and separate storyboard fields', async (t) => {
  const provider = fakeProvider({ async complete(messages) { this.calls.complete.push(messages); return { text: storyboardText, provider: 'Ollama' }; } });
  const { request } = await start(t, provider);
  const original = { ...storyboardInputs, script: storyboardInputs.script.replace('detailed_description: The visual style follows the reference. [Shot 1]', 'detailed_description: The visual style follows the reference.') };
  const response = await request('/api/repair', { method: 'POST', body: { ...storyboardInput, storyboardInputs: original,
    repairGuidance: 'Keep the door green.', validation: { errors: [], warnings: [] } } });
  assert.equal(response.status, 200);
  assert.equal(provider.calls.complete.length, 1, 'Manual Ollama repair has no automatic second correction');
  assert.ok(response.data.previousValidation.errors.length);
  assert.deepEqual(response.data.validation.errors, []);
  assert.deepEqual(response.data.storyboardInputs, storyboardInputs);
  assert.equal(response.data.text, storyboardText);
  assert.deepEqual(response.data.repair, { accepted: true, changed: true, reason: 'accepted' });
  assert.match(response.data.storyboardReport, /shared_continuity/);
});

// Long enough that the repair asks for one chunk at a time.
const longChunk = (index, shot = true) => storyboardInputs.script.replace('[chunk 1]', `[chunk ${index}]`)
  .replace('[Shot 1] ', shot ? '[Shot 1] ' : '').replace('opens the door.\n', `opens the door.${' The amber light catches the brass edge as dust drifts through the workshop.'.repeat(16)}\n`);
const longStoryboard = shots => ({ ...storyboardInput, storyboard: { secondsPerChunk: 10, chunkCount: shots.length },
  storyboardInputs: { ...storyboardInputs, script: shots.map((shot, index) => longChunk(index + 1, shot)).join('\n\n') } });
const chunkFields = longChunk(1).replace('[chunk 1]\n', '');

test('repair streams per-part progress as NDJSON and keeps a plain JSON reply for other callers', async (t) => {
  const provider = fakeProvider({ async complete(messages) {
    this.calls.complete.push(JSON.parse(messages.at(-1).content).task);
    if (this.calls.complete.length === 2) throw new Error('Synthetic model stopped early. Nothing else is known.');
    return { text: chunkFields, provider: 'Ollama', usage: { total_tokens: 10 } };
  } });
  const { request } = await start(t, provider);
  const body = longStoryboard([false, false, false]);
  const response = await request('/api/repair', { method: 'POST', headers: { Accept: 'application/x-ndjson' }, body });
  assert.equal(response.status, 200);
  assert.match(response.headers['content-type'], /application\/x-ndjson/);
  const events = response.data.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.slice(0, -1).map(event => [event.type, event.label]), [
    ['progress', 'Fixing chunk 1 (part 1 of 3)'], ['progress', 'Fixing chunk 2 (part 2 of 3)'], ['progress', 'Fixing chunk 3 (part 3 of 3)']]);
  const { result } = events.at(-1);
  assert.equal(events.at(-1).type, 'result');
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted', partial: true,
    notes: ['Chunk 2 was left as it was: Synthetic model stopped early.'] });
  assert.equal(result.storyboardInputs.script, [longChunk(1), longChunk(2, false), longChunk(3)].join('\n\n'));
  assert.ok(result.validation.errors.length && result.validation.errors.every(error => error.startsWith('Chunk 2: ')));
  assert.equal(provider.calls.complete.length, 3);
  assert.ok(provider.calls.complete.every((task, index) => task.includes(`ONLY [chunk ${index + 1}]`)));

  const plain = await request('/api/repair', { method: 'POST', body: longStoryboard([true, false]) });
  assert.equal(plain.status, 200);
  assert.match(plain.headers['content-type'], /application\/json/);
  assert.deepEqual(plain.data.repair, { accepted: true, changed: true, reason: 'accepted' });
  // The diagnostic trace is returned only to a caller that asks for it.
  const traced = await request('/api/repair', { method: 'POST', body: { ...longStoryboard([true, false]), repairTrace: true } });
  assert.deepEqual(traced.data.repair.trace.map(entry => [entry.part, entry.attempt, entry.outcome]), [['Chunk 2', 1, undefined], ['Chunk 2', 1, 'applied']]);
  assert.equal(traced.data.repair.trace[0].reply, chunkFields);

  const failing = fakeProvider({ async complete() { throw new Error('Synthetic provider is offline.'); } });
  const second = await start(t, failing);
  const failed = await second.request('/api/repair', { method: 'POST', headers: { Accept: 'application/x-ndjson' }, body });
  assert.equal(failed.status, 200, 'A streamed failure arrives as its final event');
  assert.deepEqual(failed.data.trim().split('\n').map(line => JSON.parse(line)).at(-1), { type: 'error', error: 'Synthetic provider is offline.' });
  assert.equal((await second.request('/api/repair', { method: 'POST', body: { ...input, text: formatted } })).status, 502, 'The busy lock is released');
});

test('a repair whose browser disconnected finishes its current request but starts no further part', async (t) => {
  let release, began, calls = 0;
  const started = new Promise(resolve => { began = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const provider = fakeProvider({ async complete() { calls++; began(); await pending; return { text: chunkFields }; } });
  const { request, port, host } = await start(t, provider);
  const abandoned = httpRequest({ host: '127.0.0.1', port, path: '/api/repair', method: 'POST', agent: false,
    headers: { Host: host, Origin: `http://${host}`, 'Content-Type': 'application/json', Accept: 'application/x-ndjson' } });
  abandoned.on('error', () => {});
  abandoned.end(JSON.stringify(longStoryboard([false, false, false])));
  await started;
  abandoned.destroy();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal((await request('/api/repair', { method: 'POST', body: { ...input, text: formatted } })).status, 409, 'The request in flight still holds the lock');
  release();
  let status = 409;
  for (let attempt = 0; attempt < 50 && status === 409; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    status = (await request('/api/validate', { method: 'POST', body: { ...input, text: formatted } })).status === 200
      && (await request('/api/settings', { method: 'POST', body: {} })).status;
  }
  assert.notEqual(status, 409, 'The lock is released once the in-flight request ends');
  assert.equal(calls, 1, 'No model request is made for a reader that is gone');
});

test('a running repair shares the lock with repairs, rewrites, assets and connection changes', async (t) => {
  let release, began, settingCalls = 0, assetCalls = 0, completeCalls = 0;
  const started = new Promise(resolve => { began = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const provider = fakeProvider({ async complete() { completeCalls++; began(); return pending; },
    async configure() { settingCalls++; }, async test() { settingCalls++; }, async describeAssets() { assetCalls++; } });
  const { request } = await start(t, provider);
  t.after(() => release({ text: formatted }));
  const first = request('/api/repair', { method: 'POST', body: { ...input, text: formatted } });
  await started;
  for (const [path, body] of [['/api/repair', { ...input, text: formatted }], ['/api/rewrite', input],
    ['/api/assets/suggest', input], ['/api/assets/describe', {}], ['/api/settings', {}], ['/api/connection/test', {}]]) {
    assert.equal((await request(path, { method: 'POST', body })).status, 409, path);
  }
  assert.equal((await request('/api/validate', { method: 'POST', body: { ...input, text: formatted } })).status, 200);
  assert.equal(completeCalls, 1);
  assert.equal(settingCalls, 0);
  assert.equal(assetCalls, 0);
  release({ text: formatted });
  assert.equal((await first).status, 200);
  assert.equal((await request('/api/repair', { method: 'POST', body: { ...input, text: formatted } })).status, 200);
  assert.equal(completeCalls, 2);
});

test('connection changes in progress block repair before completion work', async (t) => {
  let release, began;
  const started = new Promise(resolve => { began = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const provider = fakeProvider({ async configure() { began(); return pending; } });
  const { request } = await start(t, provider);
  t.after(() => release({ settings: {}, provider: {} }));
  const save = request('/api/settings', { method: 'POST', body: {} });
  await started;
  assert.equal((await request('/api/repair', { method: 'POST', body: { ...input, text: formatted } })).status, 409);
  assert.equal(provider.calls.complete.length, 0);
  release({ settings: {}, provider: {} });
  assert.equal((await save).status, 200);
});

test('failed and malformed repair replies return 502, a failed reply is never re-sent, and the busy lock is released', async (t) => {
  // One scripted reply per HTTP request. Only the complete-but-unusable reply
  // earns a second model request, which spells out the required format.
  const replies = [new Error('Reply limit reached.'), null, { text: '' }, { text: 'Not a complete H3 prompt.' }, { text: formatted, finish_reason: 'length' }];
  const expectedCalls = [1, 1, 1, 2, 1];
  let current = 0, calls = 0;
  const provider = fakeProvider({ async complete() {
    calls++;
    const reply = current < replies.length ? replies[current] : { text: formatted };
    if (reply instanceof Error) throw Object.assign(reply, { code: 'OLLAMA_OUTPUT_LIMIT' });
    return reply;
  } });
  const { request } = await start(t, provider);
  for (current = 0; current < replies.length; current++) {
    calls = 0;
    const response = await request('/api/repair', { method: 'POST', body: { ...input, text: formatted } });
    assert.equal(response.status, 502);
    assert.equal(response.data.text, undefined, 'No partial output is offered to replace the current draft');
    assert.equal(typeof response.data.error, 'string');
    assert.equal(calls, expectedCalls[current], `reply ${current}`);
  }
  assert.equal((await request('/api/repair', { method: 'POST', body: { ...input, text: formatted } })).status, 200);
});

test('storyboard validation rejects malformed split values and duplicate shared blocks before inference', async (t) => {
  const { request, provider } = await start(t);
  for (const invalid of [
    null, [], {},
    { ...storyboardInputs, shared_continuity: 42 },
    { ...storyboardInputs, script: 42 },
    { ...storyboardInputs, script: storyboardText },
    { ...storyboardInputs, shared_continuity: '[shared]\nRepeated shared header.' },
  ]) {
    const response = await request('/api/validate', { method: 'POST', body: { ...storyboardInput, storyboardInputs: invalid } });
    assert.equal(response.status, 400, JSON.stringify(invalid));
    assert.equal(typeof response.data.error, 'string');
  }
  assert.equal(provider.calls.complete.length, 0);
  assert.equal(provider.calls.status, 0);
});

test('a running rewrite rejects concurrent paid work but permits local validation', async (t) => {
  let release;
  let began;
  const started = new Promise((resolve) => { began = resolve; });
  const pending = new Promise((resolve) => { release = resolve; });
  let paidCalls = 0;
  const provider = fakeProvider({ async complete() { paidCalls++; began(); return pending; } });
  const { request } = await start(t, provider);
  t.after(() => release({ text: formatted }));
  const first = request('/api/rewrite', { method: 'POST', body: input });
  await started;
  const second = await request('/api/rewrite', { method: 'POST', body: input });
  assert.equal(second.status, 409);
  assert.equal((await request('/api/repair', { method: 'POST', body: { ...input, text: formatted } })).status, 409);
  assert.equal(paidCalls, 1);
  const validation = await request('/api/validate', { method: 'POST', body: { ...input, text: formatted } });
  assert.equal(validation.status, 200);
  release({ text: formatted, model: 'synthetic/test' });
  assert.equal((await first).status, 200);
  assert.equal((await request('/api/rewrite', { method: 'POST', body: input })).status, 200);
  assert.equal(paidCalls, 2, 'busy state is cleared after completion');
});

test('provider failure is readable, has no automatic retry and releases the busy state', async (t) => {
  let calls = 0;
  const provider = fakeProvider({ async complete() { calls++; if (calls === 1) throw new Error('Synthetic provider unavailable.'); return { text: formatted }; } });
  const { request } = await start(t, provider);
  const response = await request('/api/rewrite', { method: 'POST', body: input });
  assert.equal(response.status, 502);
  assert.equal(response.data.error, 'Synthetic provider unavailable.');
  assert.equal(calls, 1);
  assert.equal((await request('/api/rewrite', { method: 'POST', body: input })).status, 200);
  assert.equal(calls, 2);
});

test('shared asset module is served as JavaScript and structured cards reach the provider once', async (t) => {
  const { request, provider } = await start(t);
  const module = await request('/assets.mjs');
  assert.equal(module.status, 200);
  assert.match(module.headers['content-type'], /text\/javascript/);
  assert.match(module.data, /export function numberAssets/);
  const response = await request('/api/rewrite', { method: 'POST', body: { ...input, mode: 'i2v', assets: [{ id: 'opening', type: 'picture', description: 'Clay fox before the closed door.' }] } });
  assert.equal(response.status, 200);
  const payload = JSON.parse(provider.calls.complete[0][1].content);
  assert.equal(payload.referenceNotes, 'Picture 1 — Clay fox before the closed door.');
  assert.equal(payload.assets, undefined);
  assert.equal(provider.calls.complete.length, 1);
});

test('output-limit failures preserve the specific code without exposing partial text or retrying', async (t) => {
  let calls = 0;
  const { request } = await start(t, fakeProvider({ async complete() { calls++; throw Object.assign(new Error('Reply limit reached.'), { code: 'OLLAMA_OUTPUT_LIMIT', retryable: true, partial: 'unfinished' }); } }));
  const response = await request('/api/rewrite', { method: 'POST', body: input });
  assert.equal(response.status, 502);
  assert.deepEqual(response.data, { error: 'Reply limit reached.', code: 'OLLAMA_OUTPUT_LIMIT', retryable: true });
  assert.equal(calls, 1);
});

test('asset suggestions use the saved connection, preserve numbered slots and share the inference lock', async (t) => {
  let finish, began;
  const started = new Promise(resolve => { began = resolve; });
  const pending = new Promise(resolve => { finish = resolve; });
  let assetCalls = 0;
  const config = { kind: 'ollama', baseUrl: 'http://192.168.1.20:11434', model: 'synthetic' };
  const { request, provider } = await start(t, fakeProvider({ settings: config, async describeAssets() { assetCalls++; began(); return pending; } }));
  t.after(() => finish({ assets: [], warnings: [] }));
  const { connectionFingerprint } = (await request('/api/status')).data;
  assert.equal((await request('/api/assets/suggest', { method: 'POST', body: input })).data.code, 'connection_changed');
  assert.equal(assetCalls, 0);
  const first = request('/api/assets/suggest', { method: 'POST', body: { ...input, mode: 'reference', connectionFingerprint } });
  await started;
  assert.equal((await request('/api/rewrite', { method: 'POST', body: { ...input, connectionFingerprint } })).status, 409);
  assert.equal((await request('/api/repair', { method: 'POST', body: { ...input, text: formatted, connectionFingerprint } })).status, 409);
  assert.equal(provider.calls.complete.length, 0);
  finish({ assets: [{ type: 'picture', sourceNumber: 2, description: 'The door.' }], warnings: [] });
  const response = await first;
  assert.equal(response.status, 200);
  assert.deepEqual(response.data.assets.map(a => a.description), ['', 'Suggested asset: The door.']);
  assert.equal(assetCalls, 1);
});

test('a pasted script is checked without a brief, except in Verbatim, and nothing else runs without one', async (t) => {
  const { request, provider } = await start(t), post = (path, body) => request(path, { method: 'POST', body: { ...input, prompt: ' \n', ...body } });
  const checked = await post('/api/validate', { text: formatted }); assert.equal(checked.status, 200); assert.ok(Array.isArray(checked.data.errors));
  assert.deepEqual(checked.data, (await request('/api/validate', { method: 'POST', body: { ...input, text: formatted } })).data);
  for (const response of [await post('/api/validate', { text: formatted, creativity: 'literal' }), await post('/api/rewrite', {}), await post('/api/repair', { text: formatted })]) { assert.equal(response.status, 400); assert.match(response.data.error, /video idea/); }
  const storyboard = { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: 2 }, mode: 'reference', assets: [] };
  const pasted = await post('/api/validate', { ...storyboard, storyboardInputs: { shared_continuity: '', script: '[chunk 1]\ndetailed_description:\nLook. [Shot 1] Rook stands. From 1 to 4 seconds, Rook waves.\n\n[chunk 2]\ndetailed_description:\nLook. [Shot 1] Rook sits. From 2 to 4 seconds, Rook naps.' } });
  assert.equal(pasted.status, 200, 'nor a reference for the default ComfyUI start'); assert.ok(Array.isArray(pasted.data.errors));
  assert.match((await post('/api/rewrite', { ...storyboard, prompt: 'Rook naps.' })).data.error, /Describe the reference assets/);
  assert.equal(provider.calls.complete.length, 0);
});

test('a model that cannot see pictures is named by a code, and no other code gets out', async (t) => {
  const config = { kind: 'ollama', baseUrl: 'http://192.168.1.20:11434', model: 'synthetic' };
  let code = 'cannot_see';
  const { request } = await start(t, fakeProvider({ settings: config, async describeAssets() { throw Object.assign(new Error('synthetic can’t see pictures.'), { code }); } }));
  const { connectionFingerprint } = (await request('/api/status')).data, ask = () => request('/api/assets/suggest', { method: 'POST', body: { ...input, mode: 'reference', connectionFingerprint } });
  assert.deepEqual((await ask()).data, { error: 'synthetic can’t see pictures.', code: 'cannot_see' });
  code = 'ECONNRESET'; assert.deepEqual(Object.keys((await ask()).data), ['error']);
});

test('media routes reject wrong origin and file paths without model inference', async (t) => {
  let assetCalls = 0;
  const { request } = await start(t, fakeProvider({ async describeAssets() { assetCalls++; } }));
  assert.equal((await request('/api/assets/describe', { method: 'POST', headers: { Origin: 'https://outside.invalid' }, body: {} })).status, 403);
  const bad = await request('/api/assets/describe', { method: 'POST', body: { asset: { type: 'picture', path: 'C:/private.png' } } });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /file paths/i);
  assert.equal(assetCalls, 0);
});

test('provider status is cached and does not submit a completion', async (t) => {
  const { request, provider } = await start(t);
  for (let i = 0; i < 2; i++) {
    const response = await request('/api/status');
    assert.equal(response.status, 200);
    assert.equal(response.data.provider.available, true);
    assert.equal(response.data.sources.length, 2);
  }
  assert.equal(provider.calls.status, 1);
  assert.equal(provider.calls.complete.length, 0);
});

const messages = [{ role: 'system', content: 'Synthetic formatting instruction.' }, { role: 'user', content: 'Synthetic scene.' }];
const dummyEnv = { OPENROUTER_API_KEY: 'synthetic-test-key-do-not-use', H3_REWRITE_MODEL: 'synthetic/test' };
function fakeResponse(payload, status = 200) { return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } }); }

test('direct provider sends exactly one bounded request and returns complete text', async () => {
  const requests = [];
  const provider = createProvider({ env: dummyEnv, fetchImpl: async (url, options) => {
    requests.push({ url, options });
    return fakeResponse({ choices: [{ finish_reason: 'stop', message: { content: formatted } }], model: 'synthetic/test', usage: { total_tokens: 42 } });
  } });
  const result = await provider.complete(messages);
  assert.equal(result.text, formatted);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requests[0].options.redirect, 'error');
  assert.deepEqual(JSON.parse(requests[0].options.body).messages, messages);
  assert.ok(requests[0].options.signal instanceof AbortSignal);
});

test('truncated, missing and refused completions never become successful results or retry', async () => {
  for (const finish_reason of ['length', 'content_filter', 'tool_calls', undefined]) {
    let calls = 0;
    const provider = createProvider({ env: dummyEnv, fetchImpl: async () => { calls++; return fakeResponse({ choices: [{ finish_reason, message: { content: formatted } }] }); } });
    await assert.rejects(provider.complete(messages), /did not return a complete rewrite/);
    assert.equal(calls, 1);
  }
  const empty = createProvider({ env: dummyEnv, fetchImpl: async () => fakeResponse({ choices: [{ finish_reason: 'stop', message: { content: '' } }] }) });
  await assert.rejects(empty.complete(messages), /no prompt text/);
});

test('direct provider errors are sanitized and ambiguous network failure never retries', async () => {
  for (const failure of ['network', 'http', 'invalid-json']) {
    let calls = 0;
    const provider = createProvider({ env: dummyEnv, fetchImpl: async () => {
      calls++;
      if (failure === 'network') throw new Error(`Do not leak ${dummyEnv.OPENROUTER_API_KEY}`);
      if (failure === 'invalid-json') return new Response('not json', { status: 200 });
      return fakeResponse({ error: { message: `Do not leak ${dummyEnv.OPENROUTER_API_KEY}` } }, 401);
    } });
    await assert.rejects(provider.complete(messages), (error) => {
      assert.ok(!error.message.includes(dummyEnv.OPENROUTER_API_KEY));
      assert.match(error.message, failure === 'network' ? /may still incur usage/ : /could not complete/);
      return true;
    });
    assert.equal(calls, 1, failure);
  }
});

test('direct provider status checks authentication only and reports configuration failures', async () => {
  const requests = [];
  const provider = createProvider({ env: dummyEnv, fetchImpl: async (url, options) => { requests.push({ url, method: options.method }); return fakeResponse({ data: {} }); } });
  assert.equal((await provider.status()).available, true);
  assert.deepEqual(requests, [{ url: 'https://openrouter.ai/api/v1/key', method: 'GET' }]);
  const unavailable = createProvider({ env: dummyEnv, fetchImpl: async () => fakeResponse({ error: {} }, 401) });
  assert.equal((await unavailable.status()).available, false);
});
