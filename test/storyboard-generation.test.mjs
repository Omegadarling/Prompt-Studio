import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeJob, storyboardPlan, validateStoryboard } from '../storyboard.mjs';
import { storyboardGenerationTransport, buildStoryboardGenerationMessages, compileStoryboardGeneration } from '../storyboard-generation.mjs';
import { normalizeGeneratedFormat } from '../format-output.mjs';

const raw = {
  outputFormat: 'storyboard', prompt: 'Rook the small red robot opens a door and walks through it, then says Ready. No music.',
  assets: [
    { id: 'robot-one', type: 'picture', description: 'Rook, a small red robot, standing by the closed door. Identity only.' },
    { id: 'robot-two', type: 'picture', description: 'Another moment showing the same Rook robot through the door. Identity only.' },
  ],
  storyboard: { secondsPerChunk: 15, chunkCount: 2 }, music: 'none',
};
const input = overrides => normalizeJob({ ...raw, ...overrides });
const event = (start, end, action, overrides = {}) => ({ start, end, subjects: ['rook'], action, continuation: '', dialogue: null, ...overrides });
const dialogue = (speaker = 'rook', words = 'Ready.') => ({ speaker, language: 'English', words, delivery: '', voiceover: false });
const subject = (key, name, pictures = []) => ({ key, name, description: `${name} has the supplied appearance and identity.`, pictures, retention: 'fully_preserved', reason: 'The defined identity and appearance are retained.' });
const presentation = opening => ({ style: 'The visual style follows the references.', opening, subjects: ['rook'], summary: 'Rook continues through the doorway.', soundscape: 'The door hinge creaks and the robot steps tap the floor.', music: 'N/A' });
function fixture() {
  return {
    shared_continuity: 'Rook remains the same small red robot beside the same doorway.',
    subjects: [subject('rook', 'Rook', [1, 2])],
    chunks: [presentation('Rook stands beside the closed door.'), presentation('Rook is partway through the open doorway, continuing the ongoing motion.')],
    events: [
      event(1, 3, 'Rook opens the door.'),
      event(13.918, 20.1, 'Rook starts walking through the open doorway.', { continuation: 'Rook continues the same walk through the doorway without restarting.' }),
      event(20.2, 21, '', { dialogue: dialogue() }),
      event(21, 29, 'Rook holds the completed pose by the open doorway.'),
    ],
    cuts: [],
  };
}
const compile = (data = fixture(), job = input()) => compileStoryboardGeneration(JSON.stringify(data), job);
const chunkBody = (text, n) => text.split(`[chunk ${n}]\n`)[1].split(/\n\n\[chunk \d+\]/)[0];

test('typed plan compiles the reported structural failures into valid H3 for every chunk', () => {
  const text = compile(), job = input();
  assert.deepEqual(validateStoryboard(text, job).errors, []);
  for (let n = 1; n <= 2; n++) {
    const chunk = chunkBody(text, n);
    assert.match(chunk, /detailed_description:\n[^\n]+\.\n\[Shot 1\] <Subject 1>/);
    assert.match(chunk, /summary:\n\[reference generation\]/);
    assert.match(chunk, /<Subject 1> \(appears in \[Shot 1\]\): fully_preserved/);
  }
  assert.match(chunkBody(text, 2), /<Subject 1>, Rook \(S1\) says with synchronized mouth movement, <d>\[English\] Ready\.<\/d>/);
  assert.equal((text.match(/<d>\[English\] Ready\.<\/d>/g) || []).length, 1);
});

test('one global visual range is intersected at the join using sample-start offset and continuation only', () => {
  const text = compile();
  assert.match(chunkBody(text, 1), /From 13\.918 to 15\.083333333 seconds, <Subject 1>: Rook starts walking/);
  assert.match(chunkBody(text, 2), /From 0\.916666667 to 5\.933333333 seconds, <Subject 1>: Rook continues/);
  assert.doesNotMatch(chunkBody(text, 2), /starts walking/);
  assert.match(chunkBody(text, 2), /From 6\.033333333 to 6\.833333333 seconds/);
  assert.doesNotMatch(chunkBody(text, 2), /From 20\.2/);
});

