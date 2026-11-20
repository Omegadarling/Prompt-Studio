import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { makeServer, rewrite } from '../server.mjs';
import { connectionFingerprint } from '../settings.mjs';
import { robotPlan } from './fixtures/storyboard-plan.mjs';
import { literalJob, makeLiteralPlan } from './fixtures/literal-plan.mjs';

const input = { prompt: 'A clay fox opens the door. No music.' };
const draft = 'integrated_multimodal_description: A clay fox opens the door.\n\noverall_soundscape: A hinge creaks.\n\nnon_diegetic_music: N/A';
const formatted = draft.replace('A clay fox', '[Shot 1] A clay fox');
const reply = { provider: 'Synthetic', text: formatted, model: 'synthetic/test' };
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const eventsFrom = text => text.trim().split('\n').map(line => JSON.parse(line));

async function start(t, provider) {
  const server = makeServer({ provider });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await closed;
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    post(body = input, options = {}) {
      return fetch(`${origin}/api/rewrite`, { method: 'POST', ...options,
        headers: { Origin: origin, 'Content-Type': 'application/json', Accept: 'application/x-ndjson', ...options.headers },
        body: JSON.stringify(body) });
    },
  };
}

test('streamed progress arrives while the model is pending, then one result; legacy JSON remains identical', { timeout: 5000 }, async t => {
  const gate = deferred();
  let calls = 0;
  const { post } = await start(t, { async complete() { calls++; await gate.promise; return reply; } });
  const response = await post();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes('"stage":"generating"')) text += decoder.decode((await reader.read()).value, { stream: true });
  const pending = eventsFrom(text);
  assert.deepEqual(pending.map(event => event.stage), ['preparing', 'generating']);
  assert.ok(pending.every(event => event.type === 'progress' && event.label && event.detail));
  assert.equal(calls, 1);
  gate.resolve();
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  text += decoder.decode();
  const events = eventsFrom(text);
  assert.deepEqual(events.map(event => event.stage || event.type), ['preparing', 'generating', 'formatting', 'validating', 'result']);
  assert.equal(events.at(-1).result.text, formatted);
  assert.equal(events.filter(event => event.type === 'result').length, 1);
  const legacy = await post(input, { headers: { Accept: 'application/json' } });
  assert.match(legacy.headers.get('content-type'), /application\/json/);
  assert.deepEqual(await legacy.json(), events.at(-1).result);
});

test('progress follows real Fluff, storyboard, and verbatim stages without adding model calls', async () => {
  const expansion = JSON.stringify({ scene_and_composition: 'A clay fox opens the door.', lighting_and_color: 'Soft daylight.',
    surface_and_environment_detail: 'Clay surfaces.', existing_action_detail: 'The fox pushes the door.',
    camera_and_continuity: 'One continuous shot.', constraints_and_sound: 'No music.' });
  const storyboard = { outputFormat: 'storyboard', prompt: 'A small red robot opens a door. No music.',
    assets: [{ id: 'robot', type: 'picture', description: 'Small red robot identity.' }], storyboard: { secondsPerChunk: 10, chunkCount: 1 }, music: 'none' };
  const cases = [
    { job: { ...input, creativity: 'fluff' }, replies: [expansion, formatted], stages: ['preparing', 'expanding', 'generating', 'formatting', 'validating'] },
    { job: storyboard, replies: [JSON.stringify(robotPlan(1, { speech: false }))], stages: ['preparing', 'generating', 'formatting', 'validating'] },
    ...[literalJob(), literalJob({ outputFormat: 'h3', mode: 't2v', duration: 10 })].map(job => ({ job,
      replies: [JSON.stringify(makeLiteralPlan(job))], stages: ['preparing', 'generating', 'formatting', 'validating'] })),
  ];
  for (const { job, replies, stages } of cases) {
    const events = [], modelStages = [];
    let calls = 0;
    const result = await rewrite(job, { async complete() {
      modelStages.push(events.at(-1).stage);
      return { provider: 'Synthetic', text: replies[calls++] };
    } }, { onProgress: event => events.push(event) });
    assert.deepEqual(events.map(event => event.stage), stages);
    assert.equal(calls, replies.length);
    assert.deepEqual(modelStages, job.creativity === 'fluff' ? ['expanding', 'generating'] : ['generating']);
    assert.ok(result.text.length);
    if (job.creativity === 'literal') assert.match(events[1].label, /verbatim/);
    else if (job.outputFormat === 'storyboard') assert.match(events[1].label, /storyboard/);
  }
});

