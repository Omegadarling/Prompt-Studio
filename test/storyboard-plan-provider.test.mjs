import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createProvider } from '../provider.mjs';

const planSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    subjects: { type: 'array', items: { type: 'string' } },
    events: { type: 'array', items: {
      type: 'object', additionalProperties: false,
      properties: { start: { type: 'number' }, end: { type: 'number' }, action: { type: 'string' } },
      required: ['start', 'end', 'action'],
    } },
  },
  required: ['subjects', 'events'],
};
const planText = JSON.stringify({ subjects: ['Mira'], events: [{ start: 13.918, end: 20.1, action: 'Mira opens the green door.' }] }, null, 2);
const messages = [
  { role: 'system', content: `Return one typed storyboard plan as strict JSON. Use global event times; the application compiles chunk-local H3 fields. Schema: ${JSON.stringify(planSchema)}` },
  { role: 'user', content: 'Mira opens the green door from 13.918 to 20.100 seconds.' },
];
const context = { task: 'storyboard-plan', outputFormat: 'storyboard', mode: 'reference', chunkCount: 2,
  storyboard: { secondsPerChunk: 15, chunkCount: 2 }, planSchema, timeoutMs: 40000 };
const localSettings = { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'synthetic-local:latest' };
const cloudSettings = { kind: 'openrouter', model: 'synthetic/selected-model' };
const response = value => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
const localReply = text => ({ done: true, done_reason: 'stop', model: localSettings.model, message: { content: text } });
const cloudReply = text => ({ choices: [{ finish_reason: 'stop', message: { content: text } }], model: cloudSettings.model });

test('Ollama sends the supplied plan schema and leaves the JSON reply for the central compiler', async () => {
  const requests = [];
  const provider = createProvider({ settings: localSettings, fetchImpl: async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return response(localReply(planText));
  } });
  const result = await provider.complete(messages, context);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${localSettings.baseUrl}/api/chat`);
  assert.deepEqual(requests[0].body.format, planSchema);
  assert.deepEqual(requests[0].body.messages, messages);
  assert.equal(requests[0].body.model, localSettings.model);
  assert.equal(requests[0].body.think, false);
  assert.equal(requests[0].body.stream, false);
  assert.equal(requests[0].body.options.num_ctx, 65536);
  assert.equal(requests[0].body.options.num_predict, 32768);
  assert.equal(result.text, planText);
  assert.equal(result.provider, 'Ollama');
});

test('direct OpenRouter preserves plan instructions and raw JSON without requiring schema support', async t => {
  const timeouts = [];
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', milliseconds => { timeouts.push(milliseconds); return originalTimeout(milliseconds); });
  const requests = [];
  const provider = createProvider({ settings: cloudSettings, env: { OPENROUTER_API_KEY: 'synthetic-key' }, fetchImpl: async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return response(cloudReply(planText));
  } });
  const result = await provider.complete(messages, context);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.deepEqual(requests[0].body, { model: cloudSettings.model, messages, temperature: 0.2, max_tokens: 8192 });
  assert.equal(result.text, planText);
  assert.equal(result.provider, 'OpenRouter');
  assert.deepEqual(timeouts, [40000]);
  await provider.complete(messages, { ...context, timeoutMs: 300000 });
  assert.deepEqual(timeouts, [40000, 120000]);
});

test('saved OpenRouter connector receives the same plan contract and returns raw JSON once', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'h3-storyboard-plan-connector-'));
  t.after(async () => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    await rm(directory, { recursive: true, force: true });
  });
  const adapter = join(directory, 'connector.mjs');
  await writeFile(adapter, `export const calls = [];
export function createOpenRouterDispatcher() {
  return async (name, args) => {
    calls.push({ name, args });
    return ${JSON.stringify(cloudReply(planText))};
  };
}
`, 'utf8');
  const connector = await import(pathToFileURL(adapter).href);
  const provider = createProvider({ settings: cloudSettings, env: { H3_CONNECTOR_PATH: adapter },
    fetchImpl: async () => assert.fail('A saved connector must not use the direct API path') });
  const result = await provider.complete(messages, context);
  assert.equal(result.text, planText);
  assert.deepEqual(connector.calls, [{ name: 'chat_completion', args: {
    model: cloudSettings.model, systemPrompt: messages[0].content, prompt: messages[1].content,
    temperature: 0.2, maxTokens: 8192,
  } }]);
});

test('plan context without a schema fails before either adapter makes a request', async () => {
  for (const settings of [localSettings, cloudSettings]) {
    let calls = 0;
    const provider = createProvider({ settings, env: { OPENROUTER_API_KEY: 'synthetic-key' }, fetchImpl: async () => { calls++; return response({}); } });
    for (const invalid of [undefined, null, [], 'schema']) {
      await assert.rejects(provider.complete(messages, { ...context, planSchema: invalid }), /requires a structured plan schema/);
    }
    assert.equal(calls, 0);
  }
});

test('stopped plan JSON stays raw while truncated plan responses are rejected without retry', async () => {
  for (const settings of [localSettings, cloudSettings]) {
    let calls = 0;
    const incompleteJSON = '{"subjects":';
    const provider = createProvider({ settings, env: { OPENROUTER_API_KEY: 'synthetic-key' }, fetchImpl: async () => {
      calls++;
      const reply = settings.kind === 'ollama' ? localReply(incompleteJSON) : cloudReply(incompleteJSON);
      if (calls === 2) {
        if (settings.kind === 'ollama') reply.done_reason = 'length';
        else reply.choices[0].finish_reason = 'length';
      }
      return response(reply);
    } });
    assert.equal((await provider.complete(messages, context)).text, incompleteJSON, 'Plan parsing belongs to the central compiler');
    await assert.rejects(provider.complete(messages, context), /reply limit|complete rewrite/);
    assert.equal(calls, 2, 'Truncation does not cause another inference call');
  }
});

test('explicit storyboard repair keeps its legacy six-field schema and serialization', async () => {
  const fields = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
  const chunk = Object.fromEntries(fields.map(field => [field, `Synthetic ${field} prose.`]));
  const data = { shared_continuity: 'Mira remains the same character.', chunk_1: chunk, chunk_2: chunk };
  let request;
  const provider = createProvider({ settings: localSettings, fetchImpl: async (_url, options) => {
    request = JSON.parse(options.body);
    return response(localReply(JSON.stringify(data)));
  } });
  const result = await provider.complete(messages, { ...context, task: 'repair' });
  assert.deepEqual(request.format.required, ['shared_continuity', 'chunk_1', 'chunk_2']);
  assert.deepEqual(request.format.properties.chunk_1.required, fields);
  assert.match(result.text, /^\[shared\]\nMira remains the same character\.\n\n\[chunk 1\]/);
  for (const field of fields) assert.ok(result.text.includes(`${field}:\nSynthetic ${field} prose.`));
  assert.match(result.text, /\[chunk 2\]/);
});
