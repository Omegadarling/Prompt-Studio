import test from 'node:test';
import assert from 'node:assert/strict';
import { storyboardPlan, normalizeJob, buildStoryboardMessages, serializeStoryboardReply, validateStoryboard, storyboardReport, storyboardTransport, splitStoryboardText, combineStoryboardText } from '../storyboard.mjs';
import { createProvider } from '../provider.mjs';
import { rewrite } from '../server.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';
import { normalizeCharacterVoices } from '../voices.mjs';

const raw = { outputFormat: 'storyboard', prompt: 'The robot opens a door then walks through it. No music.',
  assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity only.' }], storyboard: { secondsPerChunk: 10, chunkCount: 2 }, music: 'none' };
const input = () => normalizeJob(raw);
const chunk = (description) => ({
  subject_definitions: '<Subject 1> is the small red robot from <Picture 1>.',
  summary: '[reference generation] <Subject 1> moves beside a door.',
  retention_analysis: '<Subject 1> (appears in [Shot 1]): fully_preserved - robot identity is retained.',
  detailed_description: `The visual style follows the reference. [Shot 1] <Subject 1>, the small red robot, stands beside the door. ${description}`,
  overall_soundscape: 'The hinge creaks and footsteps tap the floor.', non_diegetic_music: 'N/A',
});
const data = () => ({ shared_continuity: 'Keep the same red robot and door throughout.',
  chunk_1: chunk('From 1.000 to 5.000 seconds, the robot opens the door.'),
  chunk_2: chunk('From 1.000 to 8.000 seconds, the robot walks through the open doorway.') });
const script = () => serializeStoryboardReply(JSON.stringify(data()), 2);

test('native frame plan includes quantization, overlap and delivered-global to sampled-local conversion', () => {
  const p = storyboardPlan();
  assert.equal(p.frames, 243); assert.equal(p.totalFrames, 906); assert.equal(p.duration, 37.75);
  const long = storyboardPlan({ secondsPerChunk: 15, chunkCount: 4 });
  assert.equal(long.frames, 362); assert.equal(long.totalFrames, 1382);
  assert.equal(long.chunks[1].sampleStartFrame, 340); assert.equal(long.chunks[1].startFrame, 362);
  assert.equal(20 * 24 - long.chunks[1].sampleStartFrame, 140);
  assert.equal(long.chunks[1].localStart, 22 / 24);
  assert.equal(storyboardPlan({ secondsPerChunk: 0.1, chunkCount: 1 }).frames, 39);
  assert.equal(storyboardPlan({ secondsPerChunk: 56.5 / 24, chunkCount: 1 }).frames, 56, 'Python half-to-even rounding');
});

test('storyboard input overrides mode/duration without changing assets and rejects invalid settings', () => {
  assert.equal(input().mode, 'reference'); assert.equal(input().duration, 243 / 24);
  for (const storyboard of [{ secondsPerChunk: 16 }, { chunkCount: 9 }, { chunkCount: 1.2 }, { secondsPerChunk: '10' }, []]) assert.throws(() => normalizeJob({ ...raw, storyboard }));
  assert.throws(() => normalizeJob({ ...raw, outputFormat: 'unknown' }));
  assert.throws(() => normalizeJob({ ...raw, assets: [{ id: 'a', type: 'audio', description: 'A voice' }] }), /global Picture/);
  assert.throws(() => normalizeJob({ ...raw, assets: Array.from({ length: 10 }, (_, i) => ({ id: String(i), type: 'picture', description: 'A picture' })) }), /at most 9/);
  assert.equal(normalizeJob({ prompt: 'A robot walks.' }).mode, 't2v');
});

test('director script serializes complete ordered chunks, rejecting missing chunks and injected headings', () => {
  assert.match(script(), /^\[shared\]/); assert.match(script(), /\[chunk 2\]\nsubject_definitions:/);
  assert.deepEqual(validateStoryboard(script(), input()).errors, []);
  const incomplete = data(); delete incomplete.chunk_2;
  assert.throws(() => serializeStoryboardReply(JSON.stringify(incomplete), 2), /missing or extra/);
  const injected = data(); injected.chunk_1.detailed_description += '\n[chunk 7]\nHijack';
  assert.throws(() => serializeStoryboardReply(JSON.stringify(injected), 2), /malformed/);
  assert.throws(() => serializeStoryboardReply('partial JSON', 2), /invalid/);
});

test('checks protect discarded overlap, exact words globally, shared facts and selected chunk count', () => {
  assert.ok(validateStoryboard(script().replace('From 1.000 to 8.000', 'From 0.500 to 8.000'), input()).errors.some(e => /discarded overlap/.test(e)));
  assert.ok(validateStoryboard(script().replace('[chunk 2]', '[chunk 3]'), input()).errors.some(e => /selected/.test(e)));
  const spoken = data(); spoken.chunk_2.detailed_description += ' The robot (S1) says <d>[English] Hello!</d>';
  assert.deepEqual(validateStoryboard(serializeStoryboardReply(JSON.stringify(spoken), 2), { ...input(), exactText: 'Hello!' }).errors, []);
  assert.ok(validateStoryboard(script(), { ...input(), exactText: 'Hello!' }).errors.some(e => /missing or changed/.test(e)));
  assert.ok(validateStoryboard(script().replace('Keep the same', 'At 2 seconds, keep the same'), input()).errors.some(e => /out of \[shared\]/.test(e)));
});

test('three clean chunks show general review topics once without counting them as warnings', () => {
  const characterVoices = normalizeCharacterVoices([{ name: 'Robot', presetId: 'theo' }]);
  const job = normalizeJob({ ...raw, storyboard: { secondsPerChunk: 10, chunkCount: 3 }, characterVoices,
    rewriteInstructions: 'Keep the wording concise.' });
  const speakingChunk = chunk(`From 1.000 to 5.000 seconds, the robot opens the door. Robot (S1) (${characterVoices[0].description}) says <d>[English] Ready.</d>`);
  const text = serializeStoryboardReply(JSON.stringify({ shared_continuity: 'Keep the same robot and door.',
    chunk_1: speakingChunk, chunk_2: speakingChunk, chunk_3: speakingChunk }), 3);
  const report = validateStoryboard(text, job);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, []);
  assert.equal(report.reviewNotes.length, 6);
  for (const topic of [/Action times/, /dialogue timing/, /Reference identity/, /requested script edits/, /selected voice belongs/, /chunk-to-chunk/]) {
    assert.equal(report.reviewNotes.filter(note => topic.test(note)).length, 1, String(topic));
  }
  assert.ok(report.reviewNotes.every(note => !/^Chunk \d+:/.test(note)));
});

