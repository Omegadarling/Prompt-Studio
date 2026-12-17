import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTimeline, planTimes, timeLimits, usableTimes, retimeBeat, moveBeat, canMoveBeat, splitBeat, splitCount, spreadBeats, canSpread, moveCut, cutLimits, setClipLength, spokenSeconds, readableText, onClock, holdsThroughout, splitSentences } from '../timeline.mjs';
import { validateOutput } from '../prompting.mjs';
import { validateStoryboard, normalizeJob, storyboardPlan } from '../storyboard.mjs';

const h3 = body => `integrated_multimodal_description:\n${body}\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A`;
const timed = h3('[Shot 1] A robot stands in a room. From 0 to 2 seconds, it waves. From 2 to 5 seconds, it bows.');
const parse = (text = timed, options = {}) => parseTimeline(text, { duration: 5, ...options });
const beats = (model, track = 0) => model.tracks[track].beats;
const times = (model, track = 0) => beats(model, track).map(beat => [Number(beat.start.toFixed(3)), Number(beat.end.toFixed(3))]);
const again = (model, result) => parseTimeline(result.text, model.options);
const retime = (model, beat, wanted, behaviour, track = 'track-1') => retimeBeat(model, track, beat, wanted, behaviour);
const chunk = (number, body) => `[chunk ${number}]\nsubject_definitions:\n<Subject 1> is the robot from <Picture 1>.\n\nsummary:\n[reference generation] <Subject 1> moves.\n\nretention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved - identity retained.\n\ndetailed_description:\nNaturalistic style. ${body}\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A`;
const storyInput = (options, prompt) => normalizeJob({ ...options, prompt, assets: [{ id: 'r', type: 'picture', description: 'Robot identity.' }] });

test('reading a script finds every action and its exact numbers', () => {
  for (const source of [timed, timed.replace(/\n/g, '\r\n')]) {
    const model = parse(source), [track] = model.tracks;
    assert.equal(model.tracks.length, 1);
    assert.equal(track.label, 'Shot 1'); assert.equal(track.editable, true); assert.equal(track.estimated, false);
    assert.equal(track.opening, 'A robot stands in a room.');
    assert.deepEqual(times(model), [[0, 2], [2, 5]]);
    assert.deepEqual(track.beats.map(beat => beat.text), ['it waves.', 'it bows.']);
    for (const beat of track.beats) for (const span of beat.spans) assert.equal(source.slice(span.start, span.end), span.text);
    assert.deepEqual(model.warnings, []); assert.deepEqual(track.notes, []);
  }
});

test('an edit rewrites only the numbers that change', () => {
  const model = parse();
  assert.equal(retime(model, 'beat-1', { end: 3 }, 'free').text, timed.replace('From 0 to 2 seconds', 'From 0 to 3.000 seconds'));
  assert.equal(retime(model, 'beat-1', { end: 3 }).text, timed.replace('From 0 to 2 seconds', 'From 0 to 3.000 seconds').replace('From 2 to 5 seconds', 'From 3.000 to 5 seconds'));
  assert.equal(retime(model, 'beat-1', { start: 0, end: 2 }).text, timed, 'the same times change nothing');
  const result = retime(model, 'beat-1', { end: 3 }).text;
  assert.deepEqual(validateOutput(result, { prompt: 'A robot waves then bows.', duration: 5, timing: 'cued' }).errors, []);
  assert.deepEqual(times(parse(result)), [[0, 3], [3, 5]]);
});

test('neighbours that touch follow an edge, everything later can shift, or nothing else moves', () => {
  const source = h3('[Shot 1] A robot stands. From 0 to 2 seconds, it waves. From 2 to 4 seconds, it bows. From 4 to 6 seconds, it turns. At 7 seconds, it nods.');
  const model = parse(source, { duration: 10 }), after = (wanted, behaviour, beat = 'beat-2') => times(again(model, retime(model, beat, wanted, behaviour)));
  assert.deepEqual(after({ end: 5 }), [[0, 2], [2, 5], [5, 6], [7, 7]]);
  assert.deepEqual(after({ start: 1 }), [[0, 1], [1, 4], [4, 6], [7, 7]]);
  assert.deepEqual(after({ start: 1.5, end: 3.5 }), [[0, 1.5], [1.5, 3.5], [3.5, 6], [7, 7]]);
  assert.deepEqual(after({ end: 5 }, 'push'), [[0, 2], [2, 5], [5, 7], [8, 8]]);
  assert.deepEqual(after({ start: 3, end: 5 }, 'push'), [[0, 2], [3, 5], [5, 7], [8, 8]], 'moving an action carries the rest and leaves a pause before it');
  assert.deepEqual(after({ end: 3 }, 'push'), [[0, 2], [2, 3], [3, 5], [6, 6]]);
  assert.deepEqual(after({ end: 5 }, 'free'), [[0, 2], [2, 5], [4, 6], [7, 7]]);
  assert.throws(() => retime(model, 'beat-2', { end: 5.95 }), /too little time for the action after it \(“it turns\.”\)/);
  assert.throws(() => retime(model, 'beat-2', { start: 0.05 }), /too little time for the action before it \(“it waves\.”\)/);
  assert.throws(() => retime(model, 'beat-2', { end: 8 }, 'push'), /Only 3 seconds are free after the last action/);
});

