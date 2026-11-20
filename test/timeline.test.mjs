import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTimeline, resizeTimelineBeat, moveTimelineBeat, applyTimeline } from '../timeline.mjs';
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

test('unsupported overlaps, noncanonical times, malformed cut windows and incomplete quotes remain unchanged', () => {
  const bodies = [
    '[Shot 1] A robot stands. From 0 to 3 seconds, it waves. From 2 to 5 seconds, it bows.',
    '[Shot 1] A robot stands. From 4 to 2 seconds, it waves.',
    '[Shot 1] A robot stands. At -1 seconds, it waves.',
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
    const invalid = source.replace('From 0.917', 'From 0.916');
    assert.equal(parseTimeline(invalid, options).tracks[1].editable, false, 'discarded overlap is still protected');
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
  const pointSource = h3('[Shot 1] A robot stands. At 0 seconds, it waves.');
  const pointModel = parse(pointSource);
  assert.equal(pointModel.tracks[0].editable, false);
  assert.equal(applyTimeline(pointModel).text, pointSource);
});

test('unsafe or incomplete tracks retain complete read-only action previews and exact cue wording', () => {
  const cases = [
    '[Shot 1] A robot stands. From 0 to 3 seconds, it waves. From 2 to 5 seconds, it bows.',
    '[Shot 1] A robot stands. From 13.918 to 20.100 seconds, it walks. From 20.200 to 30.000 seconds, it waves.',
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
  const track = parse(h3(cases[1])).tracks[0];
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
