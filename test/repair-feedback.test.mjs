import test from 'node:test';
import assert from 'node:assert/strict';
import { repair } from '../repair.mjs';
import { validateOutput } from '../prompting.mjs';
import { combineStoryboardText, validateStoryboard, normalizeJob } from '../storyboard.mjs';

// When a complete reply cannot be applied, the user is told which check stood
// in the way and the model gets one follow-up request carrying that reason.
const filler = ' The amber light catches the brass edge as dust drifts slowly through the workshop air.'.repeat(14);
const fields = ({ shot = true, music = 'N/A', from = '1.000', definition = 'is the small red robot from <Picture 1>.', summary = '[reference generation] ' } = {}) =>
  `subject_definitions: <Subject 1> ${definition}\n\nsummary: ${summary}<Subject 1> opens a green door.\n\nretention_analysis: <Subject 1> (appears in [Shot 1]): fully_preserved - robot identity is retained.\n\ndetailed_description: The visual style follows the reference. ${shot ? '[Shot 1] ' : ''}<Subject 1>, the small red robot, stands beside the green door. From ${from} to 8.000 seconds, the robot opens the door.${filler}\n\noverall_soundscape: The hinge creaks.\n\nnon_diegetic_music: ${music}`;
const chunk = (index, options) => `[chunk ${index}]\n${fields(options)}`;
const shared = 'Keep the same red robot and green door throughout.';
const story = (chunks, extra = {}) => ({ outputFormat: 'storyboard', prompt: 'A small red robot opens a green door. No music.',
  storyboard: { secondsPerChunk: 10, chunkCount: chunks.length }, music: 'none',
  assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }],
  storyboardInputs: { shared_continuity: shared, script: chunks.join('\n\n') }, ...extra });
const broken = { shot: false };

function scripted(reply, kind = 'openrouter') {
  const calls = [];
  return { calls, settings: { kind }, async complete(messages, context) {
    const request = JSON.parse(messages.at(-1).content);
    const index = request.task.match(/ONLY \[chunk ([1-8])\]/)?.[1];
    const call = { context, request, chunk: index ? Number(index) : null, followUp: /A previous reply for this part was not applied/.test(request.task),
      part: index ? `chunk ${index}` : /ONLY the shared continuity/.test(request.task) ? 'shared' : 'whole' };
    calls.push(call);
    return { text: await reply(call, calls.length), provider: 'OpenRouter', model: 'synthetic/feedback', usage: { total_tokens: 100 } };
  } };
}

test('a reply that breaks a protected rule is explained to the model once, and its corrected reply is applied', async () => {
  const request = story([chunk(1), chunk(2, broken), chunk(3)]);
  const events = [];
  // First the shot label is restored but the action is moved into the discarded overlap.
  const provider = scripted(call => call.followUp ? fields() : fields({ from: '0.100' }));
  const result = await repair(request, provider, { onProgress: event => events.push(event) });
  assert.deepEqual(provider.calls.map(call => [call.part, call.followUp]), [['chunk 2', false], ['chunk 2', true]]);
  const followUp = provider.calls[1].request;
  assert.match(followUp.task, /^Repair ONLY \[chunk 2\]/, 'The follow-up is the same scoped request');
  assert.match(followUp.task, /A previous reply for this part was not applied because its changes would break a protected rule: a new action starts in the discarded overlap; use local times at or after 0\.917 seconds\. Correct exactly that this time and keep every other instruction\.$/);
  assert.deepEqual(followUp.previousReplyProblems, ['a new action starts in the discarded overlap; use local times at or after 0.917 seconds.']);
  assert.ok(followUp.validationIssues.errors.length, 'The original issues are still listed');
  assert.deepEqual(result.validation.errors, []);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' });
  assert.equal(result.storyboardInputs.script, [chunk(1), chunk(2), chunk(3)].join('\n\n'));
  assert.deepEqual(result.usage, { total_tokens: 200 });
  assert.deepEqual(events.map(event => event.label), ['Fixing chunk 2', 'Fixing chunk 2 again']);
  assert.match(events[1].detail, /told exactly what was wrong/);
});

