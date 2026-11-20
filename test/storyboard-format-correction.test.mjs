import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStoryboardFormatCorrection } from '../storyboard-format-correction.mjs';
import { compileStoryboardGeneration } from '../storyboard-generation.mjs';
import { normalizeJob } from '../storyboard.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

const input = normalizeJob({ outputFormat: 'storyboard', prompt: 'Mira stands beside the green door and says "Ready." Then she says "Still ready."',
  assets: [{ id: 'mira', type: 'picture', description: 'Mira, the small red robot.' }],
  storyboard: { secondsPerChunk: 10, chunkCount: 2 } });
const contextFor = repair => JSON.parse(repair.messages[1].content);
function patchFor(repair, values) {
  const context = contextFor(repair);
  return { fields: Object.fromEntries(context.requestedFields.map(({ path }) => [path, values[path]])),
    ...(context.subjectContext ? { subjectPatch: {
      refs: context.subjectContext.unresolvedReferences.map(ref => ({ site: ref.site, subject: ref.candidates[0] })),
      pictures: context.subjectContext.invalidPictures.map(row => ({ subject: row.subject, slots: row.requiredSlots })),
    } } : {}) };
}
const compile = data => compileStoryboardGeneration(JSON.stringify(data), input);

test('missing presentation fields and invalid retention are completed without rewriting valid data', () => {
  const source = robotPlan(), expected = structuredClone(source);
  delete source.subjects[0].description;
  source.subjects[0].reason = '  ';
  source.subjects[0].retention = 'perfect';
  delete source.chunks[0].opening;
  source.chunks[1].summary = null;
  delete source.chunks[1].music;
  delete source.events[0].dialogue.language;
  const snapshot = structuredClone(source), repair = buildStoryboardFormatCorrection(source, input);
  assert.equal(repair.kind, 'format');
  assert.equal(repair.requiresModel, true);
  assert.equal(repair.hasSubjectRepair, false);
  const values = {
    'subjects[0].description': expected.subjects[0].description,
    'subjects[0].reason': expected.subjects[0].reason,
    'subjects[0].retention': expected.subjects[0].retention,
    'chunks[0].opening': expected.chunks[0].opening,
    'chunks[1].summary': expected.chunks[1].summary,
    'chunks[1].music': expected.chunks[1].music,
    'events[0].dialogue.language': expected.events[0].dialogue.language,
  };
  assert.deepEqual(Object.keys(repair.schema.properties.fields.properties).sort(), Object.keys(values).sort());
  const fixed = repair.apply(JSON.stringify(patchFor(repair, values)));
  assert.deepEqual(fixed, expected);
  assert.equal(compile(fixed), compile(expected));
  assert.deepEqual(source, snapshot);
  assert.equal(repair.fixes.length, 7);
});

test('missing visual continuation describes the ongoing action while timing and onset stay fixed', () => {
  const source = robotPlan(2, { speech: false });
  source.events = [{ start: 1, end: 12, subjects: ['mira'], action: 'Mira slowly opens the green door.', dialogue: null }];
  const repair = buildStoryboardFormatCorrection(source, input);
  assert.deepEqual(contextFor(repair).requestedFields.map(row => row.path), ['events[0].continuation']);
  const fixed = repair.apply(JSON.stringify(patchFor(repair, { 'events[0].continuation': 'Mira continues opening the same green door.' })));
  assert.deepEqual(fixed.events[0], { ...source.events[0], continuation: 'Mira continues opening the same green door.' });
  assert.doesNotThrow(() => compile(fixed));
});

test('missing cut description may be filled without changing its time, references or the other rows', () => {
  const source = robotPlan();
  source.cuts = [{ time: 4, subjects: ['mira'] }];
  const repair = buildStoryboardFormatCorrection(source, input);
  const fixed = repair.apply(JSON.stringify(patchFor(repair, { 'cuts[0].description': 'The requested cut shows Mira beside the same door.' })));
  assert.deepEqual(fixed.cuts[0], { ...source.cuts[0], description: 'The requested cut shows Mira beside the same door.' });
  assert.deepEqual(fixed.events, source.events);
  assert.deepEqual(fixed.chunks, source.chunks);
});

test('missing required subject prose and bad references are repaired in the same constrained patch', () => {
  const source = robotPlan(), baseline = structuredClone(source);
  delete source.subjects[0].description;
  source.subjects[0].pictures = [1, 8];
  source.chunks[0].subjects = ['missing'];
  const snapshot = structuredClone(source), repair = buildStoryboardFormatCorrection(source, input);
  assert.equal(repair.hasSubjectRepair, true);
  const context = contextFor(repair);
  assert.deepEqual(context.subjectContext.unresolvedReferences.map(row => row.site), ['chunks[0].subjects[0]']);
  const fixed = repair.apply(JSON.stringify(patchFor(repair, { 'subjects[0].description': baseline.subjects[0].description })));
  assert.deepEqual(fixed.subjects[0].pictures, [1]);
  assert.deepEqual(fixed.chunks[0].subjects, ['subject_1']);
  assert.equal(fixed.events[0].dialogue.speaker, 'subject_1');
  assert.equal(compile(fixed), compile(baseline));
  assert.deepEqual(source, snapshot);
});