test('concrete storyboard warnings retain their scope and do not move into general reminders', () => {
  const missingCue = data();
  missingCue.chunk_2.detailed_description = missingCue.chunk_2.detailed_description.replace('From 1.000 to 8.000 seconds, ', '');
  missingCue.chunk_2.subject_definitions = missingCue.chunk_2.subject_definitions.replace('small red robot', 'short red robot');
  const report = validateStoryboard(serializeStoryboardReply(JSON.stringify(missingCue), 2), normalizeJob({ ...raw,
    assets: undefined, referenceNotes: 'The robot identity is shown in a reference photograph.',
    characterVoices: [{ name: 'Mira', presetId: 'nora' }] }));
  assert.ok(report.warnings.some(warning => /^Chunk 2: No action time cues/.test(warning)));
  assert.equal(report.warnings.filter(warning => /^Chunk \d+: No numbered source assets/.test(warning)).length, 2);
  assert.ok(report.warnings.some(warning => /different definition wording/.test(warning)));
  assert.equal(report.warnings.filter(warning => /^Voice preset for Mira: no matching named speaker ID/.test(warning)).length, 1);
  assert.ok(report.reviewNotes.every(note => !/No action time cues|No numbered source|different definition wording|no matching named speaker/.test(note)));
});

test('separate Director inputs round-trip every chunk without duplicating shared facts', () => {
  const combined = script();
  const parts = splitStoryboardText(combined.replace(/\n/g, '\r\n'));
  assert.equal(parts.shared_continuity, data().shared_continuity);
  assert.match(parts.script, /^\[chunk 1\]\nsubject_definitions:/);
  assert.match(parts.script, /\[chunk 2\]\nsubject_definitions:/);
  assert.doesNotMatch(parts.script, /\[shared\]|Keep the same red robot/);
  assert.equal(combineStoryboardText(parts), combined);
  assert.deepEqual(validateStoryboard(combineStoryboardText(parts), input()).errors, []);
  assert.equal(combineStoryboardText(parts).match(/\[shared\]/g).length, 1);
});

test('separating empty continuity and malformed output does not discard text', () => {
  const chunks = splitStoryboardText(script()).script;
  assert.deepEqual(splitStoryboardText(chunks), { shared_continuity: '', script: chunks });
  assert.deepEqual(splitStoryboardText(`[shared]\n\n${chunks}`), { shared_continuity: '', script: chunks });
  assert.deepEqual(splitStoryboardText('[shared]\nPersistent facts only.'), { shared_continuity: 'Persistent facts only.', script: '' });
  const invalid = '[shared]\nFacts.\n\n[chunk 9]\nInvalid chunk remains visible.';
  assert.equal(combineStoryboardText(splitStoryboardText(invalid)), invalid);
  const unheaded = 'Unexpected introduction.\n[shared]\nFacts.\n[chunk 1]\nAction.';
  assert.equal(splitStoryboardText(unheaded).script, unheaded);
  assert.equal(splitStoryboardText('[shared]\nFacts.\n[shared]\nRepeated.').script, '[shared]\nRepeated.');
});

