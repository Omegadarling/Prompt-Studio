import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createProvider, normalizeProviderSettings, DEFAULT_LMSTUDIO_URL } from '../provider.mjs';
import { rewrite } from '../server.mjs';
import { repair } from '../repair.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

const settings = { kind: 'lmstudio', baseUrl: 'http://192.168.1.50:1234', model: 'qwen/qwen3.5-9b' };
const messages = [{ role: 'system', content: 'Keep every source constraint.' }, { role: 'user', content: 'A fox opens a green door.' }];
const text = 'integrated_multimodal_description:\n[Shot 1] A fox opens a green door.\n\noverall_soundscape:\nThe hinge creaks.\n\nnon_diegetic_music:\nN/A';
const completed = content => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], model: settings.model,
  usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } });
const response = (value, status = 200) => new Response(JSON.stringify(value), { status });
const catalog = { data: [{ id: settings.model }, { id: 'local/another-model' }, { id: settings.model }] };
const providerFor = (fetchImpl, options = {}) => createProvider({ env: {}, settings, fetchImpl, ...options });

test('LM Studio accepts a private origin or /v1 suffix without guessing a model', () => {
  assert.deepEqual(normalizeProviderSettings({ kind: 'lmstudio' }), { kind: 'lmstudio', baseUrl: DEFAULT_LMSTUDIO_URL, model: '' });
  for (const suffix of ['', '/', '/v1', '/v1/']) {
    assert.deepEqual(normalizeProviderSettings({ ...settings, baseUrl: settings.baseUrl + suffix }), settings);
  }
  for (const baseUrl of ['http://lm-node:1234/v1', 'https://lm-node.local:1234/v1/', 'http://10.0.0.2:1234', 'http://172.31.255.254:1234', 'http://localhost:1234']) {
    assert.ok(normalizeProviderSettings({ kind: 'lmstudio', baseUrl }).baseUrl);
  }
  for (const baseUrl of ['https://api.openai.com/v1', 'http://8.8.8.8/v1', 'http://169.254.169.254', 'http://[::1]:1234', 'http://user:secret@127.0.0.1:1234', 'http://127.0.0.1:1234/v1/models', 'http://127.0.0.1:1234/a/../v1', 'http://127.0.0.1:1234/v1?', 'http://127.0.0.1:1234/v1#', 'http://127.0.0.1:1234/v1?token=secret']) {
    assert.throws(() => normalizeProviderSettings({ kind: 'lmstudio', baseUrl }));
  }
});

test('LM Studio discovery only reads /v1/models, deduplicates and never loads a model', async () => {
  const calls = [];
  const provider = providerFor(async (url, options) => { calls.push({ url, options }); return response(catalog); });
  const status = await provider.status();
  assert.equal(status.available, true);
  assert.equal(status.modelsLoaded, true);
  assert.deepEqual(status.models, [settings.model, 'local/another-model']);
  assert.equal(status.baseUrl, settings.baseUrl);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, settings.baseUrl + '/v1/models');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.body, undefined);
  assert.equal(calls[0].options.headers.Authorization, undefined, 'No dummy token when authentication is disabled');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.resolvedAddress, '192.168.1.50');
});

test('discovery supports an empty selection and distinguishes missing models from failed metadata', async () => {
  const blank = providerFor(async () => response(catalog), { settings: { ...settings, model: '' } });
  const discovered = await blank.status();
  assert.equal(discovered.available, false);
  assert.equal(discovered.modelsLoaded, true);
  assert.equal(discovered.model, '');
  assert.equal(blank.model, '');
  assert.match(discovered.error, /Choose a text model/);
  await assert.rejects(blank.complete(messages), /Choose an LM Studio model/);
  const missing = await providerFor(async () => response({ data: [] })).status();
  assert.equal(missing.modelsLoaded, true);
  assert.equal(missing.available, false);
  const malformed = await providerFor(async () => response({ data: [{ id: '<script>' }] })).status();
  assert.equal(malformed.modelsLoaded, false);
  assert.deepEqual(malformed.models, []);
});

