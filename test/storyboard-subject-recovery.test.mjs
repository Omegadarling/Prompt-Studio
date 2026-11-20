import test from 'node:test';
import assert from 'node:assert/strict';
import { rewrite } from '../server.mjs';
import { compileStoryboardGeneration } from '../storyboard-generation.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

const input = { outputFormat: 'storyboard', prompt: 'Mira stands by a green door and says Ready. Then Mira says Still ready.',
  assets: [{ id: 'mira', type: 'picture', description: 'Mira, the small red robot.' }],
  storyboard: { secondsPerChunk: 10, chunkCount: 2 } };
const usage = { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30, total_duration_ns: 40, load_duration_ns: 5 };
const reply = (data, provider = 'Ollama') => ({ text: typeof data === 'string' ? data : JSON.stringify(data), provider, model: 'synthetic', usage: { ...usage } });
const expectedText = (data = robotPlan(), job = input) => compileStoryboardGeneration(JSON.stringify(data), job);
function correctionPatch(messages, choose = () => 0, pictureSlots = row => row.requiredSlots) {
  const context = JSON.parse(messages[1].content);
  assert.ok(Array.isArray(context.unresolvedReferences), 'Second request must be the restricted metadata correction');
  return { refs: context.unresolvedReferences.map(ref => ({ site: ref.site, subject: choose(ref) })),
    pictures: context.invalidPictures.map(row => ({ subject: row.subject, slots: pictureSlots(row) })) };
}
function unknownReference() {
  const data = robotPlan();
  data.chunks[0].subjects = ['missing_subject'];
  return data;
}

test('safe subject ID and Picture cleanup returns the original scene after just one model call', async () => {
  for (const key of ['mira\nrobot', 'https://www.youtube.com/watch?v=ZXsRAxXWXqg']) {
    const data = robotPlan();
    data.subjects[0].key = key;
    data.subjects[0].pictures = ['1', 1, 1];
    data.subjects.push(structuredClone(data.subjects[0]));
    for (const chunk of data.chunks) chunk.subjects = [key, key];
    for (const event of data.events) { event.subjects = [key]; event.dialogue.speaker = key; }
    data.chunks[0].subjects = [` ${key} `];
    const stages = [];
    let calls = 0;
    const result = await rewrite(input, { settings: { kind: 'ollama' }, async complete() {
      assert.equal(++calls, 1, 'Safe normalization must not request another generation');
      return reply(data);
    } }, { onProgress: event => stages.push(event.stage) });
    assert.equal(result.text, expectedText());
    assert.equal(calls, 1);
    assert.equal(result.subjectRepair.applied, true);
    assert.equal(result.subjectRepair.modelAssisted, false);
    assert.ok(result.subjectRepair.fixes.length > 0);
    assert.ok(result.validation.reviewNotes.some(note => /without another model request/.test(note)));
    assert.deepEqual(result.usage, usage);
    assert.ok(!stages.includes('correcting_subjects'));
  }
});

test('an unknown chunk reference gets exactly one restricted metadata patch with progress and aggregated usage', async () => {
  const calls = [], stages = [];
  const result = await rewrite(input, { settings: { kind: 'ollama' }, async complete(messages, context) {
    calls.push({ messages, context });
    if (calls.length === 1) return reply(unknownReference());
    assert.equal(calls.length, 2);
    assert.equal(context.task, 'storyboard-plan');
    assert.equal(context.replyKind, 'patch');
    assert.deepEqual(Object.keys(context.planSchema.properties), ['refs', 'pictures']);
    const request = JSON.parse(messages[1].content);
    assert.deepEqual(request.unresolvedReferences.map(ref => ref.site), ['chunks[0].subjects[0]']);
    assert.equal(request.originalBrief, input.prompt);
    return reply(correctionPatch(messages));
  } }, { onProgress: event => stages.push(event.stage) });
  assert.equal(result.text, expectedText());
  assert.deepEqual(stages, ['preparing', 'generating', 'formatting', 'correcting_subjects', 'checking_subjects', 'validating']);
  assert.equal(result.subjectRepair.applied, true);
  assert.equal(result.subjectRepair.modelAssisted, true);
  assert.ok(result.validation.reviewNotes.some(note => /reference ownership and dialogue speakers/.test(note)));
  assert.equal(result.usage.total_tokens, 60);
  assert.equal(result.usage.total_duration_ns, 80);
  assert.equal(calls.length, 2);
});

