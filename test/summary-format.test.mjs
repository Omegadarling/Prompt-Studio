import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSummaryPrefixes } from '../summary-format.mjs';
import { normalizeInput, validateOutput } from '../prompting.mjs';

const input = { mode: 'reference', prompt: 'A small red robot opens a green door.', music: 'none', timing: 'natural',
  assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }] };
const prose = '<Subject 1> opens a green door.';
const output = summary => `subject_definitions: <Subject 1> is the small red robot from <Picture 1>.\n\nsummary: ${summary}\n\nretention_analysis: <Subject 1> (appears in [Shot 1]): fully_preserved - robot identity is retained.\n\ndetailed_description: The visual style follows the reference. [Shot 1] <Subject 1> opens the green door.\n\noverall_soundscape: The hinge creaks.\n\nnon_diegetic_music: N/A`;
const prefixError = 'summary must begin with a task label in square brackets, for example [reference generation]. Use only the official task types, each once, joined with " + ": keyframe completion, reference generation, video editing, video continuation, audio reuse, audio reference.';

test('missing picture-reference summary prefix is inserted without rewriting prose', () => {
  const original = output(prose);
  const result = normalizeSummaryPrefixes(original, input);
  assert.equal(result, output(`[reference generation] ${prose}`));
  assert.ok(validateOutput(original, normalizeInput(input)).errors.includes(prefixError));
  assert.ok(!validateOutput(result, normalizeInput(input)).errors.includes(prefixError));
  assert.equal(normalizeSummaryPrefixes(result, input), result);
});

test('official task names, duplicates and common delimiters normalize mechanically', () => {
  for (const prefix of ['[Reference Generation + reference generation]', '[reference_generation]', '[reference-to-video]', '[image reference]',
    '[ REFERENCE GENERATION, reference generation ]', '[reference generation / reference generation]', '[reference generation; reference generation]',
    '[reference generation & reference generation]', '[reference generation and reference generation]', '[Reference generation][reference generation]']) {
    assert.equal(normalizeSummaryPrefixes(output(`${prefix} ${prose}`), input), output(`[reference generation] ${prose}`), prefix);
  }
});

test('existing genuine task combinations retain their meaning and valid bytes', () => {
  const tasks = '[video editing + reference generation + audio reuse]';
  const summary = `${tasks} The target video is an edited version of <Video 1>. ${prose}`;
  const original = output(summary).replaceAll('\n', '\r\n');
  assert.equal(normalizeSummaryPrefixes(original, input), original);
  const malformed = output(`[Video Editing, AUDIO REUSE; video editing] The target video is an edited version of <Video 1>. ${prose}`);
  assert.equal(normalizeSummaryPrefixes(malformed, input), output(`[video editing + audio reuse] The target video is an edited version of <Video 1>. ${prose}`));
  assert.equal(normalizeSummaryPrefixes(output(`Reference generation: ${prose}`), input), output(`[reference generation] ${prose}`));
  const compact = output(`[reference generation+audio reference] ${prose}`);
  assert.ok(validateOutput(compact, normalizeInput(input)).errors.includes(prefixError));
  assert.equal(normalizeSummaryPrefixes(compact, input), output(`[reference generation + audio reference] ${prose}`));
  for (const accepted of [`[reference generation]${prose}`, `[reference generation + audio reference]\n\t${prose}`, `[reference generation][reference generation] ${prose}`]) {
    const value = output(accepted);
    assert.ok(!validateOutput(value, normalizeInput(input)).errors.includes(prefixError));
    assert.equal(normalizeSummaryPrefixes(value, input), value);
  }
});

test('multiline summary whitespace and surrounding bytes remain intact', () => {
  const original = output(prose).replace('summary: ', 'summary:\r\n  ').replaceAll('\n\n', '\r\n\r\n') + '\r\n';
  assert.equal(normalizeSummaryPrefixes(original, input), original.replace(prose, `[reference generation] ${prose}`));
});