test('an optional LM Studio key is used only as a request header and raw server errors never echo it', async () => {
  const secret = 'synthetic-node-token';
  const calls = [];
  const provider = providerFor(async (url, options) => { calls.push({ url, options }); return response({ error: { message: secret } }, 401); }, { env: { LMSTUDIO_API_KEY: secret, OPENAI_API_KEY: 'must-not-send-openai' } });
  const status = await provider.status();
  assert.equal(status.available, false);
  assert.equal(JSON.stringify(status).includes(secret), false);
  assert.match(status.error, /optional API token/);
  assert.deepEqual(calls[0].options.headers, { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer synthetic-node-token' });
  await assert.rejects(provider.complete(messages), error => /HTTP 401/.test(error.message) && !error.message.includes(secret));
  assert.equal(calls.length, 2);
});

test('LM Studio sends one bounded plain chat preserving all repair turns and visible text', async t => {
  const turns = [...messages, { role: 'assistant', content: 'Current edited draft.' }, { role: 'user', content: 'Repair only the format.' }];
  const timeouts = [], calls = [];
  const original = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', value => { timeouts.push(value); return original(value); });
  const provider = providerFor(async (url, options) => { calls.push({ url, options }); return response(completed(text)); });
  const result = await provider.complete(turns, { task: 'repair', timeoutMs: 40000 });
  assert.equal(calls[0].url, settings.baseUrl + '/v1/chat/completions');
  assert.deepEqual(JSON.parse(calls[0].options.body), { model: settings.model, messages: turns, stream: false, temperature: 0.2, max_tokens: 12288 });
  assert.deepEqual(result, { text, provider: 'LM Studio', model: settings.model, usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } });
  await provider.complete(messages, { timeoutMs: 500000 });
  await provider.complete(messages);
  await provider.complete(messages, { timeoutMs: 2000000 });
  assert.deepEqual(timeouts, [40000, 500000, 1800000, 1800000]);
  assert.equal(calls.length, 4);
});

test('LM Studio rejects incomplete, refused, empty, and reasoning-only output with no retry', async () => {
  const cases = [
    { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] },
    { choices: [{ finish_reason: 'tool_calls', message: { content: 'partial' } }] },
    { choices: [{ finish_reason: 'stop', message: { content: text, refusal: 'declined' } }] },
    { choices: [{ finish_reason: 'stop', message: { content: '', reasoning_content: 'thinking only' } }] },
    completed(null), completed(''), completed('<think>Reasoning only.</think>'), completed('<think>Unfinished reasoning.'), completed('<analysis>Reasoning only.</analysis>'),
  ];
  for (const data of cases) {
    let calls = 0;
    const provider = providerFor(async () => { calls++; return response(data); });
    await assert.rejects(provider.complete(messages), /complete rewrite|finished text|no final prompt text|reply limit/);
    assert.equal(calls, 1);
  }
  const mixed = await providerFor(async () => response(completed(`<think>Internal reasoning.</think>\n${text}`))).complete(messages);
  assert.equal(mixed.text, text);
});

test('LM Studio checks every hostname lookup and rejects public or mixed answers before sending tokens', async () => {
  let lookups = 0, requests = 0;
  const provider = providerFor(async (_url, options) => { requests++; assert.equal(options.resolvedAddress, '192.168.1.50'); return response(catalog); }, {
    settings: { ...settings, baseUrl: 'http://models.local:1234' }, lookupImpl: async () => { lookups++; return [{ address: '192.168.1.50', family: 4 }]; },
  });
  await provider.status(); await provider.status();
  assert.equal(lookups, 2); assert.equal(requests, 2);
  for (const addresses of [[{ address: '8.8.8.8', family: 4 }], [{ address: '192.168.1.50', family: 4 }, { address: '8.8.8.8', family: 4 }], []]) {
    const blocked = providerFor(async () => assert.fail('Untrusted destination must not receive a request'), {
      settings: { ...settings, baseUrl: 'http://models.local:1234' }, env: { LMSTUDIO_API_KEY: 'never-send' }, lookupImpl: async () => addresses,
    });
    assert.equal((await blocked.status()).available, false);
    await assert.rejects(blocked.complete(messages), /LM Studio hostname.*private/);
  }
});

