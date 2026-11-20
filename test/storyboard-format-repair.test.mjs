import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStoryboardPlanResponse, normalizeStoryboardPlanFormat } from '../storyboard-format-repair.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';

test('complete JSON transport repairs preserve all text, including quoted commas and escaped quotes', () => {
  const expected = robotPlan();
  expected.events[0].dialogue.words = 'Keep ,] and ,} and "quoted,}" exactly. \\';
  const source = JSON.stringify({ plan: expected }, null, 2).replace(/\n\}/, ',\n}');
  const result = parseStoryboardPlanResponse(`\ufeff\`\`\`json\n${source}\n\`\`\``);
  assert.deepEqual(result.plan, expected);
  assert.equal(result.fixes.length, 4);
  assert.deepEqual(parseStoryboardPlanResponse(JSON.stringify({ storyboard: expected })).plan, expected);
  assert.deepEqual(parseStoryboardPlanResponse(JSON.stringify(expected)), { plan: expected, fixes: [] });
});

test('transport repair does not complete unfinished JSON, evaluate code, accept missing values, or discard extra response prose', () => {
  for (const source of ['{', '{"events":[1,', '[,]', '[1,,]', '{"events":undefined}', '{events: []}', '{"events":[NaN]}', 'Here is the plan:\n{}', '```json\n{}\n```\nAnything else', '```json\n{}']) {
    assert.throws(() => parseStoryboardPlanResponse(source), /incomplete or invalid JSON/, source);
  }
  assert.throws(() => parseStoryboardPlanResponse(null), /missing or too long/);
  assert.throws(() => parseStoryboardPlanResponse(' '.repeat(160001)), /missing or too long/);
  assert.deepEqual(parseStoryboardPlanResponse('{"plan":{},"extra":"keep"}').plan, { plan: {}, extra: 'keep' });
  assert.deepEqual(parseStoryboardPlanResponse('{"plan":[]}').plan, { plan: [] });
});

test('common scalar formatting repairs are immutable and reproduce the canonical plan', () => {
  const expected = robotPlan(), malformed = structuredClone(expected);
  malformed.subjects[0].name = '  Mira\n ';
  malformed.subjects[0].retention = ' Fully-Preserved ';
  malformed.chunks[0].subjects = 'mira';
  malformed.events[0].subjects = 'mira';
  malformed.events[0].start = '2.0';
  malformed.events[0].dialogue.language = ' [ English ] ';
  malformed.events[0].dialogue.voiceover = 'false';
  const before = structuredClone(malformed);
  const result = normalizeStoryboardPlanFormat(malformed);
  assert.deepEqual(result.plan, expected);
  assert.deepEqual(malformed, before);
  assert.equal(result.fixes.length, 7);
  assert.deepEqual(normalizeStoryboardPlanFormat(result.plan), { plan: expected, fixes: [] });
});

test('optional omissions get empty defaults without inventing action, dialogue, or reference sources', () => {
  const expected = robotPlan(), malformed = structuredClone(expected);
  delete malformed.shared_continuity; expected.shared_continuity = '';
  delete malformed.cuts;
  delete malformed.subjects[0].pictures; expected.subjects[0].pictures = [];
  delete malformed.events[0].end;
  delete malformed.events[0].continuation;
  delete malformed.events[0].action; expected.events[0].action = '';
  delete malformed.events[0].dialogue.delivery;
  delete malformed.events[0].dialogue.voiceover;
  delete malformed.events[1].dialogue; expected.events[1].dialogue = null;
  assert.deepEqual(normalizeStoryboardPlanFormat(malformed).plan, expected);
  const visual = robotPlan(1, { speech: false });
  delete visual.events[0].action;
  assert.equal(Object.hasOwn(normalizeStoryboardPlanFormat(visual).plan.events[0], 'action'), false, 'Missing required action remains a failure');
});

test('sorting restores global chronological order and keeps equal-time order without retiming', () => {
  const data = robotPlan(3, { speech: false });
  data.events[1].start = 2;
  data.events[0].action = 'First at the same time.';
  data.events[1].action = 'Second at the same time.';
  const expectedEvents = structuredClone(data.events);
  data.events = [data.events[2], data.events[0], data.events[1]];
  data.cuts = [{ time: '6.5', subjects: 'mira', description: 'A closer view.' }, { time: 3, subjects: ['mira'], description: 'A wider view.' }];
  const result = normalizeStoryboardPlanFormat(data);
  assert.deepEqual(result.plan.events, expectedEvents);
  assert.deepEqual(result.plan.cuts.map(cut => cut.time), [3, 6.5]);
  assert.deepEqual(result.plan.cuts[1].subjects, ['mira']);
  assert.ok(result.fixes.some(fix => /Ordered events/.test(fix)));
  assert.ok(result.fixes.some(fix => /Ordered cuts/.test(fix)));
});

