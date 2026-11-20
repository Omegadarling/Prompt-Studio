import test from 'node:test';
import assert from 'node:assert/strict';
import { literalSourceUnits, literalGenerationTransport, buildLiteralGenerationMessages, compileLiteralGeneration, validateLiteralOutput } from '../literal-generation.mjs';
import { rewrite } from '../server.mjs';
import { literalJob, makeLiteralPlan } from './fixtures/literal-plan.mjs';

const compile = (job, plan = makeLiteralPlan(job)) => compileLiteralGeneration(JSON.stringify(plan), job);

test('source units preserve every character, quotation, Unicode and source order', () => {
  const source = '  Dr. Rook says “Ready. Steady!”\n\nThen Rook lifts 🦾 once.\tNo music.  ';
  const units = literalSourceUnits(source);
  assert.equal(units.map(unit => unit.text).join(''), source);
  assert.ok(units.some(unit => unit.text.includes('“Ready. Steady!”')));
  assert.equal(units[0].text.startsWith('  Dr. Rook'), true);
  for (let index = 1; index < units.length; index++) assert.equal(units[index].start, units[index - 1].end);
});

test('paragraphs inside quoted speech remain in one source unit', () => {
  const source = 'Rook says, "First paragraph.\n\nSecond paragraph." Then Rook waves.';
  const units = literalSourceUnits(source);
  assert.equal(units.length, 2);
  assert.ok(units[0].text.includes('"First paragraph.\n\nSecond paragraph."'));
  assert.equal(units.map(unit => unit.text).join(''), source);
});

test('ordinary H3, keyframe and storyboard outputs retain literal source with valid scaffold', () => {
  for (const mode of ['t2v', 'i2v', 'fl2v', 'l2v', 'reference', 'storyboard']) {
    const job = literalJob(mode === 'storyboard' ? {} : { outputFormat: 'h3', mode, duration: 10,
      ...(mode === 'fl2v' ? { assets: [{ id: 'start', type: 'picture', description: 'Rook at the door.' }, { id: 'end', type: 'picture', description: 'Rook after waving.' }] } : {}) });
    const text = compile(job);
    assert.deepEqual(validateLiteralOutput(text, job).errors, [], mode);
    for (const sentence of ['Rook opens the green door.', 'Rook walks through it.', 'Rook waves once.']) assert.equal(text.split(sentence).length - 1, 1, `${mode}: ${sentence}`);
  }
});

test('metadata transport never accepts model-authored replacement scene prose', () => {
  const job = literalJob(), plan = makeLiteralPlan(job), schema = literalGenerationTransport(job).schema;
  assert.equal(Object.hasOwn(schema.properties.units.items.properties, 'text'), false);
  plan.units[0].text = 'Rook changes the story.';
  assert.throws(() => compile(job, plan), /extra fields/);
});

test('model input omits absolute text positions and provides exact local speech spans separately from seconds', () => {
  const job = literalJob({ outputFormat: 'h3', mode: 'reference', duration: 8,
    prompt: 'Rook stands beside a green door. From 2 to 4 seconds, Rook opens the door. Rook says, “Ready 🦾.” The screen reads “Ready 🦾.”' });
  const request = JSON.parse(buildLiteralGenerationMessages(job)[1].content);
  assert.deepEqual(request.chunkWindows, [{ chunk: 1, startSeconds: 0, endSeconds: 8 }]);
  assert.equal(request.sourceUnits.map(unit => unit.text).join(''), job.prompt);
  for (const unit of request.sourceUnits) {
    assert.deepEqual(Object.keys(unit).sort(), ['id', 'spokenQuotes', 'text']);
    assert.equal(Object.hasOwn(unit, 'start'), false);
    assert.equal(Object.hasOwn(unit, 'end'), false);
    for (const quote of unit.spokenQuotes) assert.equal(unit.text.slice(quote.start, quote.end), quote.words);
  }
  assert.equal(request.sourceUnits[0].spokenQuotes.length, 0);
  const spoken = request.sourceUnits[2];
  assert.deepEqual(spoken.spokenQuotes, [{ start: spoken.text.indexOf('Ready'), end: spoken.text.indexOf('”'), words: 'Ready 🦾.' }]);
  assert.equal(request.sourceUnits[3].spokenQuotes.length, 0, 'Visible text never becomes a suggested speech span');
  const times = literalGenerationTransport(job).schema.properties.units.items.properties;
  assert.equal(times.start.type, 'number');
  assert.equal(times.start.maximum, 8);
  assert.equal(times.end.maximum, 8);
});