test('native LM Studio transport pins hostname to private IPv4 and rejects redirects and oversized responses', async t => {
  const calls = [];
  let oversized = false;
  const server = createServer((request, reply) => {
    calls.push({ url: request.url, host: request.headers.host, authorization: request.headers.authorization });
    if (request.url === '/v1/chat/completions') { reply.writeHead(302, { Location: 'http://8.8.8.8/' }); reply.end(); return; }
    reply.writeHead(200, { 'Content-Type': 'application/json' });
    reply.end(oversized ? JSON.stringify({ data: [], padding: 'x'.repeat(2 * 1024 * 1024) }) : JSON.stringify(catalog));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const port = server.address().port;
  const provider = createProvider({ settings: { ...settings, baseUrl: `http://synthetic.local:${port}/v1` },
    env: { LMSTUDIO_API_KEY: 'test-node-token' }, lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }] });
  assert.equal((await provider.status()).available, true);
  await assert.rejects(provider.complete(messages), /No automatic retry/);
  oversized = true;
  assert.equal((await provider.status()).available, false);
  assert.deepEqual(calls.map(({ url, host }) => ({ url, host })), ['/v1/models', '/v1/chat/completions', '/v1/models'].map(url => ({ url, host: `synthetic.local:${port}` })));
  assert.ok(calls.every(call => call.authorization === 'Bearer test-node-token'));
});

test('invalid LM Studio requests and media actions do not contact the node', async () => {
  const provider = providerFor(async () => assert.fail('No request for invalid input'));
  for (const value of [null, [], [{ role: 'tool', content: 'text' }], [{ role: 'user', content: 'image', images: ['data'] }]]) await assert.rejects(provider.complete(value), /text messages/);
  for (const timeoutMs of [0, -1, 1.1, NaN, Infinity]) await assert.rejects(provider.complete(messages, { timeoutMs }), /time budget/);
  await assert.rejects(provider.complete(messages, { task: 'storyboard-plan' }), /requires a structured plan schema/);
  await assert.rejects(provider.describeAssets(messages), /require Ollama/);
  await assert.rejects(provider.summarizeVideo(messages), /require Ollama/);
});

test('LM Studio supports central H3 rewrite and explicit repair while preserving all instructions', async () => {
  const calls = [];
  const provider = providerFor(async (_url, options) => { calls.push(JSON.parse(options.body)); return response(completed(text)); });
  const result = await rewrite({ prompt: messages[1].content, timing: 'natural', music: 'none' }, provider);
  assert.equal(result.text, text);
  assert.equal(calls.length, 1);
  const draft = text.replace('[Shot 1] ', '');
  const repaired = await repair({ prompt: messages[1].content, text: draft, timing: 'natural', music: 'none', repairGuidance: 'Only add the missing shot label.' }, provider);
  assert.equal(repaired.repair.accepted, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].messages.map(message => message.role), ['system', 'user', 'assistant', 'user']);
  assert.equal(calls[1].messages[2].content, draft);
  assert.match(calls[1].messages[3].content, /Only add the missing shot label/);
});

test('LM Studio typed storyboards preserve raw plan contracts for shared compilation', async () => {
  let calls = 0;
  const provider = providerFor(async (_url, options) => {
    calls++;
    const sent = JSON.parse(options.body);
    assert.match(sent.messages[0].content, /Response schema/);
    assert.equal(sent.response_format, undefined);
    return response(completed(JSON.stringify(robotPlan())));
  });
  const result = await rewrite({ outputFormat: 'storyboard', prompt: 'Mira stands by a door and says Ready. Later she says Still ready.',
    assets: [{ id: 'mira', type: 'picture', description: 'Mira is a small red robot standing beside a green door.' }],
    storyboard: { secondsPerChunk: 10, chunkCount: 2 }, music: 'none' }, provider);
  assert.equal(calls, 1);
  assert.deepEqual(result.validation.errors, []);
  assert.match(result.text, /\[chunk 1\]/);
  assert.match(result.text, /\[chunk 2\]/);
});
