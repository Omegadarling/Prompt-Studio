import test from 'node:test';
import assert from 'node:assert/strict';
import { localGenerationBudget } from '../local-generation-budget.mjs';
import { createProvider } from '../provider.mjs';

const messages = [{ role: 'system', content: 'Preserve the scene.' }, { role: 'user', content: 'Mira opens a green door.' }];
const planSchema = { type: 'object', properties: { result: { type: 'string' } }, required: ['result'], additionalProperties: false };
const response = value => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
const settings = kind => ({ kind, baseUrl: kind === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:1234', model: 'synthetic-local-model' });
const completed = (kind, text, count = 20) => kind === 'ollama'
  ? { done: true, done_reason: 'stop', message: { content: text }, prompt_eval_count: 100, eval_count: count }
  : { choices: [{ finish_reason: 'stop', message: { content: text } }], usage: { prompt_tokens: 100, completion_tokens: count, total_tokens: count + 100 } };

test('full script budgets cover ordinary H3, creative storyboards and Verbatim plans', () => {
  for (const context of [undefined, {}, { mode: 'reference' }, { outputFormat: 'storyboard', task: 'storyboard-plan' },
    { task: 'storyboard-plan', creativity: 'literal', outputFormat: 'h3' }, { task: 'storyboard-plan', creativity: 'literal', outputFormat: 'storyboard' }]) {
    assert.deepEqual(localGenerationBudget(context), { outputTokens: 32768, contextTokens: 65536 });
  }
});

test('expansion, explicit repair and bounded field patches retain smaller budgets', () => {
  for (const context of [{ task: 'expand' }, { task: 'repair' }, { task: 'storyboard-plan', replyKind: 'patch' },
    { replyKind: 'patch', outputFormat: 'storyboard' }]) {
    assert.deepEqual(localGenerationBudget(context), { outputTokens: 12288, contextTokens: 32768 });
  }
  // A repair that must return a whole long script is a full script again.
  assert.deepEqual(localGenerationBudget({ task: 'repair', replyKind: 'script' }), { outputTokens: 32768, contextTokens: 65536 });
});

for (const kind of ['ollama', 'lmstudio']) {
  test(`${kind} accepts a complete long script beyond the former reply cap in one request`, async () => {
    // A transport fixture, not a claim about a real model's tokenizer or quality.
    const fullText = 'A smooth turn toward the green doorway. '.repeat(1500);
    let calls = 0;
    const provider = createProvider({ settings: settings(kind), env: {}, fetchImpl: async (_url, options) => {
      calls++;
      const body = JSON.parse(options.body);
      if (kind === 'ollama') {
        assert.equal(body.options.num_predict, 32768);
        assert.equal(body.options.num_ctx, 65536);
        assert.equal(body.think, false);
      } else assert.equal(body.max_tokens, 32768);
      return response(completed(kind, fullText, 15000));
    } });
    const result = await provider.complete(messages);
    assert.equal(result.text, fullText);
    assert.equal(result.usage.completion_tokens, 15000);
    assert.equal(calls, 1);
  });

  test(`${kind} routes small tasks to the old output allowance`, async () => {
    let calls = 0;
    const provider = createProvider({ settings: settings(kind), env: {}, fetchImpl: async (_url, options) => {
      calls++;
      const body = JSON.parse(options.body);
      if (kind === 'ollama') {
        assert.equal(body.options.num_predict, 12288);
        assert.equal(body.options.num_ctx, 32768);
      } else assert.equal(body.max_tokens, 12288);
      return response(completed(kind, '{"result":"Small reply"}'));
    } });
    for (const context of [{ task: 'expand' }, { task: 'repair' }, { task: 'storyboard-plan', planSchema, replyKind: 'patch' }]) {
      await provider.complete(messages, context);
    }
    assert.equal(calls, 3);
  });

  test(`${kind} length failures identify the actual reply allowance without applying partial text or retrying`, async () => {
    for (const [context, limit, produced] of [[{}, 32768, 32001], [{ task: 'storyboard-plan', planSchema, replyKind: 'patch' }, 12288, 12001]]) {
      let calls = 0;
      const provider = createProvider({ settings: settings(kind), env: {}, fetchImpl: async () => {
        calls++;
        const reply = completed(kind, 'PRIVATE_UNFINISHED_JSON_FRAGMENT', produced);
        if (kind === 'ollama') reply.done_reason = 'length';
        else reply.choices[0].finish_reason = 'length';
        return response(reply);
      } });
      await assert.rejects(provider.complete(messages, context), error => {
        assert.equal(error.code, kind === 'ollama' ? 'OLLAMA_OUTPUT_LIMIT' : 'LMSTUDIO_OUTPUT_LIMIT');
        assert.equal(error.retryable, true);
        const readable = error.message.replaceAll(',', '');
        assert.ok(readable.includes(String(limit)), 'The requested output allowance should be reported');
        assert.ok(readable.includes(String(produced)), 'The provider-reported completion count should be reported');
        assert.match(error.message, /previous result.*unchanged/);
        assert.match(error.message, /No automatic retry/);
        assert.ok(!error.message.includes('PRIVATE_UNFINISHED_JSON_FRAGMENT'));
        return true;
      });
      assert.equal(calls, 1);
    }
  });
}

test('Ollama full-script context admits longer input while reserving the larger reply', async () => {
  let calls = 0;
  const provider = createProvider({ settings: settings('ollama'), env: {}, fetchImpl: async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body);
    assert.equal(body.messages[0].content.length, 75000);
    assert.equal(body.options.num_ctx, 65536);
    assert.equal(body.options.num_predict, 32768);
    return response(completed('ollama', 'Complete script.'));
  } });
  const longerInput = [{ role: 'user', content: 'a'.repeat(75000) }];
  assert.equal((await provider.complete(longerInput)).text, 'Complete script.');
  await assert.rejects(provider.complete(longerInput, { task: 'expand' }), /context budget.*Nothing was truncated/s);
  await assert.rejects(provider.complete([{ role: 'user', content: 'a'.repeat(100000) }]), /context budget.*Nothing was truncated/s);
  assert.equal(calls, 1, 'Oversized requests must fail before inference');
});

test('larger local generation budgets do not expand paid cloud output allowances', async () => {
  for (const kind of ['openrouter', 'openai', 'anthropic']) {
    let calls = 0;
    const provider = createProvider({ settings: { kind, model: 'synthetic-cloud-model' },
      env: { OPENROUTER_API_KEY: 'synthetic-key', OPENAI_API_KEY: 'synthetic-key', ANTHROPIC_API_KEY: 'synthetic-key' },
      fetchImpl: async (_url, options) => {
        calls++;
        const body = JSON.parse(options.body);
        assert.equal(kind === 'openai' ? body.max_output_tokens : body.max_tokens, 8192);
        if (kind === 'openai') return response({ status: 'completed', output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Complete.' }] }] });
        if (kind === 'anthropic') return response({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Complete.' }] });
        return response({ choices: [{ finish_reason: 'stop', message: { content: 'Complete.' } }] });
      } });
    assert.equal((await provider.complete(messages)).text, 'Complete.');
    assert.equal(calls, 1);
  }
});
