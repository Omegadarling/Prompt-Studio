import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTimeline, resizeTimelineBeat, moveTimelineBeat, setTimelineBeatTimes, setTimelineTrackMode, changedTimelineTracks, applyTimeline } from '../timeline.mjs';
import { validateOutput } from '../prompting.mjs';
import { validateStoryboard, normalizeJob, storyboardPlan } from '../storyboard.mjs';

const h3 = body => `integrated_multimodal_description:\n${body}\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A`;
const timed = h3('[Shot 1] A robot stands in a room. From 0 to 2 seconds, it waves. From 2 to 5 seconds, it bows.');
const parse = (text = timed, options = {}) => parseTimeline(text, { duration: 5, ...options });
const blocks = model => model.tracks[0].beats;
const resize = (model, duration, beat = 0) => resizeTimelineBeat(model, model.tracks[0].id, blocks(model)[beat].id, duration);
const move = (model, from, to) => moveTimelineBeat(model, model.tracks[0].id, blocks(model)[from].id, to);
const clone = value => JSON.parse(JSON.stringify(value));
const chunk = (number, body) => `[chunk ${number}]\nsubject_definitions:\n<Subject 1> is the robot from <Picture 1>.\n\nsummary:\n[reference generation] <Subject 1> moves.\n\nretention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved - identity retained.\n\ndetailed_description:\nNaturalistic style. ${body}\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A`;

test('opening and unchanged apply preserve every byte, including CRLF and separate fields', () => {
  for (const source of [timed, timed.replace(/\n/g, '\r\n')]) {
    const model = parse(source);
    assert.equal(model.tracks.length, 1); assert.equal(model.tracks[0].editable, true);
    assert.deepEqual(blocks(model).map(b => b.duration), [2, 3]);
    assert.equal(model.dirty, false); assert.equal(applyTimeline(model).text, source);
    assert.equal(applyTimeline(move(model, 0, 0)).text, source);
  }
});

test('resize is immutable, borrows neighboring time, preserves duration and only changes narrative cues', () => {
  const model = parse(), original = clone(model), resized = resize(model, 3);
  assert.deepEqual(model, original);
  assert.deepEqual(blocks(resized).map(b => [b.start, b.end]), [[0, 3], [3, 5]]);
  assert.equal(resized.dirty, true);
  const result = applyTimeline(resized);
  assert.deepEqual(result.changedTrackIds, ['track-1']);
  assert.equal(result.text, timed.replace('From 0 to 2 seconds', 'From 0.000 to 3.000 seconds').replace('From 2 to 5 seconds', 'From 3.000 to 5.000 seconds'));
  assert.deepEqual(validateOutput(result.text, { prompt: 'A robot waves then bows.', duration: 5, timing: 'cued' }).errors, []);
  assert.equal(applyTimeline(resize(resized, 2)).text, timed, 'restoring original durations is a true no-op');
  assert.throws(() => resize(model, 5), /neighboring block/);
  assert.throws(() => resize(model, -1), /at least/);
  assert.throws(() => resize(model, NaN), /at least/);
});

test('reordering moves complete action words and timings, retaining fixed composition and speaker/reference tokens', () => {
  const source = h3('[Shot 1] Mira stands beside a sign. From 0 to 2 seconds, Mira (S1) says <d>[English] Meet me at 40 seconds.</d> From 2 to 5 seconds, she points at "From 10 to 20 seconds".');
  const model = parse(source), result = applyTimeline(move(model, 1, 0)).text;
  assert.ok(result.includes('[Shot 1] Mira stands beside a sign. From 0.000 to 3.000 seconds, she points at "From 10 to 20 seconds".'));
  assert.ok(result.includes('From 3.000 to 5.000 seconds, Mira (S1) says <d>[English] Meet me at 40 seconds.</d>'));
  assert.equal(blocks(model).length, 2);
  assert.throws(() => moveTimelineBeat(model, 'missing', 'beat-1', 0), /editable timeline/);
  assert.throws(() => move(model, 0, 2), /valid position/);
});

test('gaps are explicit empty blocks and survive resizing/reordering without invented hold prose', () => {
  const source = h3('[Shot 1] A robot stands. From 1 to 2 seconds, it waves. From 3 to 4 seconds, it bows.');
  const model = parse(source);
  assert.deepEqual(blocks(model).map(b => [b.kind, b.duration]), [['gap', 1], ['action', 1], ['gap', 1], ['action', 1], ['gap', 1]]);
  assert.ok(blocks(model).filter(b => b.kind === 'gap').every(b => b.text === ''));
  const resized = resize(model, 0.5, 1), result = applyTimeline(resized).text;
  assert.match(result, /From 1\.000 to 1\.500 seconds, it waves/);
  assert.match(result, /From 3\.000 to 4\.000 seconds, it bows/);
  assert.doesNotMatch(result, /Unspecified|hold|wait/);
  const moved = applyTimeline(move(model, 1, 3)).text;
  assert.match(moved, /From 2\.000 to 3\.000 seconds, it bows/);
  assert.match(moved, /From 3\.000 to 4\.000 seconds, it waves/);
});