test('a refusal names the check that stood in the way, for every kind of refusal', async () => {
  const request = story([chunk(1), chunk(2, broken), chunk(3)]);
  const cases = [
    [() => fields({ music: 'Piano.', shot: false }), "Chunk 2 was left as it was after two attempts: the model's changes would break a protected rule: The selected sound settings or brief require non_diegetic_music: N/A."],
    [() => fields({ shot: false }).replace('stands beside', 'stands with <Subject 2> beside'), "Chunk 2 was left as it was after two attempts: the model's changes would add a new format issue: <Subject 2> is used in detailed_description without its own tracked definition."],
    [() => fields({ shot: false }).replace('stands beside', 'waits beside'), "Chunk 2 was left as it was after two attempts: the model's reply did not clear any of the reported issues."],
    // A lone part returned unchanged needs no note: the outcome already says so.
    [() => fields({ shot: false }), undefined],
    [() => 'I would rather not change this chunk.', "Chunk 2 was left as it was after two attempts: the model's reply was incomplete or not in the required format."],
  ];
  for (const [reply, note] of cases) {
    const provider = scripted(reply);
    const outcome = await repair(request, provider).then(result => result.repair, error => ({ error: error.message }));
    assert.equal(provider.calls.length, 2, note);
    if (outcome.error) assert.match(outcome.error, /incomplete or malformed repair sections twice/, note);
    else {
      assert.deepEqual(outcome.notes, note && [note]);
      assert.equal(outcome.reason, note ? 'regression' : 'unchanged');
      assert.equal(outcome.accepted, false);
    }
  }
});

test('one fix makes at most three follow-up requests and never re-sends a failed transport reply', async () => {
  const request = story(Array.from({ length: 5 }, (_, index) => chunk(index + 1, broken)));
  // A local model is asked part by part for a script of this length.
  const provider = scripted(() => fields({ music: 'Piano.' }).replace('[Shot 1] ', ''), 'ollama');
  const result = await repair(request, provider);
  assert.equal(provider.calls.length, 8, 'Five parts and three follow-ups');
  assert.deepEqual(provider.calls.filter(call => call.followUp).map(call => call.part), ['chunk 1', 'chunk 2', 'chunk 3']);
  assert.equal(result.repair.reason, 'regression');
  assert.equal(result.repair.notes.filter(note => /after two attempts/.test(note)).length, 3);
  assert.equal(result.repair.notes.length, 5);
  assert.deepEqual(result.storyboardInputs, request.storyboardInputs);

  let calls = 0;
  const failing = { settings: { kind: 'openrouter' }, async complete() { calls++; throw new Error('The response was not received. This request may still incur usage.'); } };
  await assert.rejects(repair(story([chunk(1, broken)]), failing), /response was not received/);
  assert.equal(calls, 1);

  const incomplete = { settings: { kind: 'openrouter' }, async complete() { calls++; return { text: fields(), finish_reason: 'length' }; } };
  calls = 0;
  await assert.rejects(repair(story([chunk(1, broken)]), incomplete), /incomplete repair/);
  assert.equal(calls, 1);
});

