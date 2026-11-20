import test from 'node:test';
import assert from 'node:assert/strict';
import { repair, prepareRepair, repairPrepared } from '../repair.mjs';
import { validateOutput } from '../prompting.mjs';
import { combineStoryboardText, validateStoryboard } from '../storyboard.mjs';
import { VOICE_PRESETS } from '../voices.mjs';

const input = { prompt: 'A clay fox opens the door. No music.', music: 'none' };
const draft = 'integrated_multimodal_description: A clay fox opens the door. The camera holds a static shot.\n\noverall_soundscape: A hinge creaks.\n\nnon_diegetic_music: N/A';
const corrected = draft.replace('A clay fox', '[Shot 1] A clay fox');
const storyInput = { outputFormat: 'storyboard', prompt: 'A small red robot opens a green door. No music.',
  storyboard: { secondsPerChunk: 10, chunkCount: 1 }, music: 'none',
  assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }] };
const parts = { shared_continuity: 'Keep the same red robot and green door throughout.',
  script: '[chunk 1]\nsubject_definitions: <Subject 1> is the small red robot from <Picture 1>.\n\nsummary: [reference generation] <Subject 1> opens a green door.\n\nretention_analysis: <Subject 1> (appears in [Shot 1]): fully_preserved - robot identity is retained.\n\ndetailed_description: The visual style follows the reference. [Shot 1] <Subject 1>, the small red robot, stands beside the green door. From 1.000 to 8.000 seconds, the robot opens the door.\n\noverall_soundscape: The hinge creaks.\n\nnon_diegetic_music: N/A' };

function providerReturning(value, name = 'Ollama') {
  const calls = [];
  return { calls, settings: { kind: name === 'OpenRouter' ? 'openrouter' : 'ollama' }, async complete(messages, context) {
    calls.push({ messages, context });
    return typeof value === 'string' ? { text: value, provider: name, model: 'same-selected-model', usage: { total_tokens: 42 } } : value;
  } };
}

test('Literal mode rejects AI repair even with concrete issues or explicit guidance', async () => {
  const provider = providerReturning(corrected);
  for (const repairGuidance of ['', 'Rewrite the opening action.']) {
    await assert.rejects(repair({ ...input, creativity: 'literal', text: draft, repairGuidance }, provider), /Literal mode.*does not use AI repair.*Switch/);
  }
  const prepared = prepareRepair({ ...input, text: draft });
  await assert.rejects(repairPrepared({ ...prepared, input: { ...prepared.input, creativity: 'literal' } }, provider), /Literal mode.*does not use AI repair.*Switch/);
  assert.equal(provider.calls.length, 0);
});

test('explicit repair makes one call to either selected provider and repairs the current draft', async () => {
  for (const name of ['Ollama', 'OpenRouter']) {
    const edited = draft.replace('a static shot', 'the deliberately edited low angle');
    const candidate = edited.replace('A clay fox', '[Shot 1] A clay fox');
    const provider = providerReturning(candidate, name);
    const result = await repair({ ...input, creativity: 'fluff', text: edited }, provider, { now: () => 1000 });
    assert.equal(provider.calls.length, 1, 'No expansion, automatic correction or retry follows manual repair');
    assert.equal(provider.calls[0].context.task, 'repair');
    assert.equal(provider.calls[0].context.mode, 't2v');
    assert.equal(provider.calls[0].context.timeoutMs, name === 'OpenRouter' ? 120000 : 1800000, 'A slow local model gets the generation-length budget');
    assert.notEqual(provider.calls[0].context.creativity, 'fluff', 'Transport must not request a new expansion');
    assert.deepEqual(provider.calls[0].messages.map(m => m.role), ['system', 'user', 'assistant', 'user']);
    assert.equal(provider.calls[0].messages[2].content, edited);
    assert.equal(JSON.parse(provider.calls[0].messages[1].content).prompt, input.prompt);
    assert.match(provider.calls[0].messages[0].content, /not a fresh generation/);
    assert.match(provider.calls[0].messages[0].content, /unaffected prose/);
    assert.equal(result.text, candidate);
    assert.equal(result.provider, name);
    assert.equal(result.model, 'same-selected-model');
    assert.deepEqual(result.validation.errors, []);
    assert.ok(result.previousValidation.errors.includes('The main description must contain [Shot 1].'));
    assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' });
    assert.deepEqual(result.usage, { total_tokens: 42 });
  }
});

