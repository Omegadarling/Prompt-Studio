import test from 'node:test';
import assert from 'node:assert/strict';
import { rewrite } from '../server.mjs';
import { compileStoryboardGeneration } from '../storyboard-generation.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

const job = { outputFormat: 'storyboard', prompt: 'Mira stands by a green door and says Ready. Then Mira says Still ready.',
  assets: [{ id: 'mira', type: 'picture', description: 'Mira, the small red robot.' }],
  storyboard: { secondsPerChunk: 10, chunkCount: 2 } };
const reply = (plan, provider = 'Ollama') => ({ text: typeof plan === 'string' ? plan : JSON.stringify(plan), provider, model: 'synthetic',
  usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } });
const compile = (plan = robotPlan(), input = job) => compileStoryboardGeneration(JSON.stringify(plan), input);
const readPath = (data, path) => path.replace(/\[(\d+)\]/g, '.$1').split('.').reduce((value, key) => value[key], data);
function patchFor(messages, expected = robotPlan()) {
  const request = JSON.parse(messages[1].content);
  const patch = { fields: Object.fromEntries(request.requestedFields.map(({ path }) => [path, readPath(expected, path)])) };
  if (request.subjectContext) patch.subjectPatch = {
    refs: request.subjectContext.unresolvedReferences.map(ref => ({ site: ref.site, subject: ref.candidates[0] })),
    pictures: request.subjectContext.invalidPictures.map(row => ({ subject: row.subject, slots: row.requiredSlots })),
  };
  return patch;
}

test('multiple mechanical format defects compile to the same scene without a second model call', async () => {
  const data = robotPlan();
  data.events.reverse();
  for (const event of data.events) {
    event.start = String(event.start); delete event.end; delete event.continuation;
    event.subjects = 'mira'; event.dialogue.language = '[English]'; event.dialogue.voiceover = 'false';
  }
  data.subjects[0].retention = 'Fully Preserved'; data.subjects[0].name = ' Mira\n';
  data.chunks[0].summary = `summary: ${data.chunks[0].summary}`;
  data.unused = null;
  const wrapped = '```json\n' + JSON.stringify({ plan: data }).replace(/}$/, ',}') + '\n```';
  let calls = 0; const stages = [];
  const result = await rewrite(job, { async complete() { assert.equal(++calls, 1); return reply(wrapped); } }, { onProgress: event => stages.push(event.stage) });
  assert.equal(result.text, compile());
  assert.equal(result.formatRepair.modelAssisted, false);
  assert.ok(result.formatRepair.fixes.length > 5);
  assert.ok(stages.includes('cleaning_format'));
  assert.equal(result.usage.total_tokens, 30);
});

for (const [kind, label] of [['ollama', 'Ollama'], ['lmstudio', 'LM Studio'], ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['openrouter', 'OpenRouter']]) {
  test(`${kind} repairs missing presentation fields using one constrained patch`, async () => {
    const data = robotPlan(); delete data.chunks[0].summary; delete data.subjects[0].reason;
    data.subjects[0].retention = 'perfect';
    let calls = 0; const stages = [];
    const result = await rewrite(job, { settings: { kind }, async complete(messages, context) {
      if (++calls === 1) return reply(data, label);
      assert.equal(calls, 2); assert.equal(context.task, 'storyboard-plan');
      assert.equal(context.replyKind, 'patch');
      assert.deepEqual(Object.keys(context.planSchema.properties), ['fields']);
      return reply(patchFor(messages), label);
    } }, { onProgress: event => stages.push(event.stage) });
    assert.equal(result.text, compile());
    assert.equal(result.formatRepair.modelAssisted, true);
    assert.deepEqual(stages, ['preparing', 'generating', 'formatting', 'correcting_format', 'checking_format', 'validating']);
    assert.equal(result.usage.total_tokens, 60); assert.equal(calls, 2);
  });
}

