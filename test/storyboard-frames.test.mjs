import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleFrames, normalizeFrames, storyboardPlan } from '../storyboard-plan.mjs';
import { cutAtFrames, endAtFrames, FRAME_CUT } from '../storyboard-frames.mjs';
import { normalizeJob, validateStoryboard, storyboardReport, buildStoryboardMessages, splitStoryboardText } from '../storyboard.mjs';
import { buildMessages, validateOutput } from '../prompting.mjs';
import { storyboardGenerationTransport, buildStoryboardGenerationMessages, compileStoryboardGeneration } from '../storyboard-generation.mjs';
import { fixHints } from '../repair-hints.mjs';
import { rewrite } from '../server.mjs';
import { expansionSchema } from '../expansion.mjs';
import { parseTimeline } from '../timeline.mjs';

const starts = (frames, duration, joins) => scheduleFrames(frames.map(start => ({ start })), duration, joins).map(time => time.start);
const frames = [{ description: 'A red robot sleeps on a bench.' }, { cut: true, description: 'It wakes and says "Where am I?"' }, { description: '' }];
const clip = (extra = {}) => ({ prompt: 'Rook, a small red robot, wakes in an empty station.', mode: 'reference', duration: 12, frames, assets: [{ id: 'a', type: 'picture', description: 'Rook, front view. Use for identity.' }], ...extra });
const story = (extra = {}) => clip({ outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: 2 }, ...extra });
const event = (start, end, action, extra = {}) => ({ start, end, subjects: ['rook'], action, continuation: '', dialogue: null, ...extra });
const line = (start, end, words) => event(start, end, '', { dialogue: { speaker: 'rook', language: 'English', words, delivery: '', voiceover: false } });
const plan = (extra = {}, chunks = 1) => ({
  shared_continuity: 'An empty station at night', subjects: [{ key: 'rook', name: 'Rook', description: 'A small red robot', pictures: [], retention: 'fully_preserved', reason: 'The design stays the same.' }],
  chunks: Array.from({ length: chunks }, () => ({ style: 'Quiet stop-motion look', opening: 'Rook lies on a bench', subjects: ['rook'], summary: 'Rook wakes up alone.', soundscape: 'Distant hum.', music: 'N/A' })),
  events: [event(0.5, 3.5, 'Rook snores softly'), event(4, 6, 'Rook sits up'), line(6, 7.5, 'Where am I?'), event(8.5, 11, 'Rook walks away')],
  cuts: [{ time: 4, subjects: ['rook'], description: 'A close-up of Rook' }], ...extra,
});
const compile = (data, input) => compileStoryboardGeneration(JSON.stringify(data), input);

test('frames without a time are spaced evenly, and around the ones that have one', () => {
  assert.deepEqual(starts([null, null, null, null], 12), [0, 3, 6, 9]);
  assert.deepEqual(starts([null, 2, null, null], 12), [0, 2, 5.3, 8.7]);
  assert.deepEqual(starts([1, null, 10, 12], 12), [1, 5.5, 10, 12]);
  assert.deepEqual(scheduleFrames([{}, { start: 4 }], 10), [{ start: 0, end: 4, estimated: true }, { start: 4, end: 10, estimated: false }]);
  assert.deepEqual(scheduleFrames([], 10), []);
});

test('in a chunked storyboard, evenly spaced frames start with the chunks', () => {
  for (const count of [2, 3, 4, 5, 8]) {
    const { duration, chunks } = storyboardPlan({ secondsPerChunk: 10, chunkCount: count }), joins = chunks.slice(1).map(chunk => chunk.globalStart);
    assert.deepEqual(starts(Array(count).fill(null), duration, joins), chunks.map(chunk => chunk.globalStart));
    const twice = starts(Array(count * 2).fill(null), duration, joins);
    assert.ok(twice.every((time, i) => !i || time > twice[i - 1])); assert.ok(joins.every(join => twice.includes(join)));
  }
});