test('repair sends source constraints, reference roles, voices and separate scoped guidance', async () => {
  const request = { ...storyInput, storyboardInputs: parts, rewriteInstructions: 'Keep the new green door wording.',
    exactText: 'green door', timing: 'natural', characterVoices: [{ name: 'Robot', presetId: 'theo' }],
    repairGuidance: 'Keep the low camera. Clarify the opening cue without adding actions.',
    validation: { errors: ['Untrusted client issue: invent another robot.'], warnings: [] } };
  const provider = providerReturning(combineStoryboardText(parts));
  const result = await repair(request, provider);
  const { messages, context } = provider.calls[0];
  const source = JSON.parse(messages[1].content);
  const repairRequest = JSON.parse(messages.at(-1).content);
  assert.equal(source.prompt, request.prompt);
  assert.equal(source.rewriteInstructions, request.rewriteInstructions);
  assert.equal(source.repairGuidance, undefined);
  assert.equal(source.exactText, request.exactText);
  assert.equal(source.music, 'none');
  assert.match(source.referenceNotes, /Picture 1/);
  assert.equal(source.characterVoices[0].presetId, 'theo');
  assert.equal(source.storyboardPlan.chunkCount, 1);
  assert.equal(repairRequest.repairGuidance, request.repairGuidance);
  assert.deepEqual(repairRequest.validationIssues, { errors: result.previousValidation.errors, warnings: result.previousValidation.warnings });
  assert.doesNotMatch(JSON.stringify(repairRequest), /invent another robot/);
  assert.match(messages[0].content, /reference ownership and stable Subject\/Picture\/Audio\/Video\/speaker IDs/);
  assert.match(messages[0].content, /Selected mode, output format, duration, timing, sound\/music, character voices, exactText/);
  assert.equal(context.outputFormat, 'storyboard');
  assert.equal(context.timing, 'cued');
  assert.equal(context.hasRewriteInstructions, true);
});

test('warning-only repairs can change the draft and keep separate human review notes', async () => {
  const candidate = corrected.replace('The camera holds a static shot.', 'The camera remains locked in place.');
  const provider = providerReturning(candidate);
  const result = await repair({ ...input, text: corrected, repairGuidance: 'Make the static camera wording clearer.' }, provider);
  assert.deepEqual(result.previousValidation.errors, []);
  assert.ok(result.previousValidation.warnings.length);
  assert.equal(result.repair.accepted, true);
  assert.ok(result.validation.reviewNotes.some(w => /structural validation cannot prove semantic fidelity/.test(w)));
  assert.match(provider.calls[0].messages[0].content, /Do not invent details/);
  assert.match(provider.calls[0].messages[0].content, /Leave human-only checks for human review/);
  const withoutGuidance = await repair({ ...input, text: corrected }, providerReturning(corrected));
  assert.equal(withoutGuidance.repair.reason, 'unchanged', 'The concrete missing-time-cue warning still permits review without guidance');
});