test('unused conflicting identifiers can be reassigned without asking the model to decide any binding', async () => {
  const data = robotPlan();
  for (const name of ['Cloud', 'Tree']) data.subjects.push({ key: 'unused', name, description: `An unused ${name.toLowerCase()}.`, pictures: [], retention: 'fully_preserved', reason: 'Appearance is retained.' });
  let calls = 0;
  const result = await rewrite(input, { async complete() { assert.equal(++calls, 1); return reply(data); } });
  assert.equal(result.text, expectedText());
  assert.equal(result.subjectRepair.applied, true);
  assert.equal(result.subjectRepair.modelAssisted, false);
  assert.equal(calls, 1);
  assert.deepEqual(result.usage, usage);
});

test('conflicting duplicate IDs can be assigned to distinct subjects without changing story text or timing', async () => {
  const data = robotPlan();
  data.subjects[0].key = 'person';
  data.subjects.push({ key: 'person', name: 'Kit', description: 'the small blue robot', pictures: [2], retention: 'fully_preserved', reason: 'Robot identity is retained.' });
  for (const chunk of data.chunks) chunk.subjects = ['person'];
  for (const event of data.events) { event.subjects = ['person']; event.dialogue.speaker = 'person'; }
  data.chunks[1].opening = 'Kit stands beside the green door.';
  data.chunks[1].summary = 'Kit stands beside a green door and speaks.';
  data.events[1].action = 'Kit speaks.';
  const job = { ...input, prompt: 'Mira says Ready. Then Kit says Still ready.', assets: [...input.assets, { id: 'kit', type: 'picture', description: 'Kit, the small blue robot.' }] };
  let calls = 0;
  const result = await rewrite(job, { settings: { kind: 'ollama' }, async complete(messages) {
    if (++calls === 1) return reply(data);
    assert.equal(calls, 2);
    return reply(correctionPatch(messages, ref => /^(chunks|events)\[1\]/.test(ref.site) ? 1 : 0));
  } });
  const expected = structuredClone(data);
  expected.subjects[0].key = 'mira'; expected.subjects[1].key = 'kit';
  expected.chunks.forEach((chunk, index) => { chunk.subjects = [index ? 'kit' : 'mira']; });
  expected.events.forEach((event, index) => { event.subjects = [index ? 'kit' : 'mira']; event.dialogue.speaker = index ? 'kit' : 'mira'; });
  assert.equal(result.text, expectedText(expected, job));
  assert.match(result.text, /Mira \(S1\)/);
  assert.match(result.text, /Kit \(S2\)/);
  assert.equal(calls, 2);
});

test('invalid Picture lists can be repaired while preserving every already valid source', async () => {
  const data = robotPlan(); data.subjects[0].pictures = [1, 99];
  let calls = 0;
  const result = await rewrite(input, { settings: { kind: 'ollama' }, async complete(messages) {
    if (++calls === 1) return reply(data);
    const request = JSON.parse(messages[1].content);
    assert.deepEqual(request.availablePictureSlots, [1]);
    assert.deepEqual(request.invalidPictures[0].requiredSlots, [1]);
    return reply(correctionPatch(messages));
  } });
  assert.equal(result.text, expectedText());
  assert.equal(calls, 2);
  assert.equal(result.subjectRepair.modelAssisted, true);

  calls = 0;
  await assert.rejects(rewrite(input, { async complete() {
    if (++calls === 1) return reply(data);
    return reply({ refs: [], pictures: [{ subject: 0, slots: [] }] });
  } }), /changes a valid source/);
  assert.equal(calls, 2);
});

