import test from 'node:test';
import assert from 'node:assert/strict';
import { repair, LOCAL_REPAIR_BUDGET_MS, CLOUD_REPAIR_BUDGET_MS } from '../repair.mjs';
import { combineStoryboardText, validateStoryboard, normalizeJob } from '../storyboard.mjs';

// Long enough that one reply could not comfortably carry the whole script.
const filler = ' The amber light catches the brass edge as dust drifts slowly through the workshop air.';
const fields = ({ shot = true, music = 'N/A', pad = 14, definitions = '<Subject 1> is the small red robot from <Picture 1>.',
  retention = '<Subject 1> (appears in [Shot 1]): fully_preserved - robot identity is retained.', actor = '<Subject 1>', summary = 'summary: ' } = {}) =>
  `subject_definitions: ${definitions}\n\n${summary}[reference generation] <Subject 1> opens a green door.\n\nretention_analysis: ${retention}\n\ndetailed_description: The visual style follows the reference. ${shot ? '[Shot 1] ' : ''}${actor}, the small red robot, stands beside the green door. From 1.000 to 8.000 seconds, the robot opens the door.${filler.repeat(pad)}\n\noverall_soundscape: The hinge creaks.\n\nnon_diegetic_music: ${music}`;
const chunk = (index, options) => `[chunk ${index}]\n${fields(options)}`;
const shared = 'Keep the same red robot and green door throughout.';
const story = (chunks, extra = {}) => ({ outputFormat: 'storyboard', prompt: 'A small red robot opens a green door. No music.',
  storyboard: { secondsPerChunk: 10, chunkCount: chunks.length }, music: 'none',
  assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }],
  storyboardInputs: { shared_continuity: shared, script: chunks.join('\n\n') }, ...extra });
const broken = { shot: false };

// Replies are chosen from the part the request names, like a real model.
function scripted(reply, kind = 'ollama') {
  const calls = [];
  return { calls, settings: { kind }, async complete(messages, context) {
    const request = JSON.parse(messages.at(-1).content);
    const part = request.task.match(/ONLY \[chunk ([1-8])\]/)?.[1];
    const call = { messages, context, request, chunk: part ? Number(part) : null,
      part: part ? `chunk ${part}` : /ONLY the shared continuity/.test(request.task) ? 'shared' : 'whole' };
    calls.push(call);
    const value = await reply(call, calls.length);
    return typeof value === 'string' ? { text: value, provider: 'Synthetic', model: 'synthetic/parts', usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } } : value;
  } };
}

test('a long storyboard is repaired one chunk at a time, and only where issues were found', async () => {
  const request = story([chunk(1), chunk(2, broken), chunk(3), chunk(4, broken)]);
  const events = [];
  const provider = scripted(() => fields());
  const result = await repair(request, provider, { now: () => 5000, onProgress: event => events.push(event) });
  assert.deepEqual(provider.calls.map(call => call.part), ['chunk 2', 'chunk 4']);
  for (const call of provider.calls) {
    assert.equal(call.context.task, 'repair');
    assert.equal(call.context.mode, 'reference', 'One chunk is one six-field reference prompt');
    assert.equal(call.context.outputFormat, undefined, 'The whole-storyboard transport is not requested for one chunk');
    assert.equal(call.context.replyKind, undefined);
    assert.equal(call.context.timeoutMs, LOCAL_REPAIR_BUDGET_MS);
    assert.ok(call.request.validationIssues.errors.length);
    assert.ok(call.request.validationIssues.errors.every(error => error.startsWith(`Chunk ${call.chunk}: `)), 'Another chunk\'s issues are not sent');
    assert.match(call.request.task, /local 0\.917 through 10\.125 seconds/);
    assert.match(call.messages[0].content, /return exactly that part/);
  }
  assert.match(provider.calls[1].messages[2].content, /\[chunk 2\][\s\S]*?\[Shot 1\][\s\S]*?\[chunk 3\]/, 'Later requests see the fixes already applied');
  assert.deepEqual(result.validation.errors, []);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' });
  const original = request.storyboardInputs.script, repaired = result.storyboardInputs.script;
  assert.equal(repaired, original.replaceAll('reference. <Subject 1>', 'reference. [Shot 1] <Subject 1>'), 'Only the missing shot labels changed');
  assert.equal(result.storyboardInputs.shared_continuity, shared);
  assert.deepEqual(result.usage, { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240 });
  assert.equal(result.model, 'synthetic/parts');
  assert.deepEqual(events.map(event => event.label), ['Fixing chunk 2 (part 1 of 2)', 'Fixing chunk 4 (part 2 of 2)']);
  assert.ok(events.every(event => typeof event.stage === 'string' && typeof event.detail === 'string'));
  assert.match(events[1].detail, /^1 part fixed so far/);
});