test('missing, duplicate and reordered source IDs are rejected', () => {
  for (const mutate of [plan => plan.units.pop(), plan => { plan.units[1].id = 1; }, plan => plan.units.reverse()]) {
    const job = literalJob(), plan = makeLiteralPlan(job); mutate(plan);
    assert.throws(() => compile(job, plan), /exactly once|omitted|reordered/);
  }
});

test('source assignments cannot reorder chunks or cross delivered windows', () => {
  const job = literalJob(), plan = makeLiteralPlan(job);
  plan.units[1].chunk = 1;
  assert.throws(() => compile(job, plan), /time|boundary/);
  const crossing = makeLiteralPlan(job); crossing.units[0].end = 100;
  assert.throws(() => compile(job, crossing), /boundary|range/);
});

test('original timing remains exact or fails before any provider request', async () => {
  const job = literalJob({ outputFormat: 'h3', mode: 't2v', duration: 10, prompt: 'From 2.00 to 4.000 seconds, Rook waves once.' });
  const plan = makeLiteralPlan(job), text = compile(job, plan);
  assert.ok(text.includes(job.prompt));
  plan.units[0].start = 1;
  assert.throws(() => compile(job, plan), /original timing/);
  let calls = 0;
  await assert.rejects(() => rewrite({ ...job, prompt: 'At 20 seconds, Rook waves.' }, { complete() { calls++; } }), /does not fit/);
  assert.equal(calls, 0);
});

test('global source timing is never relabeled as a different chunk local time', () => {
  const job = literalJob({ prompt: 'Rook opens the door. At 7 seconds, Rook waves.', storyboard: { secondsPerChunk: 5, chunkCount: 2 } });
  const plan = makeLiteralPlan(job);
  assert.throws(() => compile(job, plan), /different local clock/);
});

test('unknown reference assets and subjects are rejected', () => {
  const job = literalJob(), plan = makeLiteralPlan(job);
  plan.subjects[0].sources = ['Picture 2'];
  assert.throws(() => compile(job, plan), /unavailable/);
  const unknown = makeLiteralPlan(job); unknown.units[0].subjects = ['somebody-else'];
  assert.throws(() => compile(job, unknown), /unknown/);
});

test('literal source never silently strips existing structural H3 syntax', () => {
  for (const prompt of ['[Shot 1] Rook waves.', 'Rook <Subject 1> waves.', 'detailed_description:\nRook waves.', 'Rook (S1) says <d>[English] Hi.</d>']) {
    assert.throws(() => literalSourceUnits(prompt), /plain scene prose/);
  }
});

test('dialogue tags are inserted around exact source words and selected voice directions remain separate', () => {
  const job = literalJob({ outputFormat: 'h3', mode: 'reference', duration: 8, prompt: 'Rook says, “Ready, 🦾 friend!”', characterVoices: [{ name: 'Rook', presetId: 'theo' }] });
  const plan = makeLiteralPlan(job), start = job.prompt.indexOf('Ready'), end = job.prompt.indexOf('!”') + 1;
  plan.units[0].dialogues = [{ start, end, speaker: 'rook', language: 'English' }];
  const text = compile(job, plan);
  assert.match(text, /“<d>\[English\]Ready, 🦾 friend!<\/d>”/);
  assert.deepEqual(validateLiteralOutput(text, job).errors, []);
  const damaged = structuredClone(plan); damaged.units[0].dialogues[0].start = job.prompt.indexOf('🦾') + 1;
  assert.throws(() => compile(job, damaged), /invalid/);
});

test('dialogue spans cannot overlap, invent speech or change exact text', () => {
  const job = literalJob({ outputFormat: 'h3', mode: 't2v', prompt: 'Rook says “Ready.”', duration: 8 });
  const plan = makeLiteralPlan(job);
  plan.units[0].dialogues = [{ start: 11, end: 17, speaker: 'rook', language: 'English' }, { start: 12, end: 16, speaker: 'rook', language: 'English' }];
  assert.throws(() => compile(job, plan), /overlapping/);
  const outside = makeLiteralPlan(job); outside.units[0].dialogues = [{ start: 0, end: 999, speaker: 'rook', language: 'English' }];
  assert.throws(() => compile(job, outside), /invalid/);
});

test('only complete explicitly spoken quotations can receive dialogue tags', () => {
  const job = literalJob({ outputFormat: 'h3', mode: 't2v', duration: 8, prompt: 'Rook waves once. The screen reads "Hello."' });
  for (const [unitIndex, start, end] of [[0, 0, 16], [1, 18, 24]]) {
    const plan = makeLiteralPlan(job);
    plan.units[unitIndex].dialogues = [{ start, end, speaker: 'rook', language: 'English' }];
    assert.throws(() => compile(job, plan), /spoken quotation|visible text|invalid/);
  }
  const spoken = literalJob({ outputFormat: 'h3', mode: 't2v', duration: 8, prompt: 'Rook says “Ready, friend!”' });
  assert.throws(() => compile(spoken), /spoken quotation/);
  const partial = makeLiteralPlan(spoken);
  partial.units[0].dialogues = [{ start: 11, end: 16, speaker: 'rook', language: 'English' }];
  assert.throws(() => compile(spoken, partial), /spoken quotation/);
});