test('no follow-up is spent where the model could not do better: advisory warnings, partly applied replies and unchanged clean parts', async () => {
  const input = { prompt: 'A clay fox opens the door. No music.', music: 'none' };
  const clean = 'integrated_multimodal_description: [Shot 1] A clay fox opens the door. The camera holds a static shot.\n\noverall_soundscape: A hinge creaks.\n\nnon_diegetic_music: N/A';
  const before = validateOutput(clean, input);
  assert.deepEqual(before.errors, []);
  assert.equal(before.warnings.length, 1, 'Only the missing-time-cue warning');
  const reworded = scripted(() => clean.replace('holds a static shot', 'stays perfectly still'));
  const advisory = await repair({ ...input, text: clean }, reworded);
  assert.equal(reworded.calls.length, 1);
  assert.equal(advisory.text, clean, 'A rewording that clears nothing is not applied without guidance');
  assert.deepEqual(advisory.repair, { accepted: false, changed: false, reason: 'regression',
    notes: ["The prompt was left as it was: the model's reply did not clear any of the reported issues."] });

  const guided = await repair({ ...input, text: clean, repairGuidance: 'Make the camera wording plainer.' }, scripted(() => clean.replace('holds a static shot', 'stays perfectly still')));
  assert.match(guided.text, /stays perfectly still/, 'The same rewording is applied when the user asked for an edit');
  assert.deepEqual(guided.repair, { accepted: true, changed: true, reason: 'accepted' });

  const partly = scripted(() => fields({ music: 'Piano.' }));
  const partial = await repair(story([chunk(1), chunk(2, broken), chunk(3)]), partly);
  assert.equal(partly.calls.length, 1);
  assert.equal(partial.repair.partial, true);
});

test('changes that only help together are applied together: one Subject worded three ways', async () => {
  const wordings = ['is the small red robot from <Picture 1>.', 'is a little red robot taken from <Picture 1>.', 'is the red machine shown in <Picture 1>.'];
  const request = story(wordings.map((definition, index) => chunk(index + 1, { definition })));
  const before = validateStoryboard(combineStoryboardText(request.storyboardInputs), normalizeJob(request));
  assert.deepEqual(before.errors, []);
  assert.deepEqual(before.warnings, ['<Subject 1> has different definition wording across chunks. Check that identity and source ownership remain unchanged.']);
  // Each chunk adopts the same wording; no single chunk's change clears the warning.
  const provider = scripted(() => fields({ definition: wordings[0] }), 'ollama');
  const result = await repair(request, provider);
  assert.deepEqual(provider.calls.map(call => [call.part, call.followUp]), [['chunk 1', false], ['chunk 2', false], ['chunk 3', false]], 'A cross-chunk warning earns no follow-up');
  assert.deepEqual(result.validation.warnings, []);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' });
  assert.equal(result.storyboardInputs.script, [1, 2, 3].map(index => chunk(index)).join('\n\n'));

  // The same holds when a hosted model returns the short script whole.
  const whole = scripted(() => `[shared]\n${shared}\n\n${[1, 2, 3].map(index => chunk(index)).join('\n\n')}`);
  const together = await repair(request, whole);
  assert.deepEqual(whole.calls.map(call => call.part), ['whole']);
  assert.deepEqual(together.validation.warnings, []);
  assert.equal(together.storyboardInputs.script, [1, 2, 3].map(index => chunk(index)).join('\n\n'));

  // If the proposals do not help even together, none of them is applied.
  const stubborn = scripted(call => fields({ definition: `${wordings[call.chunk - 1].slice(0, -1)}, as before.` }), 'ollama');
  const refused = await repair(request, stubborn);
  assert.equal(refused.repair.reason, 'regression');
  assert.deepEqual(refused.storyboardInputs, request.storyboardInputs);
  assert.equal(refused.repair.notes.length, 3);
  assert.ok(refused.repair.notes.every(note => /did not clear any of the reported issues/.test(note)));
});

const labelError = 'summary must begin with a task label in square brackets, for example [reference generation]. Use only the official task types, each once, joined with " + ": keyframe completion, reference generation, video editing, video continuation, audio reuse, audio reference.';