test('point cues keep point syntax while their spacing is explicitly estimated', () => {
  const source = h3('[Shot 1] A robot stands. At 1 seconds, it waves. At 3 seconds, it bows.');
  const model = parse(source);
  assert.deepEqual(blocks(model).map(b => b.kind), ['gap', 'action', 'action']);
  assert.equal(blocks(model)[1].estimated, true);
  const result = applyTimeline(resize(model, 1, 1)).text;
  assert.match(result, /At 1\.000 seconds, it waves\. At 2\.000 seconds, it bows\./);
  assert.doesNotMatch(result, /From/);
});

test('natural prose estimates action sentences after composition without splitting decimals, quotes or speech', () => {
  const source = h3('[Shot 1] Dr. Mira stands beside a 1.5 metre sign. She says <d>[English] Wait. From 20 to 30 seconds we dance.</d> and smiles. She points at “At 40 seconds. Go.” Then she bows.');
  const model = parse(source);
  assert.equal(model.tracks[0].estimated, true); assert.equal(blocks(model).length, 3);
  assert.equal(applyTimeline(model).text, source);
  const result = applyTimeline(move(model, 2, 0)).text;
  assert.match(result, /\[Shot 1\] Dr\. Mira stands beside a 1\.5 metre sign\. From 0\.000 to 1\.667 seconds, Then she bows\./);
  assert.ok(result.includes('<d>[English] Wait. From 20 to 30 seconds we dance.</d>'));
  assert.ok(result.includes('“At 40 seconds. Go.”'));
  assert.equal((result.match(/From [\d.]+ to [\d.]+ seconds,/g) ?? []).length, 3);
});

test('editing one shot preserves other shots, cut anchors, preamble, reference definitions and sound fields', () => {
  const source = 'Preserved alignment preamble.\n\n' + h3('[Shot 1] A robot stands. From 0 to 1 seconds, it waves. From 1 to 3 seconds, it bows. [Shot 2] At 00:03.000, the camera cuts closer. From 3 to 4 seconds, it lifts a hand. From 4 to 5 seconds, it lowers the hand.');
  const model = parse(source);
  assert.equal(model.tracks.length, 2);
  const result = applyTimeline(resize(model, 1.5)).text;
  assert.equal(result.slice(result.indexOf('[Shot 2]')), source.slice(source.indexOf('[Shot 2]')));
  assert.ok(result.startsWith('Preserved alignment preamble.\n\n'));
  assert.equal(result.slice(result.indexOf('overall_soundscape:')), source.slice(source.indexOf('overall_soundscape:')));
});

test('noncanonical times, malformed cut windows and incomplete quotes remain unchanged', () => {
  const bodies = [
    '[Shot 1] A robot stands. At 2–3 seconds, it waves. It bows.',
    '[Shot 1] A robot stands. Between 1 and 3 seconds, it waves. It bows.',
    '[Shot 1] A robot stands. At 00:02.000, it waves. It bows.',
    '[Shot 1] A robot stands. It waves. [Shot 2] Camera closer. It bows.',
    '[Shot 1] A robot stands. From 0 to 2 seconds, it says <d>[English] Unclosed words.',
  ];
  for (const body of bodies) {
    const source = h3(body), model = parse(source);
    assert.ok(model.tracks.every(track => !track.editable), body);
    assert.ok(model.warnings.length, body);
    assert.equal(applyTimeline(model).text, source, body);
  }
});

test('storyboard editing preserves shared facts and local overlap boundaries under frame quantization', () => {
  for (const secondsPerChunk of [2.1, 56.5 / 24, 5, 10, 15]) {
    const options = { outputFormat: 'storyboard', storyboard: { secondsPerChunk, chunkCount: 2 } };
    const plan = storyboardPlan(options.storyboard), clipEnd = plan.frames / 24;
    const source = '[shared]\nPersistent robot identity.\n\n' + chunk(1, '[Shot 1] <Subject 1> stands in a room. It waves. It bows.') + '\n\n' + chunk(2, '[Shot 1] <Subject 1> remains by the door. It lifts a hand. It lowers the hand.');
    const model = parseTimeline(source, options), track = model.tracks[1];
    assert.equal(track.start, 22 / 24); assert.equal(track.end, clipEnd);
    const result = applyTimeline(moveTimelineBeat(model, track.id, track.beats[0].id, 1)).text;
    assert.equal(result.slice(0, result.indexOf('[chunk 2]')), source.slice(0, source.indexOf('[chunk 2]')));
    const times = [...result.slice(result.indexOf('[chunk 2]')).matchAll(/From ([\d.]+) to ([\d.]+) seconds/g)];
    assert.equal(times.length, 2);
    assert.ok(times.every(m => Number(m[1]) >= 22 / 24 && Number(m[2]) <= clipEnd), result);
    const input = normalizeJob({ ...options, prompt: 'A robot waves and bows, then lifts and lowers a hand.', assets: [{ id: 'r', type: 'picture', description: 'Robot identity.' }] });
    assert.deepEqual(validateStoryboard(result, input).errors, []);
  }
});

