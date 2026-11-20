import test from 'node:test';
import assert from 'node:assert/strict';
import { rewrite } from '../server.mjs';
import { literalJob, makeLiteralPlan } from './fixtures/literal-plan.mjs';

const input = { prompt: 'A clay fox opens the door. No music.' };
const draft = 'integrated_multimodal_description: A clay fox opens the door.\n\noverall_soundscape: A hinge creaks.\n\nnon_diegetic_music: N/A';
const corrected = draft.replace('A clay fox', '[Shot 1] A clay fox');
const expansion = JSON.stringify({
  scene_and_composition: 'A clay fox stands at a door.',
  lighting_and_color: 'Soft light falls across the fox and door.',
  surface_and_environment_detail: 'Handmade clay textures are visible.',
  existing_action_detail: 'The fox opens the door in one smooth movement.',
  camera_and_continuity: 'Keep the fox and door in the same frame.',
  constraints_and_sound: 'The door hinge creaks. No music.',
});

test('local scripts can pass the former five-minute deadline and retain one shared correction budget', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const budgets = [];
  const result = await rewrite(input, { settings: { kind: 'ollama' }, async complete(_messages, context) {
    budgets.push(context.timeoutMs);
    if (budgets.length === 1) now += 6 * 60 * 1000;
    return { provider: 'Ollama', text: budgets.length === 1 ? draft : corrected };
  } });
  assert.deepEqual(budgets, [1800000, 1440000]);
  assert.equal(result.text, corrected);
  assert.equal(result.repair.applied, true);
});

test('local Fluff expansion and formatting share thirty minutes rather than restarting the timeout per pass', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const budgets = [];
  const result = await rewrite({ ...input, creativity: 'fluff' }, { settings: { kind: 'lmstudio' }, async complete(_messages, context) {
    budgets.push(context.timeoutMs);
    now += 6 * 60 * 1000;
    return { provider: 'LM Studio', text: budgets.length === 1 ? expansion : corrected };
  } });
  assert.deepEqual(budgets, [1800000, 1440000]);
  assert.equal(result.text, corrected);

  let calls = 0;
  await assert.rejects(rewrite({ ...input, creativity: 'fluff' }, { async complete() {
    calls++;
    now += 1800000;
    return { text: expansion };
  } }), /time budget ended after expansion/);
  assert.equal(calls, 1, 'An exhausted shared budget must not submit the formatting request');
});

test('ordinary and verbatim generation use local budgets while identified cloud providers keep their existing budget', async t => {
  t.mock.method(Date, 'now', () => 1000);
  const verbatim = literalJob();
  for (const kind of [undefined, 'ollama', 'lmstudio', 'openrouter', 'openai', 'anthropic']) {
    const expected = ['openrouter', 'openai', 'anthropic'].includes(kind) ? 300000 : 1800000;
    const budgets = [];
    const provider = { ...(kind ? { settings: { kind } } : {}), async complete(_messages, context) {
      budgets.push(context.timeoutMs);
      return { provider: 'Synthetic', text: context.creativity === 'literal' ? JSON.stringify(makeLiteralPlan(verbatim)) : corrected };
    } };
    await rewrite(input, provider);
    const result = await rewrite(verbatim, provider);
    assert.deepEqual(budgets, [expected, expected], `Budgets for ${kind || 'injected provider'}`);
    assert.equal(result.creativity, 'literal');
  }
});

test('an exhausted local deadline retains the first complete draft without a late correction', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  let calls = 0;
  const result = await rewrite(input, { async complete() {
    calls++;
    now += 1800000;
    return { provider: 'Ollama', text: draft };
  } });
  assert.equal(calls, 1);
  assert.equal(result.text, draft);
  assert.deepEqual(result.repair, { attempted: false, applied: false, reason: 'time_budget' });
});