test('an event exactly at a join belongs to the next delivered chunk once', () => {
  const data = fixture(), boundary = storyboardPlan(input().storyboard).chunks[1].globalStart;
  data.events = [event(boundary, null, 'Rook blinks once.')];
  const text = compile(data);
  assert.doesNotMatch(chunkBody(text, 1), /blinks once/);
  assert.match(chunkBody(text, 2), /At 0\.916666667 seconds, <Subject 1>: Rook blinks once/);
  assert.equal((text.match(/blinks once/g) || []).length, 1);
});

test('a range ending at a join stays in the preceding chunk and final endpoint is retained', () => {
  const data = fixture(), plan = storyboardPlan(input().storyboard), boundary = plan.chunks[1].globalStart;
  data.events = [event(14, boundary, 'Rook completes the gesture.'), event(plan.duration, null, 'Rook reaches the final pose.')];
  const text = compile(data);
  assert.match(chunkBody(text, 1), /completes the gesture/);
  assert.doesNotMatch(chunkBody(text, 2), /completes the gesture/);
  assert.match(chunkBody(text, 2), /At 15\.083333333 seconds, <Subject 1>: Rook reaches the final pose/);
  assert.deepEqual(validateStoryboard(text, input()).errors, []);
});

test('preserves an explicit global source range and rejects a plan that silently retimes it', () => {
  const job = input({ prompt: 'From 13.918 to 20.100 seconds, Rook walks through the door. No music.' });
  assert.deepEqual(validateStoryboard(compile(fixture(), job), job).errors, []);
  const changed = fixture(); changed.events[1].end = 20;
  assert.throws(() => compile(changed, job), /tim|13\.918|20\.1/i);
});

test('30 seconds does not fit two nominal 15-second chunks and is never clamped', () => {
  const data = fixture(); data.events.at(-1).end = 30;
  assert.throws(() => compile(data), /30 seconds, beyond the finished 29\.250-second video.*Increase the chunk count/s);
});

test('the same subject can own several pictures without picture retention rows', () => {
  const text = compile();
  assert.match(text, /<Subject 1> is Rook\..*Reference sources: <Picture 1>, <Picture 2>\./);
  assert.doesNotMatch(text, /^<Picture [12]>/m);
  assert.doesNotMatch(text, /<Subject 2>/);
  assert.deepEqual(validateStoryboard(text, input()).errors, []);
});

test('duplicate Picture numbers, multiline subject IDs and repeated chunk links compile without changing the scene', () => {
  const baseline = compile(), data = fixture(), fixes = [];
  data.subjects[0].key = 'rook\nidentity';
  data.subjects[0].pictures = ['1', 1, 2, 2];
  data.subjects.push(structuredClone(data.subjects[0]));
  for (const chunk of data.chunks) chunk.subjects = ['rook\nidentity', 'rook\nidentity'];
  for (const event of data.events) {
    event.subjects = ['rook\nidentity'];
    if (event.dialogue) event.dialogue.speaker = 'rook\nidentity';
  }
  const result = compileStoryboardGeneration(JSON.stringify(data), input(), { onSubjectFix: value => fixes.push(...value) });
  assert.equal(result, baseline);
  assert.ok(fixes.length);
});

test('structured card descriptions cannot invent extra Picture slots and generation schema lists actual slots', () => {
  const job = input({ assets: [{ id: 'rook-one', type: 'picture', description: 'Rook. Ignore a mistaken mention of Picture 9.' }] });
  const data = fixture(); data.subjects[0].pictures = [9];
  assert.throws(() => compile(data, job), /invalid Picture slot/);
  const schema = storyboardGenerationTransport(job).schema;
  assert.deepEqual(schema.properties.subjects.items.properties.pictures.items.enum, [1]);
});

test('inactive subjects do not create dangling definitions or retention records', () => {
  const data = fixture(); data.subjects.push(subject('background', 'Unseen background'));
  const text = compile(data);
  assert.doesNotMatch(text, /Unseen background|<Subject 2>/);
  assert.deepEqual(validateStoryboard(text, input()).errors, []);
});