test('malformed drafts cannot drop/rewrite/duplicate beats, alter immutable fields or change total duration', () => {
  const model = parse();
  const variants = [
    m => m.tracks.pop(), m => m.tracks[0].beats.pop(), m => m.tracks[0].beats.push(m.tracks[0].beats[0]),
    m => m.tracks[0].beats[1].id = m.tracks[0].beats[0].id,
    m => m.tracks[0].beats[0].text = 'Changed dialogue.',
    m => m.tracks[0].prefix = '[Shot 99] Injected.',
    m => m.tracks[0].end = 99, m => m.tracks[0].beats[0].duration = 99,
    m => m.tracks[0].beats[0].start = 1, m => m.tracks[0].beats[0].duration = null,
  ];
  for (const change of variants) { const value = clone(model); change(value); assert.throws(() => applyTimeline(value)); }
  assert.throws(() => parseTimeline('x'.repeat(80001)), /80,000/);
  assert.throws(() => parseTimeline(null), /script text/);
  assert.throws(() => parse(timed, { duration: 601 }), /600 seconds/);
  assert.equal(parse(timed, { duration: 600 }).tracks[0].end, 600);
});

test('an unsupported cut track cannot block editing a separate supported shot', () => {
  const source = h3('[Shot 1] A robot stands. From 0 to 1 seconds, it waves. From 1 to 3 seconds, it bows. [Shot 2] At 00:03.000, the camera cuts closer. It lifts a hand. [Shot 3] Invalid camera cut. It lowers the hand.');
  const model = parse(source);
  assert.equal(model.tracks[0].editable, true);
  assert.ok(model.tracks.slice(1).every(track => !track.editable));
  assert.ok(model.tracks.every(track => Number.isFinite(track.start) && Number.isFinite(track.end)));
  assert.equal(applyTimeline(model).text, source);
  const result = applyTimeline(resize(model, 1.5)).text;
  assert.equal(result.slice(result.indexOf('[Shot 2]')), source.slice(source.indexOf('[Shot 2]')));
});

test('rounded storyboard endpoint cues are accepted then kept inside the actual sampled window', () => {
  // Quantized end values can round up by one third of a millisecond.
  for (const secondsPerChunk of [2.1, 3.1, 4.1, 6.1]) {
    const options = { outputFormat: 'storyboard', storyboard: { secondsPerChunk, chunkCount: 2 } };
    const plan = storyboardPlan(options.storyboard), end = plan.frames / 24;
    const source = chunk(1, `[Shot 1] <Subject 1> stands. From 0.000 to 1.000 seconds, it waves. From 1.000 to ${end.toFixed(3)} seconds, it bows.`) + '\n\n' + chunk(2, `[Shot 1] <Subject 1> remains by the door. From 0.917 to 1.300 seconds, it lifts a hand. From 1.300 to ${end.toFixed(3)} seconds, it lowers the hand.`);
    const model = parseTimeline(source, options);
    assert.ok(model.tracks.every(track => track.editable), JSON.stringify(model.warnings));
    assert.equal(applyTimeline(model).text, source);
    const track = model.tracks[1];
    const result = applyTimeline(moveTimelineBeat(model, track.id, track.beats[1].id, 2)).text;
    const cues = [...result.slice(result.indexOf('[chunk 2]')).matchAll(/From ([\d.]+) to ([\d.]+) seconds/g)];
    assert.ok(cues.every(cue => Number(cue[1]) >= 22 / 24 && Number(cue[2]) <= end));
    // A cue the script starts inside the discarded overlap is flagged for correction, and no edit can put one there.
    const invalid = parseTimeline(source.replace('From 0.917', 'From 0.916'), options), flagged = invalid.tracks[1];
    assert.equal(flagged.mode, 'free');
    assert.deepEqual(flagged.beats.map(beat => beat.valid), [false, true]);
    assert.ok(invalid.warnings.some(warning => /Chunk 2 · Shot 1: one timed action falls outside this shot/.test(warning)));
    assert.throws(() => setTimelineBeatTimes(invalid, flagged.id, 'cue-1', 0.5, 1.3), /inside its shot/);
    assert.throws(() => setTimelineBeatTimes(invalid, flagged.id, 'cue-1', undefined, 1.2), /inside its shot/, 'the misplaced start cannot be kept');
    const corrected = applyTimeline(setTimelineBeatTimes(invalid, flagged.id, 'cue-1', 0.917, undefined)).text;
    assert.equal(corrected, source, 'a start typed at the rounded window edge is written at that edge, and the end keeps its text');
  }
});