test('a wrong summary label in a storyboard is corrected without any model request', async () => {
  for (const [wrong, kept] of [['[storyboard] ', ''], ['[Reference] ', ''], ['[Chunk 2 summary]: ', ''], ['[image-to-video generation] ', ''], ['[Shot 1] ', '[Shot 1] '], ['**Summary** ', '**Summary** ']]) {
    const request = story([chunk(1), chunk(2, { summary: wrong }), chunk(3)]);
    const before = validateStoryboard(combineStoryboardText(request.storyboardInputs), normalizeJob(request));
    assert.deepEqual(before.errors, [`Chunk 2: ${labelError}`], wrong);
    const provider = scripted(() => { throw new Error('No model request is needed for this.'); });
    const result = await repair(request, provider);
    assert.equal(provider.calls.length, 0, wrong);
    assert.deepEqual(result.validation.errors, [], wrong);
    assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted', automatic: true }, wrong);
    assert.equal(result.storyboardInputs.script, [chunk(1), chunk(2, { summary: `[reference generation] ${kept}` }), chunk(3)].join('\n\n'), wrong);
  }
});

test('where the label cannot be settled mechanically, the model is told exactly how to fix it', async () => {
  // An ordinary full-reference prompt may legitimately use several task types, so its label is not guessed.
  const input = { mode: 'reference', prompt: 'A small red robot opens a green door. No music.', music: 'none', timing: 'natural',
    assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }] };
  const text = fields({ summary: '[storyboard] ' }).replace(filler, '');
  const provider = scripted(() => fields().replace(filler, ''));
  const result = await repair({ ...input, text }, provider);
  assert.equal(provider.calls.length, 1);
  const sent = provider.calls[0].request;
  assert.ok(sent.validationIssues.errors.includes(labelError));
  assert.ok(sent.howToFix.some(hint => /^Start the summary field with one bracketed task label that matches how the references are really used, for example \[reference generation\]/.test(hint)), 'The built-in instruction travels with the issue');
  assert.equal(sent.repairGuidance, '', 'It is the application\'s instruction, not user guidance');
  assert.ok(!result.validation.errors.includes(labelError));
  assert.match(result.text, /^summary: \[reference generation\] /m);
});

test('every issue sent to the model carries a concrete instruction, including what a refused reply broke', async () => {
  const request = story([chunk(1), chunk(2, broken), chunk(3)]);
  const provider = scripted(call => call.followUp ? fields() : fields({ from: '0.100' }));
  await repair(request, provider);
  const [first, followUp] = provider.calls.map(call => call.request);
  assert.equal(first.howToFix.length, 2, 'One instruction per distinct issue');
  assert.match(first.howToFix[0], /^Insert the literal marker \[Shot 1\] where the opening composition begins/);
  assert.match(first.howToFix[1], /^Make the shot markers agree\. Normally the marker is simply missing from detailed_description/);
  assert.equal(followUp.howToFix.length, 3);
  assert.equal(followUp.howToFix[2], 'This is a continuation chunk: its first 0.917 seconds are trimmed away. Change every "At" or "From" start time below 0.917 to 0.917 or later, keep the order of events, and keep each end time after its start.');
  // Built-in instructions do not relax acceptance the way user guidance does.
  const reworded = scripted(() => fields({ shot: false }).replace('stands beside', 'waits beside'));
  const refused = await repair(request, reworded);
  assert.equal(refused.repair.accepted, false);
});

test('an opt-in trace returns each reply and verdict to the caller for diagnosis', async () => {
  const request = story([chunk(1), chunk(2, broken), chunk(3)]);
  const provider = scripted(call => call.followUp ? fields() : fields({ from: '0.100' }));
  const plain = await repair(request, provider);
  assert.equal(plain.repair.trace, undefined, 'Replies are not echoed unless asked for');
  const traced = await repair(request, scripted(call => call.followUp ? fields() : fields({ from: '0.100' })), { trace: true });
  assert.deepEqual(traced.repair.trace.map(entry => [entry.part, entry.attempt, entry.outcome, entry.verdict]), [
    ['Chunk 2', 1, undefined, undefined], ['Chunk 2', 1, 'rejected', 'blocked'], ['Chunk 2', 2, 'applied', undefined]]);
  assert.equal(traced.repair.trace[0].reply, fields({ from: '0.100' }));
  assert.deepEqual(traced.repair.trace[1].issues, ['Chunk 2: a new action starts in the discarded overlap; use local times at or after 0.917 seconds.']);
});
