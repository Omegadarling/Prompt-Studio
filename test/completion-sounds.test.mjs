import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompletionSounds, COMPLETION_SOUND_STORAGE_KEY } from '../public/completion-sounds.js';

function fixture({ saved = null, state = 'suspended', resume, storageFails = false, createFails = false } = {}) {
  const nodes = [];
  const writes = [];
  let contexts = 0;
  let resumeCalls = 0;
  const param = () => ({
    events: [],
    setValueAtTime(...args) { this.events.push(['set', ...args]); },
    linearRampToValueAtTime(...args) { this.events.push(['linear', ...args]); },
    exponentialRampToValueAtTime(...args) { this.events.push(['exponential', ...args]); },
  });
  const context = {
    state, currentTime: 10, destination: {},
    resume() { resumeCalls += 1; if (resume) return resume(context); context.state = 'running'; return Promise.resolve(); },
    createGain() { return { gain: param(), connect() {}, disconnect() { this.disconnected = true; } }; },
    createOscillator() {
      const node = { frequency: param(), starts: [], stops: [],
        connect(gain) { this.gain = gain; }, disconnect() { this.disconnected = true; },
        start(time) { this.starts.push(time); }, stop(time) { this.stops.push(time); },
      };
      nodes.push(node); return node;
    },
  };
  const api = createCompletionSounds({
    getStorage() { if (storageFails) throw new Error('Storage blocked'); return {
      getItem(key) { assert.equal(key, COMPLETION_SOUND_STORAGE_KEY); return saved; },
      setItem(key, value) { writes.push([key, value]); saved = value; },
    }; },
    createContext() { contexts += 1; if (createFails) throw new Error('Audio unavailable'); return context; },
  });
  return { api, context, nodes, writes, get contexts() { return contexts; }, get resumeCalls() { return resumeCalls; } };
}

test('sound preference defaults to None, accepts known choices, and persists without audio', async () => {
  const f = fixture();
  assert.equal(f.api.value, 'none');
  assert.equal(f.api.play(), false);
  assert.equal(await f.api.unlock(), false);
  assert.equal(await f.api.preview(), false);
  assert.equal(f.contexts, 0);
  for (const id of ['chime', 'bell', 'pop', 'arcade', 'none']) assert.equal(f.api.select(id), id);
  assert.equal(f.writes.length, 5);
  assert.equal(f.contexts, 0);
  assert.equal(f.nodes.length, 0);
  assert.equal(fixture({ saved: 'bell' }).api.value, 'bell');
  for (const saved of ['unknown', '', 'toString', '__proto__']) assert.equal(fixture({ saved }).api.value, 'none');
  assert.equal(f.api.select('invalid'), 'none');
});

test('blocked storage retains a working session preference and audio failure stays nonfatal', async () => {
  const f = fixture({ storageFails: true });
  assert.equal(f.api.value, 'none');
  f.api.select('pop');
  assert.equal(await f.api.preview(), true);
  const unavailable = fixture({ saved: 'bell', createFails: true });
  assert.equal(await unavailable.api.preview(), false);
  assert.equal(unavailable.api.play(), false);
  const rejected = fixture({ saved: 'bell', resume: () => Promise.reject(new Error('Not allowed')) });
  assert.equal(await rejected.api.preview(), false);
  assert.equal(rejected.nodes.length, 0);
});

test('unlock is silent, reuses one context, and completion never queues playback while suspended', async () => {
  const f = fixture({ saved: 'chime' });
  assert.equal(f.api.play(), false);
  assert.equal(f.contexts, 0);
  assert.equal(await f.api.unlock(), true);
  assert.equal(f.nodes.length, 0);
  assert.equal(f.api.play(), true);
  assert.equal(f.nodes.length, 2);
  f.context.state = 'suspended';
  assert.equal(f.api.play(), false);
  assert.equal(f.resumeCalls, 1);
  assert.equal(await f.api.unlock(), true);
  assert.equal(f.contexts, 1);
  assert.equal(f.nodes.length, 2, 'Resuming does not replay a missed completion');
});

test('four sound choices schedule distinct short cues with gentle amplitude envelopes', async () => {
  const signatures = new Set();
  for (const id of ['chime', 'bell', 'pop', 'arcade']) {
    const f = fixture({ saved: id });
    assert.equal(await f.api.preview(), true);
    signatures.add(JSON.stringify(f.nodes.map(n => [n.type, n.frequency.events, n.starts, n.stops])));
    assert.ok(f.nodes.length > 0 && f.nodes.length <= 3);
    for (const node of f.nodes) {
      assert.ok(node.starts[0] >= 10);
      assert.ok(node.stops[0] - 10 < 1);
      assert.equal(node.gain.gain.events[0][1], 0);
      assert.equal(node.gain.gain.events.at(-1)[1], 0);
      assert.ok(node.gain.gain.events.every(event => event[1] >= 0 && event[1] <= 0.2));
    }
  }
  assert.equal(signatures.size, 4);
});

test('new previews replace active voices, None stops them, and ended nodes release connections', async () => {
  const f = fixture({ saved: 'bell' });
  await f.api.preview();
  const first = [...f.nodes];
  await f.api.preview();
  for (const node of first) {
    assert.equal(node.stops.at(-1), undefined);
    assert.equal(node.disconnected, true);
    assert.equal(node.gain.disconnected, true);
  }
  const second = f.nodes.slice(first.length);
  second[0].onended();
  assert.equal(second[0].disconnected, true);
  assert.equal(second[0].gain.disconnected, true);
  f.api.select('none');
  for (const node of second) assert.equal(node.disconnected, true);
  assert.equal(f.api.play(), false);
  assert.equal(f.contexts, 1);
});

test('preference changes and later previews cancel a preview waiting for audio permission', async () => {
  let finish;
  const f = fixture({ saved: 'bell', resume: ctx => new Promise(resolve => { finish = () => { ctx.state = 'running'; resolve(); }; }) });
  const pending = f.api.preview();
  f.api.select('none');
  finish();
  assert.equal(await pending, false);
  assert.equal(f.nodes.length, 0);
  f.context.state = 'suspended';
  f.api.select('chime');
  const older = f.api.preview();
  const newer = f.api.preview();
  finish();
  assert.equal(await older, false);
  assert.equal(await newer, true);
  assert.equal(f.nodes.length, 2);
  assert.equal(f.contexts, 1);
  assert.equal(f.resumeCalls, 2);
});

test('partial scheduling failures release nodes without escaping into the app', async () => {
  const f = fixture({ saved: 'chime' });
  await f.api.unlock();
  f.context.createGain = () => { throw new Error('Audio graph failed'); };
  assert.equal(f.api.play(), false);
  assert.equal(f.nodes.length, 1);
  assert.equal(f.nodes[0].disconnected, true);
});