test('a moment keeps one time, and an action that ends on it follows', () => {
  const source = h3('[Shot 1] Mira stands by a door. From 1 to 4 seconds, Mira opens the door. From 2 to 3 seconds, Mira (S1) says <d>[English] Ready at 9 seconds.</d> At 4.5 seconds, the door clicks shut.');
  const model = parse(source);
  assert.deepEqual(beats(model).map(beat => [beat.kind, beat.start, beat.end]), [['range', 1, 4], ['range', 2, 3], ['point', 4.5, 4.5]]);
  assert.equal(beats(model)[1].label, 'Mira says “Ready at 9 seconds.”');
  assert.equal(retime(model, 'beat-3', { start: 0.25 }).text, source.replace('At 4.5 seconds', 'At 0.250 seconds'));
  assert.equal(retime(model, 'beat-2', { start: 2.5 }).text, source.replace('From 2 to 3 seconds', 'From 2.500 to 3 seconds'), 'an action inside another moves on its own');
  const touching = parse(source.replace('From 1 to 4', 'From 1 to 4.5'));
  assert.deepEqual(times(again(touching, retime(touching, 'beat-3', { start: 4 }))), [[1, 4], [2, 3], [4, 4]]);
});

test('refusals say what is wrong in plain words and change nothing', () => {
  const model = parse();
  const refused = (wanted, expected, behaviour) => assert.throws(() => retime(model, 'beat-1', wanted, behaviour), expected);
  refused({ start: 1, end: 6 }, /inside its shot, from 0 to 5 seconds/);
  refused({ start: -0.5, end: 2 }, /inside its shot/);
  refused({ start: 2, end: 2 }, /end must come after the start/, 'free');
  refused({ start: 3 }, /end must come after the start/, 'free');
  refused({ start: NaN }, /time in seconds/); refused({ start: '1' }, /time in seconds/);
  assert.throws(() => retime(model, 'beat-9', { start: 1 }), /Choose an action/);
  assert.throws(() => retimeBeat(model, 'track-9', 'beat-1', { start: 1 }), /Choose a shot/);
  assert.throws(() => parseTimeline('x'.repeat(80001)), /80,000/);
  assert.throws(() => parseTimeline(null), /script text/);
  assert.throws(() => parse(timed, { duration: 601 }), /between 0 and 600/);
  assert.throws(() => parse(timed, { duration: NaN }), /clip length/);
});

test('times are read in the ways people and models write them, and rewritten the same way', () => {
  const cases = [
    ['At 2–3 seconds, it waves.', [2, 3], 'At 2.500–3 seconds, it waves.'],
    ['Between 1 and 3 seconds, it waves.', [1, 3], 'Between 2.500 and 3 seconds, it waves.'],
    ['From 1s to 3s, it waves.', [1, 3], 'From 2.500s to 3s, it waves.'],
    ['From 0:01 to 0:03, it waves.', [1, 3], 'From 0:02.500 to 0:03, it waves.'],
    ['From 00:01.000 to 00:03.000, it waves.', [1, 3], 'From 00:02.500 to 00:03.000, it waves.'],
    ['1-3s: it waves.', [1, 3], '2.500-3s: it waves.'],
    ['At 2 sec it waves.', [2, 2], 'At 2.500 sec it waves.'],
    ['At 00:02.000 it waves.', [2, 2], 'At 00:02.500 it waves.'],
    ['At the 2-second mark, it waves.', [2, 2], 'At the 2.500-second mark, it waves.'],
    ['At about 2 seconds, it waves.', [2, 2], 'At about 2.500 seconds, it waves.'],
  ];
  for (const [written, [start, end], expected] of cases) {
    const source = h3(`[Shot 1] A robot stands. ${written}`), model = parse(source);
    assert.deepEqual(times(model), [[start, end]], written);
    assert.equal(beats(model)[0].text, 'it waves.', written);
    assert.equal(retime(model, 'beat-1', { start: 2.5 }).text, source.replace(written, expected), written);
  }
});

test('counts, measurements, spoken times and times of day are not cues', () => {
  for (const wording of ['lifts one hand', 'takes from 2 to 4 steps', 'tilts at 45 degrees', 'stops at 2 metres', 'says <d>[English] Meet me at 4 seconds.</d>', 'points at "At 4 seconds, go"',
    "says 'Don't move at 4 seconds.'", 'says ‘Don’t move at 4 seconds.’', 'leaves at 10:30 pm', 'waits at 7:30 in the morning', 'reads pages 3-5, then stops', 'joins the ’90s crowd']) {
    const source = h3(`[Shot 1] Mira stands. From 0 to 2 seconds, Mira ${wording}. From 2 to 5 seconds, she bows.`);
    assert.deepEqual(times(parse(source)), [[0, 2], [2, 5]], wording);
  }
  const waits = parse(h3('[Shot 1] Mira stands. From 0 to 2 seconds, she waits for two seconds. From 2 to 5 seconds, she bows.'));
  assert.deepEqual(waits.tracks[0].notes, ['The text also says “for two seconds”. Timing changes leave that as written, so check that it still fits.']);
  for (const wording of ['lifts one hand', 'takes three steps', 'in her 30s, nods', 'reads from 3 pages']) assert.deepEqual(parse(h3(`[Shot 1] Mira stands. From 0 to 2 seconds, she ${wording}.`)).tracks[0].notes, [], wording);
});

