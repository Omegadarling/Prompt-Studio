import test from 'node:test';
import assert from 'node:assert/strict';
import { createCompletionSounds, COMPLETION_SOUND_STORAGE_KEY, NOTIFICATION_SOUND_STORAGE_KEY } from '../public/completion-sounds.js';

function fixture({ saved = null, preferences = null, state = 'suspended', resume, storageFails = false, createFails = false } = {}) {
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
      getItem(key) { return key === COMPLETION_SOUND_STORAGE_KEY ? saved : preferences; },
      setItem(key, value) { writes.push([key, value]); preferences = value; },
    }; },
    createContext() { contexts += 1; if (createFails) throw new Error('Audio unavailable'); return context; },
  });
  return { api, context, nodes, writes, get contexts() { return contexts; }, get resumeCalls() { return resumeCalls; } };
}

test('sound preferences default to None and persist each event and volume without playing', async () => {
  const f = fixture();
  for (const event of ['completion', 'error', 'repair']) assert.equal(f.api.getChoice(event), 'none');
  assert.equal(f.api.volume, 100);
  assert.equal(f.api.play('completion'), false);
  assert.equal(await f.api.unlock(), false);
  assert.equal(await f.api.preview('completion'), false);
  assert.equal(f.contexts, 0);
  assert.equal(f.api.select('completion', 'chime'), 'chime');
  assert.equal(f.api.select('error', 'double-beep'), 'double-beep');
  assert.equal(f.api.select('repair', 'resolve'), 'resolve');
  assert.equal(f.api.setVolume(325), 325);
  const [key, preferences] = f.writes.at(-1);
  assert.equal(key, NOTIFICATION_SOUND_STORAGE_KEY);
  assert.deepEqual(JSON.parse(preferences), { completion: 'chime', error: 'double-beep', repair: 'resolve', volume: 325 });
  const reopened = fixture({ saved: 'bell', preferences });
  assert.equal(reopened.api.getChoice('completion'), 'chime');
  assert.equal(reopened.api.getChoice('error'), 'double-beep');
  assert.equal(reopened.api.getChoice('repair'), 'resolve');
  assert.equal(reopened.api.volume, 325);
  assert.equal(f.contexts, 0);
  assert.equal(f.nodes.length, 0);
  assert.equal(f.api.select('completion', 'invalid'), 'none');
  assert.equal(f.api.getChoice('error'), 'double-beep');
  assert.equal(f.api.getChoice('repair'), 'resolve');
});

test('enabled legacy preferences keep the original cue and get distinct error and repair sounds', () => {
  for (const saved of ['chime', 'bell', 'pop', 'arcade']) {
    const { api, writes } = fixture({ saved, preferences: 'invalid json' });
    assert.equal(api.getChoice('completion'), saved);
    assert.equal(api.getChoice('error'), 'double-beep');
    assert.equal(api.getChoice('repair'), 'resolve');
    assert.equal(api.volume, 100);
    assert.equal(writes.length, 0);
  }
  for (const saved of ['none', 'unknown', '', 'toString', '__proto__']) {
    const { api } = fixture({ saved });
    for (const event of ['completion', 'error', 'repair']) assert.equal(api.getChoice(event), 'none');
  }
  const { api } = fixture({ saved: 'bell', preferences: JSON.stringify({ completion: 'none', error: 'none', repair: '__proto__', volume: 999 }) });
  assert.equal(api.getChoice('completion'), 'none');
  assert.equal(api.getChoice('error'), 'none');
  assert.equal(api.getChoice('repair'), 'resolve');
  assert.equal(api.volume, 400);
});

test('blocked storage retains a working session preference and audio failure stays nonfatal', async () => {
  const f = fixture({ storageFails: true });
  assert.equal(f.api.getChoice('completion'), 'none');
  f.api.select('error', 'pop');
  assert.equal(await f.api.preview('error'), true);
  const unavailable = fixture({ saved: 'bell', createFails: true });
  assert.equal(await unavailable.api.preview('completion'), false);
  assert.equal(unavailable.api.play('completion'), false);
  const rejected = fixture({ saved: 'bell', resume: () => Promise.reject(new Error('Not allowed')) });
  assert.equal(await rejected.api.preview('completion'), false);
  assert.equal(rejected.nodes.length, 0);
});