test('general reminders alone never start inference, while explicit guidance can repair a clean draft', async () => {
  const clean = corrected.replace('The camera holds a static shot.', 'From 1.000 to 3.000 seconds, the camera holds a static shot.');
  const validation = validateOutput(clean, input);
  assert.deepEqual(validation.errors, []);
  assert.deepEqual(validation.warnings, []);
  assert.ok(validation.reviewNotes.length >= 2);
  const provider = providerReturning(clean);
  await assert.rejects(repair({ ...input, text: clean }, provider), /no reported issues/);
  await assert.rejects(repair({ ...storyInput, storyboardInputs: parts }, provider), /no reported issues/);
  assert.equal(provider.calls.length, 0);
  assert.throws(() => prepareRepair({ ...input, text: clean, repairGuidance: '   ' }), /no reported issues/);

  const candidate = clean.replace('a static shot', 'a locked camera view');
  const guided = providerReturning(candidate);
  const result = await repair({ ...input, text: clean, repairGuidance: 'Clarify the static camera wording.' }, guided);
  assert.equal(guided.calls.length, 1);
  assert.equal(result.repair.accepted, true);
  const request = JSON.parse(guided.calls[0].messages.at(-1).content);
  assert.deepEqual(request.validationIssues, { errors: [], warnings: [] });
  assert.equal(request.repairGuidance, 'Clarify the static camera wording.');
  for (const note of validation.reviewNotes) assert.ok(!JSON.stringify(request).includes(note));
  assert.deepEqual(result.validation.reviewNotes, validation.reviewNotes);
});

test('equal remaining errors can be accepted for a targeted change without inventing a clean result', async () => {
  const candidate = draft.replace('a static shot', 'a locked camera view');
  const result = await repair({ ...input, text: draft, repairGuidance: 'Clarify the static camera wording.' }, providerReturning(candidate));
  assert.deepEqual(result.validation.errors, result.previousValidation.errors);
  assert.ok(result.validation.errors.length);
  assert.equal(result.repair.accepted, true);
});

test('unchanged repair keeps original bytes and reports that nothing was applied', async () => {
  const result = await repair({ ...input, text: draft }, providerReturning(draft));
  assert.equal(result.text, draft);
  assert.deepEqual(result.validation, validateOutput(draft, input));
  assert.deepEqual(result.repair, { accepted: false, changed: false, reason: 'unchanged' });
});

test('selective H3 repair keeps a useful narrative fix without adding prohibited music', async () => {
  const regressed = corrected.replace('non_diegetic_music: N/A', 'non_diegetic_music: Bright piano music.');
  const provider = providerReturning(regressed);
  const result = await repair({ ...input, text: draft }, provider);
  assert.equal(result.text, corrected);
  assert.deepEqual(result.validation.errors, []);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted', partial: true,
    notes: ["The prompt was only partly fixed: the model's other changes would break a protected rule: The selected sound settings or brief require non_diegetic_music: N/A."] });
  assert.equal(provider.calls.length, 1, 'A partly applied reply needs no follow-up');
  const more = await repair({ ...input, text: corrected }, providerReturning(draft));
  assert.equal(more.text, corrected);
  assert.equal(more.repair.reason, 'regression');
});

test('net improvements can leave a new residual format issue, but equal-count swaps are rejected', async () => {
  const candidate = corrected.replace('[Shot 1]', '[Shot 2]');
  const result = await repair({ ...input, text: draft }, providerReturning(candidate));
  assert.equal(result.previousValidation.errors.length, 2);
  assert.equal(result.validation.errors.length, 1);
  assert.equal(result.text, candidate);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' });
  assert.ok(!result.previousValidation.errors.includes(result.validation.errors[0]));

  const swapped = corrected.replace('[Shot 1] ', '[Shot 1] At 1.000 seconds, ');
  const rejected = await repair({ ...input, text: candidate }, providerReturning(swapped));
  assert.equal(rejected.text, candidate);
  assert.deepEqual(rejected.repair, { accepted: false, changed: false, reason: 'regression',
    notes: ["The prompt was left as it was after two attempts: the model's changes would add a new format issue: Shot 1 must not begin with a timestamp."] });
});