test('sentences without times get estimates that become real only when the shot is edited', () => {
  const source = h3('[Shot 1] Dr. Mira stands beside a 1.5 metre sign. She waves at the crowd. She points at “At 40 seconds. Go.” Then she bows.');
  const model = parse(source), [track] = model.tracks;
  assert.equal(track.estimated, true); assert.equal(track.opening, 'Dr. Mira stands beside a 1.5 metre sign.');
  assert.deepEqual(times(model), [[0, 1.7], [1.7, 3.3], [3.3, 5]], 'estimates land on tenths of a second');
  assert.equal(retime(model, 'beat-1', { end: 1.7 }).text, source, 'nothing is written until something changes');
  const result = retime(model, 'beat-1', { end: 2 }).text;
  assert.ok(result.includes('1.5 metre sign. From 0.000 to 2.000 seconds, she waves at the crowd. From 2.000 to 3.300 seconds, she points at “At 40 seconds. Go.” From 3.300 to 5.000 seconds, then she bows.'), result);
  assert.deepEqual(validateOutput(result, { prompt: 'Mira waves, points and bows.', duration: 5, timing: 'cued' }).errors, []);
  // A name keeps its capital; only words that are plainly not names lose it.
  assert.match(retimeBeat(parse(h3('[Shot 1] A room. Mira waves. It rains.')), 'track-1', 'beat-1', { end: 1 }).text, /seconds, Mira waves\. From 1\.000 to 5\.000 seconds, it rains\./);
});

test('wording that holds for the whole shot is never given a time of its own', () => {
  const model = parse(h3('[Shot 1] A boat floats in a puddle. Keep the camera low. The boat drifts right. Preserve the paper texture. The camera tracks it throughout the shot. Rain falls harder. No people or writing appear.'));
  assert.equal(model.tracks[0].opening, 'A boat floats in a puddle. Keep the camera low.');
  assert.deepEqual(beats(model).map(beat => beat.text), ['The boat drifts right. Preserve the paper texture. The camera tracks it throughout the shot.', 'Rain falls harder. No people or writing appear.']);
  assert.equal(splitCount(again(model, retime(model, 'beat-1', { end: 2 })), 'track-1', 'beat-1'), 1);
  for (const action of ['The camera remains locked while the flower opens.', 'Keep waving until the train leaves.', 'Nobody moves, then the bell rings.', 'Keeping her balance, Mira steps forward.', 'The light remains on.']) assert.equal(holdsThroughout(action), false, action);
  for (const constant of ['No subtitles.', 'Do not cut.', 'There is no music.', 'The lighting remains consistent.', 'The camera stays level throughout.']) assert.equal(holdsThroughout(constant), true, constant);
  assert.deepEqual(splitSentences('Dr. Mira says <d>[English] Wait. Go.</d> Then she reads "Exit. Now." and leaves.'), ['Dr. Mira says <d>[English] Wait. Go.</d>', 'Then she reads "Exit. Now." and leaves.']);
});

test('estimates leave enough time for spoken lines', () => {
  const line = '<d>[English] We have to leave before the tide comes in, all of us.</d>';
  const model = parse(h3(`[Shot 1] Mira stands. She waves. Mira (S1) says ${line} She bows.`), { duration: 8 }), [wave, say, bow] = beats(model);
  assert.ok(Math.abs(spokenSeconds(line) - 4.8) < 1e-9);
  assert.deepEqual([wave, say, bow].map(beat => Number((beat.end - beat.start).toFixed(3))), [1.6, 4.8, 1.6], 'the line gets the time it needs and the rest is shared');
  const crowded = beats(parse(h3(`[Shot 1] Mira stands. She waves. Mira (S1) says ${line} She bows.`), { duration: 5 }));
  assert.ok(crowded.every(beat => beat.end - beat.start >= 0.6), 'a shot that is too short still times every action');
});

test('two actions trade places with their wording, lengths and pause, and nothing else changes', () => {
  const source = h3('[Shot 1] Mira stands beside a sign. From 0 to 2 seconds, Mira (S1) says <d>[English] Meet me at 40 seconds.</d> From 2.5 to 5 seconds, she points at "From 10 to 20 seconds". At 6 seconds, she nods.');
  const model = parse(source, { duration: 8 });
  const result = moveBeat(model, 'track-1', 'beat-1', 1);
  assert.equal(result.beatId, 'beat-2');
  assert.equal(result.text, source.replace('From 0 to 2 seconds, Mira (S1) says <d>[English] Meet me at 40 seconds.</d> From 2.5 to 5 seconds, she points at "From 10 to 20 seconds".',
    'From 0.000 to 2.500 seconds, she points at "From 10 to 20 seconds". From 3.000 to 5.000 seconds, Mira (S1) says <d>[English] Meet me at 40 seconds.</d>'));
  const back = moveBeat(again(model, result), 'track-1', 'beat-2', -1);
  assert.deepEqual(times(again(model, back)), [[0, 2], [2.5, 5], [6, 6]]);
  assert.equal(moveBeat(model, 'track-1', 'beat-3', -1).text.match(/At ([\d.]+) seconds, she nods/)[1], '2.500', 'a moment can trade places too');
  assert.equal(canMoveBeat(model.tracks[0], 'beat-1', -1), false);
  assert.throws(() => moveBeat(model, 'track-1', 'beat-1', -1), /cannot trade places/);
  assert.throws(() => moveBeat(model, 'track-1', 'beat-1', 2), /one place at a time/);
  const overlapping = parse(h3('[Shot 1] Mira stands. From 0 to 3 seconds, she waves. From 2 to 5 seconds, she bows.'));
  assert.equal(canMoveBeat(overlapping.tracks[0], 'beat-1', 1), false);
  assert.equal(canMoveBeat(parse(h3('[Shot 1] A robot stands, and from 1 to 2 seconds it waves, then at 3 seconds it bows.')).tracks[0], 'beat-1', 1), false, 'half a sentence cannot move');
  // Wording without a full stop stays apart from the cue that now follows it.
  const open = parse(h3('[Shot 1] A robot stands in a room\n\nFrom 0 to 2 seconds, it raises its hand\nFrom 2 to 5 seconds, it waves'));
  const moved = moveBeat(open, 'track-1', 'beat-1', 1).text;
  assert.match(moved, /From 0\.000 to 3\.000 seconds, it waves\nFrom 3\.000 to 5\.000 seconds, it raises its hand/);
  assert.equal(beats(again(open, { text: moved })).length, 2);
  const estimated = moveBeat(parse(h3('[Shot 1] A robot stands. It waves. It bows.')), 'track-1', 'beat-1', 1).text;
  assert.match(estimated, /From 0\.000 to 2\.500 seconds, it bows\. From 2\.500 to 5\.000 seconds, it waves\./);
});