test('missing continuation and subject links share one patch while preserving event timing and dialogue', async () => {
  const expected = robotPlan();
  expected.events.splice(1, 0, { start: 4, end: 12, subjects: ['mira'], action: 'Mira turns toward the door.', continuation: 'Mira continues turning toward the door.', dialogue: null });
  const data = structuredClone(expected); delete data.events[1].continuation;
  data.chunks[0].subjects = ['unknown_robot']; data.subjects[0].pictures = [1, 99];
  let calls = 0;
  const result = await rewrite(job, { async complete(messages) {
    if (++calls === 1) return reply(data);
    assert.equal(calls, 2); return reply(patchFor(messages, expected));
  } });
  assert.equal(result.text, compile(expected));
  assert.equal(result.subjectRepair.modelAssisted, true);
  assert.equal(result.formatRepair.modelAssisted, true);
});

test('format patch consumes the single follow-up even when a separate validation issue remains', async () => {
  const data = robotPlan(); delete data.chunks[0].summary;
  let calls = 0;
  const result = await rewrite({ ...job, exactText: 'UNFULFILLED_REQUIRED_SCREEN_TEXT' }, { async complete(messages) {
    if (++calls === 1) return reply(data);
    assert.equal(calls, 2); return reply(patchFor(messages));
  } });
  assert.ok(result.validation.errors.length); assert.equal(calls, 2);
});

test('format correction shares the remaining local/cloud budget and refuses expired work', async t => {
  let now = 1000; t.mock.method(Date, 'now', () => now);
  const data = robotPlan(); delete data.subjects[0].reason;
  for (const [kind, elapsed, expected] of [['lmstudio', 600000, 1200000], ['openai', 120000, 180000]]) {
    let calls = 0;
    await rewrite(job, { settings: { kind }, async complete(messages, context) {
      if (++calls === 1) { now += elapsed; return reply(data, kind); }
      assert.equal(context.timeoutMs, expected); return reply(patchFor(messages), kind);
    } });
    assert.equal(calls, 2);
  }
  let calls = 0;
  await assert.rejects(rewrite(job, { settings: { kind: 'openai' }, async complete() {
    calls++; now += 300000; return reply(data);
  } }), /no time left for the automatic storyboard formatting correction/);
  assert.equal(calls, 1);
});

test('failed, incomplete or overreaching patches preserve the previous result without another retry', async () => {
  for (const failure of ['throw', 'incomplete', 'extra', 'alter_words', 'invalid_value']) {
    const data = robotPlan(); delete data.chunks[0].summary;
    let calls = 0;
    await assert.rejects(rewrite(job, { async complete(messages) {
      if (++calls === 1) return reply(data);
      assert.equal(calls, 2);
      if (failure === 'throw') throw new Error('Synthetic failure');
      const patch = patchFor(messages);
      if (failure === 'incomplete') return { ...reply(patch), done: false };
      if (failure === 'extra') patch.events = [];
      if (failure === 'alter_words') patch.fields['events[0].dialogue.words'] = 'Changed words';
      if (failure === 'invalid_value') patch.fields['chunks[0].summary'] = '<d>Bad summary</d>';
      return reply(patch);
    } }), /automatic storyboard formatting correction could not safely resolve.*existing result is unchanged/s);
    assert.equal(calls, 2);
  }
});

test('unsafe timing and incomplete initial content do not trigger the new field correction', async () => {
  for (const failure of ['negative', 'reversed', 'crossing_speech', 'missing_chunk', 'unfinished', 'truncated']) {
    const data = robotPlan(); delete data.chunks[0].summary;
    if (failure === 'negative') data.events[0].start = -1;
    if (failure === 'reversed') data.events[0].end = 1;
    if (failure === 'crossing_speech') data.events[0].end = 12;
    if (failure === 'missing_chunk') data.chunks.pop();
    // Only a time that the user wrote makes a crossing line a conflict.
    const asked = failure === 'crossing_speech' ? { ...job, prompt: `${job.prompt} From ${data.events[0].start} to 12 seconds, she speaks.` } : job;
    let calls = 0;
    await assert.rejects(rewrite(asked, { async complete() {
      calls++; return failure === 'unfinished' ? reply('{') : { ...reply(data), ...(failure === 'truncated' ? { truncated: true } : {}) };
    } }));
    assert.equal(calls, 1, failure);
  }
});