test('one failed, malformed or regressing part does not discard the fixes for the others', async () => {
  const request = story([chunk(1, broken), chunk(2, broken), chunk(3, broken), chunk(4, broken)]);
  const provider = scripted(call => {
    if (call.chunk === 2) throw Object.assign(new Error('Ollama reached its reply limit before finishing the prompt. This request allowed up to 12,288 reply tokens. Your input and previous result are unchanged. No automatic retry was sent.'), { code: 'OLLAMA_OUTPUT_LIMIT' });
    if (call.chunk === 3) return 'I am sorry, but I cannot help with that chunk.';
    if (call.chunk === 4) return fields({ music: 'Bright piano music.' });
    return fields();
  });
  const result = await repair(request, provider);
  assert.deepEqual(provider.calls.map(call => call.part), ['chunk 1', 'chunk 2', 'chunk 3', 'chunk 3', 'chunk 4'],
    'The unusable reply gets one follow-up with the format spelled out; the failed transport reply is never re-sent');
  assert.match(provider.calls[3].request.task, /A previous reply for this part was not applied because it was incomplete or not in the required format\. Answer in plain text with one paragraph per field/);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted', partial: true, notes: [
    'Chunk 2 was left as it was: Ollama reached its reply limit before finishing the prompt.',
    "Chunk 3 was left as it was after two attempts: the model's reply was incomplete or not in the required format.",
    "Chunk 4 was only partly fixed: the model's other changes would break a protected rule: The selected sound settings or brief require non_diegetic_music: N/A.",
  ] });
  const expected = [chunk(1), chunk(2, broken), chunk(3, broken), chunk(4)].join('\n\n');
  assert.equal(result.storyboardInputs.script, expected, 'Chunks 1 and 4 are fixed; 2 and 3 are untouched; the prohibited music is refused');
  assert.equal(result.text, combineStoryboardText(result.storyboardInputs));
  assert.deepEqual(result.validation, validateStoryboard(result.text, normalizeJob(request)));
  assert.ok(result.validation.errors.length && result.validation.errors.every(error => /^Chunk [23]: /.test(error)));
  assert.equal(result.previousValidation.errors.length, result.validation.errors.length * 2);
});

test('two failures in a row stop the fix but keep what was already repaired', async () => {
  const request = story([chunk(1, broken), chunk(2, broken), chunk(3, broken), chunk(4, broken)]);
  const provider = scripted(call => { if (call.chunk > 1) throw new Error('Ollama did not return a response within the connection or generation limit. Check the server.'); return fields(); });
  const result = await repair(request, provider);
  assert.deepEqual(provider.calls.map(call => call.part), ['chunk 1', 'chunk 2', 'chunk 3']);
  assert.equal(result.repair.accepted, true);
  assert.equal(result.repair.partial, true);
  assert.deepEqual(result.repair.notes, [
    'Chunk 2 was left as it was: Ollama did not return a response within the connection or generation limit.',
    'Chunk 3 was left as it was: Ollama did not return a response within the connection or generation limit.',
    'Chunk 4 was not attempted: the model failed twice in a row.',
  ]);
  assert.match(result.storyboardInputs.script, /^\[chunk 1\][\s\S]*?\[Shot 1\][\s\S]*?\[chunk 2\]/);
});

