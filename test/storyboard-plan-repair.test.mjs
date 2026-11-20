import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStoryboardPlanSubjects, storyboardPictureSlots } from '../storyboard-plan-repair.mjs';
import { compileStoryboardGeneration } from '../storyboard-generation.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

const raw = { outputFormat: 'storyboard', prompt: 'Mira stands by a door and says Ready. Then Mira says Still ready.',
  assets: [{ id: 'mira', type: 'picture', description: 'Mira, the small red robot.' }],
  storyboard: { secondsPerChunk: 10, chunkCount: 2 } };
const slots = new Set([1]);
const normalize = data => normalizeStoryboardPlanSubjects(data, slots);
const compile = data => compileStoryboardGeneration(JSON.stringify(data), raw);
function useKey(data, key) {
  data.subjects[0].key = key;
  for (const chunk of data.chunks) chunk.subjects = [key];
  for (const event of data.events) { event.subjects = [key]; event.dialogue.speaker = key; }
  data.cuts = [{ time: 5, subjects: [key], description: 'A close view of the same robot.' }];
  return data;
}

test('clean plans remain byte-equivalent and normalization does not mutate its input', () => {
  const data = robotPlan(), before = JSON.stringify(data);
  const { plan, fixes, issues } = normalize(data);
  assert.deepEqual(plan, data);
  assert.notEqual(plan, data);
  assert.deepEqual(fixes, []);
  assert.deepEqual(issues, []);
  assert.equal(JSON.stringify(data), before);
  assert.equal(compile(plan), compile(data));
});

test('multiline and URL identifiers are safely replaced at all structured reference sites', () => {
  for (const key of ['mira\nrobot', ' mira\t ', 'https://www.youtube.com/watch?v=ZXsRAxXWXqg', '<Subject 1>', '']) {
    const data = useKey(robotPlan(), key), before = JSON.stringify(data);
    const { plan, fixes, issues } = normalize(data);
    assert.match(plan.subjects[0].key, /^subject_\d+$/);
    assert.ok(fixes.length > 0);
    assert.deepEqual(issues, []);
    for (const item of [...plan.chunks, ...plan.events, ...plan.cuts]) assert.deepEqual(item.subjects, [plan.subjects[0].key]);
    for (let i = 0; i < plan.events.length; i++) {
      assert.equal(plan.events[i].dialogue.speaker, plan.subjects[0].key);
      assert.equal(plan.events[i].dialogue.words, data.events[i].dialogue.words);
      assert.equal(plan.events[i].start, data.events[i].start);
      assert.equal(plan.events[i].action, data.events[i].action);
    }
    assert.equal(JSON.stringify(data), before);
    assert.equal(compile(plan), compile(useKey(robotPlan(), 'mira')));
    assert.deepEqual(normalize(plan).fixes, [], 'Normalization is idempotent');
  }
});

test('a unique whitespace spelling resolves without changing the character identity or prose', () => {
  const data = useKey(robotPlan(), ' red\nrobot ');
  data.events[0].subjects = ['red robot'];
  data.events[0].dialogue.speaker = '\tred robot\n';
  const { plan, issues } = normalize(data);
  assert.equal(plan.events[0].dialogue.speaker, plan.subjects[0].key);
  assert.deepEqual(plan.events[0].subjects, [plan.subjects[0].key]);
  assert.equal(plan.subjects[0].name, data.subjects[0].name);
  assert.deepEqual(issues, []);
});

test('repeated identical definitions under one key merge and repeated reference entries collapse', () => {
  const data = robotPlan();
  data.subjects.push(structuredClone(data.subjects[0]));
  for (const chunk of data.chunks) chunk.subjects.push('mira');
  for (const event of data.events) event.subjects.push('mira');
  const { plan, fixes, issues } = normalize(data);
  assert.equal(plan.subjects.length, 1);
  assert.ok(fixes.some(fix => fix.includes('Merged repeated identical')));
  assert.deepEqual(issues, []);
  assert.equal(compile(plan), compile(robotPlan()));
});

test('distinct keys are never merged merely because their other metadata matches', () => {
  const data = robotPlan();
  data.subjects.push({ ...structuredClone(data.subjects[0]), key: 'second_robot' });
  data.events[1].subjects = ['second_robot'];
  data.events[1].dialogue.speaker = 'second_robot';
  const { plan } = normalize(data);
  assert.equal(plan.subjects.length, 2);
  assert.equal(plan.events[1].dialogue.speaker, 'second_robot');
  assert.throws(() => compile(plan), /Subject names must be unique/);
});

