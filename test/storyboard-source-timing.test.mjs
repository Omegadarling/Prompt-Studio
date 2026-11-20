import test from 'node:test';
import assert from 'node:assert/strict';
import { scanStoryboardSourceTimes, assertStoryboardSourceTiming, assertStoryboardPlanSourceTiming } from '../storyboard-source-timing.mjs';

const job = prompt => ({ outputFormat: 'storyboard', prompt, storyboard: { secondsPerChunk: 15, chunkCount: 2 } });
const values = source => scanStoryboardSourceTimes(source).map(({ kind, start, end }) => ({ kind, start, end }));

test('source timing reads canonical global cues and preserves their source spelling and offsets', () => {
  const source = 'The robot lifts a hand at 13.918 seconds. From 20.200 to 29.250 seconds, it waves.';
  const cues = scanStoryboardSourceTimes(source);
  assert.deepEqual(cues.map(({ start, end }) => [start, end]), [[13.918, 13.918], [20.2, 29.25]]);
  for (const cue of cues) assert.equal(source.slice(cue.index, cue.endIndex), cue.raw);
  assert.equal(cues[1].raw, 'From 20.200 to 29.250 seconds');
  assert.equal(assertStoryboardSourceTiming(job(source)).length, 2);
});

test('unit-bearing narrative ranges are recognized at sentence, list and caption boundaries', () => {
  for (const source of ['13.918–20.100 seconds: the robot waves.', 'Timing: 20.2-29.25s, the robot turns.', '- 1—2 sec: a hand rises.', '1. 2 to 3 seconds: a door opens.', 'A pause. 3-4 seconds, it waves.']) {
    assert.equal(scanStoryboardSourceTimes(source).length, 1, source);
  }
  assert.deepEqual(values('From 13.918 to 20.100 seconds, the robot waves.'), [{ kind: 'range', start: 13.918, end: 20.1 }], 'Canonical ranges are not counted twice');
});

test('dialogue, quoted screen text, measurements and ambiguous clocks are not global cues', () => {
  for (const source of [
    '<d>[English] At 40 seconds, leave. From 40 to 50 seconds, wait.</d>',
    'A sign reads "At 40 seconds". Another reads “From 40 to 50 seconds”.',
    "The robot says 'At 40 seconds, leave.' and ‘From 40 to 50 seconds, wait.’",
    'The robot uses a 20-30s exposure, waits for 40 seconds, then travels 20-30 meters.',
    '20-30 meters: a distance. The camera has a 20-30mm lens.',
    '00:20-30s: ambiguous clock. A 20–30 range has no unit.',
    'The clock reads "At 40 seconds',
  ]) assert.deepEqual(scanStoryboardSourceTimes(source), [], source);
  assert.equal(scanStoryboardSourceTimes("The robot's hand lifts at 4 seconds.").length, 1, 'An apostrophe is not a quoted passage');
  for (const source of ["Mira says 'Don't move at 40 seconds.' Then she waves at 2 seconds.", 'Mira says ‘Don’t move at 40 seconds.’ Then she waves at 2 seconds.']) {
    assert.deepEqual(values(source), [{ kind: 'point', start: 2, end: 2 }], 'A contraction does not close quoted dialogue');
  }
});

test('preflight uses the real Director duration and never clips explicit out-of-bounds timing', () => {
  const input = job('From 13.918 to 20.100 seconds, it walks. From 20.200 to 30.000 seconds, it waves.');
  assert.throws(() => assertStoryboardSourceTiming(input), /requests 30 seconds.*delivers 29\.25 seconds.*Add a chunk or revise/);
  assert.match(input.prompt, /30\.000/, 'Original timing is unchanged');
  assert.doesNotThrow(() => assertStoryboardSourceTiming(job('At 29.25 seconds, the robot stops.')));
  assert.doesNotThrow(() => assertStoryboardSourceTiming({ ...input, storyboard: { secondsPerChunk: 15, chunkCount: 3 } }));
  assert.deepEqual(assertStoryboardSourceTiming({ outputFormat: 'h3', prompt: 'At 40 seconds, wave.' }), []);
});