test('every canonical storyboard chunk receives its own prefix and shared text stays untouched', () => {
  const job = { ...input, outputFormat: 'storyboard', storyboard: { chunkCount: 2 } };
  const shared = '[shared]\r\nKeep the robot consistent.\r\n\r\n';
  const original = shared + '[chunk 1]\r\n' + output(prose) + '\n\n[chunk 2]\n' + output(`[REFERENCE_GENERATION] ${prose}`);
  const expected = shared + '[chunk 1]\r\n' + output(`[reference generation] ${prose}`) + '\n\n[chunk 2]\n' + output(`[reference generation] ${prose}`);
  assert.equal(normalizeSummaryPrefixes(original, job), expected);
  assert.equal(normalizeSummaryPrefixes(expected, job), expected);
});

test('unknown task labels and ambiguous mixed-media roles are not guessed', () => {
  for (const summary of [`[storyboard adventure] ${prose}`, `[reference generation + mysterious task] ${prose}`, `[reference generation] [unknown task] ${prose}`,
    `[reference generation ${prose}`, `[Reference Generation] [unclosed ${prose}`]) {
    const original = output(summary);
    assert.equal(normalizeSummaryPrefixes(original, input), original);
  }
  const mixed = { ...input, assets: [...input.assets, { id: 'clip', type: 'video', description: 'A sample video.' }] };
  const original = output(prose).replace('from <Picture 1>', 'from <Picture 1> and <Video 1>');
  assert.equal(normalizeSummaryPrefixes(original, mixed), original);
  assert.equal(normalizeSummaryPrefixes(output(prose).replace('<Picture 1>', '<Picture 9>'), input), output(prose).replace('<Picture 1>', '<Picture 9>'));
});

test('explicit frame-anchor and media task roles support missing prefixes without guessing', () => {
  const anchored = { ...input, assets: [{ ...input.assets[0], description: 'Used as the first frame of the target video.' }] };
  assert.equal(normalizeSummaryPrefixes(output(prose), anchored), output(`[keyframe completion] ${prose}`));
  const voice = { ...input, assets: [...input.assets, { id: 'voice', type: 'audio', description: 'Voice-timbre reference for the robot.' }] };
  const soundOutput = output(prose).replace('from <Picture 1>', 'from <Picture 1>, with voice from <Audio 1>');
  assert.equal(normalizeSummaryPrefixes(soundOutput, voice), soundOutput.replace(`summary: ${prose}`, `summary: [reference generation + audio reference] ${prose}`));
  const editing = { ...input, assets: [{ id: 'clip', type: 'video', description: 'A source video.' }] };
  const editSummary = 'The target video is an edited version of <Video 1>. A green door replaces the red door.';
  const editOutput = output(editSummary).replace('<Picture 1>', '<Video 1>');
  assert.equal(normalizeSummaryPrefixes(editOutput, editing), editOutput.replace(`summary: ${editSummary}`, `summary: [video editing] ${editSummary}`));
  const continued = { ...editing, assets: [{ ...editing.assets[0], description: 'Video continuation: extend this source clip.' }] };
  assert.equal(normalizeSummaryPrefixes(output(prose).replace('<Picture 1>', '<Video 1>'), continued), output(`[video continuation] ${prose}`).replace('<Picture 1>', '<Video 1>'));
});

test('legacy picture notes work and ambiguous frame descriptions stay unmodified', () => {
  const legacy = { ...input, assets: undefined, referenceNotes: 'Image1: Small red robot identity.' };
  assert.equal(normalizeSummaryPrefixes(output(prose), legacy), output(`[reference generation] ${prose}`));
  const ambiguous = { ...input, assets: [{ ...input.assets[0], description: 'Robot seen in the last frame.' }] };
  assert.equal(normalizeSummaryPrefixes(output(prose), ambiguous), output(prose));
  assert.equal(normalizeSummaryPrefixes(output(prose), { ...input, prompt: 'Use Picture 1 as the first frame.' }), output(prose));
  assert.equal(normalizeSummaryPrefixes(output(prose), { ...input, assets: [{ ...input.assets[0], description: 'Video editing: modify this picture.' }] }), output(prose));
});

