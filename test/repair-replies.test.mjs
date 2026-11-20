import test from 'node:test';
import assert from 'node:assert/strict';
import { repair, CLOUD_REPAIR_BUDGET_MS } from '../repair.mjs';

// Free-text providers (OpenRouter, OpenAI, Anthropic, LM Studio) are not held
// to a JSON schema, so their replies arrive decorated in many harmless ways.
const filler = ' The amber light catches the brass edge as dust drifts slowly through the workshop air.'.repeat(14);
const fields = ({ shot = true, music = 'N/A' } = {}) =>
  `subject_definitions: <Subject 1> is the small red robot from <Picture 1>.\n\nsummary: [reference generation] <Subject 1> opens a green door.\n\nretention_analysis: <Subject 1> (appears in [Shot 1]): fully_preserved - robot identity is retained.\n\ndetailed_description: The visual style follows the reference. ${shot ? '[Shot 1] ' : ''}<Subject 1>, the small red robot, stands beside the green door. From 1.000 to 8.000 seconds, the robot opens the door.${filler}\n\noverall_soundscape: The hinge creaks.\n\nnon_diegetic_music: ${music}`;
const chunk = (index, options) => `[chunk ${index}]\n${fields(options)}`;
const shared = 'Keep the same red robot and green door throughout.';
const story = (chunks, extra = {}) => ({ outputFormat: 'storyboard', prompt: 'A small red robot opens a green door. No music.',
  storyboard: { secondsPerChunk: 10, chunkCount: chunks.length }, music: 'none',
  assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }],
  storyboardInputs: { shared_continuity: shared, script: chunks.join('\n\n') }, ...extra });
const broken = { shot: false };

function scripted(reply, kind = 'openrouter') {
  const calls = [];
  return { calls, settings: { kind }, async complete(messages, context) {
    const request = JSON.parse(messages.at(-1).content);
    const index = request.task.match(/ONLY \[chunk ([1-8])\]/)?.[1];
    const call = { context, request, chunk: index ? Number(index) : null,
      part: index ? `chunk ${index}` : /ONLY the shared continuity/.test(request.task) ? 'shared' : 'whole' };
    calls.push(call);
    return { text: await reply(call, calls.length), provider: 'OpenRouter', model: 'synthetic/free-text' };
  } };
}

// Rewrite "name: value" paragraphs the way a chat-tuned model might present them.
const styled = (text, style) => text.split('\n\n').map(part => {
  const colon = part.indexOf(':');
  return style(part.slice(0, colon), part.slice(colon + 1).trim());
}).join('\n\n');
const titleCase = name => name.split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');

test('decorated field names and chunk labels from chat-tuned models are still understood', async () => {
  const request = story([chunk(1), chunk(2, broken), chunk(3)]);
  const expected = [chunk(1), chunk(2), chunk(3)].join('\n\n');
  const plain = fields();
  const replies = {
    'bold header and colon': styled(plain, (name, value) => `**${name}:** ${value}`),
    'bold name': styled(plain, (name, value) => `**${name}**: ${value}`),
    'markdown heading above the value': styled(plain, (name, value) => `### ${name}\n${value}`),
    'title case': styled(plain, (name, value) => `${titleCase(name)}: ${value}`),
    'upper case': styled(plain, (name, value) => `${name.toUpperCase()}: ${value}`),
    'hyphenated music label': plain.replace('non_diegetic_music:', 'Non-diegetic music:'),
    'bulleted code names': styled(plain, (name, value) => `- \`${name}\`: ${value}`),
    'quoted block': styled(plain, (name, value) => `> ${name}: ${value}`),
    'bold chunk label': `**Chunk 2:**\n\n${plain}`,
    'heading chunk labels': `## [Chunk 2]\n${plain}\n\n## [Chunk 3]\n${fields({ music: 'Piano.' })}`,
    'one fence per chunk': `Shared:\n\`\`\`\nSomething else entirely.\n\`\`\`\nChunk 1\n\`\`\`\n[chunk 1]\n${fields({ music: 'Piano.' })}\n\`\`\`\nChunk 2\n\`\`\`\n[chunk 2]\n${plain}\n\`\`\`\nLet me know if you want more changes.`,
    'commentary around a fence': `Sure, here is the corrected chunk.\n\n\`\`\`markdown\n${styled(plain, (name, value) => `**${name}:** ${value}`)}\n\`\`\`\n\nI only added the shot label.`,
  };
  for (const [label, reply] of Object.entries(replies)) {
    const provider = scripted(() => reply);
    const result = await repair(request, provider);
    assert.equal(provider.calls.length, 1, label);
    assert.deepEqual(result.validation.errors, [], label);
    assert.equal(result.storyboardInputs.script, expected, label);
    assert.equal(result.storyboardInputs.shared_continuity, shared, label);
    assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' }, label);
  }
});