test('named colon dialogue and trailing speech attribution preserve complete spoken quotations', () => {
  for (const prompt of ['Rook: “Ready.”', '“Ready,” Rook says.', '“Ready,” Rook whispers.', '“Ready?” Rook asks.', '“Ready!” Rook exclaims.', '“Ready.” Rook says.']) {
    const job = literalJob({ outputFormat: 'h3', mode: 't2v', duration: 8, prompt });
    const request = JSON.parse(buildLiteralGenerationMessages(job)[1].content), plan = makeLiteralPlan(job);
    assert.equal(request.sourceUnits.length, 1, 'The quotation and its attribution stay in the same source unit');
    const [quote] = request.sourceUnits[0].spokenQuotes;
    assert.ok(quote, prompt);
    plan.units[0].dialogues = [{ start: quote.start, end: quote.end, speaker: 'rook', language: 'English' }];
    const text = compile(job, plan);
    assert.deepEqual(validateLiteralOutput(text, job).errors, [], prompt);
    assert.ok(text.includes(`<d>[English]${quote.words}</d>`));
    assert.throws(() => compile(job), /spoken quotation/, prompt);
  }
  for (const prompt of ['Screen: “Ready.”', 'The sign: “Ready.”', 'Caption: “Ready.”', '“Ready,” the sign says.']) {
    const job = literalJob({ outputFormat: 'h3', mode: 't2v', duration: 8, prompt });
    const request = JSON.parse(buildLiteralGenerationMessages(job)[1].content);
    assert.ok(request.sourceUnits.every(unit => unit.spokenQuotes.length === 0), prompt);
    assert.deepEqual(validateLiteralOutput(compile(job), job).errors, [], prompt);
  }
});

test('later checks detect dialogue moved to visible text or expanded into narration', () => {
  const job = literalJob({ outputFormat: 'h3', mode: 't2v', duration: 8, prompt: 'Rook says “Hello.” The screen reads “Hello.”' });
  const plan = makeLiteralPlan(job), unit = literalGenerationTransport(job).units[0];
  plan.units[0].dialogues = [{ start: unit.text.indexOf('Hello.'), end: unit.text.indexOf('Hello.') + 6, speaker: 'rook', language: 'English' }];
  const text = compile(job, plan);
  assert.deepEqual(validateLiteralOutput(text, job).errors, []);
  for (const changed of [
    text.replace('<d>[English]Hello.</d>', 'Hello.').replace('The screen reads “Hello.”', 'The screen reads “<d>[English]Hello.</d>”'),
    text.replace('<d>[English]Hello.</d>', '<d>[English]Hello</d>.'),
    text.replace('<d>[English]Hello.</d>', 'Hello.'),
  ]) assert.ok(validateLiteralOutput(changed, job).errors.some(error => /Literal dialogue tags/.test(error)));
});

test('timed actions are rejected in every metadata location and in later checks', () => {
  const job = literalJob(), original = makeLiteralPlan(job), timed = 'At 4 seconds, a new robot explodes.';
  for (const mutate of [
    plan => { plan.shared_continuity = timed; }, plan => { plan.subjects[0].description = timed; },
    plan => { plan.subjects[0].reason = timed; }, plan => { plan.chunks[0].summary = timed; },
    plan => { plan.chunks[0].soundscape = timed; }, plan => { plan.chunks[0].music = timed; },
  ]) {
    const plan = structuredClone(original); mutate(plan);
    assert.throws(() => compile(job, plan), /timed actions/);
  }
  const edited = compile(job).replace(/overall_soundscape:\n[^\n]+/, `overall_soundscape:\n${timed}`);
  assert.ok(validateLiteralOutput(edited, job).errors.some(error => /cannot contain timed actions/));
});