test('declared task metadata must fit its source media and the storyboard contract', () => {
  const story = '[shared]\nKeep the robot consistent.\n\n[chunk 1]\n' + output(prose);
  for (const description of ['Keyframe completion: first frame from this image.', '[keyframe completion + reference generation]: use the image.', 'Audio reuse: use this source.']) {
    const job = { ...input, outputFormat: 'storyboard', storyboard: { chunkCount: 1 }, assets: [{ ...input.assets[0], description }] };
    assert.equal(normalizeSummaryPrefixes(story, job), story, description);
  }
  for (const type of ['audio', 'video']) {
    for (const description of ['Keyframe completion: use this source.', ...(type === 'audio' ? ['Video editing: change this source.', 'Video continuation: extend this source.'] : [])]) {
      const job = { ...input, assets: [{ id: 'source', type, description }] };
      const value = output(prose).replace('<Picture 1>', `<${type[0].toUpperCase() + type.slice(1)} 1>`);
      assert.equal(normalizeSummaryPrefixes(value, job), value, `${type}: ${description}`);
    }
  }
});

test('wrong modes and malformed or ambiguous sections remain unchanged', () => {
  const malformed = [output(prose) + '\nsummary: Duplicate.', output(prose).replace('summary:', 'Summary:'),
    output(prose).replace('retention_analysis:', 'unexpected_field:'), '```\n' + output(prose) + '\n```', output('')];
  for (const value of malformed) assert.equal(normalizeSummaryPrefixes(value, input), value);
  assert.equal(normalizeSummaryPrefixes(output(prose), { ...input, mode: 't2v' }), output(prose));
  const story = '[shared]\nIdentity.\n\n[chunk 2]\n' + output(prose);
  assert.equal(normalizeSummaryPrefixes(story, { ...input, outputFormat: 'storyboard', storyboard: { chunkCount: 1 } }), story);
  const unexpectedHeading = story.replace('[chunk 2]', '[chunk 1]') + '\n[at 10 seconds]\nA misplaced event.';
  assert.equal(normalizeSummaryPrefixes(unexpectedHeading, { ...input, outputFormat: 'storyboard', storyboard: { chunkCount: 1 } }), unexpectedHeading);
});

test('a storyboard corrects an unrecognized label, because its task type is fixed by the workflow', () => {
  const job = { ...input, outputFormat: 'storyboard', storyboard: { chunkCount: 1 } };
  const story = summary => '[shared]\nKeep the robot consistent.\n\n[chunk 1]\n' + output(summary);
  const fixed = story(`[reference generation] ${prose}`);
  // Attempts at a task label are replaced.
  for (const label of ['[storyboard]', '[Reference]', '[reference generation + mysterious task]', '[image-to-video generation]', '[Chunk 1 summary]:', '[storyboard continuation] -', '[ref_gen]']) {
    assert.equal(normalizeSummaryPrefixes(story(`${label} ${prose}`), job), fixed, label);
  }
  // A bracket that is part of the sentence stays, behind the label.
  for (const opening of ['[Shot 1]', '[Mira]', `[${'A very long bracketed aside that is clearly a sentence and not a label at all, really'}]`]) {
    assert.equal(normalizeSummaryPrefixes(story(`${opening} ${prose}`), job), story(`[reference generation] ${opening} ${prose}`), opening);
  }
  assert.equal(normalizeSummaryPrefixes(story(`[Reference Generation] [Shot 1] ${prose}`), job), story(`[reference generation] [Shot 1] ${prose}`));
  assert.equal(normalizeSummaryPrefixes(fixed, job), fixed, 'A correct label is left byte for byte');
  assert.equal(normalizeSummaryPrefixes(story(`[video continuation] ${prose}`), job), story(`[video continuation] ${prose}`), 'A valid official label is the author\'s choice');
  // Still not guessed: an unclosed bracket, or assets that declare a conflicting role.
  assert.equal(normalizeSummaryPrefixes(story(`[storyboard ${prose}`), job), story(`[storyboard ${prose}`));
  const declared = { ...job, assets: [{ ...input.assets[0], description: 'Keyframe completion: first frame from this image.' }] };
  assert.equal(normalizeSummaryPrefixes(story(`[storyboard] ${prose}`), declared), story(`[storyboard] ${prose}`));
  // An ordinary full-reference prompt keeps an unknown label for review.
  assert.equal(normalizeSummaryPrefixes(output(`[storyboard] ${prose}`), input), output(`[storyboard] ${prose}`));
});