test('negative, reversed, zero-length and nonfinite explicit cues fail with actionable errors', () => {
  for (const cue of ['At -1 seconds', 'From -1 to 2 seconds', 'At Infinity seconds', 'At NaN seconds', 'At 1e999 seconds', '-1–2 seconds']) {
    assert.throws(() => assertStoryboardSourceTiming(job(`${cue}, it waves.`)), /finite, non-negative/, cue);
  }
  for (const cue of ['From 3 to 2 seconds', 'From 3 to 3 seconds', '3–2 seconds']) {
    assert.throws(() => assertStoryboardSourceTiming(job(`${cue}, it waves.`)), /end after it starts/, cue);
  }
  assert.doesNotThrow(() => assertStoryboardSourceTiming(job('At .5 seconds, it waves. From 1e0 to 2e0 seconds, it lowers its hand.')));
});

test('only original source timing is fixed after Fluff expansion and guidance is not a blanket waiver', () => {
  const input = { ...job('At 40 seconds, the robot waves.'), originalBrief: 'The robot waves.' };
  assert.deepEqual(assertStoryboardSourceTiming(input), []);
  assert.throws(() => assertStoryboardSourceTiming({ ...input, originalBrief: 'At 40 seconds, the robot waves.', prompt: 'At 2 seconds, it waves.' }), /requests 40 seconds/);
  assert.throws(() => assertStoryboardSourceTiming({ ...job('At 40 seconds, it waves.'), rewriteInstructions: 'Make the lighting warmer.' }), /requests 40 seconds/);
  assert.doesNotThrow(() => assertStoryboardSourceTiming({ ...job('At 40 seconds, it waves.'), rewriteInstructions: 'Move the wave from 40 seconds to 2 seconds.' }));
});

test('structured plans preserve fixed points and full ranges including exact contiguous partitions', () => {
  const input = job('At 1 seconds, a light appears. From 13.918 to 20.100 seconds, the robot waves.');
  const direct = [{ start: 1, end: null }, { start: 13.918, end: 20.1 }];
  assert.doesNotThrow(() => assertStoryboardPlanSourceTiming(direct, input));
  assert.doesNotThrow(() => assertStoryboardPlanSourceTiming([{ start: 1, end: 2 }, { start: 13.918, end: 362 / 24 }, { start: 362 / 24, end: 20.1 }], input));
  for (const events of [
    [{ start: 1.1, end: null }, { start: 13.918, end: 20.1 }],
    [{ start: 0, end: 1 }, { start: 13.918, end: 20.1 }],
    [{ start: 1, end: null }, { start: 13.918, end: 20 }],
    [{ start: 1, end: null }, { start: 13.918, end: 15 }, { start: 16, end: 20.1 }],
    [{ start: 1, end: null }, { start: 13.918, end: 16 }, { start: 15, end: 20.1 }],
    [{ start: 1, end: null }, { start: 13.918, end: null }],
  ]) assert.throws(() => assertStoryboardPlanSourceTiming(events, input), /did not preserve the original timing cue/);
});

test('plan preservation ignores expansion estimates but never permits dropped source timing through edits', () => {
  assert.doesNotThrow(() => assertStoryboardPlanSourceTiming([{ start: 2, end: 3 }], { ...job('At 20 seconds, wave.'), originalBrief: 'Wave.' }));
  assert.throws(() => assertStoryboardPlanSourceTiming([{ start: 2, end: 3 }], { ...job('At 20 seconds, wave.'), rewriteInstructions: 'Use warm lighting.' }), /did not preserve.*At 20 seconds/);
  assert.throws(() => assertStoryboardPlanSourceTiming(null, job('Wave.')), /event list/);
  assert.throws(() => assertStoryboardPlanSourceTiming([null, 7], job('At 2 seconds, wave.')), /did not preserve/);
});