test('lower format-error totals cannot discard exact words or violate timing bounds', async () => {
  const exactDraft = draft.replace('the door', 'the green door');
  const exactCandidate = corrected.replace('the door', 'the blue door');
  const cases = [
    [{ ...input, exactText: 'green door', text: exactDraft }, exactCandidate],
    [{ ...input, text: draft.replace('The camera holds', 'The fox says <d>Hello.</d> The camera holds') },
      corrected.replace('The camera holds', 'The fox (S1) says <d>[English] Hello.</d> At 99.000 seconds, the camera holds')],
  ];
  for (const [index, [request, candidate]] of cases.entries()) {
    const provider = providerReturning(candidate);
    const result = await repair(request, provider);
    assert.ok(validateOutput(candidate, request).errors.length < result.previousValidation.errors.length);
    assert.equal(provider.calls.length, 2, 'The model is told once which protected rule its reply broke');
    const followUp = JSON.parse(provider.calls[1].messages.at(-1).content);
    assert.match(followUp.task, /A previous reply for this part was not applied because its changes would break (?:a protected rule|2 protected rules, starting with): /);
    if (index === 0) {
      assert.equal(result.text, request.text);
      assert.deepEqual(result.repair, { accepted: false, changed: false, reason: 'regression',
        notes: ['The prompt was left as it was after two attempts: the model\'s changes would break a protected rule: Required exact text is missing or changed: "green door".'] });
      assert.deepEqual(followUp.previousReplyProblems, ['Required exact text is missing or changed: "green door".']);
      continue;
    }
    // The speaker ID is placed mechanically; none of the model's reply is kept.
    assert.equal(result.text, request.text.replace('The fox says', 'The fox (S1) says'));
    assert.equal(followUp.previousReplyProblems.length, 2);
    assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted', automatic: true,
      notes: ["The prompt was left as it was after two attempts: the model's changes would break 2 protected rules, starting with: Event time cue “At 99.000 seconds” must fall within the 5-second duration."] });
    assert.ok(result.validation.errors.length < result.previousValidation.errors.length);
  }
});

test('selective storyboard repair keeps original shared and untouched chunk bytes', async () => {
  const chunk2 = parts.script.replace('[chunk 1]', '[chunk 2]');
  const original = {
    shared_continuity: '  ' + parts.shared_continuity + '\r\n',
    script: '\r\n' + parts.script.replace('[Shot 1] <Subject', '<Subject').replaceAll('\n', '\r\n') + '\r\n\r\n' + chunk2.replaceAll('\n', '\r\n') + '\r\n',
  };
  const request = { ...storyInput, storyboard: { secondsPerChunk: 10, chunkCount: 2 }, storyboardInputs: original };
  const candidate = combineStoryboardText({ shared_continuity: 'Different continuity that is not needed for the fix.',
    script: parts.script.replace('non_diegetic_music: N/A', 'non_diegetic_music: Piano music.') + '\n\n' + chunk2.replace('non_diegetic_music: N/A', 'non_diegetic_music: Piano music.') });
  const provider = providerReturning(candidate);
  const result = await repair(request, provider);
  assert.equal(result.repair.partial, true);
  assert.equal(result.repair.accepted, true);
  assert.equal(result.storyboardInputs.shared_continuity, original.shared_continuity);
  assert.equal(result.storyboardInputs.script.slice(result.storyboardInputs.script.indexOf('[chunk 2]')), original.script.slice(original.script.indexOf('[chunk 2]')));
  assert.ok(result.storyboardInputs.script.startsWith('\r\n'));
  assert.match(result.storyboardInputs.script, /non_diegetic_music: N\/A\r\n\r\n\[chunk 2\]/);
  assert.doesNotMatch(result.storyboardInputs.script, /Piano music/);
  assert.deepEqual(result.validation.errors, []);
  assert.equal(provider.calls.length, 1);
});

test('whole-chunk salvage retains coupled reference repairs and blocks invented sources', async () => {
  const second = parts.script.replace('[chunk 1]', '[chunk 2]');
  const original = { ...parts, script: parts.script.replaceAll('<Subject 1>', '<Subject 2>').replace('<Subject 2> is', '<Subject 1> is') + '\n\n' + second };
  const request = { ...storyInput, storyboard: { secondsPerChunk: 10, chunkCount: 2 }, storyboardInputs: original };
  const candidate = combineStoryboardText({ ...parts, script: parts.script + '\n\n' + second.replace('non_diegetic_music: N/A', 'non_diegetic_music: Piano music.') });
  const provider = providerReturning(candidate);
  const result = await repair(request, provider);
  assert.equal(provider.calls.length, 1);
  assert.match(JSON.parse(provider.calls[0].messages.at(-1).content).task, /ONLY \[chunk 1\]/, 'Only the chunk with issues is requested');
  assert.equal(result.repair.accepted, true);
  assert.deepEqual(result.validation.errors, []);
  assert.doesNotMatch(result.text, /Piano music/);

  const invented = combineStoryboardText({ ...parts, script: parts.script.replace('<Picture 1>', '<Picture 9>') });
  const sourceResult = await repair({ ...storyInput, storyboardInputs: parts, repairGuidance: 'Clarify the reference wording.' }, providerReturning(invented));
  assert.equal(sourceResult.repair.reason, 'regression');
  assert.deepEqual(sourceResult.storyboardInputs, parts);
});