test('an action with several sentences can be split, and a shot spread evenly', () => {
  const source = h3('[Shot 1] A robot stands. From 1 to 4 seconds, it waves. It bows. Mira smiles. At 4.5 seconds, it nods. It stops.');
  const model = parse(source);
  assert.equal(splitCount(model, 'track-1', 'beat-1'), 3);
  assert.equal(splitCount(model, 'track-1', 'beat-2'), 0, 'a moment has no length to share');
  const split = splitBeat(model, 'track-1', 'beat-1').text;
  assert.equal(split, source.replace('From 1 to 4 seconds, it waves. It bows. Mira smiles.', 'From 1 to 2.000 seconds, it waves. From 2.000 to 3.000 seconds, it bows. From 3.000 to 4.000 seconds, Mira smiles.'));
  assert.throws(() => splitBeat(parse(), 'track-1', 'beat-1'), /single action/);
  assert.equal(canSpread(model.tracks[0]), false, 'single moments have no length to share');
  assert.throws(() => spreadBeats(model, 'track-1'), /cannot be spread evenly/);
  const uneven = parse(h3('[Shot 1] A robot stands. From 1 to 1.5 seconds, it waves. From 2 to 2.2 seconds, it bows.'));
  assert.deepEqual(times(again(uneven, spreadBeats(uneven, 'track-1'))), [[0, 2.5], [2.5, 5]]);
  const estimated = parse(h3('[Shot 1] A robot stands. It waves. It bows.')), kept = again(estimated, spreadBeats(estimated, 'track-1'));
  assert.equal(kept.tracks[0].estimated, false, 'spreading an estimate writes it into the script');
  assert.deepEqual(times(kept), [[0, 2.5], [2.5, 5]]);
});

test('cues written outside their shot or backwards are marked and can be corrected one at a time', () => {
  const source = h3('[Shot 1] A robot stands. From 1.234 to 30.000 seconds, it walks. From 4 to 2 seconds, it waves. At 9 seconds, it bows. From 0 to 1 seconds, it blinks.');
  const model = parse(source), [track] = model.tracks;
  assert.deepEqual(track.beats.map(beat => beat.valid), [false, false, false, true]);
  assert.ok(model.warnings.some(warning => /Shot 1: 3 actions are timed outside the shot or end before starting/.test(warning)));
  assert.deepEqual(usableTimes(track, track.beats[0]), [0, 5]); assert.deepEqual(usableTimes(track, track.beats[1]), [4, 5]); assert.deepEqual(usableTimes(track, track.beats[2]), [5, 5]);
  const first = retime(model, 'beat-1', { end: 4 });
  assert.equal(first.text, source.replace('From 1.234 to 30.000 seconds', 'From 1.234 to 4.000 seconds'), 'the other wrong times stay exactly as written');
  assert.throws(() => retime(model, 'beat-1', { start: 2 }), /inside its shot/, 'an end outside the shot cannot be kept');
  let fixed = again(model, first);
  fixed = again(fixed, retime(fixed, 'beat-2', { start: 2, end: 4 }));
  fixed = again(fixed, retime(fixed, 'beat-3', { start: 4.5 }));
  assert.deepEqual(fixed.warnings, []);
  assert.deepEqual(validateOutput(fixed.source, { prompt: 'A robot walks, waves, bows and blinks.', duration: 5, timing: 'cued' }).errors, []);
});

test('a quotation left open hides only the rest of its own shot', () => {
  const source = h3('[Shot 1] A robot stands. From 0 to 2 seconds, it waves. From 2 to 4 seconds, it says <d>[English] Unclosed words at 3 seconds. [Shot 2] At 00:04.000, it turns. From 4 to 5 seconds, it nods.');
  const model = parse(source);
  assert.equal(model.tracks.length, 2);
  assert.deepEqual(times(model), [[0, 2], [2, 4]]); assert.deepEqual(times(model, 1), [[4, 5]]);
  assert.match(model.tracks[0].notes[0], /never closed/); assert.deepEqual(model.tracks[1].notes, []);
  const story = chunk(1, '[Shot 1] <Subject 1> stands. From 0 to 2 seconds, it says <d>[English] Unclosed.') + '\n\n' + chunk(2, '[Shot 1] <Subject 1> sits. From 1 to 2 seconds, it nods.');
  assert.deepEqual(times(parseTimeline(story, { outputFormat: 'storyboard' }), 1), [[1, 2]], 'other chunks are unaffected');
});