test('when no part produces a usable reply the first failure is reported and the draft is untouched', async () => {
  const request = story([chunk(1, broken), chunk(2, broken), chunk(3, broken), chunk(4, broken)]);
  const failing = scripted(() => { throw new Error('Ollama could not find model x.'); });
  await assert.rejects(repair(request, failing), /could not find model x/);
  assert.equal(failing.calls.length, 2, 'A dead connection is not tried for every chunk');
  const garbage = scripted(() => 'Sure! Here is some help.');
  await assert.rejects(repair(request, garbage), /incomplete or malformed repair sections twice/);
  assert.equal(garbage.calls.length, 7, 'Four parts, plus at most three follow-ups in one fix');
});

test('the shared time limit and a stopped request skip the remaining parts with a note', async () => {
  const request = story([chunk(1, broken), chunk(2, broken), chunk(3, broken)]);
  let clock = 0;
  const slow = scripted(() => { clock += LOCAL_REPAIR_BUDGET_MS - 6000; return fields(); });
  const timed = await repair(request, slow, { now: () => clock });
  assert.deepEqual(slow.calls.map(call => call.context.timeoutMs), [LOCAL_REPAIR_BUDGET_MS, 6000], 'Each request gets only the time that is left');
  assert.deepEqual(timed.repair.notes, ['Chunk 3 was not attempted: the time limit for this fix was reached.']);
  assert.equal(timed.repair.partial, true);
  assert.ok(timed.validation.errors.every(error => error.startsWith('Chunk 3: ')));

  let stopped = false;
  const provider = scripted(() => { stopped = true; return fields(); });
  const result = await repair(request, provider, { isCancelled: () => stopped });
  assert.equal(provider.calls.length, 1);
  assert.deepEqual(result.repair.notes, ['Chunk 2 was not attempted: the fix was stopped.', 'Chunk 3 was not attempted: the fix was stopped.']);
  await assert.rejects(repair(request, scripted(() => fields()), { isCancelled: () => true }), /stopped before any part/);
});

test('a chunk with malformed fields is replaced by a complete reply, and an incomplete reply keeps its usable fields', async () => {
  const malformed = story([chunk(1), chunk(2, { summary: '' }), chunk(3)]);
  assert.ok(validateStoryboard(combineStoryboardText(malformed.storyboardInputs), normalizeJob(malformed)).errors.some(error => /Chunk 2: Use exactly these headers/.test(error)));
  const complete = await repair(malformed, scripted(() => fields()));
  assert.deepEqual(complete.validation.errors, []);
  assert.equal(complete.repair.accepted, true);
  assert.equal(complete.storyboardInputs.script, [chunk(1), `[chunk 2]\n${fields()}`, chunk(3)].join('\n\n'));
  // A reply that is itself missing a field cannot stand in for the malformed chunk.
  const provider = scripted(() => fields().replace(/\n\nretention_analysis: [^\n]+/, ''));
  await assert.rejects(repair(malformed, provider), /incomplete or malformed/);

  const request = story([chunk(1), chunk(2, broken), chunk(3)]);
  const partial = await repair(request, scripted(() => fields().replace(/\n\noverall_soundscape: [^\n]+/, '')));
  assert.deepEqual(partial.validation.errors, []);
  assert.equal(partial.storyboardInputs.script, [chunk(1), chunk(2), chunk(3)].join('\n\n'), 'The missing field keeps its current value');
});

test('fenced, JSON and whole-script replies are understood; a reply for another chunk is not', async () => {
  const request = story([chunk(1), chunk(2, broken), chunk(3)]);
  const values = Object.fromEntries(fields().split('\n\n').map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]));
  const replies = {
    fenced: 'Here is the repaired chunk:\n```text\n' + fields() + '\n```\nI only added the shot label.',
    json: JSON.stringify(values),
    nested: JSON.stringify({ chunk_2: values }),
    heading: `[chunk 2]\n${fields()}`,
    'whole script': `[shared]\nA different shared paragraph.\n\n${chunk(1, { music: 'Piano.' })}\n\n${chunk(2)}\n\n${chunk(3, { music: 'Piano.' })}`,
    'windows newlines': fields().replaceAll('\n', '\r\n'),
    'leading chatter': `Here you go.\n[at 2.000s]\n${fields()}`,
  };
  for (const [label, reply] of Object.entries(replies)) {
    const result = await repair(request, scripted(() => reply));
    assert.deepEqual(result.validation.errors, [], label);
    assert.equal(result.storyboardInputs.script, [chunk(1), chunk(2), chunk(3)].join('\n\n'), label);
    assert.equal(result.storyboardInputs.shared_continuity, shared, label);
  }
  for (const reply of [`[chunk 3]\n${fields()}`, `${chunk(2)}\n\n${chunk(2)}`, '{"chunk_2": "not an object"}', '{"summary": 7}', 'x'.repeat(80001), `${fields()}\0`]) {
    await assert.rejects(repair(request, scripted(() => reply)), /incomplete or malformed|80,000 characters|null character/);
  }
  const stray = await repair(request, scripted(() => fields().replace('The hinge creaks.', 'The hinge creaks.\n[chunk 9]\nMore text.')));
  assert.deepEqual(stray.validation.errors, [], 'A field carrying a stray heading is dropped; the others are still used');
  assert.equal(stray.storyboardInputs.script, [chunk(1), chunk(2), chunk(3)].join('\n\n'));
});

