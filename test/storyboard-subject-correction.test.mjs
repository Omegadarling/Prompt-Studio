import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStoryboardSubjectCorrection } from '../storyboard-subject-correction.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

const input = { prompt: 'Mira and Kit speak beside the door.', referenceNotes: 'Picture 1 — Mira.\nPicture 3 — Kit.' };
const subject = (key, name, pictures) => ({ key, name, description: `${name} keeps their original appearance.`, pictures, retention: 'fully_preserved', reason: 'Identity is retained.' });
function collision() {
  const plan = robotPlan();
  plan.subjects = [subject('person', 'Mira', [1]), subject('person', 'Kit', [3]), subject('door', 'Green door', [])];
  for (const chunk of plan.chunks) chunk.subjects = ['person', 'door'];
  for (const event of plan.events) {
    event.subjects = ['person'];
    event.dialogue.speaker = 'person';
  }
  plan.events[1].action = 'Kit speaks beside the same door.';
  plan.cuts = [{ time: 4, subjects: ['door'], description: 'The camera cuts to the green door.' }];
  return plan;
}
const parseContext = repair => JSON.parse(repair.messages[1].content);
function patchFor(repair, choose = site => site.includes('[1]') ? 1 : 0) {
  const context = parseContext(repair);
  return {
    refs: context.unresolvedReferences.map(ref => ({ site: ref.site, subject: choose(ref.site) })),
    pictures: context.invalidPictures.map(row => ({ subject: row.subject, slots: row.requiredSlots })),
  };
}
const withoutBindings = plan => ({ ...plan,
  subjects: plan.subjects.map(({ key, pictures, ...rest }) => rest),
  chunks: plan.chunks.map(({ subjects, ...rest }) => rest),
  events: plan.events.map(({ subjects, dialogue, ...rest }) => ({ ...rest, dialogue: dialogue && Object.fromEntries(Object.entries(dialogue).filter(([key]) => key !== 'speaker')) })),
  cuts: plan.cuts.map(({ subjects, ...rest }) => rest),
});

test('subject repair changes only bindings and preserves dialogue, timing and every other field', () => {
  const original = collision(), snapshot = structuredClone(original);
  const repair = buildStoryboardSubjectCorrection(original, input);
  assert.equal(repair.requiresModel, true);
  const context = parseContext(repair);
  assert.equal(context.unresolvedReferences.length, 6);
  assert.ok(context.unresolvedReferences.every(ref => JSON.stringify(ref.candidates) === '[0,1]'));
  assert.ok(!context.unresolvedReferences.some(ref => ref.site.startsWith('cuts')));
  const patched = repair.apply(JSON.stringify(patchFor(repair)));
  assert.deepEqual(patched.subjects.map(row => row.key), ['subject_1', 'subject_2', 'subject_3']);
  assert.deepEqual(patched.subjects.map(row => row.pictures), [[1], [3], []]);
  assert.equal(patched.events[0].dialogue.speaker, 'subject_1');
  assert.equal(patched.events[1].dialogue.speaker, 'subject_2');
  assert.deepEqual(patched.cuts[0].subjects, ['subject_3']);
  assert.deepEqual(withoutBindings(patched), withoutBindings(snapshot));
  assert.deepEqual(original, snapshot, 'Building and applying repairs must not mutate the caller plan');
});

test('valid references cannot be reassigned and ambiguous references stay within their candidates', () => {
  const repair = buildStoryboardSubjectCorrection(collision(), input);
  const patch = patchFor(repair);
  patch.refs[0].subject = 2;
  assert.throws(() => repair.apply(JSON.stringify(patch)), /outside its candidates/);
  const extra = patchFor(repair);
  extra.refs.push({ site: 'cuts[0].subjects[0]', subject: 0 });
  assert.throws(() => repair.apply(JSON.stringify(extra)), /missing or extra/);
  const unknown = patchFor(repair);
  unknown.refs[0].site = 'subjects[0].description';
  assert.throws(() => repair.apply(JSON.stringify(unknown)), /unknown, repeated/);
});

test('unknown subject keys can bind only to existing rows and patch scope excludes valid sites', () => {
  const data = robotPlan();
  data.events[0].dialogue.speaker = 'missing';
  const repair = buildStoryboardSubjectCorrection(data, input);
  const context = parseContext(repair);
  assert.deepEqual(context.unresolvedReferences, [{ site: 'events[0].dialogue.speaker', originalKey: 'missing', candidates: [0] }]);
  const patched = repair.apply(JSON.stringify(patchFor(repair)));
  assert.equal(patched.events[0].dialogue.speaker, 'subject_1');
  assert.deepEqual(patched.chunks.map(chunk => chunk.subjects), [['subject_1'], ['subject_1']]);
});