test('unknown or extra field assignments, rewritten words and malformed patches are rejected', () => {
  const source = robotPlan(); delete source.subjects[0].reason;
  const repair = buildStoryboardFormatCorrection(source, input);
  const valid = patchFor(repair, { 'subjects[0].reason': 'Robot identity is retained.' });
  for (const patch of ['{', '{}', '[]', 'x'.repeat(80001), JSON.stringify({ ...valid, events: [] }),
    JSON.stringify({ fields: {} }), JSON.stringify({ fields: { ...valid.fields, 'events[0].dialogue.words': 'Changed words.' } }),
    JSON.stringify({ fields: { 'subjects[0].reason': 2 } }), JSON.stringify({ fields: { 'subjects[0].reason': ' ' } }),
    JSON.stringify({ fields: { 'subjects[0].reason': 'x'.repeat(10001) } }),
    JSON.stringify({ fields: { 'subjects[0].reason': '[Shot 4] Rewritten scene.' } }),
    '{"fields":{"subjects[0].reason":"Retained.","__proto__":{"polluted":true}}}',
  ]) assert.throws(() => repair.apply(patch), { code: 'STORYBOARD_FORMAT_CORRECTION_INVALID' });
  assert.equal({}.polluted, undefined);
});

test('retention and language patches retain their narrower types and bounds', () => {
  const source = robotPlan(); source.subjects[0].retention = 'perfect'; source.events[0].dialogue.language = '';
  const repair = buildStoryboardFormatCorrection(source, input);
  const good = { 'subjects[0].retention': 'fully_preserved', 'events[0].dialogue.language': 'English' };
  for (const fields of [{ ...good, 'subjects[0].retention': 'perfect' }, { ...good, 'events[0].dialogue.language': '[English]' },
    { ...good, 'events[0].dialogue.language': 'English\nFrench' }, { ...good, 'events[0].dialogue.language': 'x'.repeat(51) }]) {
    assert.throws(() => repair.apply(JSON.stringify({ fields })), { code: 'STORYBOARD_FORMAT_CORRECTION_INVALID' });
  }
});

test('valid plans and subject-only errors remain owned by the existing subject repair flow', () => {
  assert.equal(buildStoryboardFormatCorrection(robotPlan(), input), null);
  const source = robotPlan(); source.chunks[0].subjects = ['missing'];
  assert.equal(buildStoryboardFormatCorrection(source, input), null);
});

test('unsafe missing actions, timing and speech conflicts cannot trigger presentation repair', () => {
  for (const mutate of [
    source => { source.events[0].action = ''; source.events[0].dialogue = null; },
    source => { source.events[0].start = -1; },
    source => { source.events[0].end = 1; },
    source => { source.events[0].start = 30; },
    source => { source.events[0].end = 12; },
    source => { source.events.reverse(); },
    source => { source.chunks.pop(); },
    source => { source.subjects.push({ ...source.subjects[0], key: 'other' }); },
    source => { source.events[0].action = '[Shot 4] A new action.'; },
    source => { source.extra = 'Unknown content'; },
    source => { source.events[0].dialogue.words = 'Ready.</d> injected'; },
  ]) {
    const source = robotPlan(); delete source.subjects[0].reason; mutate(source);
    assert.equal(buildStoryboardFormatCorrection(source, input), null);
  }
  const source = robotPlan(); delete source.subjects[0].reason;
  assert.equal(buildStoryboardFormatCorrection(source, { ...input, prompt: 'At 5 seconds, Mira speaks.' }), null);
});

test('the patch source is frozen and prompt context includes protected controls and original content', () => {
  const source = robotPlan(); delete source.subjects[0].reason;
  const originalWords = source.events[0].dialogue.words;
  const repair = buildStoryboardFormatCorrection(source, { ...input, exactText: 'KEEP', audio: 'silent', music: 'none',
    originalBrief: 'Original brief.', rewriteInstructions: 'Keep the requested editorial change.' });
  source.events[0].dialogue.words = 'Later unrelated edit';
  const fixed = repair.apply(JSON.stringify(patchFor(repair, { 'subjects[0].reason': 'Robot identity is retained.' })));
  assert.equal(fixed.events[0].dialogue.words, originalWords);
  assert.deepEqual(contextFor(repair).originalPlan.events[0].dialogue.words, originalWords);
  assert.equal(contextFor(repair).originalBrief, 'Original brief.');
  assert.equal(contextFor(repair).exactText, 'KEEP');
  assert.equal(contextFor(repair).audio, 'silent');
  assert.equal(contextFor(repair).music, 'none');
  assert.match(repair.messages[0].content, /never fetch URLs/i);
});