test('coupled definition, retention and narrative fixes are kept together when one other field is refused', async () => {
  const actor = '<Subject 1> beside <Subject 2>';
  const request = story([chunk(1, { actor }), chunk(2), chunk(3)]);
  const fixed = { actor, definitions: '<Subject 1> is the small red robot from <Picture 1>.\n<Subject 2> is the green door described in the brief.',
    retention: '<Subject 1> (appears in [Shot 1]): fully_preserved - robot identity is retained.\n<Subject 2> (appears in [Shot 1]): weak_reference - the door follows the brief.' };
  const result = await repair(request, scripted(() => fields({ ...fixed, music: 'Bright piano music.' })));
  assert.deepEqual(result.validation.errors, []);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted', partial: true,
    notes: ["Chunk 1 was only partly fixed: the model's other changes would break a protected rule: The selected sound settings or brief require non_diegetic_music: N/A."] });
  assert.equal(result.storyboardInputs.script, [chunk(1, fixed), chunk(2), chunk(3)].join('\n\n'));
});

test('guidance reaches the shared continuity and every chunk, part by part', async () => {
  const request = story([chunk(1), chunk(2), chunk(3), chunk(4)], { repairGuidance: 'Call the door emerald green.' });
  const provider = scripted(call => call.part === 'shared' ? 'Keep the same red robot and emerald green door throughout.'
    : call.chunk === 3 ? fields() : fields().replace('the green door.', 'the emerald green door.'));
  const result = await repair(request, provider);
  assert.deepEqual(provider.calls.map(call => call.part), ['shared', 'chunk 1', 'chunk 2', 'chunk 3', 'chunk 4']);
  assert.equal(provider.calls[0].context.mode, undefined, 'Shared continuity is plain prose, not a six-field prompt');
  assert.ok(provider.calls.every(call => call.request.repairGuidance === 'Call the door emerald green.'));
  assert.match(provider.calls[1].messages[2].content, /^\[shared\]\nKeep the same red robot and emerald green door/);
  assert.equal(result.storyboardInputs.shared_continuity, 'Keep the same red robot and emerald green door throughout.');
  assert.equal((result.storyboardInputs.script.match(/the emerald green door\./g) || []).length, 3);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' });

  const quiet = scripted(call => call.part === 'shared' ? `[shared]\n${shared}` : fields());
  const unchanged = await repair(request, quiet);
  assert.equal(quiet.calls.length, 5);
  assert.deepEqual(unchanged.repair, { accepted: false, changed: false, reason: 'unchanged' });
  assert.deepEqual(unchanged.storyboardInputs, request.storyboardInputs);
});