test('decoration is only read as structure, never invented: unknown labels and prose stay unusable or refused', async () => {
  const request = story([chunk(1), chunk(2, broken), chunk(3)]);
  for (const reply of ['**Chunk 9:**\n' + fields(), 'The chunk looks fine to me. Summary of what I checked follows in prose only.', '**Scene:** A robot opens a door.\n\n**Mood:** Calm.']) {
    await assert.rejects(repair(request, scripted(() => reply)), /incomplete or malformed/);
  }
  // A decorated value is still judged by the same checks as any other value.
  const result = await repair(request, scripted(() => styled(fields({ music: 'Bright piano music.' }), (name, value) => `**${name}:** ${value}`)));
  assert.doesNotMatch(result.storyboardInputs.script, /piano/i);
  assert.deepEqual(result.validation.errors, []);
  assert.equal(result.repair.partial, true);
});

test('an ordinary H3 prompt accepts the same decorated replies', async () => {
  const input = { prompt: 'A clay fox opens the door. No music.', music: 'none' };
  const draft = 'integrated_multimodal_description: A clay fox opens the door. The camera holds a static shot.\n\noverall_soundscape: A hinge creaks.\n\nnon_diegetic_music: N/A';
  const corrected = draft.replace('A clay fox', '[Shot 1] A clay fox');
  for (const reply of [styled(corrected, (name, value) => `**${titleCase(name)}:** ${value}`), `Here you go:\n\n\`\`\`\n${styled(corrected, (name, value) => `## ${name}\n${value}`)}\n\`\`\``]) {
    const result = await repair({ ...input, text: draft }, scripted(() => reply));
    assert.deepEqual(result.validation.errors, []);
    assert.match(result.text, /^integrated_multimodal_description:\s*\[Shot 1\] A clay fox/);
    assert.match(result.text, /non_diegetic_music:\s*N\/A$/);
    assert.equal(result.repair.accepted, true);
  }
});

test('shared continuity replies drop a label or lead-in line, and a whole reply without [shared] leaves it alone', async () => {
  const request = story([chunk(1), chunk(2), chunk(3), chunk(4), chunk(5), chunk(6)], { repairGuidance: 'Call the door emerald green.' });
  const revised = 'Keep the same red robot and emerald green door throughout.';
  const replies = [`**Shared continuity:**\n${revised}`, `Here is the revised shared continuity:\n\n${revised}`, `\`\`\`\n${revised}\n\`\`\``,
    `Sure! Here's the update:\n${revised}`, `[shared]\n${revised}\n\n[chunk 1]\n${fields()}`, JSON.stringify({ shared_continuity: revised })];
  for (const reply of replies) {
    const provider = scripted(call => call.part === 'shared' ? reply : fields());
    const result = await repair(request, provider);
    assert.equal(provider.calls[0].part, 'shared');
    assert.equal(result.storyboardInputs.shared_continuity, revised, reply.slice(0, 40));
  }
  // A first line that merely ends in a colon is the user's own prose, not a lead-in.
  const listed = 'Characters:\nthe same red robot and the emerald green door throughout.';
  const kept = await repair(request, scripted(call => call.part === 'shared' ? listed : fields()));
  assert.equal(kept.storyboardInputs.shared_continuity, listed);

  const small = story([chunk(1, broken), chunk(2)], { repairGuidance: 'Keep every action.' });
  const whole = scripted(() => [chunk(1), chunk(2)].join('\n\n'));
  const result = await repair(small, whole);
  assert.deepEqual(whole.calls.map(call => call.part), ['whole']);
  assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' }, 'A missing [shared] section is not a failure');
  assert.equal(result.storyboardInputs.shared_continuity, shared);
  assert.deepEqual(result.validation.errors, []);
});

test('a hosted model is asked for a whole script only while it is short, and waits up to ten minutes overall', async () => {
  assert.equal(CLOUD_REPAIR_BUDGET_MS, 10 * 60 * 1000);
  const middling = story(Array.from({ length: 6 }, (_, index) => chunk(index + 1, index === 2 ? broken : {})), { repairGuidance: 'Keep every action.' });
  const length = middling.storyboardInputs.script.length;
  assert.ok(length > 9000 && length < 12000, 'Too long for one comfortable reply, short enough to show whole');
  const provider = scripted(call => call.part === 'shared' ? shared : fields());
  const result = await repair(middling, provider, { now: () => 0 });
  assert.deepEqual(provider.calls.map(call => call.part), ['shared', 'chunk 1', 'chunk 2', 'chunk 3', 'chunk 4', 'chunk 5', 'chunk 6']);
  assert.ok(provider.calls.every(call => call.context.timeoutMs === 120000), 'Each paid request keeps its two-minute cap');
  assert.deepEqual(result.validation.errors, []);
});

test('the real OpenRouter adapter carries a one-chunk fix end to end and a decorated reply is applied', async () => {
  const { createProvider } = await import('../provider.mjs');
  const request = story([chunk(1), chunk(2, broken), chunk(3), chunk(4), chunk(5), chunk(6)]);
  const sent = [];
  const provider = createProvider({ settings: { kind: 'openrouter', model: 'synthetic/chat-model' }, env: { OPENROUTER_API_KEY: 'synthetic-key' },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      sent.push({ url, body });
      const content = `Here is chunk 2 with the shot label restored.\n\n### Chunk 2\n\n${styled(fields(), (name, value) => `**${titleCase(name)}:** ${value}`)}\n\nLet me know if anything else needs changing.`;
      return new Response(JSON.stringify({ model: body.model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 5000, completion_tokens: 500, total_tokens: 5500 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    } });
  const result = await repair(request, provider);
  assert.equal(sent.length, 1, 'Only the chunk with issues is requested');
  assert.match(sent[0].url, /openrouter\.ai\/api\/v1\/chat\/completions$/);
  assert.equal(sent[0].body.max_tokens, 8192);
  assert.deepEqual(sent[0].body.messages.map(message => message.role), ['system', 'user', 'assistant', 'user']);
  assert.match(JSON.parse(sent[0].body.messages[3].content).task, /ONLY \[chunk 2\]/);
  assert.deepEqual(result.validation.errors, []);
  // The trailing sign-off sits after the last field. It breaks the no-music rule, so that field is refused and the rest is kept.
  assert.doesNotMatch(result.storyboardInputs.script, /Let me know/);
  assert.equal(result.storyboardInputs.script, [chunk(1), chunk(2), chunk(3), chunk(4), chunk(5), chunk(6)].join('\n\n'));
  assert.equal(result.provider, 'OpenRouter');
  assert.deepEqual(result.usage, { prompt_tokens: 5000, completion_tokens: 500, total_tokens: 5500 });
});

test('a sign-off after the last field never becomes part of the script, even where music is allowed', async () => {
  // No "no music" rule here, so no format check would notice extra text in the music field.
  const scored = text => text.replace('non_diegetic_music: N/A', 'non_diegetic_music: A soft piano motif.');
  const request = { ...story([scored(chunk(1)), scored(chunk(2, broken)), scored(chunk(3))]), prompt: 'A small red robot opens a green door.', music: 'auto' };
  const expected = [chunk(1), chunk(2), chunk(3)].map(scored).join('\n\n');
  for (const tail of ['\n\nLet me know if anything else needs changing.', '\n\nI only added the missing shot label and kept every other word.\n\nHope this helps!', '']) {
    const result = await repair(request, scripted(() => scored(fields()) + tail));
    assert.equal(result.storyboardInputs.script, expected, tail);
    assert.deepEqual(result.validation.errors, [], tail);
    assert.deepEqual(result.repair, { accepted: true, changed: true, reason: 'accepted' }, tail);
  }
  const h3 = { prompt: 'A clay fox opens the door.', text: 'integrated_multimodal_description: A clay fox opens the door. The camera holds a static shot.\n\noverall_soundscape: A hinge creaks.\n\nnon_diegetic_music: A soft piano motif.' };
  const result = await repair(h3, scripted(() => `${h3.text.replace('A clay fox', '[Shot 1] A clay fox')}\n\nLet me know if you want a different mood.`));
  assert.equal(result.text, h3.text.replace('A clay fox', '[Shot 1] A clay fox'));
  assert.equal(result.repair.accepted, true);
});