test('literal sound fields never adopt model-invented ambience or music', () => {
  const job = literalJob({ outputFormat: 'h3', mode: 't2v', duration: 8, music: 'auto',
    prompt: 'Rook opens the door with a creak. A quiet flute melody plays. Rook waves.' });
  const plan = makeLiteralPlan(job);
  plan.chunks[0].soundscape = 'Invented natural room tone and mechanical clicking fill the space.';
  plan.chunks[0].music = 'An invented dramatic orchestral score swells.';
  const text = compile(job, plan);
  assert.doesNotMatch(text, /room tone|mechanical clicking|orchestral score/);
  assert.ok(text.includes('Rook opens the door with a creak.'));
  assert.ok(text.includes('A quiet flute melody plays.'));
  assert.match(text, /overall_soundscape:\nUse only sounds and dialogue explicitly described in the scene text or supplied audio references; add no other sounds\./);
  assert.match(text, /non_diegetic_music:\nUse only music explicitly requested in the scene text or supplied audio references; otherwise no music\./);
  assert.deepEqual(validateLiteralOutput(text, job).errors, []);
  const silentJob = { ...job, prompt: 'Rook waves in complete silence.', audio: 'silent' };
  const silentText = compile(silentJob);
  assert.match(silentText, /overall_soundscape:\nN\/A/);
  assert.match(silentText, /non_diegetic_music:\nN\/A/);
  const noMusicText = compile({ ...job, music: 'none' });
  assert.match(noMusicText, /non_diegetic_music:\nN\/A/);
});

test('a source sentence identical to scaffold style is retained as scene text', () => {
  const job = literalJob({ outputFormat: 'h3', mode: 't2v', duration: 8, prompt: 'The visual style follows the supplied description. Rook waves once.' });
  const text = compile(job);
  assert.equal(text.split('The visual style follows the supplied description.').length - 1, 2);
  assert.deepEqual(validateLiteralOutput(text, job).errors, []);
});

test('untimed source passages need ranges and retention records use actual shots', () => {
  const job = literalJob({ outputFormat: 'h3', mode: 'reference', duration: 10, prompt: 'Rook waves. The camera cuts to the tree.',
    assets: [{ id: 'rook', type: 'picture', description: 'Rook identity.' }, { id: 'tree', type: 'picture', description: 'The tree.' }] });
  const invalid = makeLiteralPlan(job); invalid.units[0].start = null; invalid.units[0].end = null;
  assert.throws(() => compile(job, invalid), /timing range/);
  const plan = makeLiteralPlan(job);
  plan.subjects.push({ key: 'tree', name: 'Tree', description: 'The supplied tree.', sources: ['Picture 2'], retention: 'fully_preserved', reason: 'The tree is retained.' });
  Object.assign(plan.units[1], { subjects: ['tree'], start: 5, end: 6, cut: true });
  const text = compile(job, plan);
  assert.match(text, /<Subject 1> \(appears in \[Shot 1\]\):/);
  assert.match(text, /<Subject 2> \(appears in \[Shot 2\]\):/);
  assert.deepEqual(validateLiteralOutput(text, job).errors, []);
});

test('fresh later validation detects changed, omitted, repeated, reordered and added scene prose', () => {
  const job = literalJob(), text = compile(job);
  for (const altered of [
    text.replace('green door', 'blue door'), text.replace('Rook walks through it.', ''),
    text.replace('Rook walks through it.', 'Rook walks through it. Rook walks through it.'),
    text.replace('Rook opens the green door.', 'Rook waves once.').replace(/Rook waves once\.(?=[\s\S]*overall_soundscape:[^]*$)/, 'Rook opens the green door.'),
    text.replace('Rook waves once.', 'Rook waves once. A new person enters.'),
  ].filter(altered => altered !== text)) {
    assert.ok(validateLiteralOutput(altered, job).errors.some(error => /scene text|Extra scene prose/.test(error)));
  }
});

test('literal validation retains real H3 format failures', () => {
  const job = literalJob(), text = compile(job);
  assert.ok(validateLiteralOutput(text.replace('retention_analysis:', 'missing_retention:'), job).errors.some(error => /headers|field|retention/));
});

test('literal generation makes one selected-provider request without automatic correction', async () => {
  const job = literalJob(), plan = makeLiteralPlan(job), calls = [];
  const result = await rewrite(job, { async complete(messages, context) { calls.push({ messages, context }); return { text: JSON.stringify(plan), provider: 'Ollama', model: 'synthetic', usage: null }; } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].context.task, 'storyboard-plan');
  assert.equal(calls[0].context.creativity, 'literal');
  assert.equal(result.creativity, 'literal');
  assert.deepEqual(result.validation.errors, []);
  assert.ok(result.storyboardInputs.script.includes('[chunk 3]'));
});

test('incomplete or rejected literal plans do not trigger retries', async () => {
  for (const reply of [{ text: '{}', provider: 'Ollama' }, { text: '{', provider: 'Ollama', done: false }]) {
    let calls = 0;
    await assert.rejects(() => rewrite(literalJob(), { async complete() { calls++; return reply; } }));
    assert.equal(calls, 1);
  }
});
