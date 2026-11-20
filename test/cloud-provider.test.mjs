import test from 'node:test';
import assert from 'node:assert/strict';
import { createProvider, normalizeProviderSettings, DEFAULT_OPENAI_MODEL, DEFAULT_ANTHROPIC_MODEL } from '../provider.mjs';
import { rewrite } from '../server.mjs';
import { repair } from '../repair.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

const messages = [{ role: 'system', content: 'Preserve the supplied scene and format.' }, { role: 'user', content: 'A fox opens a green door.' }];
const replyText = 'integrated_multimodal_description:\n[Shot 1] A fox opens a green door.\n\noverall_soundscape:\nThe hinge creaks.\n\nnon_diegetic_music:\nN/A';
const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const completed = (kind, text = replyText) => kind === 'openai'
  ? { status: 'completed', model: 'gpt-4.1', output: [{ type: 'reasoning', summary: [] }, { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }], usage: { input_tokens: 10, output_tokens: 20 } }
  : { stop_reason: 'end_turn', model: 'claude-sonnet-4-5', content: [{ type: 'text', text }], usage: { input_tokens: 10, output_tokens: 20 } };
const environment = { OPENAI_API_KEY: 'synthetic-openai-secret', ANTHROPIC_API_KEY: 'synthetic-anthropic-secret' };
const makeProvider = (kind, fetchImpl, model) => createProvider({ settings: { kind, ...(model ? { model } : {}) }, env: environment, fetchImpl });

test('direct cloud providers normalize fixed destinations and provider-specific defaults without retaining keys', () => {
  for (const [kind, model] of [['openai', DEFAULT_OPENAI_MODEL], ['anthropic', DEFAULT_ANTHROPIC_MODEL]]) {
    assert.deepEqual(normalizeProviderSettings({ kind, baseUrl: 'https://untrusted.example', apiKey: 'secret' }), { kind, baseUrl: '', model });
    assert.deepEqual(normalizeProviderSettings({ kind, model: 'ft:gpt-4.1:org:model:123' }), { kind, baseUrl: '', model: 'ft:gpt-4.1:org:model:123' });
  }
});

test('OpenAI discovers models with its key, excludes known non-text IDs, and checks manual IDs against the full catalog', async () => {
  const calls = [];
  const ids = ['gpt-4.1', 'gpt-4.1-mini', 'o3', 'gpt-image-1', 'text-embedding-3-large', 'omni-moderation-latest', 'whisper-1', 'tts-1', 'gpt-realtime', 'gpt-audio', 'sora-2', 'dall-e-3', 'babbage-002', 'gpt-4o-mini-transcribe', 'gpt-4o-search-preview', 'gpt-3.5-turbo-instruct', 'o3-deep-research', 'gpt-4.1'];
  const provider = makeProvider('openai', async (url, options) => { calls.push({ url, options }); return response({ data: ids.map(id => ({ id })) }); }, 'gpt-image-1');
  const status = await provider.status();
  assert.equal(status.available, true, 'Manual IDs use the full API catalog, not a guessed capability whitelist');
  assert.equal(status.modelsLoaded, true);
  assert.deepEqual(status.models, ['gpt-4.1', 'gpt-4.1-mini', 'o3']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/models');
  assert.equal(calls[0].options.method, 'GET');
  assert.equal(calls[0].options.body, undefined);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer synthetic-openai-secret');
  assert.equal(JSON.stringify(status).includes('synthetic-openai-secret'), false);
});

test('Anthropic follows paginated model metadata and preserves listed order without generating', async () => {
  const calls = [];
  const provider = makeProvider('anthropic', async (url, options) => {
    calls.push({ url, options });
    return response(calls.length === 1
      ? { data: [{ id: 'claude-sonnet-4-5' }], has_more: true, last_id: 'claude-sonnet-4-5' }
      : { data: [{ id: 'claude-haiku-4-5' }], has_more: false, last_id: 'claude-haiku-4-5' });
  });
  const status = await provider.status();
  assert.equal(status.available, true);
  assert.equal(status.modelsLoaded, true);
  assert.deepEqual(status.models, ['claude-sonnet-4-5', 'claude-haiku-4-5']);
  assert.deepEqual(calls.map(call => call.url), ['https://api.anthropic.com/v1/models?limit=1000', 'https://api.anthropic.com/v1/models?limit=1000&after_id=claude-sonnet-4-5']);
  for (const { options } of calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.body, undefined);
    assert.equal(options.headers['x-api-key'], 'synthetic-anthropic-secret');
    assert.equal(options.headers['anthropic-version'], '2023-06-01');
  }
});