test('scripts without shot labels, H3 headings or a saved length still open', () => {
  const unlabelled = parse(timed.replace('[Shot 1] ', ''));
  assert.deepEqual([unlabelled.tracks[0].label, times(unlabelled)], ['Scene', [[0, 2], [2, 5]]]);
  const plain = 'A robot stands. At 2 seconds, it waves. Then it bows.', prose = parse(plain);
  assert.equal(retime(prose, 'beat-1', { start: 3 }).text, plain.replace('At 2', 'At 3.000'));
  const long = h3('[Shot 1] A robot stands. From 0 to 7.25 seconds, it waves.');
  assert.equal(parse(long).tracks[0].end, 5); assert.equal(parse(long).tracks[0].beats[0].valid, false);
  assert.equal(parse(long, { durationEstimated: true }).duration, 7.3, 'an unsaved length reaches at least the last time');
  assert.equal(parse(timed, { durationEstimated: true }).duration, 5);
  const chunked = parse(chunk(1, '[Shot 1] <Subject 1> stands. From 0 to 2 seconds, it waves.'));
  assert.equal(chunked.options.outputFormat, 'storyboard', 'chunk headings decide, whatever format is selected');
  assert.deepEqual(parse('').tracks, []);
  assert.match(parse('overall_soundscape:\nWind.').warnings[0], /main description is missing/);
  const single = parse(h3('[Shot 1] A robot stands in a continuous static shot.')).tracks[0];
  assert.equal(single.editable, false); assert.match(single.reason, /one continuous moment/);
});

test('cuts can be moved: what touches them follows, what is in the way is trimmed', () => {
  const source = h3('[Shot 1] A robot stands. From 0 to 2 seconds, it waves. From 2 to 5 seconds, it bows. [Shot 2] At 00:05.000, the camera cuts closer. From 5 to 7 seconds, it lifts a hand. At 8 seconds, it nods.');
  const model = parse(source, { duration: 10 }), cut = time => again(model, moveCut(model, 'track-2', time));
  assert.deepEqual(cutLimits(model, 'track-2'), { min: 2.1, max: 6.9 });
  const earlier = cut(4);
  assert.deepEqual([times(earlier), times(earlier, 1)], [[[0, 2], [2, 4]], [[4, 7], [8, 8]]]);
  assert.ok(earlier.source.includes('[Shot 2] At 00:04.000, the camera cuts closer. From 4.000 to 7 seconds'));
  assert.deepEqual(validateOutput(earlier.source, { prompt: 'A robot waves, bows, lifts a hand and nods.', duration: 10, timing: 'cued' }).errors, []);
  const later = cut(6.5);
  assert.deepEqual([times(later), times(later, 1)], [[[0, 2], [2, 6.5]], [[6.5, 7], [8, 8]]]);
  assert.throws(() => cut(2), /from 2\.1 to 6\.9 seconds without squeezing out an action/);
  assert.throws(() => cut(7.5), /without squeezing out an action/); assert.throws(() => cut(NaN), /time in seconds/);
  assert.throws(() => moveCut(model, 'track-1', 3), /follows another/);
});

test('missing, loose and impossible cut times are estimated, and setting one writes it properly', () => {
  const source = h3('[Shot 1] A robot stands. From 0 to 4 seconds, it waves. [Shot 2] At 00:04.000, the camera cuts closer. From 4 to 6 seconds, it bows. [Shot 3] At 00:01.000, it smiles. From 6 to 7 seconds, it turns. [Shot 4] The camera pulls back. It leaves.');
  const model = parse(source, { duration: 12 });
  assert.deepEqual(model.tracks.map(track => [track.start, track.end, track.cut?.estimated ?? false]), [[0, 4, false], [4, 6, false], [6, 7, true], [7, 12, true]], 'the actions say where the cuts belong');
  assert.match(model.warnings[0], /cut to Shot 3 at 6 s is an estimate, because the script says 1 s, which is not between its neighbours/);
  assert.match(model.warnings[1], /cut to Shot 4 at 7 s is an estimate, because the script does not say when it happens/);
  const moved = again(model, moveCut(model, 'track-3', 5.5));
  assert.ok(moved.source.includes('[Shot 3] At 00:05.500, it smiles. From 5.500 to 7 seconds, it turns. [Shot 4] At 00:07.000, The camera pulls back. It leaves.'), moved.source);
  assert.deepEqual(moved.warnings, []);
  assert.deepEqual(validateOutput(moved.source, { prompt: 'A robot waves, bows, smiles and turns.', duration: 12, timing: 'cued' }).errors, []);
  // Any timing change settles the estimates, so later edits cannot shift them.
  const settled = again(model, retime(model, 'beat-1', { start: 6.5 }, 'free', 'track-3'));
  assert.deepEqual(settled.tracks.map(track => track.start), [0, 4, 6, 7]); assert.deepEqual(settled.warnings, []);
  for (const loose of ['At 5 seconds the camera', '(0:05): the camera', 'At 00:05, the camera', '5s: the camera']) {
    const written = h3(`[Shot 1] A robot stands. It waves. [Shot 2] ${loose} cuts closer. It bows.`), read = parse(written, { duration: 10 });
    assert.deepEqual([read.tracks[1].start, read.tracks[1].cut.estimated], [5, false], loose);
    assert.ok(moveCut(read, 'track-2', 6).text.includes('[Shot 2] At 00:06.000, the camera cuts closer.'), loose);
  }
});

