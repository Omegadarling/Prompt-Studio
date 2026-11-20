import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { rewrite, makeServer } from '../server.mjs';
import { repair } from '../repair.mjs';
import { normalizeJob, combineStoryboardText, validateStoryboard } from '../storyboard.mjs';
import { VOICE_PRESETS } from '../voices.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

const input = {
  outputFormat: 'storyboard',
  prompt: 'Mira, a small red robot, stands by a green door. She says Ready. and then Still ready. No music.',
  storyboard: { secondsPerChunk: 10, chunkCount: 2 }, music: 'none',
  assets: [{ id: 'mira', type: 'picture', description: 'Mira, the small red robot. Use for identity and appearance.' }],
};

function chunk(index) {
  const words = index === 1 ? 'Ready.' : 'Still ready.';
  return `[chunk ${index}]\nsubject_definitions: <Subject 1> is Mira, the small red robot from <Picture 1>.\n\nsummary: <Subject 1> stands beside a green door and speaks.\n\nretention_analysis: <Subject 1> (appears in [Shot 1]): fully_preserved - Mira's identity is retained.\n\ndetailed_description: The visual style follows the reference. [Shot 1] <Subject 1>, Mira, stands beside the green door. At 2.000 seconds, <Subject 1> says <d>[English] ${words}</d>\n\noverall_soundscape: Quiet room tone.\n\nnon_diegetic_music: N/A`;
}

const parts = { shared_continuity: 'Keep the same small red robot and green door throughout.', script: `${chunk(1)}\n\n${chunk(2)}` };
const draft = combineStoryboardText(parts);
const dialogue = text => [...text.matchAll(/<d>[\s\S]*?<\/d>/g)].map(match => match[0]);
const targetIssue = error => /no preceding speaker ID|summary must begin/.test(error);

function providerReturning(text = draft, name = 'Ollama') {
  const calls = [];
  return {
    calls, settings: { kind: name === 'Ollama' ? 'ollama' : 'openrouter' },
    async complete(messages, context) {
      calls.push({ messages, context });
      return { text: typeof text === 'function' ? text(calls.length, context) : text, provider: name, model: 'synthetic/auto-format', usage: { total_tokens: 21 } };
    },
  };
}

function assertFormatted(result) {
  assert.deepEqual(result.validation.errors, []);
  assert.equal((result.text.match(/^summary: \[reference generation\]/gm) || []).length, 2);
  assert.equal((result.text.match(/<Subject 1> \(S1\) says/g) || []).length, 2);
  assert.deepEqual(dialogue(result.text), dialogue(draft));
  assert.deepEqual(validateStoryboard(result.text, normalizeJob(input)).errors, []);
  assert.equal(combineStoryboardText(result.storyboardInputs), result.text);
  assert.equal(result.storyboardInputs.shared_continuity, parts.shared_continuity);
  assert.doesNotMatch(result.storyboardInputs.script, /\[shared\]/);
}

function assertCompiled(result) {
  assert.deepEqual(result.validation.errors, []);
  assert.equal((result.text.match(/\[Shot 1\]/g) || []).length >= 4, true);
  assert.equal((result.text.match(/\(S1\)/g) || []).length, 2);
  assert.deepEqual(dialogue(result.text).map(value => value.replace(/\]\s*/, ']')), dialogue(draft).map(value => value.replace(/\]\s*/, ']')));
  assert.deepEqual(validateStoryboard(result.text, normalizeJob(input)).errors, []);
  assert.equal(combineStoryboardText(result.storyboardInputs), result.text);
  assert.equal(result.storyboardInputs.shared_continuity, parts.shared_continuity);
}

test('both providers automatically format summary and same-speaker dialogue across chunks before validation', async () => {
  const original = validateStoryboard(draft, normalizeJob(input));
  assert.equal(original.errors.length, 4);
  assert.ok(original.errors.every(targetIssue));
  for (const name of ['Ollama', 'OpenRouter']) {
    const provider = providerReturning(JSON.stringify(robotPlan()), name);
    const result = await rewrite(input, provider);
    assert.equal(provider.calls.length, 1, 'These mechanical omissions must not trigger an extra model correction');
    assert.equal(result.provider, name);
    assertCompiled(result);
  }
});

test('legacy prose cannot bypass the new plan contract during fresh generation', async () => {
  const provider = providerReturning(draft);
  await assert.rejects(rewrite(input, provider), /plan|JSON/i);
  assert.equal(provider.calls.length, 1);
});

test('impossible original storyboard timing fails before expansion or provider usage', async () => {
  const provider = providerReturning(JSON.stringify(robotPlan()));
  await assert.rejects(rewrite({ ...input, creativity: 'fluff', storyboard: { secondsPerChunk: 15, chunkCount: 2 },
    prompt: 'From 20.200 to 30.000 seconds, Mira waves.' }, provider), /30 seconds.*29\.25 seconds.*Add a chunk/);
  assert.equal(provider.calls.length, 0);
});