test('Anthropic resolves a stable alias with metadata and never silently changes the selected model', async () => {
  const calls = [];
  const provider = makeProvider('anthropic', async url => {
    calls.push(url);
    return response(calls.length === 1 ? { data: [{ id: 'claude-sonnet-4-5-20250929' }], has_more: false }
      : { type: 'model', id: 'claude-sonnet-4-5-20250929' });
  });
  const status = await provider.status();
  assert.equal(status.available, true);
  assert.equal(status.model, 'claude-sonnet-4-5');
  assert.equal(provider.model, 'claude-sonnet-4-5');
  assert.equal(calls[1], 'https://api.anthropic.com/v1/models/claude-sonnet-4-5');
});

test('discovery distinguishes a valid empty list or unavailable selection from a failed list', async () => {
  const empty = await makeProvider('openai', async () => response({ data: [] })).status();
  assert.equal(empty.available, false);
  assert.equal(empty.modelsLoaded, true);
  assert.deepEqual(empty.models, []);
  assert.match(empty.error, /selected model/);
  let calls = 0;
  const missing = await makeProvider('anthropic', async () => ++calls === 1 ? response({ data: [{ id: 'claude-other' }], has_more: false }) : response({ error: { message: environment.ANTHROPIC_API_KEY } }, 404)).status();
  assert.equal(missing.available, false);
  assert.equal(missing.modelsLoaded, true);
  assert.deepEqual(missing.models, ['claude-other']);
  assert.equal(missing.error.includes(environment.ANTHROPIC_API_KEY), false);
  const malformed = await makeProvider('openai', async () => response({ data: [{ id: '<script>' }] })).status();
  assert.equal(malformed.modelsLoaded, false);
  assert.deepEqual(malformed.models, []);
});

test('missing API keys make no network requests and do not fall back to another provider', async () => {
  for (const kind of ['openai', 'anthropic']) {
    const provider = createProvider({ settings: { kind }, env: {}, fetchImpl: async () => assert.fail('No request without a key') });
    assert.equal((await provider.status()).available, false);
    await assert.rejects(provider.complete(messages), /API key/);
  }
});

test('Anthropic fails repeated pagination with no partial list and no endless retry', async () => {
  let calls = 0;
  const provider = makeProvider('anthropic', async () => { calls++; return response({ data: [{ id: 'claude-sonnet-4-5' }], has_more: true, last_id: 'claude-sonnet-4-5' }); });
  const status = await provider.status();
  assert.equal(calls, 2);
  assert.equal(status.modelsLoaded, false);
  assert.deepEqual(status.models, []);
  assert.match(status.error, /pagination/);
});