test('natural splitting keeps escaped quote punctuation and emoji intact inside protected words', () => {
  const source = h3('[Shot 1] Mira stands beside a sign. She reads "A robot says \\"Go.\\" Then wait." She bows. She smiles at 🦊.');
  const model = parse(source);
  assert.equal(blocks(model).length, 3);
  const result = applyTimeline(move(model, 0, 2)).text;
  assert.ok(result.includes('"A robot says \\"Go.\\" Then wait."'));
  assert.ok(result.includes('🦊'));
});

test('a lone range or estimated action can be shortened into an empty gap without invented prose', () => {
  for (const body of ['[Shot 1] A robot stands. From 0 to 5 seconds, it waves.', '[Shot 1] A robot stands. It waves.']) {
    const source = h3(body), model = parse(source);
    assert.equal(model.tracks[0].editable, true);
    assert.deepEqual(blocks(model).map(beat => [beat.kind, beat.duration]), [['action', 5], ['gap', 0]]);
    assert.equal(applyTimeline(model).text, source);
    const result = applyTimeline(resize(model, 3)).text;
    assert.match(result, /From 0\.000 to 3\.000 seconds, [Ii]t waves\./);
    assert.doesNotMatch(result, /Unspecified|hold|wait/);
    const reopened = parse(result);
    assert.deepEqual(blocks(reopened).map(beat => [beat.kind, beat.duration]), [['action', 3], ['gap', 2]]);
    assert.equal(applyTimeline(reopened).text, result);
    assert.match(applyTimeline(resize(reopened, 4)).text, /From 0\.000 to 4\.000 seconds/);
  }
  // A lone moment has no neighbour to share time with, so it is timed on its own.
  const pointSource = h3('[Shot 1] A robot stands. At 0 seconds, it waves.');
  const pointModel = parse(pointSource), pointTrack = pointModel.tracks[0];
  assert.equal(pointTrack.editable, true);
  assert.equal(pointTrack.mode, 'free');
  assert.equal(pointTrack.switchable, false);
  assert.equal(applyTimeline(pointModel).text, pointSource);
  assert.equal(applyTimeline(setTimelineBeatTimes(pointModel, pointTrack.id, 'cue-1', 2)).text, pointSource.replace('At 0 seconds', 'At 2.000 seconds'));
  assert.throws(() => resizeTimelineBeat(pointModel, pointTrack.id, 'cue-1', 1), /no duration/);
});

test('unsafe or incomplete tracks retain complete read-only action previews and exact cue wording', () => {
  const cases = [
    'A robot stands. From 13.918 to 20.100 seconds, it walks. From 20.200 to 30.000 seconds, it waves.',
    'A robot stands. From 0 to 2 seconds, it waves. From 2 to 5 seconds, it bows.',
    '[Shot 1] A robot stands. Between 1 and 3 seconds, it waves. It bows.',
    '[Shot 1] A robot stands. From 0 to 2 seconds, it says <d>[English] Unclosed words.',
  ];
  for (const body of cases) {
    const source = h3(body), model = parse(source), track = model.tracks[0];
    assert.equal(track.editable, false, body);
    assert.deepEqual(track.beats, [], 'Unsafe previews cannot become editable blocks');
    assert.ok(track.previewBlocks.length, body);
    assert.equal(track.previewBlocks.map(block => block.sourceText).join('').trim(), track.sourceText.trim());
    assert.ok(track.sourceText.trim().startsWith(body.replace(/^\[Shot 1\]/, '').trim()));
    assert.equal(applyTimeline(model).text, source);
    assert.throws(() => moveTimelineBeat(model, track.id, track.previewBlocks[0].id, 0));
  }
  const track = parse(h3(cases[0])).tracks[0];
  assert.deepEqual(track.previewBlocks.filter(block => block.timingText).map(block => block.timingText), ['From 13.918 to 20.100 seconds,', 'From 20.200 to 30.000 seconds,']);
});

test('full source remains visible without H3 headings and preview mutations cannot rewrite the script', () => {
  const source = 'A robot stands. At 2 seconds, it waves. Then it bows.';
  const model = parse(source), track = model.tracks[0];
  assert.equal(track.editable, false);
  assert.equal(track.previewBlocks.map(block => block.sourceText).join(''), source);
  assert.equal(applyTimeline(model).text, source);
  const tampered = clone(model);
  tampered.tracks[0].previewBlocks[1].text = 'Different action.';
  assert.throws(() => applyTimeline(tampered), /preview text changed/);
});

