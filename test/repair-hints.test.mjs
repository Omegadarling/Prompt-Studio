import test from 'node:test';
import assert from 'node:assert/strict';
import { fixHints } from '../repair-hints.mjs';
import { validateOutput } from '../prompting.mjs';
import { validateStoryboard, normalizeJob, combineStoryboardText } from '../storyboard.mjs';

const story = { outputFormat: 'storyboard' };

test('each issue gets one concrete instruction, in order, without repeats and without its chunk prefix mattering', () => {
  const issues = ['Chunk 2: The main description must contain [Shot 1].', 'Chunk 3: The main description must contain [Shot 1].',
    'Chunk 2: A dialogue block has no preceding speaker ID or referenced audio source in its shot.', 'An issue this table has never heard of.', null, 42];
  const hints = fixHints(issues, story);
  assert.equal(hints.length, 2);
  assert.match(hints[0], /^Insert the literal marker \[Shot 1\]/);
  assert.match(hints[1], /<Subject 1> \(S1\) says, <d>\[English\] Ready\.<\/d>/);
  assert.deepEqual(fixHints([], story), []);
  assert.deepEqual(fixHints(['Something unknown.']), []);
  assert.ok(fixHints(Array.from({ length: 40 }, (_, index) => `Event time cue “At ${index}.000 seconds” must fall within the 5-second duration.`)).length === 1);
});

test('instructions adapt to the output format and quote the numbers the check reported', () => {
  const label = 'summary must begin with a task label in square brackets, for example [reference generation]. Use only the official task types, each once, joined with " + ": keyframe completion, reference generation, video editing, video continuation, audio reuse, audio reference.';
  assert.match(fixHints([`Chunk 1: ${label}`], story)[0], /^Start the summary field with exactly \[reference generation\] followed by a space/);
  assert.match(fixHints([label], { mode: 'reference' })[0], /one bracketed task label that matches how the references are really used/);
  assert.match(fixHints(['Chunk 4: a new action starts in the discarded overlap; use local times at or after 0.917 seconds.'], story)[0], /below 0\.917 to 0\.917 or later/);
  assert.match(fixHints(['<Subject 1> needs an official visual retention marker followed by \' - \' and an explanation.'])[0], /fully_preserved, partially_preserved, attribute_transfer, weak_reference/);
  assert.match(fixHints(['<Audio 1> needs an official audio retention marker followed by \' - \' and an explanation.'])[0], /fully_copy, partially_copy, reference, weak_reference/);
});

test('the messages the real checks produce all have an instruction', () => {
  // Deliberately broken drafts: every error the validators report for them must be explained.
  const reference = { mode: 'reference', prompt: 'Mira says <d>[English] Ready.</d> No music.', music: 'none', exactText: 'Ready.',
    assets: [{ id: 'mira', type: 'picture', description: 'Mira, the small red robot.' }] };
  const drafts = [
    'subject_definitions: <Subject 1> is Mira from <Picture 1>.\n<Subject 1> again.\n\nsummary: Mira speaks.\n\nretention_analysis: <Subject 1> (appears in [Shot 2]) (S1): mostly_kept\n<Picture 7>: fully_preserved - kept.\n\ndetailed_description: [Shot 1] At 1.000 seconds, <Subject 2> says <d>Hello.</d> At 99.000 seconds, Image1 waves. [Shot 3] the door.\n\noverall_soundscape: N/A\n\nnon_diegetic_music: Piano.',
    '```\nNote: here is the prompt.\n# Heading\nsummary: [reference generation] <Subject 1> waits.\n\nextra_field: nope\n```',
  ];
  for (const draft of drafts) {
    const { errors } = validateOutput(draft, reference);
    assert.ok(errors.length >= 5, 'The fixture should trip many checks');
    for (const error of errors) assert.equal(fixHints([error], reference).length, 1, `No instruction for: ${error}`);
  }
  const base = { prompt: 'A fox waits in complete silence.', mode: 'i2v', referenceNotes: 'Picture 1: a fox.' };
  const baseDraft = 'integrated_multimodal_description: A style note. [Shot 2] <Subject 1> and <Picture 3> wait. [Shot 4] the end <scenetrans>.\n\noverall_soundscape: Wind <d>[English] hi</d>.\n\nnon_diegetic_music: Strings.';
  for (const error of validateOutput(baseDraft, base).errors) assert.equal(fixHints([error], base).length, 1, `No instruction for: ${error}`);

  const job = normalizeJob({ outputFormat: 'storyboard', prompt: 'A small red robot opens a green door. No music.', music: 'none', exactText: 'Open sesame',
    storyboard: { secondsPerChunk: 10, chunkCount: 2 }, assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }] });
  const chunk = (index, from) => `[chunk ${index}]\nsubject_definitions: <Subject 1> is the robot ${index} from <Picture 1>.\n\nsummary: [reference generation] <Subject 1> opens a door.\n\nretention_analysis: <Subject 1> (appears in [Shot 1]): fully_preserved - kept.\n\ndetailed_description: Plain style. [Shot 1] <Subject 1> waits. From ${from} to 8.000 seconds, the door opens.\n\noverall_soundscape: A creak.\n\nnon_diegetic_music: N/A`;
  const script = combineStoryboardText({ shared_continuity: 'A robot. At 2.000 seconds it waves.', script: `${chunk(1, '1.000')}\n\n${chunk(2, '0.100')}` });
  const checked = validateStoryboard(script, job);
  assert.ok(checked.errors.length >= 3);
  for (const message of [...checked.errors, ...checked.warnings]) assert.equal(fixHints([message], job).length, 1, `No instruction for: ${message}`);
  assert.equal(fixHints(['Use [shared] once, then exactly the selected [chunk 1] through [chunk N] sections in order.'], job).length, 1);
});