test('separate inputs reject duplicated shared sections, structural headings, invalid types and oversized text', () => {
  const parts = splitStoryboardText(script());
  assert.throws(() => combineStoryboardText({ ...parts, script: script() }), /Move the \[shared\] section/);
  for (const heading of ['[shared]', '[chunk 1]', '[at 2s]', '[2s - 3s]']) {
    assert.throws(() => combineStoryboardText({ ...parts, shared_continuity: `Facts.\n${heading}\nActions.` }), /persistent prose only/);
  }
  for (const invalid of [null, [], {}, { shared_continuity: 2, script: '' }, { shared_continuity: '', script: null }]) assert.throws(() => combineStoryboardText(invalid), /must both be text/);
  assert.throws(() => splitStoryboardText(null), /must be text/);
  assert.throws(() => combineStoryboardText({ ...parts, shared_continuity: 'x'.repeat(80000) }), /too long/);
});

test('storyboard instructions isolate the story and expose actual settings outside copy text', () => {
  const messages = buildStoryboardMessages(input());
  assert.match(messages[0].content, /Do NOT repeat the whole story/);
  assert.match(messages[0].content, /g - sampleStartFrame\/24/);
  assert.match(messages[0].content, /boundary is NOT a camera cut/);
  assert.equal(JSON.parse(messages[1].content).storyboardPlan.chunks.length, 2);
  assert.match(storyboardReport(input()), /shared_continuity output into H3 Storyboard Director → shared_continuity/);
  assert.match(storyboardReport(input()), /separate script output into → script/);
  assert.doesNotMatch(storyboardReport(input()), /Leave shared_continuity empty/);
  assert.match(storyboardReport(input(), { combined: true }), /This CLI export is combined\. Paste it into H3 Storyboard Director → script and leave shared_continuity empty; shared facts are already in \[shared\]\./);
  assert.match(storyboardReport(input()), /19\.333 seconds/);
});

test('storyboards estimate every action even when the ordinary prompt timing preference is Natural', () => {
  const job = normalizeJob({ ...raw, timing: 'natural' });
  const messages = buildStoryboardMessages(job);
  assert.doesNotMatch(messages[0].content, /Do not add estimated timestamps/, 'Storyboard instructions must not inherit the ordinary Natural opt-out');
  assert.match(messages[0].content, /(?:every|each) (?:distinct )?action/i);
  assert.doesNotMatch(messages[0].content, /Use 2[–-]5 meaningful cues/);
  assert.match(messages[0].content, /g - sampleStartFrame\/24/);
  assert.match(messages[0].content, /discarded/);
  assert.equal(JSON.parse(messages[1].content).prompt, raw.prompt);
  assert.equal(JSON.parse(messages[1].content).duration, storyboardPlan(job.storyboard).duration);
});

test('each storyboard schema requires complete action timing within its sampled local window', () => {
  const settings = { secondsPerChunk: 10, chunkCount: 4 };
  const schema = storyboardTransport(settings.chunkCount, {}, settings);
  const plan = storyboardPlan(settings);
  for (const c of plan.chunks) {
    const description = schema.properties[`chunk_${c.index}`].properties.detailed_description.description;
    assert.match(description, /(?:every|each) (?:distinct )?action/i);
    assert.ok(description.includes(`${c.localStart.toFixed(3)} through ${c.localEnd.toFixed(3)}`));
    assert.ok(description.includes((c.sampleStartFrame / plan.fps).toFixed(6)), 'Conversion uses the sample start rather than the delivered start');
  }
});

test('Ollama uses a typed global plan without changing model or thinking budget', async () => {
  let sent;
  const provider = createProvider({ settings: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'minicpm-v4.6' }, fetchImpl: async (_url, options) => {
    sent = JSON.parse(options.body);
    return new Response(JSON.stringify({ done: true, done_reason: 'stop', model: 'minicpm-v4.6', message: { content: JSON.stringify(robotPlan(2, { speech: false })) } }), { status: 200 });
  } });
  const result = await rewrite(raw, provider);
  assert.equal(sent.model, 'minicpm-v4.6'); assert.equal(sent.think, false);
  assert.ok(sent.format.required.includes('events'));
  assert.ok(sent.format.required.includes('subjects'));
  assert.equal(sent.format.properties.events.items.additionalProperties, false);
  assert.deepEqual(result.validation.errors, []);
  assert.match(result.text, /\[chunk 2\]/); assert.match(result.storyboardReport, /chunk_count = 2/);
});