test('standalone paragraph cues stay editable without requiring punctuation on the preceding line', () => {
  const source = h3('[Shot 1] A robot stands in a room\n\nFrom 0 to 2 seconds, it raises its hand\nFrom 2 to 5 seconds, it waves');
  const model = parse(source);
  assert.equal(model.tracks[0].editable, true);
  assert.deepEqual(blocks(model).map(block => block.text), ['it raises its hand', 'it waves']);
  assert.equal(applyTimeline(model).text, source);
  const edited = applyTimeline(resize(model, 3)).text;
  assert.match(edited, /From 0\.000 to 3\.000 seconds, it raises its hand\nFrom 3\.000 to 5\.000 seconds, it waves/);
  assert.equal(parse(edited).tracks[0].editable, true, 'Applying paragraph cues must preserve their safe boundaries');
});

test('contractions inside straight and curly speech quotes never become timing cues', () => {
  for (const quoted of ["'Don't move at 40 seconds.'", '‘Don’t move at 40 seconds.’']) {
    const source = h3(`[Shot 1] Mira stands. From 0 to 2 seconds, she says ${quoted} From 2 to 5 seconds, she bows.`);
    const model = parse(source);
    assert.equal(model.tracks[0].editable, true, quoted);
    assert.equal(blocks(model).length, 2);
    assert.equal(applyTimeline(model).text, source);
  }
});

const overlapping = h3('[Shot 1] Mira stands by a door. From 1 to 4 seconds, Mira opens the door. From 2 to 3 seconds, Mira (S1) says <d>[English] Ready at 9 seconds.</d> At 4.5 seconds, the door clicks shut.');

test('overlapping actions open as independent blocks, and an edit rewrites only the numbers that changed', () => {
  const model = parse(overlapping), track = model.tracks[0];
  assert.equal(track.editable, true);
  assert.equal(track.mode, 'free');
  assert.equal(track.switchable, false);
  assert.match(track.note, /overlap/);
  assert.deepEqual(track.beats.map(beat => [beat.id, beat.cueKind, beat.start, beat.end, beat.valid]), [['cue-1', 'range', 1, 4, true], ['cue-2', 'range', 2, 3, true], ['cue-3', 'point', 4.5, 4.5, true]]);
  assert.equal(track.beats[1].text, 'Mira (S1) says <d>[English] Ready at 9 seconds.</d>');
  assert.deepEqual(model.warnings, []);
  assert.equal(applyTimeline(model).text, overlapping);
  assert.deepEqual(changedTimelineTracks(model), []);

  const original = clone(model), later = setTimelineBeatTimes(model, track.id, 'cue-2', 2.5, undefined);
  assert.deepEqual(model, original, 'editing is immutable');
  assert.equal(later.dirty, true);
  assert.deepEqual(changedTimelineTracks(later), ['track-1']);
  assert.equal(applyTimeline(later).text, overlapping.replace('From 2 to 3 seconds', 'From 2.500 to 3 seconds'), 'the untouched end keeps its written form');
  const moved = setTimelineBeatTimes(later, track.id, 'cue-1', 0, 2);
  assert.equal(applyTimeline(moved).text, overlapping.replace('From 1 to 4 seconds', 'From 0.000 to 2.000 seconds').replace('From 2 to 3 seconds', 'From 2.500 to 3 seconds'));
  assert.equal(applyTimeline(setTimelineBeatTimes(moved, track.id, 'cue-3', 0.25)).text.match(/At [\d.]+ seconds/)[0], 'At 0.250 seconds');
  const restored = setTimelineBeatTimes(setTimelineBeatTimes(moved, track.id, 'cue-1', 1, 4), track.id, 'cue-2', 2, 3);
  assert.equal(restored.dirty, false, 'restoring the written times is a true no-op');
  assert.equal(applyTimeline(restored).text, overlapping);
  assert.deepEqual(validateOutput(applyTimeline(moved).text, { prompt: 'Mira opens a door and says Ready at 9 seconds.', duration: 5, timing: 'cued' }).errors, []);

  assert.equal(applyTimeline(resizeTimelineBeat(model, track.id, 'cue-1', 1.5)).text, overlapping.replace('From 1 to 4 seconds', 'From 1 to 2.500 seconds'));
  assert.throws(() => moveTimelineBeat(model, track.id, 'cue-1', 1), /written order/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-1', 3, 6), /inside its shot, from 0 to 5 seconds/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-1', -0.5, 2), /inside its shot/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-1', 3, 3), /end must come after the start/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-1', 4.5, undefined), /end must come after the start/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-1', NaN, 2), /in seconds/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-1', '1', 2), /in seconds/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'missing', 1, 2), /Choose an action/);
  assert.throws(() => resizeTimelineBeat(model, track.id, 'cue-1', 4.5), /inside its shot/);
});