test('the clip can be made longer or shorter, with or without stretching the actions', () => {
  const pinned = 'How the reference pictures align with the target video — <Picture 1> (from [Shot 2]) aligns with the 10.00-second mark of the target video.\n\n';
  const source = pinned + h3('[Shot 1] A robot stands. From 0 to 4 seconds, it waves. [Shot 2] At 00:05.000, it turns. At 7.5 seconds, it nods.');
  const model = parse(source, { duration: 10 }), result = setClipLength(model, 8);
  assert.equal(result.duration, 8);
  assert.equal(result.text, source.replace('10.00-second', '8.00-second').replace('From 0 to 4 seconds', 'From 0 to 3.200 seconds').replace('At 00:05.000', 'At 00:04.000').replace('At 7.5 seconds', 'At 6.000 seconds'));
  assert.deepEqual(validateOutput(result.text, { prompt: 'A robot waves, turns and nods.', mode: 'l2v', referenceNotes: 'Picture 1 — last frame.', duration: 8, timing: 'cued' }).errors, []);
  assert.equal(setClipLength(model, 12, { stretch: false }).text, source.replace('10.00-second', '12.00-second'));
  assert.throws(() => setClipLength(model, 0), /between 0 and 600/);
  assert.throws(() => setClipLength(parseTimeline(chunk(1, '[Shot 1] It waves. It bows.')), 8), /comes from its chunks/);
});

test('storyboard times show on the whole video’s clock and are written on each chunk’s own', () => {
  for (const secondsPerChunk of [2.1, 56.5 / 24, 5, 10, 15]) {
    const options = { outputFormat: 'storyboard', storyboard: { secondsPerChunk, chunkCount: 2 } }, plan = storyboardPlan(options.storyboard);
    const source = chunk(1, '[Shot 1] <Subject 1> stands in a room. It waves. It bows.') + '\n\n' + chunk(2, '[Shot 1] <Subject 1> remains by the door. It lifts a hand. It lowers the hand.');
    const model = parseTimeline(source, options);
    model.tracks.forEach((track, i) => {
      assert.equal(track.label, `Chunk ${i + 1}`);
      assert.equal(track.start, plan.chunks[i].localStart); assert.equal(track.end, plan.chunks[i].localEnd);
      assert.ok(Math.abs(onClock(track, track.start) - plan.chunks[i].globalStart) < 1e-9); assert.ok(Math.abs(onClock(track, track.end) - plan.chunks[i].globalEnd) < 1e-9);
    });
    assert.ok(Math.abs(model.duration - plan.duration) < 1e-9);
    const result = moveBeat(model, 'track-2', 'beat-1', 1).text;
    assert.equal(result.slice(0, result.indexOf('[chunk 2]')), source.slice(0, source.indexOf('[chunk 2]')));
    const written = [...result.slice(result.indexOf('[chunk 2]')).matchAll(/From ([\d.]+) to ([\d.]+) seconds/g)];
    assert.ok(written.length === 2 && written.every(cue => Number(cue[1]) >= 22 / 24 && Number(cue[2]) <= plan.frames / 24), result);
    assert.deepEqual(validateStoryboard(`[shared]\nA robot.\n\n${result}`, storyInput(options, 'A robot waves and bows, then lifts and lowers a hand.')).errors, []);
  }
});

test('rounded times at a chunk’s edges are accepted, and an edit stays inside the sampled window', () => {
  for (const secondsPerChunk of [2.1, 3.1, 4.1, 6.1]) {
    const options = { outputFormat: 'storyboard', storyboard: { secondsPerChunk, chunkCount: 2 } }, end = storyboardPlan(options.storyboard).frames / 24;
    const source = chunk(1, `[Shot 1] <Subject 1> stands. From 0.000 to ${end.toFixed(3)} seconds, it bows.`) + '\n\n' + chunk(2, `[Shot 1] <Subject 1> remains. From 0.917 to 1.300 seconds, it lifts a hand. From 1.300 to ${end.toFixed(3)} seconds, it lowers the hand.`);
    const model = parseTimeline(source, options);
    assert.ok(model.tracks.every(track => track.beats.every(beat => beat.valid)), JSON.stringify(model.warnings));
    const swapped = moveBeat(model, 'track-2', 'beat-1', 1).text, cues = [...swapped.slice(swapped.indexOf('[chunk 2]')).matchAll(/From ([\d.]+) to ([\d.]+) seconds/g)];
    assert.ok(cues.every(cue => Number(cue[1]) >= 22 / 24 && Number(cue[2]) <= end));
    // A start inside the discarded overlap is marked, and no edit can put one there.
    const early = parseTimeline(source.replace('From 0.917', 'From 0.916'), options);
    assert.deepEqual(early.tracks[1].beats.map(beat => beat.valid), [false, true]);
    assert.throws(() => retime(early, 'beat-1', { start: 0.5, end: 1.3 }, 'link', 'track-2'), /inside its shot/);
    assert.equal(retime(early, 'beat-1', { start: 0.917 }, 'link', 'track-2').text, source);
  }
});