test('undefined source labels in narrative or retention cannot pass as residual formatting', async () => {
  const original = { ...parts, script: parts.script.replace('[Shot 1] <Subject', '<Subject')
    .replace('summary: [reference generation]', 'summary:') };
  const request = { ...storyInput, storyboardInputs: original };
  for (const type of ['Picture', 'Audio', 'Video']) {
    for (const field of ['narrative', 'retention']) {
      const label = `<${type} 9>`;
      const script = field === 'narrative'
        ? parts.script.replace('stands beside the green door.', `stands beside the green door, using ${label}.`)
        : parts.script.replace('\n\ndetailed_description:', `\n${label}: ${type === 'Audio' ? 'reference' : 'fully_preserved'} - source is retained.\n\ndetailed_description:`);
      const candidate = combineStoryboardText({ ...parts, script });
      const result = await repair(request, providerReturning(candidate));
      assert.ok(validateStoryboard(candidate, prepareRepair(request).input).errors.length < result.previousValidation.errors.length);
      assert.ok(!result.text.includes(label), `${field} must not introduce unavailable ${type}`);
      assert.ok(result.repair.partial || result.repair.automatic, 'Keep the independently useful repairs only');
      assert.ok(result.validation.errors.length < result.previousValidation.errors.length);
    }
  }
});

test('selective chunk merges cannot remove globally required dialogue', async () => {
  const spoken = '<Subject 1> (S1) says <d>[English] Ready?</d> ';
  const first = parts.script.replace('[Shot 1] <Subject', '<Subject').replace('From 1.000', spoken + 'From 1.000');
  const second = parts.script.replace('[chunk 1]', '[chunk 2]');
  const original = { ...parts, script: first + '\n\n' + second };
  const request = { ...storyInput, exactText: 'Ready?', storyboard: { secondsPerChunk: 10, chunkCount: 2 }, storyboardInputs: original };
  const candidate = combineStoryboardText({ ...parts, script: parts.script + '\n\n' + second.replace('non_diegetic_music: N/A', 'non_diegetic_music: Piano music.') });
  const result = await repair(request, providerReturning(candidate));
  assert.match(result.text, /Ready\?/);
  assert.equal(result.repair.reason, 'regression');
  assert.deepEqual(result.validation, validateStoryboard(combineStoryboardText(original), prepareRepair(request).input));
});

test('selective chunk merges preserve a selected character speaker identity across chunks', async () => {
  const voice = VOICE_PRESETS.find(preset => preset.id === 'nora').description;
  const speaking = parts.script.replace('the small red robot from', 'Mira, the small red robot from')
    .replace('From 1.000', `<Subject 1> (S1), Mira, ${voice} says <d>[English] Ready?</d> From 1.000`);
  const second = speaking.replace('[chunk 1]', '[chunk 2]');
  const original = { ...parts, script: speaking.replace('[Shot 1] <Subject', '<Subject') + '\n\n' + second };
  const request = { ...storyInput, characterVoices: [{ name: 'Mira', presetId: 'nora' }],
    storyboard: { secondsPerChunk: 10, chunkCount: 2 }, storyboardInputs: original };
  const candidate = combineStoryboardText({ ...parts, script: speaking.replace('(S1)', '(S2)') + '\n\n' + second });
  const result = await repair(request, providerReturning(candidate));
  assert.equal(result.repair.reason, 'regression');
  assert.deepEqual(result.storyboardInputs, original);
  assert.doesNotMatch(result.text, /\(S2\)/);
});