test('impossible frame times are explained by frame and number', () => {
  assert.throws(() => starts([null, 8, 5], 12), /Frame 3 starts at 5 s, so it must come after frame 2, which starts at 8 s/);
  assert.throws(() => starts([null, 14], 12), /Frame 2 starts at 14 s, but the video is 12 s long/);
  assert.throws(() => starts([null, -1], 12), /Frame 2 needs a start time of 0 seconds or later/);
  assert.throws(() => starts([null, null, null, null, 0.5], 12), /Frames 1 to 4 have only 0\.5 s between them/);
  assert.throws(() => normalizeFrames([{ start: '4' }], 12), /start time as a number/); assert.throws(() => normalizeFrames([null], 12), /not valid/); assert.throws(() => normalizeFrames({}, 12), /list/);
  assert.throws(() => normalizeFrames(Array(25).fill({}), 60), /no more than 24/); assert.throws(() => normalizeFrames([{ description: 'x'.repeat(6001) }], 12), /frame 1 under 6,000/);
});

test('frames become the first pictures of a single prompt, and references follow', () => {
  const input = normalizeJob(clip());
  assert.deepEqual(input.frames.map(({ number, start, end, cut }) => [number, start, end, cut]), [[1, 0, 4, false], [2, 4, 8, true], [3, 8, 12, false]]);
  assert.equal(input.frameAssets, 3); assert.equal(input.timing, 'cued');
  assert.match(input.referenceNotes, /^Picture 1 — exact storyboard frame, from 0\.000 to 4\.000 seconds\. A red robot sleeps/); assert.match(input.referenceNotes, /Picture 4 — Rook, front view/);
  assert.deepEqual(normalizeJob(input), input, 'checking a checked input again changes nothing');
  assert.equal(normalizeJob(clip({ prompt: '' })).prompt, 'Tell the story of the storyboard frames, in their order.');
  assert.throws(() => normalizeJob(clip({ prompt: '', frames: [{}] })), /video idea/);
  assert.deepEqual(normalizeJob(clip({ assets: [] })).assets.length, 3, 'frames alone are enough');
  assert.throws(() => normalizeJob(clip({ creativity: 'literal' })), /Verbatim/); assert.throws(() => normalizeJob(clip({ mode: 't2v' })), /full-reference/);
  assert.throws(() => normalizeJob(clip({ assets: [{ type: 'audio', description: 'A voice.' }] })), /takes pictures/); assert.throws(() => normalizeJob(clip({ assets: undefined, referenceNotes: 'Picture 1: a robot.' })), /list of assets/);
  assert.equal(normalizeJob({ prompt: 'x', mode: 't2v', frames: [] }).frames, undefined);
});

test('in ComfyUI exact frames stay out of the script and out of the picture slots, and sketches go in', () => {
  const exact = normalizeJob(story());
  assert.equal(exact.assets.length, 1); assert.equal(exact.frameAssets, undefined); assert.equal(exact.frames.length, 3); assert.doesNotMatch(exact.referenceNotes, /frame/);
  assert.deepEqual(normalizeJob(exact), exact); assert.equal(normalizeJob(story({ assets: [] })).assets.length, 0);
  const sketches = normalizeJob(story({ frameUse: 'layout' }));
  assert.equal(sketches.frameAssets, 3); assert.match(sketches.referenceNotes, /Picture 1 — storyboard sketch, for framing and placement only/);
  assert.throws(() => normalizeJob(story({ frameUse: 'layout', frames: Array(9).fill({}) })), /at most 9/);
  const last = normalizeJob(story({ frames: [{}, { start: 10 }, { start: storyboardPlan({ secondsPerChunk: 10, chunkCount: 2 }).duration }] }));
  assert.match(storyboardReport(last), /Frame 2: placement “global time”, seconds 10\.13\.\nFrame 3: chunk 2, placement “chunk end”\./);
  assert.match(storyboardReport(normalizeJob(story({ frames: Array(10).fill({}) }))), /has 8 of these nodes\. Frames 9 and later guide only the text/);
  assert.match(storyboardReport(sketches), /global reference pictures 1 to 3/); assert.doesNotMatch(storyboardReport(normalizeJob(story({ frames: undefined }))), /Storyboard pictures/);
});