test('mismatched chunk settings are reported but never lock the script', () => {
  const source = chunk(1, '[Shot 1] It stands. From 0 to 2 seconds, it waves.') + '\n\n' + chunk(2, '[Shot 1] It sits. From 1 to 2 seconds, it nods.');
  const model = parseTimeline(source, { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 5, chunkCount: 4 } });
  assert.ok(model.tracks.every(track => track.editable)); assert.equal(model.options.storyboard.chunkCount, 2);
  assert.match(model.warnings[0], /has 2 chunks, and its settings say 4/);
  assert.match(parseTimeline(source.replace('[chunk 2]', '[chunk 3]'), { outputFormat: 'storyboard' }).warnings.join(' '), /not numbered 1, 2, 3 in order/);
});

test('limits for dragging match what an edit accepts', () => {
  const source = h3('[Shot 1] A robot stands. From 0 to 2 seconds, it waves. From 2 to 4 seconds, it bows. From 4 to 6 seconds, it turns. At 7 seconds, it nods.');
  const [track] = parse(source, { duration: 10 }).tracks;
  assert.deepEqual(timeLimits(track, 'beat-2', 'end'), { min: 2.1, max: 5.9 }); assert.deepEqual(timeLimits(track, 'beat-2', 'start'), { min: 0.1, max: 3.9 });
  assert.deepEqual(timeLimits(track, 'beat-2', 'move', 'free'), { min: 0, max: 8 }); assert.deepEqual(timeLimits(track, 'beat-2', 'end', 'push'), { min: 2.1, max: 7 });
  assert.deepEqual(timeLimits(track, 'beat-4', 'move'), { min: 0, max: 10 });
});

test('script wording is shown without tags, speaker IDs or dialogue markup', () => {
  assert.equal(readableText('<Subject 1>, <Subject 2>: They climb the stairs.'), 'They climb the stairs.');
  assert.equal(readableText('<Subject 2>, Captain Hale (S2) says in a low voice, <d>[English] Then climb.</d>'), 'Captain Hale says in a low voice, “Then climb.”');
  assert.equal(readableText('<Subject 1> looks at <Picture 2>.'), 'Subject 1 looks at Picture 2.');
  assert.ok(Math.abs(spokenSeconds('<d>[Chinese] 你好世界你好世界你</d>') - 2) < 1e-9);
  assert.equal(spokenSeconds('It waves.'), 0);
});