test('cues written outside their shot or backwards can be corrected, and are otherwise left as written', () => {
  const source = h3('[Shot 1] A robot stands. From 1.234 to 30.000 seconds, it walks. From 4 to 2 seconds, it waves. At -1 seconds, it bows. From 0 to 1 seconds, it blinks.');
  const model = parse(source), track = model.tracks[0];
  assert.equal(track.mode, 'free');
  assert.deepEqual(track.beats.map(beat => beat.valid), [false, false, false, true]);
  assert.ok(model.warnings.some(warning => /Shot 1: 3 timed actions fall outside this shot or end before starting/.test(warning)));
  assert.equal(applyTimeline(model).text, source);
  // Fixing one cue leaves the other wrong ones exactly as written.
  const first = setTimelineBeatTimes(model, track.id, 'cue-1', undefined, 4);
  assert.equal(applyTimeline(first).text, source.replace('From 1.234 to 30.000 seconds', 'From 1.234 to 4.000 seconds'));
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-1', 2, undefined), /inside its shot/, 'an end outside the shot cannot be kept');
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-2', 3, undefined), /end must come after the start/);
  const all = setTimelineBeatTimes(setTimelineBeatTimes(first, track.id, 'cue-2', 2, 4), track.id, 'cue-3', 4.5);
  const result = applyTimeline(all).text;
  assert.ok(result.includes('From 1.234 to 4.000 seconds, it walks. From 2.000 to 4.000 seconds, it waves. At 4.500 seconds, it bows. From 0 to 1 seconds, it blinks.'));
  assert.deepEqual(validateOutput(result, { prompt: 'A robot walks, waves, bows and blinks.', duration: 5, timing: 'cued' }).errors, []);
  const reopened = parse(result);
  assert.ok(reopened.tracks[0].beats.every(beat => beat.valid));
  assert.deepEqual(reopened.warnings, []);
});

test('cues inside a sentence, without an opening, or beside other time wording stay editable in place', () => {
  const cases = [
    ['[Shot 1] A robot stands, and from 1 to 2 seconds it waves, then at 3 seconds it bows.', /sits inside a sentence/],
    ['[Shot 1] From 0 to 2 seconds, a robot waves. From 2 to 5 seconds, it bows.', /before any opening composition/],
    ['[Shot 1] A robot stands. From 0 to 2 seconds, it waves for two seconds. From 2 to 5 seconds, it bows.', /other time wording/],
    ['[Shot 1] A robot stands. From 0 to 5 seconds, it waves until 00:04.', /other time wording/],
    ['[Shot 1] A robot stands. From 0 to 2 seconds, From 2 to 5 seconds, it bows.', /no action text of its own/],
    ['[Shot 1] A robot stands. From 3 to 5 seconds, it bows. From 0 to 2 seconds, it waves.', /overlap or are written out of time order/],
    ['[Shot 1] A robot stands. From 0 to 2 seconds, it waves. From 2 to 7 seconds, it bows.', /timed outside the shot/],
    ['[Shot 1] A robot stands. From 0 to 2 seconds, it waves. From 4 to 3 seconds, it bows.', /ends before it starts/],
  ];
  for (const [body, why] of cases) {
    const source = h3(body), model = parse(source), track = model.tracks[0];
    assert.equal(track.mode, 'free', body);
    assert.equal(track.switchable, false, body);
    assert.match(track.note, why, body);
    assert.equal(applyTimeline(model).text, source, body);
    const beat = track.beats.find(item => item.cueKind === 'range');
    const result = applyTimeline(setTimelineBeatTimes(model, track.id, beat.id, beat.start + 0.25, undefined)).text;
    assert.equal(result.length, source.length + 4, body);
    assert.equal(result.replace(/\d+\.\d{3}/, String(beat.start)), source, 'only that one number changed: ' + body);
  }
});

test('ordinary counts and measurements are not mistaken for time wording', () => {
  for (const wording of ['Mira lifts one hand and grips the handle with two fingers', 'Mira glances over one shoulder', 'Mira takes three steps through the doorway',
    'Mira pauses between two tall plants', 'Mira tilts her head at 45 degrees', 'Mira stops by 2 metres of fence', 'Mira, in her 30s, nods', 'Mira reads from 3 pages', 'the lamp dims by 50%']) {
    const cued = parse(h3(`[Shot 1] Mira stands. From 0 to 2 seconds, ${wording}. From 2 to 5 seconds, she bows.`)).tracks[0];
    assert.equal(cued.mode, 'sequence', wording);
    assert.equal(cued.switchable, true, wording);
    const plain = parse(h3(`[Shot 1] Mira stands. ${wording[0].toUpperCase()}${wording.slice(1)}. She bows.`)).tracks[0];
    assert.equal(plain.editable, true, wording);
    assert.equal(plain.estimated, true, wording);
  }
  for (const wording of ['she waits for two seconds', 'she waits 5s', 'after 2 seconds she turns', 'she turns at 2', 'she counts from 2 to 4', 'she holds until 00:04', 'she waits 1.5 seconds', 'she waits 2–3 seconds']) {
    assert.equal(parse(h3(`[Shot 1] Mira stands. From 0 to 2 seconds, ${wording}. From 2 to 5 seconds, she bows.`)).tracks[0].mode, 'free', wording);
    const plain = parse(h3(`[Shot 1] Mira stands. Then ${wording}. She bows.`)).tracks[0];
    assert.equal(plain.editable, false, wording);
    assert.match(plain.reason, /cannot safely edit/, wording);
  }
});