test('a hosted model returns a moderate script whole, falls back to parts if that fails, and keeps its request caps', async () => {
  const request = story([chunk(1, broken), chunk(2), chunk(3, broken)], { repairGuidance: 'Keep every action.' });
  const fixed = `[shared]\n${shared}\n\n${[chunk(1), chunk(2), chunk(3)].join('\n\n')}`;
  const whole = scripted(() => fixed, 'anthropic');
  const single = await repair(request, whole, { now: () => 0 });
  assert.deepEqual(whole.calls.map(call => call.part), ['whole']);
  assert.equal(whole.calls[0].context.outputFormat, 'storyboard');
  assert.equal(whole.calls[0].context.timeoutMs, 120000);
  assert.deepEqual(single.validation.errors, []);
  assert.equal(single.storyboardInputs.script, [chunk(1), chunk(2), chunk(3)].join('\n\n'));

  let clock = 0;
  const fallback = scripted((call, count) => {
    clock += 130000;
    if (count === 1) throw new Error('Anthropic did not return a complete rewrite. Your input and previous result are unchanged.');
    return call.part === 'shared' ? shared : fields();
  }, 'anthropic');
  const recovered = await repair(request, fallback, { now: () => clock });
  assert.deepEqual(fallback.calls.map(call => call.part), ['whole', 'shared', 'chunk 1', 'chunk 2', 'chunk 3']);
  assert.deepEqual(fallback.calls.map(call => call.context.timeoutMs), [120000, 120000, 120000, 120000, CLOUD_REPAIR_BUDGET_MS - 520000], 'The last request gets only the time that is left');
  assert.deepEqual(recovered.validation.errors, []);

  const long = story(Array.from({ length: 8 }, (_, index) => chunk(index + 1, index === 5 ? { shot: false, pad: 30 } : { pad: 30 })), { repairGuidance: 'Keep every action.' });
  assert.ok(combineStoryboardText(long.storyboardInputs).length > 18000);
  const parts = scripted(call => call.part === 'shared' ? shared : fields({ pad: 30 }), 'openai');
  const result = await repair(long, parts);
  assert.equal(parts.calls.length, 9);
  assert.ok(parts.calls.every(call => call.part !== 'whole'));
  assert.deepEqual(result.validation.errors, []);
});

test('a short local storyboard still uses one request, and a storyboard with broken headings is returned whole', async () => {
  const short = story([chunk(1, { shot: false, pad: 0 }), chunk(2, { pad: 0 })], { repairGuidance: 'Keep every action.' });
  const provider = scripted(() => `[shared]\n${shared}\n\n${[chunk(1, { pad: 0 }), chunk(2, { pad: 0 })].join('\n\n')}`);
  const result = await repair(short, provider);
  assert.deepEqual(provider.calls.map(call => call.part), ['whole']);
  assert.equal(provider.calls[0].context.replyKind, undefined);
  assert.deepEqual(result.validation.errors, []);

  const chunks = [chunk(1), chunk(2), chunk(3), chunk(4)];
  const request = story(chunks);
  request.storyboardInputs.script = request.storyboardInputs.script.replace('[chunk 3]', '[chunk 5]');
  const fixed = `[shared]\n${shared}\n\n${chunks.join('\n\n')}`;
  const whole = scripted(() => fixed);
  const repaired = await repair(request, whole);
  assert.deepEqual(whole.calls.map(call => call.part), ['whole']);
  assert.equal(whole.calls[0].context.outputFormat, 'storyboard');
  assert.equal(repaired.repair.accepted, true);
  assert.deepEqual(repaired.validation.errors, []);
  assert.equal(combineStoryboardText(repaired.storyboardInputs), fixed);
  // A reply that is not a complete script never replaces a broken one.
  for (const reply of ['Here is an explanation.', fixed.replace('[chunk 4]', '[chunk 9]'), fixed.replace(/\n\nsummary: [^\n]+/, '')]) {
    await assert.rejects(repair(request, scripted(() => reply)).then(value => { if (value.repair.accepted) return value; throw new Error('incomplete or malformed'); }), /incomplete or malformed/);
  }
  const longBroken = story(Array.from({ length: 8 }, (_, index) => chunk(index + 1, { pad: 30 })));
  longBroken.storyboardInputs.script = longBroken.storyboardInputs.script.replace('[chunk 8]', '[chunk 9]');
  const big = scripted(() => fixed);
  await repair(longBroken, big).catch(() => {});
  assert.equal(big.calls[0].context.replyKind, 'script', 'A long script returned whole gets the full local reply allowance');
});