// Every edit on many generated scripts: whatever the script looks like, an edit
// either refuses in words or does exactly what was asked and nothing else.
test('random edits on random scripts never disturb anything but the times they were asked to change', () => {
  let seed = Number(process.env.TIMELINE_SEED || 20261216);
  const random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = list => list[Math.floor(random() * list.length)], between = (low, high) => low + random() * (high - low);
  const actions = ['it waves', 'Mira opens the "EXIT at 3 seconds" door', 'she (S1) says <d>[English] Meet me at 4 seconds. Now!</d>', '<Subject 1>: It runs. It jumps', 'the robot’s arm turns 45 degrees', 'they wait for two seconds', 'a bell rings 3 times', 'Mira nods at 🦊 and smiles'];
  const clock = time => `${String(Math.floor(time / 60)).padStart(2, '0')}:${(time % 60).toFixed(3).padStart(6, '0')}`;
  const cue = (start, end) => pick([() => `From ${start.toFixed(3)} to ${end.toFixed(3)} seconds, `, () => `From ${start.toFixed(9)} to ${end.toFixed(9)} seconds, `, () => `Between ${start.toFixed(1)} and ${(end + 0.1).toFixed(1)} seconds, `,
    () => `From ${clock(start)} to ${clock(end)}, `, () => `At ${start.toFixed(2)} seconds, `, () => `At ${clock(start)} `, () => `At ${start.toFixed(1)}s, `])();
  const body = (start, end) => {
    const style = pick(['tiled', 'overlapping', 'untimed', 'wild']), count = 1 + Math.floor(random() * 5), parts = ['A robot stands in a room.'];
    const cuts = Array.from({ length: count + 1 }, (_, i) => start + (end - start) * i / count);
    for (let i = 0; i < count; i++) {
      const [a, b] = style === 'tiled' ? [cuts[i], cuts[i + 1]] : style === 'wild' ? [between(start - 1, end + 1), between(start - 1, end + 2)].map(value => Math.max(0, value)) : (pair => pair.sort((x, y) => x - y))([between(start, end - 0.2), between(start, end - 0.2)]);
      parts.push(`${style === 'untimed' ? '' : cue(a, Math.max(b, style === 'wild' ? b : a + 0.1))}${pick(actions)}${pick(['.', '.', '.', '!', ''])}`);
    }
    return parts.join(pick([' ', '\n', '\n\n']));
  };
  const narrative = (start, end) => {
    const shots = 1 + Math.floor(random() * 3), edges = Array.from({ length: shots + 1 }, (_, i) => start + (end - start) * i / shots);
    return Array.from({ length: shots }, (_, i) => `[Shot ${i + 1}] ${i ? pick([`At ${clock(edges[i])}, `, `At ${clock(edges[i])}, `, '', 'At 00:00.500, ']) : ''}${body(edges[i], edges[i + 1])}`).join(' ');
  };
  const bare = text => text.replace(/\d{1,2}:\d{2}(?:\.\d+)?|\d+(?:\.\d+)?/g, '#');
  const counts = { edits: 0, refusals: 0 };
  const rounds = Number(process.env.TIMELINE_ROUNDS || 400);
  for (let round = 0; round < rounds; round++) {
    const storyboard = random() < 0.3, secondsPerChunk = pick([3, 5, 10]), duration = pick([4, 5, 8.5, 15, 45]);
    const plan = storyboardPlan({ secondsPerChunk, chunkCount: 2 });
    let source = storyboard ? plan.chunks.map(part => chunk(part.index, narrative(part.localStart, part.localEnd))).join('\n\n') : h3(narrative(0, duration));
    const options = storyboard ? { outputFormat: 'storyboard', storyboard: { secondsPerChunk, chunkCount: 2 } } : { duration };
    let model = parseTimeline(source, options);
    for (let step = 0; step < 6; step++) {
      const where = `round ${round}, step ${step}\n${model.source}`;
      for (const track of model.tracks) assert.ok(Number.isFinite(track.start) && track.end > track.start, where);
      const track = pick(model.tracks), beat = pick(track.beats), behaviour = pick(['link', 'push', 'free']);
      const kind = pick(['retime', 'retime', 'drag', 'swap', 'split', 'spread', 'cut', 'length']);
      let result, expected;
      try {
        if (kind === 'retime' && beat) {
          const wanted = { start: Math.round(between(track.start, track.end) * 1000) / 1000, end: Math.round(between(track.start, track.end) * 1000) / 1000 };
          expected = planTimes(track, beat.id, wanted, behaviour); result = retimeBeat(model, track.id, beat.id, wanted, behaviour);
        } else if (kind === 'drag' && beat) {
          const part = beat.kind === 'point' ? 'move' : pick(['start', 'end', 'move']), { min, max } = timeLimits(track, beat.id, part, behaviour), [start, end] = usableTimes(track, beat);
          const at = between(min, max), wanted = part === 'move' ? { start: at, end: at + end - start } : part === 'start' ? { start: at, end } : { start, end: at };
          expected = planTimes(track, beat.id, wanted, behaviour); result = retimeBeat(model, track.id, beat.id, wanted, behaviour);
        } else if (kind === 'swap' && beat) result = moveBeat(model, track.id, beat.id, pick([-1, 1]));
        else if (kind === 'split' && beat) result = splitBeat(model, track.id, beat.id);
        else if (kind === 'spread') result = spreadBeats(model, track.id);
        else if (kind === 'cut') result = moveCut(model, track.id, between(track.start - 1, track.end));
        else if (kind === 'length' && !storyboard) result = setClipLength(model, pick([3, 6, 20]));
        else continue;
      } catch (error) {
        assert.match(error.message, /^[A-Z].*[.”)]$/s, `${kind}: ${error.stack}\n${where}`);
        assert.doesNotMatch(error.message, /undefined|NaN|null/, where);
        assert.notEqual(kind, 'drag', `a drag inside its limits was refused: ${error.message}\n${where}`);
        counts.refusals++; continue;
      }
      counts.edits++;
      // Cuts the script left out are written in with the first edit.
      const settles = model.tracks.some(item => item.group === track.group && item.cut?.estimated);
      const next = parseTimeline(result.text, { ...model.options, ...(result.duration ? { duration: result.duration } : {}) });
      assert.equal(next.tracks.length, model.tracks.length, where);
      const index = model.tracks.indexOf(track), after = next.tracks[index];
      if (kind === 'retime' || kind === 'drag') {
        assert.equal(after.beats.length, track.beats.length, where);
        track.beats.forEach((before, i) => {
          const planned = expected.get(before.id) ?? before, tolerance = 0.0011; // A shot's edge can fall between two milliseconds.
          assert.ok(Math.abs(after.beats[i].start - planned.start) <= tolerance && Math.abs(after.beats[i].end - planned.end) <= tolerance, `${kind} ${behaviour} ${before.id}: ${JSON.stringify([planned.start, planned.end, after.beats[i].start, after.beats[i].end])}\n${where}`);
        });
        if (!track.estimated && !settles) assert.equal(bare(result.text), bare(model.source), where);
      }
      // A shot too short to time has no actions until a moved cut gives it room.
      if (kind !== 'split' && kind !== 'length' && after.editable === track.editable) assert.deepEqual(after.beats.map(item => item.text.toLowerCase()).sort(), track.beats.map(item => item.text.toLowerCase()).sort(), `${kind}\n${where}`);
      if (kind !== 'length' && kind !== 'cut' && !settles) {
        assert.equal(result.text.slice(0, track.sourceStart), model.source.slice(0, track.sourceStart), where);
        assert.equal(result.text.slice(result.text.length - (model.source.length - track.sourceEnd)), model.source.slice(track.sourceEnd), where);
      }
      // Nothing that was in place is pushed out of it.
      if (kind !== 'split') next.tracks.forEach((row, t) => row.beats.forEach((item, i) => { if (kind !== 'swap' && model.tracks[t].beats[i]?.valid) assert.ok(item.valid, `${kind} broke ${row.label} ${item.id}\n${where}\n→\n${result.text}`); }));
      model = next;
    }
  }
  assert.ok(counts.edits > rounds && counts.refusals > 0, JSON.stringify(counts));
});