test('start and end of a block in a sequence move the edge it shares with its neighbour', () => {
  const source = h3('[Shot 1] A robot stands. From 1 to 2 seconds, it waves. From 2 to 4 seconds, it bows.');
  const model = parse(source), track = model.tracks[0];
  assert.deepEqual(blocks(model).map(beat => [beat.id, beat.start, beat.end]), [['gap-1', 0, 1], ['beat-1', 1, 2], ['beat-2', 2, 4], ['gap-end', 4, 5]]);
  const times = next => blocks(next).map(beat => [beat.start, beat.end]);
  assert.deepEqual(times(setTimelineBeatTimes(model, track.id, 'beat-2', 2.5, undefined)), [[0, 1], [1, 2.5], [2.5, 4], [4, 5]]);
  assert.deepEqual(times(setTimelineBeatTimes(model, track.id, 'beat-2', undefined, 4.5)), [[0, 1], [1, 2], [2, 4.5], [4.5, 5]]);
  assert.deepEqual(times(setTimelineBeatTimes(model, track.id, 'beat-1', 0.5, 3)), [[0, 0.5], [0.5, 3], [3, 4], [4, 5]]);
  assert.deepEqual(times(setTimelineBeatTimes(model, track.id, 'beat-1', 0, undefined)), [[0, 0], [0, 2], [2, 4], [4, 5]], 'a gap may close completely');
  assert.equal(applyTimeline(setTimelineBeatTimes(model, track.id, 'beat-1', 0.5, 3)).text, source.replace('From 1 to 2 seconds', 'From 0.500 to 3.000 seconds').replace('From 2 to 4 seconds', 'From 3.000 to 4.000 seconds'));
  const same = setTimelineBeatTimes(model, track.id, 'beat-1', 1, 2);
  assert.equal(same.dirty, false);
  assert.equal(applyTimeline(same).text, source);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'gap-1', 0.5, undefined), /first block starts where its shot starts/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'gap-end', undefined, 4.5), /last block ends where its shot ends/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'beat-2', 1.05, undefined), /too little time/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'beat-2', 3.95, undefined), /too little time/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'beat-2', undefined, 5.5), /too little time/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'beat-2', undefined, '4'), /in seconds/);
});

test('a shot that reads as a sequence can be switched to independent actions and back', () => {
  const source = h3('[Shot 1] A robot stands. From 0 to 2 seconds, it waves. From 2 to 3 seconds, it bows. [Shot 2] At 00:03.000, the camera cuts closer. From 3 to 4 seconds, it lifts a hand. From 4 to 5 seconds, it lowers the hand.');
  const model = parse(source);
  assert.deepEqual(model.tracks.map(track => [track.mode, track.switchable]), [['sequence', true], ['sequence', true]]);
  assert.equal(model.options.independent, undefined);
  const edited = resizeTimelineBeat(resizeTimelineBeat(model, 'track-1', 'beat-1', 1), 'track-2', 'beat-1', 0.5);
  const free = setTimelineTrackMode(edited, 'track-1', 'free');
  assert.deepEqual(free.options.independent, ['track-1']);
  assert.deepEqual(free.tracks.map(track => track.mode), ['free', 'sequence']);
  assert.match(free.tracks[0].note, /overlap or leave a pause/);
  assert.deepEqual(free.tracks[0].beats.map(beat => [beat.id, beat.start, beat.end]), [['cue-1', 0, 2], ['cue-2', 2, 3]], 'that shot starts again from the script');
  assert.deepEqual(changedTimelineTracks(free), ['track-2'], 'changes to other shots are kept');
  assert.equal(free.dirty, true);
  assert.deepEqual(edited.tracks.map(track => track.mode), ['sequence', 'sequence'], 'switching is immutable');
  // A pause and an overlap that blocks sharing time could not express.
  const paused = setTimelineBeatTimes(setTimelineBeatTimes(free, 'track-1', 'cue-1', 0.5, 1.5), 'track-1', 'cue-2', 1, undefined);
  const result = applyTimeline(paused).text;
  assert.ok(result.includes('From 0.500 to 1.500 seconds, it waves. From 1.000 to 3 seconds, it bows. [Shot 2] At 00:03.000, the camera cuts closer. From 3.000 to 3.500 seconds, it lifts a hand. From 3.500 to 5.000 seconds, it lowers the hand.'), result);
  assert.deepEqual(validateOutput(result, { prompt: 'A robot waves, bows, lifts and lowers a hand.', duration: 5, timing: 'cued' }).errors, []);

  const back = setTimelineTrackMode(paused, 'track-1', 'sequence');
  assert.equal(back.options.independent, undefined);
  assert.deepEqual(back.tracks.map(track => track.mode), ['sequence', 'sequence']);
  assert.deepEqual(changedTimelineTracks(back), ['track-2']);
  assert.equal(setTimelineTrackMode(model, 'track-1', 'sequence'), model, 'choosing the current view changes nothing');
  assert.equal(setTimelineTrackMode(setTimelineTrackMode(model, 'track-2', 'free'), 'track-2', 'sequence').dirty, false);
  assert.throws(() => setTimelineTrackMode(model, 'track-1', 'grid'), /blocks that share time/);
  assert.throws(() => setTimelineTrackMode(model, 'track-9', 'free'), /one way only/);
  assert.throws(() => setTimelineTrackMode(parse(overlapping), 'track-1', 'sequence'), /one way only/);
  assert.throws(() => setTimelineTrackMode(parse(h3('[Shot 1] A robot stands. It waves. It bows.')), 'track-1', 'free'), /one way only/);
  // The choice is part of the settings a draft is checked against.
  assert.equal(parse(source, { independent: ['track-2', 'track-2'] }).tracks[1].mode, 'free');
  assert.equal(parse(overlapping, { independent: ['track-1'] }).tracks[0].switchable, false);
  for (const independent of ['track-1', [1], ['shot-1'], ['track-1', null]]) assert.throws(() => parse(source, { independent }), /per-shot choices/);
  const forged = clone(free); forged.options.independent = [];
  assert.throws(() => applyTimeline(forged), /structure changed/);
});