test('unsafe time values, duplicate cut times and actual timing conflicts are never repaired', () => {
  const data = robotPlan();
  data.events[0].start = 'two seconds';
  data.events[0].end = 1;
  data.events[1].start = 'Infinity';
  data.cuts = [{ time: 5, subjects: [], description: 'One cut.' }, { time: 5, subjects: [], description: 'Another cut.' }];
  const result = normalizeStoryboardPlanFormat(data);
  assert.deepEqual(result.plan, data);
  assert.deepEqual(result.fixes, []);
  const finiteButInvalid = robotPlan(); finiteButInvalid.events[0].start = '-1'; finiteButInvalid.events[1].end = '99999';
  const normalized = normalizeStoryboardPlanFormat(finiteButInvalid).plan;
  assert.equal(normalized.events[0].start, -1);
  assert.equal(normalized.events[1].end, 99999);
});

test('only empty unknown fields are removed; substantive fields and invalid required values remain visible', () => {
  const data = robotPlan();
  data.extra = ''; data.notes = 'Do not lose this action.';
  data.chunks[0].optional = null; data.chunks[0].camera = { move: 'dolly' };
  data.subjects[0].extra = []; data.subjects[0].retention = 'approximately';
  data.events[0].unused = {}; data.events[0].dialogue.extra = '';
  data.events[0].dialogue.voiceover = 'yes';
  const result = normalizeStoryboardPlanFormat(data).plan;
  for (const [row, key] of [[result, 'extra'], [result.chunks[0], 'optional'], [result.subjects[0], 'extra'], [result.events[0], 'unused'], [result.events[0].dialogue, 'extra']]) assert.equal(Object.hasOwn(row, key), false);
  assert.equal(result.notes, data.notes);
  assert.deepEqual(result.chunks[0].camera, data.chunks[0].camera);
  assert.equal(result.subjects[0].retention, 'approximately');
  assert.equal(result.events[0].dialogue.voiceover, 'yes');
});

test('recognized redundant prefixes are removed without touching spoken words or quoted visible content', () => {
  const data = robotPlan(), expected = structuredClone(data);
  data.chunks[0].opening = `[Shot 2] ${data.chunks[0].opening}`;
  data.chunks[0].summary = `summary: ${data.chunks[0].summary}`;
  data.chunks[0].soundscape = `overall_soundscape: ${data.chunks[0].soundscape}`;
  data.chunks[0].music = `non_diegetic_music: ${data.chunks[0].music}`;
  data.events[0].action = `[Shot 1] ${data.events[0].action}`;
  data.events[0].dialogue.words = 'summary: [Shot 3] At 4 seconds, say "Ready."';
  expected.events[0].dialogue.words = data.events[0].dialogue.words;
  data.chunks[1].opening = '"summary: [Shot 4]" is printed on the wall.';
  expected.chunks[1].opening = data.chunks[1].opening;
  data.events[1].action = 'At 3 seconds, Mira waves.';
  expected.events[1].action = data.events[1].action;
  assert.deepEqual(normalizeStoryboardPlanFormat(data).plan, expected);
  const labelOnly = robotPlan(); labelOnly.chunks[0].summary = 'summary:';
  assert.equal(normalizeStoryboardPlanFormat(labelOnly).plan.chunks[0].summary, 'summary:');
});

test('missing required structures, malformed rows, and conflicting identities are preserved for validation', () => {
  const data = { subjects: [null, { name: 'Mira', key: 'x', pictures: [], retention: 'fully_preserved' }, { name: 'Mira', key: 'y', pictures: [], retention: 'fully_preserved' }], chunks: null, events: [null] };
  const normalized = normalizeStoryboardPlanFormat(data).plan;
  assert.equal(normalized.chunks, null);
  assert.deepEqual(normalized.events, [null]);
  assert.equal(normalized.subjects.length, 3);
  assert.equal(normalized.subjects[1].name, normalized.subjects[2].name);
  assert.equal(Object.hasOwn(normalized.subjects[1], 'description'), false);
});