test('OpenAI Responses preserves all roles and uses bounded non-stored text generation', async t => {
  const timeouts = [];
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', ms => { timeouts.push(ms); return originalTimeout(ms); });
  const turns = [...messages, { role: 'assistant', content: 'Current edited draft.' }, { role: 'user', content: 'Repair only the missing shot label.' }];
  const calls = [];
  const provider = makeProvider('openai', async (url, options) => { calls.push({ url, options }); return response(completed('openai')); });
  const result = await provider.complete(turns, { task: 'repair', timeoutMs: 40000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.openai.com/v1/responses');
  assert.deepEqual(JSON.parse(calls[0].options.body), { model: DEFAULT_OPENAI_MODEL, input: turns, max_output_tokens: 8192, store: false });
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(result.text, replyText);
  assert.equal(result.provider, 'OpenAI');
  assert.deepEqual(result.usage, { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 });
  await provider.complete(messages, { timeoutMs: 300000 });
  assert.deepEqual(timeouts, [40000, 120000]);
});

test('Anthropic preserves every system, user, and assistant turn and combines cache usage', async () => {
  const turns = [...messages, { role: 'assistant', content: 'Current edited draft.' }, { role: 'system', content: 'Additional formatting rule.' }, { role: 'user', content: 'Repair only the missing shot label.' }];
  let sent;
  const provider = makeProvider('anthropic', async (url, options) => {
    sent = { url, options };
    return response({ ...completed('anthropic'), usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 5 } });
  });
  const result = await provider.complete(turns, { task: 'repair' });
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.deepEqual(JSON.parse(sent.options.body), { model: DEFAULT_ANTHROPIC_MODEL, system: 'Preserve the supplied scene and format.\n\nAdditional formatting rule.', messages: turns.filter(turn => turn.role !== 'system'), max_tokens: 8192 });
  assert.equal(result.text, replyText);
  assert.equal(result.provider, 'Anthropic');
  assert.deepEqual(result.usage, { prompt_tokens: 60, completion_tokens: 5, total_tokens: 65 });
});

test('cloud storyboard plans keep the schema instructions and raw JSON for central compilation', async () => {
  const schema = { type: 'object', properties: { events: { type: 'array' } }, required: ['events'] };
  const turns = [{ role: 'system', content: `Return one typed storyboard plan. Schema: ${JSON.stringify(schema)}` }, messages[1]];
  const plan = '{"events":[]}';
  for (const kind of ['openai', 'anthropic']) {
    const sent = [];
    const provider = makeProvider(kind, async (_url, options) => { sent.push(JSON.parse(options.body)); return response(completed(kind, plan)); });
    assert.equal((await provider.complete(turns, { task: 'storyboard-plan', planSchema: schema })).text, plan);
    assert.ok(JSON.stringify(sent[0]).includes('typed storyboard plan'));
    assert.ok(JSON.stringify(sent[0]).includes('events'));
    assert.equal(sent.length, 1);
    for (const planSchema of [undefined, null, [], 'schema']) await assert.rejects(provider.complete(turns, { task: 'storyboard-plan', planSchema }), /requires a structured plan schema/);
    assert.equal(sent.length, 1);
  }
});

test('cloud replies reject truncated, refused, and empty output with exactly one request', async () => {
  const cases = [
    ['openai', { ...completed('openai'), status: 'incomplete' }],
    ['openai', { ...completed('openai'), output: [{ type: 'message', role: 'assistant', status: 'in_progress', content: [{ type: 'output_text', text: 'partial' }] }] }],
    ['openai', { ...completed('openai'), output: [{ type: 'message', role: 'assistant', content: [{ type: 'refusal', refusal: 'declined' }] }] }],
    ['openai', completed('openai', '')],
    ['anthropic', { ...completed('anthropic'), stop_reason: 'max_tokens' }],
    ['anthropic', { ...completed('anthropic'), stop_reason: 'refusal' }],
    ['anthropic', { ...completed('anthropic'), stop_details: { type: 'refusal' } }],
    ['anthropic', { ...completed('anthropic'), stop_reason: 'tool_use' }],
    ['anthropic', completed('anthropic', '')],
  ];
  for (const [kind, data] of cases) {
    let calls = 0;
    const provider = makeProvider(kind, async () => { calls++; return response(data); });
    await assert.rejects(provider.complete(messages), /complete rewrite|declined|no prompt text/);
    assert.equal(calls, 1);
  }
});

test('network and API errors never echo provider secrets, raw errors, or responses', async () => {
  for (const kind of ['openai', 'anthropic']) {
    const secret = environment[kind === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'];
    for (const fetchImpl of [async () => { throw new Error(secret); }, async () => response({ error: { message: secret } }, 401), async () => new Response(secret, { status: 302, headers: { Location: 'https://untrusted.example' } })]) {
      const provider = makeProvider(kind, fetchImpl);
      const status = await provider.status();
      assert.equal(status.available, false);
      assert.equal(JSON.stringify(status).includes(secret), false);
      await assert.rejects(provider.complete(messages), error => !error.message.includes(secret) && /No automatic retry/.test(error.message));
    }
  }
});

test('response payloads are bounded and malformed JSON is rejected', async () => {
  for (const data of ['{"data":' + ' '.repeat(2 * 1024 * 1024), 'not JSON']) {
    const provider = makeProvider('openai', async () => new Response(data));
    const status = await provider.status();
    assert.equal(status.available, false);
    assert.match(status.error, /unreadable or oversized/);
  }
});

test('invalid messages, budgets, and local-media actions never send cloud requests', async () => {
  for (const kind of ['openai', 'anthropic']) {
    const provider = makeProvider(kind, async () => assert.fail('Invalid or media request must not reach the cloud'));
    for (const invalid of [[], null, [{ role: 'user', content: 'image', images: ['data'] }], [{ role: 'tool', content: 'tool result' }]]) await assert.rejects(provider.complete(invalid), /text messages/);
    for (const timeoutMs of [0, -1, 1.5, Infinity]) await assert.rejects(provider.complete(messages, { timeoutMs }), /time budget/);
    await assert.rejects(provider.describeAssets(messages), /local Ollama/);
    await assert.rejects(provider.summarizeVideo(messages), /local Ollama/);
  }
});

test('both cloud adapters support central H3 rewrite and explicit repair without automatic paid corrections', async () => {
  for (const kind of ['openai', 'anthropic']) {
    let calls = 0;
    const provider = makeProvider(kind, async () => { calls++; return response(completed(kind, replyText)); });
    const result = await rewrite({ prompt: 'A fox opens a green door.', timing: 'natural', music: 'none' }, provider);
    assert.equal(result.text, replyText);
    assert.equal(calls, 1);
    const draft = replyText.replace('[Shot 1] ', '');
    const fixed = await repair({ prompt: 'A fox opens a green door.', timing: 'natural', music: 'none', text: draft, repairGuidance: 'Keep all current wording; fix the missing shot label.' }, provider);
    assert.equal(fixed.repair.accepted, true);
    assert.equal(fixed.text, replyText);
    assert.equal(calls, 2);
    const imperfect = makeProvider(kind, async () => { calls++; return response(completed(kind, draft)); });
    const retained = await rewrite({ prompt: 'A fox opens a green door.', timing: 'natural', music: 'none' }, imperfect);
    assert.ok(retained.validation.errors.length);
    assert.equal(calls, 3, 'A completed cloud draft with format issues is not automatically regenerated');
  }
});

test('both cloud adapters return typed storyboards that compile through the shared pipeline', async () => {
  for (const kind of ['openai', 'anthropic']) {
    let calls = 0;
    const provider = makeProvider(kind, async () => { calls++; return response(completed(kind, JSON.stringify(robotPlan()))); });
    const result = await rewrite({ outputFormat: 'storyboard', prompt: 'Mira stands by a door and says Ready. Later she says Still ready.',
      assets: [{ id: 'mira', type: 'picture', description: 'Mira is a small red robot standing beside the green door.' }],
      storyboard: { secondsPerChunk: 10, chunkCount: 2 }, music: 'none' }, provider);
    assert.equal(calls, 1);
    assert.deepEqual(result.validation.errors, []);
    assert.match(result.text, /\[chunk 1\]/);
    assert.match(result.text, /\[chunk 2\]/);
    assert.match(result.text, /<d>\[English\] Still ready\.<\/d>/);
  }
});