test('malformed independent drafts cannot rewrite text, reorder, move other numbers or leave the shot', () => {
  const model = parse(overlapping);
  const variants = [
    m => m.tracks[0].beats.reverse(), m => m.tracks[0].beats.pop(),
    m => m.tracks[0].beats[0].text = 'Changed action.',
    m => m.tracks[0].beats[0].spans[0].start += 60,
    m => m.tracks[0].beats[0].spans[1].text = '99',
    m => m.tracks[0].beats[0].cueKind = 'point',
    m => m.tracks[0].beats[2].end = 5,
    m => m.tracks[0].beats[0].valid = false,
    m => m.tracks[0].mode = 'sequence', m => m.tracks[0].note = 'Changed.', m => m.tracks[0].switchable = true,
    m => { m.tracks[0].beats[0].start = -1; m.tracks[0].beats[0].duration = 5; },
    m => { m.tracks[0].beats[0].end = 9; m.tracks[0].beats[0].duration = 8; },
    m => { m.tracks[0].beats[0].end = 1; m.tracks[0].beats[0].duration = 0; },
    m => m.tracks[0].beats[0].end = 3,
    m => { m.tracks[0].beats[0].start = NaN; m.tracks[0].beats[0].duration = NaN; },
  ];
  for (const [index, change] of variants.entries()) { const value = clone(model); change(value); assert.throws(() => applyTimeline(value), undefined, `variant ${index}`); }
});

test('independent actions in a later storyboard chunk stay inside its sampled window', () => {
  const options = { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: 2 } };
  const source = '[shared]\nPersistent robot identity.\n\n' + chunk(1, '[Shot 1] <Subject 1> stands in a room.\nFrom 1.000 to 6.000 seconds, <Subject 1> opens the door.\nFrom 3.000 to 4.000 seconds, <Subject 1> waves.')
    + '\n\n' + chunk(2, '[Shot 1] <Subject 1> remains by the door.\nFrom 0.917 to 5.000 seconds, <Subject 1> steps through.\nFrom 2.000 to 3.000 seconds, <Subject 1> nods.\nFrom 6.000 to 10.125 seconds, <Subject 1> looks back.');
  const input = normalizeJob({ ...options, prompt: 'A robot opens a door and waves, then steps through, nods and looks back.', assets: [{ id: 'r', type: 'picture', description: 'Robot identity.' }] });
  assert.deepEqual(validateStoryboard(source, input).errors, []);
  const model = parseTimeline(source, options), track = model.tracks[1];
  assert.deepEqual(model.tracks.map(row => row.mode), ['free', 'free']);
  assert.equal(track.start, 22 / 24); assert.equal(track.end, 10.125);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-2', 0.5, 3), /inside its shot, from 0\.917 to 10\.125 seconds/);
  assert.throws(() => setTimelineBeatTimes(model, track.id, 'cue-3', undefined, 10.2), /inside its shot/);
  const edited = setTimelineBeatTimes(setTimelineBeatTimes(model, track.id, 'cue-2', 0.917, 1.917), track.id, 'cue-3', 5.5, undefined);
  const result = applyTimeline(edited).text;
  assert.deepEqual(applyTimeline(edited).changedTrackIds, ['track-2']);
  assert.equal(result, source.replace('From 2.000 to 3.000 seconds', 'From 0.917 to 1.917 seconds').replace('From 6.000 to 10.125 seconds', 'From 5.500 to 10.125 seconds'));
  assert.deepEqual(validateStoryboard(result, input).errors, []);
});