test('a single clip is compiled with every frame defined, kept and placed at its time', () => {
  const text = compile(plan(), clip()), result = validateOutput(text, normalizeJob(clip()));
  assert.deepEqual(result.errors, []); assert.ok(!result.warnings.some(warning => /frame/.test(warning)));
  assert.match(text, /^subject_definitions:\n/); assert.doesNotMatch(text, /\[chunk|\[shared/);
  assert.match(text, /^<Picture 1> is the first frame of \[Shot 1\]\.$/m); assert.match(text, /^<Picture 2> is the first frame of \[Shot 2\]\.$/m); assert.match(text, /^<Picture 3> is a keyframe of \[Shot 2\], reached at 8\.000 seconds\.$/m);
  assert.match(text, /^<Picture 2> \(appears in \[Shot 2\]\): fully_preserved - /m); assert.match(text, /^\[keyframe completion\] Rook wakes up alone\.$/m);
  assert.match(text, /Quiet stop-motion look\. An empty station at night\.\n\[Shot 1\] The shot begins from <Picture 1>\. <Subject 1>: Rook lies on a bench\./);
  assert.match(text, /\[Shot 2\] At 00:04\.000, the camera cuts to a shot that begins from <Picture 2>\. <Subject 1>: A close-up of Rook\./);
  assert.ok(text.indexOf('At 8.000 seconds, the shot\'s keyframe corresponds to <Picture 3>.') < text.indexOf('From 8.500 to 11.000 seconds'));
  const { tracks } = parseTimeline(text, { outputFormat: 'h3', duration: 12 }); assert.deepEqual(tracks.map(track => [track.start, track.end]), [[0, 4], [4, 12]]);
});

test('references, sketches and a closing frame each get their own wording', () => {
  const cited = plan(); cited.subjects[0].pictures = [4];
  assert.match(compile(cited, clip()), /^\[keyframe completion \+ reference generation\] /m);
  cited.subjects[0].pictures = [2]; assert.throws(() => compile(cited, clip()), /Picture slot/, 'a frame is not a source for a subject');
  const sketch = clip({ frameUse: 'layout' }), layout = compile(plan(), sketch);
  assert.deepEqual(validateOutput(layout, normalizeJob(sketch)).errors, []);
  assert.match(layout, /^<Picture 2> is a storyboard reference for \[Shot 2\], defining its framing/m); assert.match(layout, /attribute_transfer - only its framing/); assert.match(layout, /^\[reference generation\] /m);
  const closing = clip({ frames: [{ description: 'Start.' }, { start: 12, description: '' }] }), ended = compile(plan({ cuts: [] }), closing);
  assert.deepEqual(validateOutput(ended, normalizeJob(closing)).errors, []); assert.match(ended, /At 12\.000 seconds, the shot ends on <Picture 2>\./); assert.match(ended, /<Picture 2> is the last frame of \[Shot 1\]\./);
});

test('a chunked storyboard follows the frames without naming them, and sketches are named in their chunk', () => {
  const data = plan({ events: [event(0.5, 3, 'Rook snores'), event(7, 9, 'Rook sits up'), event(13.5, 18, 'Rook walks away')], cuts: [] }, 2), input = normalizeJob(story()), text = compile(data, story());
  assert.deepEqual(validateStoryboard(text, input).errors, []); assert.doesNotMatch(text, /<Picture|storyboard/i);
  assert.ok(!validateStoryboard(compile(data, story({ assets: [] })), normalizeJob(story({ assets: [] }))).warnings.some(warning => /No numbered source/.test(warning)), 'the frames are the pictures');
  assert.match(text, /\[Shot 2\] At 00:06\.400, The view changes to the next composition\./, 'the cut is made even when the plan forgot it');
  const sketch = story({ frameUse: 'layout' }), named = compile(data, sketch), { script } = splitStoryboardText(named), [first, second] = script.split('[chunk 2]');
  assert.deepEqual(validateStoryboard(named, normalizeJob(sketch)).errors, []);
  assert.match(first, /<Picture 1>[\s\S]*<Picture 2>/); assert.doesNotMatch(first, /<Picture 3>/); assert.match(second, /At 3\.\d+ seconds, the shot reaches the framing and subject placement planned in <Picture 3>/); assert.doesNotMatch(second, /<Picture [12]>/);
});

test('a plan is fitted to the frames instead of failing on them', () => {
  const input = normalizeJob(clip());
  const loose = plan({ cuts: [{ time: 4.2, subjects: ['rook'], description: 'A close-up of Rook' }, { time: 8, subjects: [], description: 'Another cut' }], events: [event(1, 5, 'Rook snores'), line(3.8, 5.5, 'Where am I?'), event(6, 9, 'Rook stands')] });
  assert.deepEqual(cutAtFrames(loose, input).cuts, [{ time: 4, subjects: ['rook'], description: 'A close-up of Rook' }], 'cuts are where the user put them, and nowhere they asked to flow on');
  const text = compile(loose, clip()); assert.deepEqual(validateOutput(text, input).errors, []);
  assert.match(text, /From 1\.000 to 4\.000 seconds, <Subject 1>: Rook snores\./, 'an action ends at the cut'); assert.match(text, /From 4\.000 to 5\.500 seconds, [^\n]*Where am I\?/); assert.match(text, /From 6\.000 to 9\.000 seconds/, 'and runs through a frame in the same shot');
  assert.deepEqual(cutAtFrames(plan({ cuts: [] }), input).cuts, [{ time: 4, subjects: [], description: FRAME_CUT }]); assert.match(compile(plan({ cuts: [] }), clip()), /begins from <Picture 2>\.\n/);
  const asked = clip({ prompt: 'Rook snores. From 3 to 5 seconds, a train passes.' });
  assert.throws(() => compile(plan({ events: [event(3, 5, 'A train passes')] }), asked), /crosses a chunk join or cut/, 'times the user wrote are never moved');
  assert.equal(cutAtFrames(null, input), null); assert.deepEqual(cutAtFrames({ cuts: 'x' }, input), { cuts: 'x' }); assert.deepEqual(endAtFrames({ events: 'x' }, input), { events: 'x' });
});

test('a spoken line that the model timed across a join is said whole on the side with room for it', () => {
  const plain = extra => story({ frames: undefined, ...extra }), said = (events, input = plain()) => { const text = compile(plan({ events, cuts: [] }, 2), input); assert.deepEqual(validateStoryboard(text, normalizeJob(input)).errors, []); assert.equal(text.match(/<d>/g).length, 1); return parseTimeline(splitStoryboardText(text).script, { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: 2 } }).tracks.flatMap(track => track.beats.map(beat => [beat.start, beat.end].map(time => Number((time + track.offset).toFixed(2))))); };
  assert.deepEqual(said([line(7, 11, 'Where am I?')]), [[7, 10.13]]);
  assert.deepEqual(said([line(9.5, 12.5, 'Where am I?')]), [[10.13, 12.5]]);
  assert.deepEqual(said([line(9.6, 10.6, 'Where am I?')]), [[8.93, 10.13]], 'and gets the time its words need');
  assert.deepEqual(said([event(1, 9, 'Rook sits'), line(9.8, 10.9, 'Where am I, and who are you?')]), [[1, 9], [10.13, 12.93]]);
  assert.throws(() => said([line(9, 11, 'Where am I?')], plain({ prompt: 'From 9 to 11 seconds, Rook asks "Where am I?"' })), /spans a chunk join or camera cut/, 'a time the user wrote is a conflict for them to settle');
  assert.deepEqual(starts([null, 10], 19.333, [10.125]), [0, 10.125], 'a frame typed right next to a join starts with the chunk');
});

test('the planner learns how the script and the descriptions fit together', () => {
  const [system, user] = buildStoryboardGenerationMessages(clip()), data = JSON.parse(user.content);
  assert.match(system.content, /STORYBOARD FRAMES[\s\S]*You cannot see them[\s\S]*the description wins there/); assert.match(system.content, /exactly 1 chunk presentations/);
  assert.equal(data.frames.length, 3); assert.equal(data.duration, 12); assert.equal(data.assets, undefined); assert.equal(data.frameAssets, undefined);
  assert.deepEqual(storyboardGenerationTransport(clip()).schema.properties.subjects.items.properties.pictures.items.enum, [4], 'only references are sources');
  assert.doesNotMatch(buildStoryboardGenerationMessages(story({ frames: undefined }))[0].content, /STORYBOARD FRAMES/);
  assert.match(buildMessages(clip())[0].content, /<Picture 1> to <Picture 3> are these frames/); assert.match(buildStoryboardMessages(normalizeJob(story()))[0].content, /never name them in the script/);
});

test('a frame that the script leaves out is reported with advice for fixing it', () => {
  const input = normalizeJob(clip()), text = compile(plan(), clip());
  const silent = text.replace(/From 4\.000 to 6\.000 seconds[^\n]*\n|From 6\.000 to 7\.500 seconds[^\n]*\n/g, ''), warnings = validateOutput(silent, input).warnings.filter(warning => /frame/.test(warning));
  assert.deepEqual(warnings, ['Storyboard frame 2 has a description, but nothing is timed in its stretch from 4 to 8 s.']);
  const unused = validateOutput(text.replace(/<Picture 3>/g, 'the view'), input).warnings; assert.ok(unused.some(warning => /frame 3 is not used: <Picture 3>/.test(warning)));
  assert.match(JSON.stringify(fixHints(warnings, input)), /inside 4 to 8 seconds/);
  const chunked = normalizeJob(story()); assert.ok(validateStoryboard(compile(plan({ events: [event(0.5, 3, 'Rook snores')], cuts: [] }, 2), story()), chunked).warnings.some(warning => /frame 2 has a description/.test(warning)));
});

test('generation plans framed clips as data, for every writing style', async () => {
  for (const creativity of ['faithful', 'enrich', 'fluff']) {
    const calls = [], provider = { async complete(messages, context) {
      calls.push({ messages, context });
      return { provider: 'Ollama', text: JSON.stringify(context.task === 'expand' ? Object.fromEntries(Object.keys(expansionSchema().properties).map(key => [key, 'Rich detail.'])) : plan()) };
    } };
    const result = await rewrite(clip({ creativity }), provider), { messages, context } = calls.at(-1);
    assert.equal(calls.length, creativity === 'fluff' ? 2 : 1); assert.equal(context.task, 'storyboard-plan'); assert.equal(JSON.parse(messages[1].content).frames.length, 3);
    if (creativity === 'fluff') assert.match(calls[0].messages[0].content, /frames lists storyboard pictures you cannot see/);
    assert.match(result.text, /<Picture 3>/); assert.equal(result.storyboardInputs, undefined); assert.deepEqual(result.validation.errors, []);
  }
});

test('a time that the model rounded past a join, a cut or the end is settled there instead of losing the plan', () => {
  const plain = (extra = {}) => story({ frames: undefined, ...extra }), { duration, chunks } = storyboardPlan({ secondsPerChunk: 10, chunkCount: 2 }), join = chunks[1].globalStart;
  const ranges = (events, input = plain(), cuts = []) => {
    const text = compile(plan({ events, cuts }, 2), input);
    assert.deepEqual(validateStoryboard(text, normalizeJob(input)).errors, []);
    return parseTimeline(splitStoryboardText(text).script, { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: 2 } }).tracks.flatMap(track => track.beats.map(beat => [beat.start, beat.end].map(time => Number((time + track.offset).toFixed(3)))));
  };
  assert.equal(join, 10.125); assert.equal(Number(duration.toFixed(3)), 19.333);
  assert.deepEqual(ranges([event(1, 10.2, 'Rook sleeps'), event(10.1, 19.5, 'Rook walks')]), [[1, 10.125], [10.125, 19.333]]);
  assert.deepEqual(ranges([event(1, 10.2, 'Rook sleeps'), line(10.05, 12, 'Where am I?')]), [[1, 10.125], [10.125, 12]], 'a spoken line no longer crosses the join by a hair');
  assert.deepEqual(ranges([event(1, 5.1, 'Rook sleeps'), event(5, 8, 'Rook stands')], plain(), [{ time: 5, subjects: ['rook'], description: 'A close-up of Rook' }]), [[1, 5], [5, 8]]);
  assert.deepEqual(ranges([event(1, 9, 'Rook sleeps'), event(19.6, null, 'The light goes out')]), [[1, 9], [19.333, 19.333]]);
  assert.doesNotMatch(compile(plan({ events: [event(1, 9, 'Rook sleeps')], cuts: [{ time: 10.1, subjects: [], description: 'The platform appears' }] }, 2), plain()), /\[Shot 2\]/, 'a cut at a join is the join');
  assert.throws(() => ranges([event(1, 21, 'Rook sleeps')]), /beyond the finished 19\.333-second video/, 'a real overrun is still reported');
  assert.throws(() => ranges([event(1, 10.2, 'Rook sleeps')], plain({ prompt: 'From 1 to 10.2 seconds, Rook sleeps.' })), /needs continuation/, 'a time the user wrote stays exact');
});