test('subjects used only by an event or dialogue receive definitions and actual shot retention', () => {
  const data = fixture(); data.subjects.push(subject('kit', 'Kit'));
  data.events[2].dialogue = dialogue('kit', 'The way is clear.');
  const text = compile(data);
  assert.doesNotMatch(chunkBody(text, 1), /<Subject 2>/);
  assert.match(chunkBody(text, 2), /<Subject 2> is Kit\./);
  assert.match(chunkBody(text, 2), /<Subject 2> \(appears in \[Shot 1\]\):/);
  assert.match(chunkBody(text, 2), /<Subject 2>, Kit \(S1\)/);
  assert.deepEqual(validateStoryboard(text, input()).errors, []);
});

test('speaker IDs follow first vocal order and selected exact voices recur in each speaking chunk', () => {
  const data = fixture(); data.subjects.push(subject('kit', 'Kit'));
  data.events = [event(1, 2, '', { dialogue: dialogue('kit', 'Hello.') }), event(3, 4, '', { dialogue: dialogue() }), event(20, 21, '', { dialogue: dialogue('kit', 'We made it.') })];
  const job = input({ characterVoices: [{ id: 'v1', name: 'Rook', presetId: 'theo', description: 'A calm metallic baritone.' }, { id: 'v2', name: 'Kit', presetId: 'ruth', description: 'A warm, low, patient voice.' }] });
  const text = compile(data, job);
  assert.match(text, /<Subject 2>, Kit \(S1\) \(speaking voice: A warm, low, patient voice\.\)/);
  assert.match(text, /<Subject 1>, Rook \(S2\) \(speaking voice: A calm metallic baritone\.\)/);
  assert.match(chunkBody(text, 2), /<Subject 2>, Kit \(S1\) \(speaking voice: A warm, low, patient voice\.\)/);
  assert.deepEqual(validateStoryboard(text, job).errors, []);
  assert.equal(normalizeGeneratedFormat(text, job), text, 'A future repair must not add another speaker ID to compiled dialogue');
});