test('ambiguous original sections are never selectively merged', async () => {
  const malformed = draft + '\n\noverall_soundscape: A duplicate sound field.';
  const candidate = corrected.replace('non_diegetic_music: N/A', 'non_diegetic_music: Piano music.');
  const result = await repair({ ...input, text: malformed }, providerReturning(candidate));
  assert.equal(result.text, malformed);
  assert.equal(result.repair.reason, 'regression');
  assert.equal(result.repair.partial, undefined);
});

test('invalid, empty, oversized and truncated replies fail after one call and are never re-sent', async () => {
  const replies = [null, {}, [], { text: 42 }, { text: '' }, { text: '  ' }, { text: 'x'.repeat(80001) },
    { text: corrected + '\0' }, { text: corrected, truncated: true },
    { text: corrected, finish_reason: 'length' }, { text: corrected, done_reason: 'length' }, { text: corrected, done: false }];
  for (const reply of replies) {
    const provider = providerReturning(reply);
    await assert.rejects(repair({ ...input, text: draft }, provider));
    assert.equal(provider.calls.length, 1);
  }
  let calls = 0;
  await assert.rejects(repair({ ...input, text: draft }, { async complete() { calls++; throw new Error('Provider unavailable'); } }), /Provider unavailable/);
  assert.equal(calls, 1);
});

test('a complete reply that is not a prompt gets one follow-up that spells out the format', async () => {
  const prose = providerReturning('This is an explanation instead of the repaired script.');
  await assert.rejects(repair({ ...input, text: draft }, prose), /incomplete or malformed repair sections twice, the second time after being told the required format/);
  assert.equal(prose.calls.length, 2);
  const followUp = JSON.parse(prose.calls[1].messages.at(-1).content);
  assert.match(followUp.task, /^Repair the current edited draft above with minimal changes\. Return the entire repaired prompt\. A previous reply for this part was not applied because it was incomplete or not in the required format\./);
  assert.match(followUp.task, /using exactly these names: integrated_multimodal_description, overall_soundscape, non_diegetic_music\. No Markdown, code fence or commentary\. Correct exactly that this time/);
  assert.deepEqual(followUp.validationIssues.errors, validateOutput(draft, input).errors, 'The follow-up still carries the issues to fix');

  let count = 0;
  const recovers = { settings: { kind: 'openrouter' }, async complete() { return { text: count++ ? corrected : 'Sure, I can help with that!' }; } };
  const result = await repair({ ...input, text: draft }, recovers);
  assert.equal(count, 2);
  assert.equal(result.text, corrected);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' });
});

test('repair preflight requires a bounded current draft and validates guidance and split types', async () => {
  const bad = [input, { ...input, text: null }, { ...input, text: '' }, { ...input, text: 42 },
    { ...input, text: 'x'.repeat(80001) }, { ...input, text: corrected + '\0' },
    ...[null, 42, [], 'x'.repeat(6001), 'bad\0guidance'].map(repairGuidance => ({ ...input, text: draft, repairGuidance })),
    { ...input, storyboardInputs: parts }, { ...storyInput, text: 'draft', storyboardInputs: parts },
    ...[null, [], {}, { ...parts, script: null }, { shared_continuity: '', script: '' }, { ...parts, shared_continuity: '[shared]\nAgain.' },
      { ...parts, script: combineStoryboardText(parts) }, { ...parts, shared_continuity: ' '.repeat(80001) }]
      .map(storyboardInputs => ({ ...storyInput, storyboardInputs }))];
  for (const request of bad) {
    const provider = providerReturning(corrected);
    await assert.rejects(repair(request, provider));
    assert.equal(provider.calls.length, 0);
  }
  assert.equal(prepareRepair({ ...input, text: draft, repairGuidance: 'x'.repeat(6000) }).guidance.length, 6000);
});

