import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDialogueSpeakers } from '../speaker-format.mjs';

const h3 = body => `integrated_multimodal_description: ${body}\n\noverall_soundscape: Quiet room tone.\n\nnon_diegetic_music: N/A`;
const ref = (body, definitions = '<Subject 1> is Mira from <Picture 1>.') => `subject_definitions: ${definitions}\n\nsummary: [reference generation] A conversation.\n\nretention_analysis: <Subject 1>: fully_preserved - identity.\n\ndetailed_description: Naturalistic style. ${body}\n\noverall_soundscape: Quiet room tone.\n\nnon_diegetic_music: N/A`;
const d = words => `<d>[English] ${words}</d>`;
const input = { mode: 'reference', characterVoices: [{ name: 'Mira' }] };

test('assigns an ID to the explicit Subject speaking without changing dialogue or cues', () => {
  const text = ref(`[Shot 1] At 2.000 seconds, <Subject 1> quietly says, ${d('Ready?')}`);
  const result = normalizeDialogueSpeakers(text, input);
  assert.equal(result, text.replace('<Subject 1> quietly says', '<Subject 1> (S1) quietly says'));
  assert.equal(normalizeDialogueSpeakers(result, input), result);
});

test('reuses the same ID across shots and storyboard chunks', () => {
  const body = `[Shot 1] <Subject 1> says ${d('Hello.')} [Shot 2] At 00:03.000, <Subject 1> whispers ${d('Again.')}`;
  const text = `[shared]\nMira remains the same person.\n\n[chunk 1]\n${ref(body)}\n\n[chunk 2]\n${ref(body)}`;
  const result = normalizeDialogueSpeakers(text, input);
  assert.equal((result.match(/<Subject 1> \(S1\)/g) ?? []).length, 4);
  assert.equal(result.replaceAll(' (S1)', ''), text);
  assert.equal(normalizeDialogueSpeakers(result, input), result);
});

test('finds established IDs globally before numbering a missing occurrence', () => {
  const text = `[shared]\nPersistent identity.\n\n[chunk 1]\n${ref(`[Shot 1] <Subject 1> says ${d('First.')}`)}\n\n[chunk 2]\n${ref(`[Shot 1] <Subject 1> (S4) says ${d('Later.')}`)}`;
  const result = normalizeDialogueSpeakers(text, input);
  assert.equal(result, text.replace('<Subject 1> says', '<Subject 1> (S4) says'));
});

test('uses IDs defined with Subject identity and resolves the named alias', () => {
  const text = ref(`[Shot 1] Mira says ${d('Hello.')} [Shot 2] <Subject 1> asks ${d('Ready?')}`, '<Subject 1> (S3) is Mira from <Picture 1>.');
  const result = normalizeDialogueSpeakers(text, input);
  assert.ok(result.includes('Mira (S3) says'));
  assert.ok(result.includes('<Subject 1> (S3) asks'));
  assert.equal(result.replace('Mira (S3) says', 'Mira says').replace('<Subject 1> (S3) asks', '<Subject 1> asks'), text);
});

test('supports explicit named and ordinary descriptive vocal sources', () => {
  for (const name of ['Mira', 'The robot', 'A clay fox', 'Drake Morrison']) {
    const text = h3(`[Shot 1] ${name} says in an off-screen voiceover, ${d('Ready.')} while their lips remain closed.`);
    const result = normalizeDialogueSpeakers(text);
    assert.equal(result, text.replace(`${name} says`, `${name} (S1) says`), name);
    assert.equal(normalizeDialogueSpeakers(result), result);
  }
  const text = h3(`[Shot 1] Then Mira says ${d('Hello.')} Mira says ${d('Again.')}`);
  assert.equal((normalizeDialogueSpeakers(text).match(/Mira \(S1\)/g) ?? []).length, 2);
  const described = h3(`[Shot 1] The robot softly says ${d('Hello.')} The robot says ${d('Again.')}`);
  assert.equal(normalizeDialogueSpeakers(described), described.replaceAll('The robot', 'The robot (S1)'));
});

test('keeps distinct speakers separate and reserves existing IDs', () => {
  const text = h3(`[Shot 1] Mira says ${d('Hello.')} Kai (S1) answers ${d('Hi.')} Mira says ${d('Again.')} Ada says ${d('Last.')}`);
  const result = normalizeDialogueSpeakers(text);
  assert.equal((result.match(/Mira \(S2\)/g) ?? []).length, 2);
  assert.ok(result.includes('Kai (S1) answers'));
  assert.ok(result.includes('Ada (S3) says'));
});

test('clear Subject and declared-name dialogue labels do not need a speech verb', () => {
  const text = ref(`[Shot 1] <Subject 1>: ${d('Hello.')} Mira: ${d('Again.')}`);
  const result = normalizeDialogueSpeakers(text, input);
  assert.equal(result, text.replace('[Shot 1] <Subject 1>:', '[Shot 1] <Subject 1> (S1):').replace('Mira:', 'Mira (S1):'));
  assert.equal(normalizeDialogueSpeakers(result, input), result);
  const named = h3(`[Shot 1] Mira: ${d('Hello.')}`);
  assert.equal(normalizeDialogueSpeakers(named, input), named.replace('Mira:', 'Mira (S1):'));
  const unknown = h3(`[Shot 1] Someone: ${d('Hello.')}`);
  assert.equal(normalizeDialogueSpeakers(unknown), unknown);
});