test('an H3 reply missing a field keeps its usable fields, and keyframe alignment follows a salvaged narrative', async () => {
  const input = { prompt: 'A clay fox opens the door. No music.', music: 'none' };
  const draft = 'integrated_multimodal_description: A clay fox opens the door. The camera holds a static shot.\n\noverall_soundscape: A hinge creaks.\n\nnon_diegetic_music: N/A';
  const corrected = draft.replace('A clay fox', '[Shot 1] A clay fox');
  const reply = () => ({ text: corrected.replace('non_diegetic_music: N/A', ''), provider: 'Synthetic' });
  const calls = [];
  const provider = { settings: { kind: 'ollama' }, async complete(messages, context) { calls.push(context); return reply(); } };
  const result = await repair({ ...input, text: draft }, provider);
  assert.equal(calls.length, 1);
  assert.equal(result.text, corrected);
  assert.deepEqual(result.validation.errors, []);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted', partial: true });

  const keyframe = { ...input, mode: 'i2v', referenceNotes: 'Picture 1: A clay fox at a green door.', text: draft };
  const salvaged = await repair(keyframe, { settings: { kind: 'ollama' }, async complete() {
    return { text: '```\n' + corrected.replace('non_diegetic_music: N/A', 'non_diegetic_music: Bright piano music.') + '\n```' };
  } });
  assert.match(salvaged.text, /^For the target video, at 0\.00 seconds.*<Picture 1> \(from \[Shot 1\]\) is fully referenced\.\n\nintegrated_multimodal_description: \[Shot 1\] A clay fox/);
  assert.match(salvaged.text, /non_diegetic_music: N\/A$/);
  assert.deepEqual(salvaged.validation.errors, []);
  assert.equal(salvaged.repair.partial, true);
});

test('a long script shows the model one part at a time and still fits the local context budget', async () => {
  const pad = 55; // About 5,000 characters per chunk: far more than one request could carry whole.
  const chunks = Array.from({ length: 8 }, (_, index) => chunk(index + 1, { pad, shot: index !== 5 }));
  const request = story(chunks);
  assert.ok(combineStoryboardText(request.storyboardInputs).length > 40000);
  const provider = scripted(() => fields({ pad }));
  const result = await repair(request, provider);
  assert.deepEqual(provider.calls.map(call => call.part), ['chunk 6']);
  const [call] = provider.calls;
  assert.equal(call.messages[2].content, `[shared]\n${shared}\n\n${chunks[5]}`, 'Only the shared continuity and the requested chunk are shown');
  assert.deepEqual(call.request.subjectDefinitionsElsewhere, ['<Subject 1> is the small red robot from <Picture 1>.']);
  assert.match(call.request.task, /only the shared continuity and this chunk are shown above; the other chunks exist/);
  assert.deepEqual(result.validation.errors, []);
  assert.equal(result.storyboardInputs.script, chunks.map((value, index) => index === 5 ? chunk(6, { pad }) : value).join('\n\n'));

  const guided = scripted(call => call.part === 'shared' ? shared : fields({ pad }));
  await repair({ ...request, repairGuidance: 'Keep every action.' }, guided);
  assert.equal(guided.calls.length, 9);
  assert.equal(guided.calls[0].messages[2].content, `[shared]\n${shared}`);
  assert.equal(guided.calls[0].request.subjectDefinitionsElsewhere, undefined);
  assert.match(guided.calls[0].request.task, /only the shared continuity is shown above/);

  // The real Ollama adapter must accept the request instead of refusing it before inference.
  const { createProvider } = await import('../provider.mjs');
  const sent = [];
  const ollama = createProvider({ settings: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'synthetic:latest' },
    lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      sent.push(body);
      const reply = Object.fromEntries(fields({ pad }).split('\n\n').map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1).trim()]));
      return new Response(JSON.stringify({ model: body.model, done: true, done_reason: 'stop', message: { content: JSON.stringify(reply) }, prompt_eval_count: 9000, eval_count: 900 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    } });
  const viaOllama = await repair(request, ollama);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].options.num_ctx, 32768);
  assert.equal(sent[0].options.num_predict, 12288);
  assert.deepEqual(sent[0].format.required, ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music']);
  assert.ok(sent[0].messages.reduce((total, message) => total + message.content.length, 0) < 40000, 'The request no longer grows with the whole script');
  assert.deepEqual(viaOllama.validation.errors, []);
  assert.equal(viaOllama.provider, 'Ollama');
});