test('subject correction stays inside the original deadline even after a long local generation', async t => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const budgets = [];
  const result = await rewrite(input, { settings: { kind: 'lmstudio' }, async complete(messages, context) {
    budgets.push(context.timeoutMs);
    if (budgets.length === 1) { now += 6 * 60 * 1000; return reply(unknownReference(), 'LM Studio'); }
    return reply(correctionPatch(messages), 'LM Studio');
  } });
  assert.deepEqual(budgets, [1800000, 1440000]);
  assert.equal(result.text, expectedText());
  let calls = 0;
  await assert.rejects(rewrite(input, { settings: { kind: 'ollama' }, async complete() {
    calls++; now += 1800000; return reply(unknownReference());
  } }), /no time left for the automatic subject\/reference correction/);
  assert.equal(calls, 1);
});

test('a metadata correction consumes the one model follow-up even if format issues remain', async () => {
  const job = { ...input, exactText: 'THIS_REQUIRED_TEXT_IS_MISSING' };
  let calls = 0;
  const result = await rewrite(job, { settings: { kind: 'ollama' }, async complete(messages) {
    if (++calls === 1) return reply(unknownReference());
    assert.equal(calls, 2, 'A third full-plan correction must not run');
    return reply(correctionPatch(messages));
  } });
  assert.equal(calls, 2);
  assert.ok(result.validation.errors.length > 0);
  assert.equal(result.subjectRepair.modelAssisted, true);
  assert.equal(result.repair, undefined);
});

test('failed, incomplete, malformed or story-changing metadata patches never trigger further retries', async () => {
  for (const outcome of ['failure', 'incomplete', 'broken_json', 'missing_assignment', 'story_edit']) {
    let calls = 0;
    await assert.rejects(rewrite(input, { settings: { kind: 'ollama' }, async complete(messages) {
      if (++calls === 1) return reply(unknownReference());
      assert.equal(calls, 2);
      if (outcome === 'failure') throw new Error('Synthetic provider failure.');
      if (outcome === 'incomplete') return { ...reply(correctionPatch(messages)), done: false };
      if (outcome === 'broken_json') return reply('{');
      if (outcome === 'missing_assignment') return reply({ refs: [], pictures: [] });
      return reply({ ...correctionPatch(messages), events: [] });
    } }), /automatic subject\/reference correction could not safely resolve.*existing result is unchanged/s);
    assert.equal(calls, 2, outcome);
  }
});

test('malformed or incomplete initial responses and unrelated compiler errors do not request metadata repairs', async () => {
  const wrongTime = robotPlan(); wrongTime.events[0].start = -1;
  for (const answer of [reply('{'), { ...reply(robotPlan()), done: false }, reply(wrongTime)]) {
    let calls = 0;
    await assert.rejects(rewrite(input, { async complete() { calls++; return answer; } }));
    assert.equal(calls, 1);
  }
});

test('cloud providers get only the explicitly scoped metadata follow-up and retain their existing deadline', async t => {
  t.mock.method(Date, 'now', () => 1000);
  for (const [kind, label] of [['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['openrouter', 'OpenRouter']]) {
    const calls = [];
    const result = await rewrite({ ...input, exactText: 'THIS_REQUIRED_TEXT_IS_MISSING' }, { settings: { kind }, async complete(messages, context) {
      calls.push(context);
      if (calls.length === 1) return reply(unknownReference(), label);
      assert.equal(calls.length, 2);
      return reply(correctionPatch(messages), label);
    } });
    assert.deepEqual(calls.map(context => context.timeoutMs), [300000, 300000]);
    assert.equal(result.subjectRepair.modelAssisted, true);
    assert.ok(result.validation.errors.length > 0);
    let ordinaryCalls = 0;
    const ordinary = await rewrite({ ...input, exactText: 'THIS_REQUIRED_TEXT_IS_MISSING' }, { settings: { kind }, async complete() {
      ordinaryCalls++; return reply(robotPlan(), label);
    } });
    assert.equal(ordinaryCalls, 1);
    assert.ok(ordinary.validation.errors.length > 0);
    assert.equal(ordinary.subjectRepair, undefined);
  }
});