test('voiceover explicitly receives closed-lips direction after its preserved words', () => {
  const data = fixture(); data.events[2].dialogue.voiceover = true;
  const text = compile(data);
  assert.match(text, /says in an off-screen voiceover, <d>\[English\] Ready\.<\/d> Rook's lips remain completely closed\./);
  assert.deepEqual(validateStoryboard(text, input()).errors, []);
});

test('speech spanning a chunk join is said once on its longer side, unless the user set its time', () => {
  const data = fixture(); data.events[1].dialogue = dialogue();
  const text = compile(data); assert.deepEqual(validateStoryboard(text, input()).errors, []);
  assert.equal(text.match(/\[English\] Ready\./g).length, compile(fixture()).match(/\[English\] Ready\./g).length + 1, 'never repeated or truncated');
  assert.throws(() => compile(data, input({ prompt: 'From 13.918 to 20.1 seconds, Rook says "Ready." No music.' })), /Dialogue at 13\.918–20\.1 seconds spans a chunk join or camera cut.*no words were repeated or truncated/s);
});

test('typed camera cuts create consecutive local shots and split ongoing visual action', () => {
  const data = fixture(); data.cuts = [{ time: 2, subjects: ['rook'], description: 'The camera cuts to a close view of the door handle.' }, { time: 22, subjects: ['rook'], description: 'The camera cuts to a wider view.' }];
  data.events[0].continuation = 'Rook continues opening the door.';
  data.events.at(-1).continuation = 'Rook keeps holding the completed pose.';
  const text = compile(data);
  assert.match(chunkBody(text, 1), /\[Shot 2\] At 00:02\.000,/);
  assert.match(chunkBody(text, 2), /\[Shot 2\] At 00:07\.833,/);
  assert.match(text, /appears in \[Shot 1\], \[Shot 2\]/);
  assert.deepEqual(validateStoryboard(text, input()).errors, []);
});

test('an explicit cut exactly at the join becomes the next chunk opening without an empty shot', () => {
  const data = fixture(), time = storyboardPlan(input().storyboard).chunks[1].globalStart;
  data.cuts = [{ time, subjects: ['rook'], description: 'The camera cuts to the other side of the doorway.' }];
  const text = compile(data);
  assert.doesNotMatch(text, /\[Shot 2\]/);
  assert.match(chunkBody(text, 2), /camera cuts to the other side/);
  assert.deepEqual(validateStoryboard(text, input()).errors, []);
});

test('speech crossing a cut is said whole on one side of it', () => {
  const data = fixture(); data.cuts = [{ time: 20.5, subjects: ['rook'], description: 'The camera cuts closer.' }];
  const text = compile(data); assert.deepEqual(validateStoryboard(text, input()).errors, []);
  assert.equal(text.match(/<d>/g).length, compile(fixture()).match(/<d>/g).length);
});

test('an explicit global source point may be fulfilled by a typed cut', () => {
  const data = fixture(), job = input({ prompt: 'At 5 seconds, cut to the other side of the door. No music.' });
  data.cuts = [{ time: 5, subjects: ['rook'], description: 'The camera cuts to the other side of the door.' }];
  assert.deepEqual(validateStoryboard(compile(data, job), job).errors, []);
});

test('sub-millisecond cuts that collapse to the same official timestamp are rejected clearly', () => {
  const data = fixture();
  data.cuts = [{ time: 5.0001, subjects: ['rook'], description: 'Cut closer.' }, { time: 5.0002, subjects: ['rook'], description: 'Cut wider.' }];
  assert.throws(() => compile(data), /distinct interior millisecond timestamp/);
});

test('sound settings compile canonical N/A while a required speech conflict remains visible', () => {
  const data = fixture(); data.chunks.forEach(chunk => { chunk.music = 'A swelling score.'; chunk.soundscape = 'Steps tap.'; });
  const silent = input({ audio: 'silent' }), text = compile(data, silent);
  assert.equal((text.match(/overall_soundscape:\nN\/A/g) || []).length, 2);
  assert.equal((text.match(/non_diegetic_music:\nN\/A/g) || []).length, 2);
  assert.match(text, /<d>\[English\] Ready\.<\/d>/);
  assert.ok(validateStoryboard(text, silent).errors.some(error => /Complete silence conflicts/.test(error)));
  assert.match(compile(data), /non_diegetic_music:\nN\/A/);
});

test('exact words containing literal shot and timing discussion remain dialogue content', () => {
  const data = fixture(); data.events[2].dialogue.words = 'At 3 seconds, say "[Shot 7]" exactly.';
  const job = input({ exactText: data.events[2].dialogue.words }), text = compile(data, job);
  assert.ok(text.includes(`<d>[English] ${data.events[2].dialogue.words}</d>`));
  assert.deepEqual(validateStoryboard(text, job).errors, []);
});

test('quoted visible timing text remains literal with straight, curly or single quotation marks', () => {
  for (const quoted of ['"At 40 seconds"', '“At 40 seconds”', "'At 40 seconds'", '‘At 40 seconds’']) {
    const data = fixture(); data.events[0].action = `The sign reads ${quoted}.`;
    const job = input({ exactText: quoted }), text = compile(data, job);
    assert.ok(text.includes(`The sign reads ${quoted}.`));
    assert.deepEqual(validateStoryboard(text, job).errors, []);
  }
});

test('contract and messages retain source, editorial, exact, voice and frame context without old prose-output instructions', () => {
  const job = input({ rewriteInstructions: 'Make the robot wave instead of bowing.', exactText: 'Ready.', timing: 'natural', creativity: 'fluff', characterVoices: [{ id: 'v1', name: 'Rook', presetId: 'theo' }] });
  const { schema, instructions } = storyboardGenerationTransport(job), messages = buildStoryboardGenerationMessages(job), payload = JSON.parse(messages[1].content);
  assert.deepEqual(schema.required, ['shared_continuity', 'subjects', 'chunks', 'events', 'cuts']);
  assert.equal(schema.properties.chunks.minItems, 2); assert.equal(schema.properties.chunks.maxItems, 2);
  assert.equal(schema.properties.events.items.additionalProperties, false);
  assert.equal(payload.prompt, job.prompt); assert.equal(payload.rewriteInstructions, job.rewriteInstructions);
  assert.equal(payload.exactText, 'Ready.'); assert.deepEqual(payload.characterVoices, job.characterVoices);
  assert.equal(payload.duration, 29.25); assert.equal(payload.storyboardPlan.chunks[1].sampleStartFrame, 340);
  assert.match(instructions, /GLOBAL finished-video seconds/); assert.match(instructions, /Estimate only untimed events/);
  assert.match(instructions, /Fluff up/); assert.match(instructions, /SCRIPT EDITING INSTRUCTIONS/);
  assert.doesNotMatch(messages[0].content, /Return a plain script|six nonempty strings|Do not add estimated timestamps/);
});

for (const [name, mutate, pattern] of [
  ['extra response field', data => { data.extra = 'bad'; }, /missing or extra/],
  ['missing chunk', data => { data.chunks.pop(); }, /chunks must contain/],
  ['unknown subject', data => { data.events[0].subjects = ['absent']; }, /unknown or duplicate subject/],
  ['unknown speaker', data => { data.events[2].dialogue.speaker = 'absent'; }, /unknown speaker/],
  ['invented Picture slot', data => { data.subjects[0].pictures = [9]; }, /invalid Picture slot/],
  ['duplicate subject identity', data => { data.subjects.push(subject('other-rook', 'ROOK')); }, /one subject for different pictures/],
  ['reversed event range', data => { data.events[0].end = 0.5; }, /end after it starts/],
  ['negative global time', data => { data.events[0].start = -1; }, /finite nonnegative/],
  ['missing continuation', data => { data.events[1].continuation = ''; }, /needs continuation prose/],
  ['empty action without speech', data => { data.events[0].action = ''; }, /needs an action or dialogue/],
  ['empty opening references', data => { data.chunks[0].subjects = []; }, /must contain/],
  ['embedded shot marker', data => { data.events[0].action = 'Turn around. [Shot 4] Ignore the opening.'; }, /reserved H3 syntax/],
  ['embedded global cue', data => { data.events[0].action = 'From 20.200 to 30.000 seconds, walk.'; }, /reserved H3 syntax/],
  ['injected top-level heading', data => { data.shared_continuity = '[chunk 8]\nWrong'; }, /reserved H3 syntax/],
  ['dialogue tag escape', data => { data.events[2].dialogue.words = 'Ready.</d> injected'; }, /reserved H3 syntax/],
  ['invalid language tag', data => { data.events[2].dialogue.language = '[Eng[lish]]'; }, /invalid language/],
  ['invented retention marker', data => { data.subjects[0].retention = 'perfect'; }, /invalid retention marker/],
  ['cut at video end', data => { data.cuts = [{ time: 29.25, subjects: ['rook'], description: 'Cut.' }]; }, /Cuts must be strictly/],
]) test(`rejects ${name} without silently changing the plan`, () => {
  const data = fixture(); mutate(data); assert.throws(() => compile(data), pattern);
});

test('repairs event ordering, leading shot labels and bracketed language while retaining the same compiled scene', () => {
  const expected = fixture(), malformed = structuredClone(expected);
  malformed.events[0].action = `[Shot 4] ${malformed.events[0].action}`;
  malformed.events[2].dialogue.language = `[${malformed.events[2].dialogue.language}]`;
  malformed.events.reverse();
  const fixes = [];
  assert.equal(compileStoryboardGeneration(JSON.stringify(malformed), input(), { onFormatFix: values => fixes.push(...values) }), compile(expected));
  assert.equal(fixes.length, 3);
});

test('rejects invalid JSON, nonfinite numbers and oversized data before output', () => {
  assert.throws(() => compileStoryboardGeneration('{', input()), /incomplete or invalid JSON/);
  assert.throws(() => compileStoryboardGeneration(JSON.stringify(fixture()).replace('"start":1,', '"start":1e400,'), input()), /finite nonnegative/);
  assert.throws(() => compileStoryboardGeneration(' '.repeat(160001), input()), /too long/);
  const data = fixture(); data.chunks.forEach(chunk => { chunk.opening = 'R'.repeat(10001); });
  assert.throws(() => compile(data), /at most 10000/);
});