test('one local correction reports its real stages, and failed correction still keeps the first draft', async () => {
  for (const fails of [false, true]) {
    const events = [];
    let calls = 0;
    const result = await rewrite(input, { async complete() {
      calls++;
      if (calls === 2 && fails) throw new Error('Synthetic correction failed');
      return { provider: 'Ollama', text: calls === 1 ? draft : formatted };
    } }, { onProgress: event => events.push(event) });
    assert.equal(calls, 2);
    assert.deepEqual(events.map(event => event.stage), ['preparing', 'generating', 'formatting', 'validating', 'correcting', ...fails ? [] : ['checking_correction']]);
    assert.equal(result.repair.applied, !fails);
    assert.equal(result.text, fails ? draft : formatted);
  }
});

test('initial provider failure ends the stream with one error and preserves explicit retry metadata', { timeout: 5000 }, async t => {
  let calls = 0;
  const { post } = await start(t, { async complete() {
    calls++;
    throw Object.assign(new Error('The model reached its output limit.'), { code: 'OLLAMA_OUTPUT_LIMIT' });
  } });
  const response = await post();
  const events = eventsFrom(await response.text());
  assert.equal(response.status, 200);
  assert.deepEqual(events.map(event => event.stage || event.type), ['preparing', 'generating', 'error']);
  assert.deepEqual(events.at(-1), { type: 'error', error: 'The model reached its output limit.', code: 'OLLAMA_OUTPUT_LIMIT', retryable: true });
  assert.equal(calls, 1);
});

test('stream opt-in does not bypass input, origin, connection, or concurrent-request checks', { timeout: 5000 }, async t => {
  const gate = deferred();
  let calls = 0;
  const settings = { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'synthetic' };
  const fingerprint = connectionFingerprint(settings);
  const { post } = await start(t, { settings, async complete() { calls++; await gate.promise; return reply; } });
  for (const [body, options, status] of [
    [{}, {}, 400],
    [input, { headers: { Origin: 'http://other.example' } }, 403],
    [input, {}, 409],
  ]) {
    const response = await post(body, options);
    assert.equal(response.status, status);
    assert.match(response.headers.get('content-type'), /application\/json/);
    assert.ok((await response.json()).error);
  }
  assert.equal(calls, 0);
  const pending = await post({ ...input, connectionFingerprint: fingerprint });
  const blocked = await post({ ...input, connectionFingerprint: fingerprint });
  assert.equal(blocked.status, 409);
  assert.match(blocked.headers.get('content-type'), /application\/json/);
  assert.equal(calls, 1);
  gate.resolve();
  assert.equal(eventsFrom(await pending.text()).at(-1).type, 'result');
});

test('a disconnected progress stream keeps the busy lock until inference finishes', { timeout: 5000 }, async t => {
  const gate = deferred();
  let calls = 0;
  const { post } = await start(t, { async complete() { calls++; await gate.promise; return reply; } });
  const controller = new AbortController();
  const first = await post(input, { signal: controller.signal });
  assert.equal(first.status, 200);
  controller.abort();
  const blocked = await post();
  assert.equal(blocked.status, 409);
  await blocked.json();
  assert.equal(calls, 1);
  gate.resolve();
  await new Promise(setImmediate);
  const next = await post();
  assert.equal(next.status, 200);
  assert.equal(eventsFrom(await next.text()).at(-1).type, 'result');
  assert.equal(calls, 2);
});