test('explicit editorial retiming replaces only the identified source anchor without changing the source', () => {
  const input = { ...job('At 40 seconds, the robot waves.'), rewriteInstructions: 'Move the wave from 40 seconds to 2 seconds.' };
  assert.deepEqual(assertStoryboardSourceTiming(input).map(({ start, end }) => [start, end]), [[2, 2]]);
  assert.doesNotThrow(() => assertStoryboardPlanSourceTiming([{ start: 2, end: null }], input));
  assert.throws(() => assertStoryboardPlanSourceTiming([{ start: 3, end: null }], input), /did not preserve.*At 2 seconds/);
  assert.equal(input.prompt, 'At 40 seconds, the robot waves.');

  const multiple = { ...job('At 4 seconds, it waves. At 8 seconds, the door opens.'), rewriteInstructions: 'Move the wave from 4 seconds to 2 seconds.' };
  assert.deepEqual(assertStoryboardSourceTiming(multiple).map(cue => cue.start), [2, 8]);
  assert.doesNotThrow(() => assertStoryboardPlanSourceTiming([{ start: 2, end: null }, { start: 8, end: null }], multiple));
  assert.throws(() => assertStoryboardPlanSourceTiming([{ start: 2, end: null }], multiple), /At 8 seconds/);

  const range = { ...job('From 30 to 40 seconds, it waves.'), rewriteInstructions: 'Replace "From 30 to 40 seconds" with "From 2 to 5 seconds".' };
  assert.deepEqual(assertStoryboardSourceTiming(range).map(({ start, end }) => [start, end]), [[2, 5]]);
  assert.doesNotThrow(() => assertStoryboardPlanSourceTiming([{ start: 2, end: 5 }], range));
});

test('editorial timing changes still respect bounds and do not waive ambiguous or negated anchors', () => {
  for (const rewriteInstructions of ['Make the lighting warmer.', 'Do not move the wave to 2 seconds.', "Don't move the wave from 40 seconds to 2 seconds.", 'Never replace "At 40 seconds" with "At 2 seconds".', 'Change the dialogue to "Move the wave to 2 seconds."', 'Have Mira say “Move the wave from 40 seconds to 2 seconds.”']) {
    assert.throws(() => assertStoryboardSourceTiming({ ...job('At 40 seconds, it waves.'), rewriteInstructions }), /requests 40 seconds/, rewriteInstructions);
  }
  assert.throws(() => assertStoryboardSourceTiming({ ...job('At 2 seconds, it waves.'), rewriteInstructions: 'Move the wave from 2 seconds to 40 seconds.' }), /requests 40 seconds/);
  assert.throws(() => assertStoryboardSourceTiming({ ...job('From 2 to 5 seconds, it waves.'), rewriteInstructions: 'Change "From 2 to 5 seconds" to "From 5 to 2 seconds".' }), /end after it starts/);
  assert.throws(() => assertStoryboardSourceTiming({ ...job('At 40 seconds, it waves. At 20 seconds, a door opens.'), rewriteInstructions: 'Move the wave to 2 seconds.' }), /requests 40 seconds/);
  assert.throws(() => assertStoryboardSourceTiming({ ...job('At 40 seconds, it waves. At 40 seconds, a door opens.'), rewriteInstructions: 'Move the wave from 40 seconds to 2 seconds.' }), /requests 40 seconds/);
  assert.throws(() => assertStoryboardSourceTiming({ ...job('At 4 seconds, it waves.'), rewriteInstructions: 'Move the wave from 4 seconds to 2 seconds. Move the wave from 4 seconds to 3 seconds.' }), /conflicting replacement times/);
});

test('retiming a different untimed event does not replace the sole fixed source point', () => {
  const input = { ...job('At 20 seconds, the robot waves. The robot then nods.'), rewriteInstructions: 'Move the nod to 2 seconds.' };
  assert.deepEqual(assertStoryboardSourceTiming(input).map(cue => cue.start), [20]);
  assert.doesNotThrow(() => assertStoryboardPlanSourceTiming([{ start: 2, end: null }, { start: 20, end: null }], input));
  assert.throws(() => assertStoryboardPlanSourceTiming([{ start: 2, end: null }], input), /At 20 seconds/);
});