test('Picture corrections retain valid sources and use only actual sparse slots', () => {
  const data = robotPlan();
  data.subjects[0].pictures = [1, 8, 'https://example.invalid/not-an-image'];
  const repair = buildStoryboardSubjectCorrection(data, input);
  assert.deepEqual(parseContext(repair).availablePictureSlots, [1, 3]);
  const patch = { refs: [], pictures: [{ subject: 0, slots: [1, 3] }] };
  const fixed = repair.apply(JSON.stringify(patch));
  assert.deepEqual(fixed.subjects[0].pictures, [1, 3]);
  assert.deepEqual(withoutBindings(fixed), withoutBindings(data));
  for (const slots of [[3], [1, 2], [1, 3, 3], [1, '3'], [1, 0], [1, 99]]) {
    assert.throws(() => repair.apply(JSON.stringify({ refs: [], pictures: [{ subject: 0, slots }] })), /Picture assignment/);
  }
});

test('missing pictures may resolve to no supplied source without inventing an asset', () => {
  const data = robotPlan();
  data.subjects[0].pictures = [1];
  const repair = buildStoryboardSubjectCorrection(data, { prompt: input.prompt, referenceNotes: '' });
  assert.deepEqual(parseContext(repair).availablePictureSlots, []);
  const patched = repair.apply('{"refs":[],"pictures":[{"subject":0,"slots":[]}]}');
  assert.deepEqual(patched.subjects[0].pictures, []);
  assert.throws(() => repair.apply('{"refs":[],"pictures":[{"subject":0,"slots":[1]}]}'), /Picture assignment/);
});

test('structured asset slots are authoritative even when their descriptions mention nonexistent pictures', () => {
  const data = robotPlan();
  data.subjects[0].pictures = [99];
  const repair = buildStoryboardSubjectCorrection(data, { ...input,
    assets: [{ id: 'picture-one', type: 'picture', description: 'Mira, unrelated text says Picture 99.' }], referenceNotes: 'Picture 1 — Mira, Picture 99 is not supplied.' });
  assert.deepEqual(parseContext(repair).availablePictureSlots, [1]);
  assert.throws(() => repair.apply('{"refs":[],"pictures":[{"subject":0,"slots":[99]}]}'), /Picture assignment/);
});

test('malformed, duplicated, oversized and story-changing patches cannot be applied', () => {
  const repair = buildStoryboardSubjectCorrection(collision(), input);
  const patch = patchFor(repair);
  const duplicate = structuredClone(patch); duplicate.refs[1] = duplicate.refs[0];
  const invalidPatches = ['{', '{}', '[]', 'x'.repeat(80001), JSON.stringify({ ...patch, events: [] }), JSON.stringify(duplicate),
    JSON.stringify({ ...patch, refs: patch.refs.map((ref, index) => index === 0 ? { ...ref, description: 'Rewrite the story.' } : ref) }),
    JSON.stringify({ ...patch, refs: patch.refs.slice(1) })];
  for (const value of invalidPatches) assert.throws(() => repair.apply(value), { code: 'STORYBOARD_SUBJECT_CORRECTION_INVALID' });
});

test('repair freezes its source snapshot and does not offer a model call for an already valid plan', () => {
  assert.equal(buildStoryboardSubjectCorrection(robotPlan(), input), null);
  const data = collision(), repair = buildStoryboardSubjectCorrection(data, input);
  const oldWords = data.events[0].dialogue.words;
  data.events[0].dialogue.words = 'A later unrelated edit.';
  assert.equal(repair.apply(JSON.stringify(patchFor(repair))).events[0].dialogue.words, oldWords);
  assert.equal(buildStoryboardSubjectCorrection({ ...robotPlan(), units: [] }, input), null, 'Literal or unrelated shapes are not creative storyboard patches');
});

test('unused colliding keys can be rekeyed without an unnecessary model decision', () => {
  const data = robotPlan();
  data.subjects.push(subject('unused', 'Cloud', []), subject('unused', 'Tree', []));
  const repair = buildStoryboardSubjectCorrection(data, input);
  assert.equal(repair.requiresModel, false);
  const fixed = repair.apply('{"refs":[],"pictures":[]}');
  assert.deepEqual(fixed.subjects.map(row => row.key), ['subject_1', 'subject_2', 'subject_3']);
  assert.deepEqual(fixed.events[0].subjects, ['subject_1']);
});