test('does not borrow a completed earlier utterance or an explicitly silent source', () => {
  for (const body of [
    `[Shot 1] Mira says nothing. Kai turns away. ${d('Hello.')}`,
    `[Shot 1] Mira says nothing, ${d('Hello.')}`,
    `[Shot 1] Mira says "Goodbye." Kai gestures. ${d('Hello.')}`,
    `[Shot 1] Mira says "Goodbye." ${d('Hello.')}`,
    `[Shot 1] Mira says something; Kai gestures, ${d('Hello.')}`,
    `[Shot 1] Mira tells Kai to say ${d('Hello.')}`,
  ]) {
    const text = h3(body);
    assert.equal(normalizeDialogueSpeakers(text), text, body);
  }
  const current = h3(`[Shot 1] Mira says nothing. Kai says at 2.500 seconds, ${d('Hello.')}`);
  assert.equal(normalizeDialogueSpeakers(current), current.replace('Kai says', 'Kai (S1) says'));
});

test('names mentioned in environmental or ownership descriptions are not Subject aliases', () => {
  for (const definition of [
    '<Subject 1> (S4) is a room where Mira stands from <Picture 1>.',
    "<Subject 1> (S4) is Kai's robot beside Mira from <Picture 1>.",
    '<Subject 1> (S4) is a room with a cat named Mira from <Picture 1>.',
  ]) {
    const text = ref(`[Shot 1] Mira says ${d('Hello.')}`, definition);
    assert.equal(normalizeDialogueSpeakers(text, input), text.replace('Mira says', 'Mira (S1) says'));
  }
  for (const definition of ['<Subject 1> (S4) is a woman named Mira from <Picture 1>.', '<Subject 1> (S4), Mira, is from <Picture 1>.']) {
    const text = ref(`[Shot 1] Mira says ${d('Hello.')}`, definition);
    assert.equal(normalizeDialogueSpeakers(text, input), text.replace('Mira says', 'Mira (S4) says'));
  }
});

test('quoted names and IDs cannot establish speaker identity or consume IDs', () => {
  const text = h3(`[Shot 1] A sign reads "Mira (S9) says hello". Mira says ${d('Kai (S1) says nothing.')}`);
  assert.equal(normalizeDialogueSpeakers(text), text.replace('. Mira says', '. Mira (S1) says'));
  const absent = h3(`[Shot 1] A sign reads "Mira says". ${d('Hello.')}`);
  assert.equal(normalizeDialogueSpeakers(absent), absent);
});

test('does not relabel existing speakers, copied audio or explicit simultaneous speech', () => {
  for (const body of [`[Shot 1] Mira (S7) says ${d('Hello.')}`, `[Shot 1] <Audio 1> plays ${d('Hello.')}`,
    `[Shot 1] <Subject 1> says using <Audio 1>, ${d('Hello.')}`, `[Shot 1] Mira and Kai (S1,S2) say ${d('Hello.')}`]) {
    const text = ref(body);
    assert.equal(normalizeDialogueSpeakers(text, input), text);
  }
});

test('does not guess untagged pronouns, group speakers, listeners or conflicting identities', () => {
  const bodies = [
    `[Shot 1] <Subject 1> looks at <Subject 2>. She says ${d('Hello.')}`,
    `[Shot 1] <Subject 1> and <Subject 2> say ${d('Hello.')}`,
    `[Shot 1] <Subject 1> watches <Subject 2>. ${d('Hello.')}`,
    `[Shot 1] Mira says that Kai whispers ${d('Hello.')}`,
    `[Shot 1] Mira (S1) waits. Mira (S2) waits. Mira says ${d('Hello.')}`,
    `[Shot 1] Mira (S1) waits. Kai (S1) waits. Mira says ${d('Hello.')}`,
  ];
  for (const body of bodies) {
    const text = ref(body, '<Subject 1> is Mira from <Picture 1>.\n<Subject 2> is Kai from <Picture 2>.');
    assert.equal(normalizeDialogueSpeakers(text, { characterVoices: [{ name: 'Mira' }, { name: 'Kai' }] }), text, body);
  }
  const text = ref(`[Shot 1] <Subject 1> tells <Subject 2>, ${d('Hello.')}`, '<Subject 1> is Mira from <Picture 1>.\n<Subject 2> is Kai from <Picture 2>.');
  assert.equal(normalizeDialogueSpeakers(text, input), text.replace('<Subject 1> tells', '<Subject 1> (S1) tells'));
  const listener = text.replace('tells <Subject 2>', 'tells <Subject 2> (S2)');
  assert.equal(normalizeDialogueSpeakers(listener, input), listener.replace('<Subject 1> tells', '<Subject 1> (S1) tells'));
});

test('ambiguous aliases, malformed dialogue, silent mode and fenced output stay unchanged', () => {
  const ambiguous = ref(`[Shot 1] Mira says ${d('Hello.')}`, '<Subject 1> is Mira from <Picture 1>.\n<Subject 2> is Mira from <Picture 2>.');
  assert.equal(normalizeDialogueSpeakers(ambiguous, input), ambiguous);
  const normal = h3(`[Shot 1] Mira says ${d('Hello.')}`);
  for (const text of [normal.replace('</d>', ''), normal.replace('<d>', '<d><d>'), '```\n' + normal + '\n```']) assert.equal(normalizeDialogueSpeakers(text), text);
  assert.equal(normalizeDialogueSpeakers(normal, { audio: 'silent' }), normal);
});

test('insertion preserves CRLF and all bytes outside added IDs', () => {
  const text = ref(`[Shot 1] <Subject 1> says ${d('Hello — exactly!')}`).replaceAll('\n', '\r\n') + '\r\n';
  const result = normalizeDialogueSpeakers(text, input);
  assert.equal(result.replace(' (S1)', ''), text);
});