test('incomplete metadata and a plan that silently drops a fixed cue fail without retry', async () => {
  let calls = 0;
  await assert.rejects(rewrite(input, { async complete() { calls++; return { provider: 'Ollama', text: JSON.stringify(robotPlan()), done: false }; } }), /incomplete storyboard plan/);
  assert.equal(calls, 1);
  const provider = providerReturning(JSON.stringify(robotPlan()));
  await assert.rejects(rewrite({ ...input, prompt: 'At 4 seconds, Mira speaks.' }, provider), /did not preserve.*At 4 seconds/);
  assert.equal(provider.calls.length, 1);
});

test('Fluff up keeps its two passes while automatic formatting prevents a third correction', async () => {
  const expansion = JSON.stringify({
    scene_and_composition: 'Mira stands beside a green door.',
    lighting_and_color: 'Soft light falls across the red robot and green door.',
    surface_and_environment_detail: 'The robot has a smooth painted surface.',
    existing_action_detail: 'Mira speaks the supplied words while standing beside the door.',
    camera_and_continuity: 'The camera holds its framing across the two chunks.',
    constraints_and_sound: 'Preserve the supplied dialogue exactly. No music.',
  });
  const provider = providerReturning((call, context) => context.task === 'expand' ? expansion : JSON.stringify(robotPlan()));
  const result = await rewrite({ ...input, creativity: 'fluff' }, provider);
  assert.equal(provider.calls.length, 2);
  assert.equal(provider.calls[0].context.task, 'expand');
  assert.equal(provider.calls[1].context.creativity, 'fluff');
  assert.equal(result.usage.total_tokens, 42);
  assertCompiled(result);
});

test('selected voice descriptions are attached after missing speaker IDs are assigned', async () => {
  const voice = VOICE_PRESETS.find(preset => preset.id === 'nora').description;
  const provider = providerReturning(JSON.stringify(robotPlan()));
  const result = await rewrite({ ...input, characterVoices: [{ name: 'Mira', presetId: 'nora' }] }, provider);
  assert.equal(provider.calls.length, 1);
  assert.deepEqual(result.validation.errors, []);
  for (const body of result.storyboardInputs.script.split(/(?=^\[chunk [12]\])/m).filter(Boolean)) {
    assert.match(body, /<Subject 1>, Mira \(S1\)/);
    assert.ok(body.includes(voice));
    assert.ok(body.indexOf(voice) < body.indexOf('<d>'), 'The voice direction belongs outside and before the spoken words');
  }
  assert.deepEqual(dialogue(result.text), dialogue(draft));
});

test('existing drafts with only these format errors repair locally with the original checks available for Undo', async () => {
  const original = structuredClone(parts);
  const provider = providerReturning('This response must never be requested.');
  const result = await repair({ ...input, storyboardInputs: original }, provider);
  assert.equal(provider.calls.length, 0);
  assert.equal(result.repair.automatic, true);
  assert.equal(result.repair.accepted, true);
  assert.equal(result.repair.changed, true);
  assert.equal(result.repair.reason, 'accepted');
  assert.equal(result.usage, null);
  assert.deepEqual(result.previousValidation, validateStoryboard(draft, normalizeJob(input)));
  assert.deepEqual(original, parts, 'Repair never mutates the caller\'s original pair');
  assertFormatted(result);
});

test('custom repair guidance still reaches the selected model once, and formatting is kept when its reply changes nothing', async () => {
  const provider = providerReturning(draft);
  const guidance = 'Preserve the door color and supplied words.';
  const result = await repair({ ...input, storyboardInputs: parts, repairGuidance: guidance }, provider);
  assert.equal(provider.calls.length, 1);
  assert.equal(JSON.parse(provider.calls[0].messages.at(-1).content).repairGuidance, guidance);
  assert.doesNotMatch(provider.calls[0].messages[2].content, /^summary: <Subject 1>/m, 'The model sees the mechanically formatted draft');
  // The model returned the unformatted draft: only the local formatting applied.
  assert.equal(result.repair.automatic, true);
  assert.deepEqual(result.repair.notes, ['The model made no change for your guidance.']);
  assertFormatted(result);
});

test('format checking remains read-only and reports errors in the exact submitted draft', async t => {
  const provider = providerReturning();
  const server = makeServer({ provider });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const original = structuredClone(parts);
  const response = await fetch(`${origin}/api/validate`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, storyboardInputs: original }),
  });
  assert.equal(response.status, 200);
  const checked = await response.json();
  assert.deepEqual(checked, validateStoryboard(draft, normalizeJob(input)));
  assert.equal(checked.errors.length, 4);
  assert.ok(checked.errors.every(targetIssue));
  assert.equal(provider.calls.length, 0);
  assert.deepEqual(original, parts);
});