test('unlock is silent, reuses one context, and completion never queues playback while suspended', async () => {
  const f = fixture({ saved: 'chime' });
  assert.equal(f.api.play('completion'), false);
  assert.equal(f.contexts, 0);
  assert.equal(await f.api.unlock(), true);
  assert.equal(f.nodes.length, 0);
  assert.equal(f.api.play('completion'), true);
  assert.equal(f.nodes.length, 2);
  f.context.state = 'suspended';
  assert.equal(f.api.play('completion'), false);
  assert.equal(f.resumeCalls, 1);
  assert.equal(await f.api.unlock(), true);
  assert.equal(f.contexts, 1);
  assert.equal(f.nodes.length, 2, 'Resuming does not replay a missed completion');
});

test('all eight sounds schedule distinct short cues with bounded envelopes at full volume', async () => {
  const signatures = new Set();
  const ids = fixture().api.choices.map(({ value }) => value).filter(value => value !== 'none');
  for (const id of ids) {
    const f = fixture();
    f.api.select('completion', id);
    f.api.setVolume(400);
    assert.equal(await f.api.preview('completion'), true);
    signatures.add(JSON.stringify(f.nodes.map(n => [n.type, n.frequency.events, n.starts, n.stops])));
    assert.ok(f.nodes.length > 0 && f.nodes.length <= 4);
    for (const node of f.nodes) {
      assert.ok(node.starts[0] >= 10);
      assert.ok(node.stops[0] - 10 < 1);
      assert.equal(node.gain.gain.events[0][1], 0);
      assert.equal(node.gain.gain.events.at(-1)[1], 0);
      // Sum the peak levels of notes that could overlap at each onset.
      const overlapping = f.nodes.filter(voice => voice.starts[0] <= node.starts[0] && voice.stops[0] > node.starts[0]);
      assert.ok(overlapping.reduce((sum, voice) => sum + voice.gain.gain.events[1][1], 0) < 1, id);
    }
  }
  assert.equal(signatures.size, 8);
});

test('volume boosts the actual audio envelope and setting zero silences every event', async () => {
  const f = fixture({ saved: 'pop' });
  assert.equal(await f.api.preview('completion'), true);
  assert.equal(f.nodes.at(-1).gain.gain.events[1][1], 0.2);
  assert.equal(f.api.setVolume(400), 400);
  assert.equal(f.api.play('completion'), true);
  assert.equal(f.nodes.at(-1).gain.gain.events[1][1], 0.8);
  assert.equal(f.api.setVolume(NaN), 400);
  assert.equal(f.api.setVolume(-10), 0);
  assert.equal(f.nodes.at(-1).disconnected, true);
  for (const event of ['completion', 'error', 'repair']) assert.equal(f.api.play(event), false);
  assert.equal(await f.api.preview('error'), false);
  assert.equal(f.nodes.length, 2);
});

test('new previews replace active voices, None stops them, and ended nodes release connections', async () => {
  const f = fixture({ saved: 'bell' });
  await f.api.preview('completion');
  const first = [...f.nodes];
  await f.api.preview('repair');
  for (const node of first) {
    assert.equal(node.stops.at(-1), undefined);
    assert.equal(node.disconnected, true);
    assert.equal(node.gain.disconnected, true);
  }
  const second = f.nodes.slice(first.length);
  second[0].onended();
  assert.equal(second[0].disconnected, true);
  assert.equal(second[0].gain.disconnected, true);
  f.api.select('repair', 'none');
  for (const node of second) assert.equal(node.disconnected, true);
  assert.equal(f.api.play('repair'), false);
  assert.equal(f.contexts, 1);
});

test('preference changes and later previews cancel a preview waiting for audio permission', async () => {
  let finish;
  const f = fixture({ saved: 'bell', resume: ctx => new Promise(resolve => { finish = () => { ctx.state = 'running'; resolve(); }; }) });
  const pending = f.api.preview('repair');
  f.api.setVolume(0);
  finish();
  assert.equal(await pending, null);
  assert.equal(f.nodes.length, 0);
  f.context.state = 'suspended';
  f.api.setVolume(100);
  const older = f.api.preview('error');
  const newer = f.api.preview('repair');
  finish();
  assert.equal(await older, null);
  assert.equal(await newer, true);
  assert.equal(f.nodes.length, 3);
  assert.equal(f.contexts, 1);
  assert.equal(f.resumeCalls, 2);
});

test('partial scheduling failures release nodes without escaping into the app', async () => {
  const f = fixture({ saved: 'chime' });
  await f.api.unlock();
  f.context.createGain = () => { throw new Error('Audio graph failed'); };
  assert.equal(f.api.play('completion'), false);
  assert.equal(f.nodes.length, 1);
  assert.equal(f.nodes[0].disconnected, true);
});