test('conflicting duplicate keys remain unresolved without assigning their dialogue to either subject', () => {
  const data = useKey(robotPlan(), ' robot\nkey ');
  data.subjects.push({ ...structuredClone(data.subjects[0]), name: 'Kit', description: 'A blue robot.' });
  data.events[0].subjects = [' robot\nkey ', ' robot\nkey '];
  const { plan, issues } = normalize(data);
  assert.equal(plan.subjects.length, 2);
  assert.deepEqual(plan.subjects.map(subject => subject.key), [' robot\nkey ', ' robot\nkey ']);
  assert.deepEqual(plan.events[0].subjects, data.events[0].subjects);
  assert.equal(plan.events[0].dialogue.speaker, data.events[0].dialogue.speaker);
  assert.ok(issues.some(issue => issue.kind === 'ambiguous_subject_key'));
  assert.throws(() => compile(plan), /Subject keys must be unique single-line text/);
});

test('different raw keys that collapse to the same whitespace spelling stay distinct', () => {
  const data = robotPlan();
  data.subjects.push({ ...structuredClone(data.subjects[0]), key: ' mira ', name: 'Kit', description: 'A blue robot.' });
  data.events[1].subjects = [' mira '];
  data.events[1].dialogue.speaker = ' mira ';
  data.events[0].subjects.push('\tmira');
  const { plan, issues } = normalize(data);
  assert.equal(plan.subjects[0].key, 'mira');
  assert.notEqual(plan.subjects[1].key, 'mira');
  assert.equal(plan.events[1].dialogue.speaker, plan.subjects[1].key);
  assert.deepEqual(plan.events[0].subjects, ['mira', '\tmira']);
  assert.ok(issues.some(issue => issue.kind === 'unknown_subject_reference'));
});

test('new identifiers cannot accidentally legitimize a formerly unknown reference', () => {
  const data = useKey(robotPlan(), 'robot\nkey');
  data.events[0].subjects.push('subject_1');
  const { plan, issues } = normalize(data);
  assert.equal(plan.subjects[0].key, 'subject_2');
  assert.deepEqual(plan.events[0].subjects, ['subject_2', 'subject_1']);
  assert.ok(issues.some(issue => issue.kind === 'unknown_subject_reference'));
  assert.throws(() => compile(plan), /unknown or duplicate subject key/);
});

test('numeric Picture strings and repeated slots normalize without dropping unavailable slots', () => {
  const data = robotPlan();
  data.subjects[0].pictures = ['1', 1, '1'];
  const valid = normalize(data);
  assert.deepEqual(valid.plan.subjects[0].pictures, [1]);
  assert.deepEqual(valid.issues, []);
  assert.equal(compile(valid.plan), compile(robotPlan()));
  data.subjects[0].pictures = ['1', 2, 2, '9', 'banana', '01', 0, -1];
  const invalid = normalize(data);
  assert.deepEqual(invalid.plan.subjects[0].pictures, [1, 2, 9, 'banana', '01', 0, -1]);
  assert.ok(invalid.issues.some(issue => issue.kind === 'invalid_picture_slot'));
  assert.throws(() => compile(invalid.plan), /missing, duplicate or invalid Picture slot/);
});

test('unrelated invalid structure, extra fields, prose and timing remain available to strict validation', () => {
  for (const data of [null, [], 'bad', { subjects: null }, { subjects: [null, 1, []], chunks: null }]) {
    assert.deepEqual(normalize(data).plan, data);
  }
  const data = robotPlan();
  data.subjects[0].extra = 'Must not disappear';
  data.events[0].start = -1;
  data.events[0].dialogue.words = 'Exact\nquoted wording';
  const { plan } = normalize(data);
  assert.deepEqual(plan, data);
  assert.throws(() => compile(plan), /missing or extra fields/);
});

test('structured asset numbering is authoritative even when descriptions mention other Picture slots', () => {
  const assets = [
    { type: 'audio', description: 'Picture 99 is mentioned in speech.' },
    { type: 'picture', description: 'Compare to Picture 8, which is not supplied.' },
    { type: 'video', description: 'A clip.' },
    { type: 'picture', description: 'The second actual picture.' },
  ];
  assert.deepEqual([...storyboardPictureSlots({ assets, referenceNotes: 'Picture 7' })], [1, 2]);
  assert.deepEqual([...storyboardPictureSlots({ assets: [], referenceNotes: 'Picture 7' })], []);
  assert.deepEqual([...storyboardPictureSlots({ referenceNotes: 'Picture 2 — robot.\nImage 4 — room.' })], [2, 4]);
});