test('storyboard repairs return both fields and rejected repairs preserve original field bytes', async () => {
  const original = { shared_continuity: '  ' + parts.shared_continuity + '\r\n', script: '\n' + parts.script + '\n' };
  const candidate = combineStoryboardText(parts).replace('From 1.000 to 8.000 seconds', 'From 1.000 to 7.000 seconds');
  const accepted = await repair({ ...storyInput, storyboardInputs: original, repairGuidance: 'Finish opening by seven seconds.' }, providerReturning(candidate));
  assert.equal(accepted.repair.accepted, true);
  assert.match(accepted.storyboardInputs.script, /to 7\.000 seconds/);
  assert.doesNotMatch(accepted.storyboardInputs.script, /\[shared\]/);
  assert.equal(accepted.storyboardInputs.shared_continuity, original.shared_continuity, 'Untouched shared continuity keeps its original bytes');
  assert.match(accepted.storyboardReport, /shared_continuity/);
  const unchanged = await repair({ ...storyInput, storyboardInputs: original, repairGuidance: 'Keep the current action timing.' }, providerReturning(combineStoryboardText(original)));
  assert.equal(unchanged.repair.reason, 'unchanged');
  assert.deepEqual(unchanged.storyboardInputs, original);
  const regression = await repair({ ...storyInput, storyboardInputs: original, repairGuidance: 'Finish opening by seven seconds.' }, providerReturning(candidate.replace('non_diegetic_music: N/A', 'non_diegetic_music: Piano music.')));
  // The requested timing edit is kept; the prohibited music beside it is not.
  assert.deepEqual(regression.repair, { accepted: true, changed: true, reason: 'accepted', partial: true,
    notes: ["Chunk 1 was only partly fixed: the model's other changes would break a protected rule: The selected sound settings or brief require non_diegetic_music: N/A."] });
  assert.match(regression.storyboardInputs.script, /to 7\.000 seconds/);
  assert.doesNotMatch(regression.storyboardInputs.script, /Piano music/);
  assert.equal(regression.storyboardInputs.shared_continuity, original.shared_continuity);
  const refused = await repair({ ...storyInput, storyboardInputs: original, repairGuidance: 'Add a score.' }, providerReturning(combineStoryboardText(original).replace('non_diegetic_music: N/A', 'non_diegetic_music: Piano music.')));
  assert.equal(refused.repair.reason, 'regression');
  assert.deepEqual(refused.storyboardInputs, original);
  const combined = await repair({ ...storyInput, text: combineStoryboardText(parts), repairGuidance: 'Finish opening by seven seconds.' }, providerReturning(candidate));
  assert.equal(combined.repair.accepted, true);
  assert.equal(combined.storyboardInputs.shared_continuity, parts.shared_continuity);
  assert.equal(combined.storyboardInputs.script, accepted.storyboardInputs.script.trim());
});

test('repair retains normal keyframe alignment finalization', async () => {
  const request = { ...input, mode: 'i2v', referenceNotes: 'Picture 1: A clay fox at a green door.', text: draft };
  const result = await repair(request, providerReturning(corrected));
  assert.match(result.text, /^For the target video, at 0\.00 seconds.*<Picture 1> \(from \[Shot 1\]\) is fully referenced\./);
  assert.equal(result.repair.accepted, true);
});

test('repair inserts selected voice directions beside the existing speaker without changing dialogue', async () => {
  const text = 'integrated_multimodal_description: [Shot 1] Naturalistic shot of Mira. Mira (S1) says <d>[English] Ready?</d>\n\noverall_soundscape: Quiet room tone.\n\nnon_diegetic_music: N/A';
  const request = { prompt: 'Mira says <d>[English] Ready?</d> No music.', text, timing: 'natural', music: 'none', characterVoices: [{ name: 'Mira', presetId: 'nora' }] };
  const result = await repair(request, providerReturning(text));
  assert.ok(result.text.includes(VOICE_PRESETS.find(v => v.id === 'nora').description));
  assert.match(result.text, /Mira \(S1\)/);
  assert.match(result.text, /<d>\[English\] Ready\?<\/d>/);
  assert.deepEqual(result.validation.errors, []);
  assert.equal(result.repair.accepted, true);
});
