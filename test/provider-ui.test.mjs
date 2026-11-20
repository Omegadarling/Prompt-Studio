import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { createTimelineEditor } from '../public/timeline-editor.js';
import { createCompletionSounds } from '../public/completion-sounds.js';
import * as projects from '../projects.mjs';
import * as assets from '../assets.mjs';
import * as voices from '../voices.mjs';

const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8'))
  .replace(/^import \{[^}]+\} from '\/(?:(?:assets|voices|projects|project-store)\.mjs|(?:timeline-editor|completion-sounds)\.js)';\s*/gm, '');
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

// Run the actual browser handlers, deferring network replies to exercise stale drafts.
async function createUI(kind = 'ollama', extra = {}) {
  const element = tagName => ({
    tagName, value: '', textContent: '', hidden: false, disabled: false, dataset: {}, children: [], listeners: {}, attributes: {},
    classList: { add() {}, remove() {} }, addEventListener(name, fn) { this.listeners[name] = fn; },
    setAttribute(name, value) { this.attributes[name] = value; }, toggleAttribute() {},
    replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); },
    reportValidity() { return true; }, focus() {}, select() {}, click() {}, remove() {},
  });
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, element('')]));
  const get = id => elements.get(id);
  for (const [id, value] of Object.entries({ 'output-format': 'h3', timing: 'cued', 'seconds-per-chunk': '10', 'chunk-count': '4', mode: 't2v', duration: '5', creativity: 'faithful', audio: 'natural', music: 'auto', 'connection-kind': 'ollama', 'asset-new-type': 'picture' })) get(id).value = value;
  const requests = [], storageWrites = [], timeouts = [];
  const response = (data, ok = true) => ({ ok, status: ok ? 200 : 502, json: async () => data });
  const settings = { kind, baseUrl: kind === 'ollama' ? 'http://127.0.0.1:11434' : kind === 'lmstudio' ? 'http://127.0.0.1:1234' : '', model: 'saved-model', ...extra.settings };
  const context = createContext({
    ...projects, ...assets, ...voices, createTimelineEditor, createCompletionSounds,
    listSavedProjects: async () => [], saveSavedProject: async () => assert.fail('Unexpected project save'), readSavedProject: async () => assert.fail('Unexpected project open'),
    document: { getElementById: get, addEventListener() {}, createElement: element, body: { append() {} } },
    window: {}, navigator: {}, Blob, URL, AbortController, clearTimeout,
    localStorage: { getItem() { return null; }, setItem(...args) { storageWrites.push(args); } },
    setTimeout(fn, ms) { timeouts.push(ms); const timer = setTimeout(fn, ms); timer.unref(); return timer; },
    fetch: async (path, options) => {
      if (path === '/api/status?refresh=1') return response({ version: 'test', connectionFingerprint: 'saved-fingerprint', settings,
        provider: { available: true, model: settings.model, models: [settings.model], modelsLoaded: true, ...extra.provider } });
      return new Promise(resolve => requests.push({ path, input: JSON.parse(options.body), resolve }));
    },
  });
  runInContext(source, context);
  await new Promise(setImmediate);
  return {
    get, requests, storageWrites, timeouts,
    set(id, value, event = 'change') { get(id).value = value; return get(id).listeners[event](); },
    click: id => get(id).listeners.click(),
    save: () => get('connection-form').listeners.submit({ preventDefault() {} }),
    generate: () => get('rewrite-form').listeners.submit({ preventDefault() {} }),
    finish(index, data, ok = true) { requests[index].resolve(response(data, ok)); },
    capture: () => runInContext('captureProject()', context),
    dirty: () => runInContext('connectionIsDirty()', context),
    saved: () => JSON.parse(runInContext('JSON.stringify(savedConnection)', context)),
  };
}
const choices = ui => ui.get('connection-model-select').children.map(option => option.value);

test('OpenAI and Anthropic expose masked API keys and native available-model menus', async () => {
  assert.match(html, /<input\b[^>]*type="password"[^>]*id="connection-key"/);
  assert.match(html, /id="connection-key"[^>]*autocomplete="new-password"/);
  for (const [kind, label] of [['openai', 'OpenAI'], ['anthropic', 'Anthropic']]) {
    const ui = await createUI(kind, { settings: { hasApiKey: true, credentialSource: 'environment' } });
    assert.equal(ui.get('connection-kind').value, kind);
    assert.equal(ui.get('connection-key-field').hidden, false);
    assert.equal(ui.get('connection-key').value, '');
    assert.equal(ui.get('connection-key').required, false);
    assert.match(ui.get('connection-key-help').textContent, /environment/);
    assert.equal(ui.get('connection-url').disabled, true);
    assert.equal(ui.get('connection-url').required, false);
    assert.equal(ui.get('connection-model-select').hidden, false);
    assert.equal(ui.get('connection-model').disabled, true);
    assert.equal(ui.get('connection-model').required, false);
    assert.equal(ui.get('connection-test').textContent, 'Refresh models');
    assert.match(ui.get('connection-summary').textContent, new RegExp(label));
    assert.match(ui.get('asset-media-help').textContent, new RegExp(`No media files are sent to ${label}`));
    assert.equal(ui.get('video-summary-add').disabled, true);
    assert.equal(ui.dirty(), false);
  }
});

test('cloud discovery ignores malformed model drafts, reads with the draft key, and never activates a model', async () => {
  for (const kind of ['openai', 'anthropic']) {
    const ui = await createUI();
    ui.set('connection-kind', kind);
    ui.set('connection-key', 'fixture-key', 'input');
    ui.set('connection-model', 'not a model!', 'input');
    const pending = ui.click('connection-test');
    assert.deepEqual(ui.requests[0].input, { kind, baseUrl: '', model: '', apiKey: 'fixture-key' });
    ui.finish(0, { provider: { available: false, modelsLoaded: true, models: ['model-two', 'model-one'], error: 'Default unavailable.' } });
    await pending;
    assert.deepEqual(choices(ui), ['', 'not a model!', 'model-one', 'model-two']);
    assert.equal(ui.get('connection-model-select').value, '');
    assert.equal(ui.get('connection-model').value, 'not a model!');
    assert.match(ui.get('connection-result').textContent, /2 models are available/);
    assert.equal(ui.saved().kind, 'ollama');
    assert.equal(ui.requests.length, 1);
  }
});

test('provider switching preserves independent model/key drafts and clears the previous model list', async () => {
  const ui = await createUI();
  ui.set('connection-kind', 'openai');
  ui.set('connection-key', 'openai-fixture-key', 'input');
  const pending = ui.click('connection-test');
  ui.finish(0, { provider: { modelsLoaded: true, models: ['openai-a', 'openai-b'] } }); await pending;
  ui.set('connection-model-select', 'openai-b');
  ui.set('connection-kind', 'anthropic');
  assert.equal(choices(ui).includes('openai-a'), false);
  assert.equal(ui.get('connection-key').value, '');
  ui.set('connection-key', 'anthropic-fixture-key', 'input');
  ui.set('connection-model', 'claude-fixture', 'input');
  ui.set('connection-kind', 'ollama');
  assert.equal(ui.get('connection-key-field').hidden, true);
  assert.equal(ui.get('connection-key').disabled, true);
  assert.equal(ui.get('connection-model').value, 'saved-model');
  ui.set('connection-kind', 'openai');
  assert.equal(ui.get('connection-key').value, 'openai-fixture-key');
  assert.equal(ui.get('connection-model').value, 'openai-b');
  assert.equal(choices(ui).includes('openai-a'), false);
  ui.set('connection-kind', 'anthropic');
  assert.equal(ui.get('connection-key').value, 'anthropic-fixture-key');
  assert.equal(ui.get('connection-model').value, 'claude-fixture');
});

test('changing a cloud key clears model choices and ignores late success or failure', async () => {
  for (const ok of [true, false]) {
    const ui = await createUI('openai', { provider: { models: ['saved-model', 'old-key-only'] } });
    const pending = ui.click('connection-test');
    assert.equal(Object.hasOwn(ui.requests[0].input, 'apiKey'), false, 'Blank input preserves the server key');
    ui.set('connection-key', 'new-fixture-key', 'input');
    assert.equal(choices(ui).includes('old-key-only'), false);
    assert.equal(ui.dirty(), true);
    const message = ui.get('connection-result').textContent;
    ui.finish(0, ok ? { provider: { modelsLoaded: true, models: ['late-key-only'] } } : { error: 'Old key failed.' }, ok);
    await pending;
    assert.equal(choices(ui).includes('late-key-only'), false);
    assert.equal(ui.get('connection-result').textContent, message);
    assert.equal(ui.get('connection-key').value, 'new-fixture-key');
  }
});

test('saved keys clear from all provider drafts and never enter projects or browser storage', async () => {
  const ui = await createUI('anthropic');
  ui.get('prompt').value = 'Keep my creative brief.';
  ui.get('output').value = 'Keep my output.';
  ui.set('connection-key', 'private-fixture-secret', 'input');
  ui.set('connection-kind', 'openai');
  ui.set('connection-key', 'other-private-secret', 'input');
  ui.set('connection-kind', 'anthropic');
  const project = await ui.capture();
  assert.doesNotMatch(JSON.stringify(project), /private-fixture-secret|other-private-secret|apiKey/);
  assert.deepEqual(ui.storageWrites, []);
  const pending = ui.save();
  assert.equal(ui.requests[0].input.apiKey, 'private-fixture-secret');
  ui.finish(0, { settings: { kind: 'anthropic', baseUrl: '', model: 'saved-model', hasApiKey: true, credentialSource: 'saved key' },
    connectionFingerprint: 'updated', provider: { available: true, models: ['saved-model'], modelsLoaded: true } });
  await pending;
  assert.equal(ui.get('connection-key').value, '');
  assert.equal(ui.dirty(), false);
  assert.equal(Object.hasOwn(ui.saved(), 'apiKey'), false);
  ui.set('connection-kind', 'openai');
  assert.equal(ui.get('connection-key').value, 'other-private-secret');
  ui.set('connection-kind', 'anthropic');
  assert.equal(ui.get('connection-key').value, '');
  assert.equal(ui.get('prompt').value, 'Keep my creative brief.');
  assert.equal(ui.get('output').value, 'Keep my output.');
});

test('late saves preserve a newer API key and provider draft while updating the saved identity', async () => {
  const ui = await createUI('openai');
  ui.set('connection-key', 'submitted-secret', 'input');
  const pending = ui.save();
  ui.set('connection-key', 'newer-secret', 'input');
  ui.set('connection-kind', 'anthropic');
  ui.finish(0, { settings: { kind: 'openai', baseUrl: '', model: 'saved-model', hasApiKey: true },
    provider: { available: true, models: ['saved-model'] } });
  await pending;
  assert.equal(ui.get('connection-kind').value, 'anthropic');
  assert.equal(ui.saved().kind, 'openai');
  assert.match(ui.get('connection-result').textContent, /newer connection edits are still unsaved/);
  ui.set('connection-kind', 'openai');
  assert.equal(ui.get('connection-key').value, 'newer-secret');
});

test('empty or unauthorized cloud lists preserve manual IDs and show useful metadata errors', async () => {
  for (const provider of [{ models: [], modelsLoaded: true, error: 'No models available.' }, { models: [], modelsLoaded: false, error: 'Check your API key.' }]) {
    const ui = await createUI('openai');
    ui.set('connection-model-select', '');
    ui.set('connection-model', 'manual-model', 'input');
    const pending = ui.click('connection-test');
    ui.finish(0, { provider }); await pending;
    assert.equal(ui.get('connection-model').value, 'manual-model');
    assert.equal(ui.get('connection-model').hidden, false);
    assert.equal(ui.get('connection-model').required, true);
    assert.equal(ui.get('connection-model-select').value, '');
    assert.ok(ui.get('connection-result').textContent.includes(provider.error));
    assert.equal(ui.get('connection-result').dataset.state, 'error');
    assert.equal(ui.saved().model, 'saved-model');
  }
});

test('LM Studio uses its own LAN address, optional token, and local-provider explanations', async () => {
  const ui = await createUI();
  ui.set('connection-kind', 'lmstudio');
  assert.equal(ui.get('connection-url').value, 'http://127.0.0.1:1234');
  assert.equal(ui.get('connection-model').value, '');
  assert.equal(ui.get('connection-url').required, true);
  assert.equal(ui.get('connection-url').disabled, false);
  assert.equal(ui.get('connection-url-label').textContent, 'LM Studio address');
  assert.equal(ui.get('connection-key-field').hidden, false);
  assert.equal(ui.get('connection-key').required, false);
  assert.match(ui.get('connection-key-label').textContent, /Server API token.*optional/);
  assert.match(ui.get('connection-key-help').textContent, /Only needed when LM Studio server authentication is enabled/);
  assert.match(ui.get('connection-host-help').textContent, /LAN access.*with or without \/v1/);
  assert.match(ui.get('connection-provider-help').textContent, /local or LAN node/);
  ui.set('connection-url', 'http://192.168.1.20:1234/v1', 'input');
  const pending = ui.click('connection-test');
  assert.deepEqual(ui.requests[0].input, { kind: 'lmstudio', baseUrl: 'http://192.168.1.20:1234/v1', model: '' });
  ui.finish(0, { provider: { modelsLoaded: true, models: ['qwen/qwen3.5-9b', 'other-model'] } }); await pending;
  assert.equal(ui.get('connection-model-select').value, '', 'Loading names does not select a model');
  ui.set('connection-model-select', 'qwen/qwen3.5-9b');
  ui.set('connection-kind', 'ollama');
  assert.equal(ui.get('connection-url').value, 'http://127.0.0.1:11434');
  assert.equal(ui.get('connection-key').disabled, true);
  ui.set('connection-kind', 'lmstudio');
  assert.equal(ui.get('connection-url').value, 'http://192.168.1.20:1234/v1');
  assert.equal(ui.get('connection-model').value, 'qwen/qwen3.5-9b');
  assert.equal(choices(ui).includes('other-model'), false);
  assert.equal(ui.requests.length, 1);
});

test('LM Studio token hints and typed tokens stay bound to the normalized node address', async () => {
  const ui = await createUI('lmstudio', { settings: { baseUrl: 'http://192.168.1.20:1234', hasApiKey: true } });
  assert.match(ui.get('connection-key-help').textContent, /token is configured for this node/);
  ui.set('connection-url', 'http://192.168.1.20:1234/v1/', 'input');
  assert.equal(ui.dirty(), false, '/v1 is an equivalent connection address');
  ui.set('connection-key', 'node-token', 'input');
  ui.set('connection-url', 'http://192.168.1.20:1234/', 'input');
  assert.equal(ui.get('connection-key').value, 'node-token');
  ui.set('connection-url', 'http://192.168.1.21:1234', 'input');
  assert.equal(ui.get('connection-key').value, '', 'Do not carry a typed token to another node');
  assert.doesNotMatch(ui.get('connection-key-help').textContent, /token is configured for this node/);
  assert.equal(ui.dirty(), true);
  const pending = ui.click('connection-test');
  assert.equal(Object.hasOwn(ui.requests[0].input, 'apiKey'), false);
  ui.finish(0, { provider: { models: [], error: 'Authentication is enabled. Enter a token.' } }); await pending;
  assert.match(ui.get('connection-result').textContent, /Enter a token/);
  ui.set('connection-url', 'http://192.168.1.20:1234/v1', 'input');
  assert.match(ui.get('connection-key-help').textContent, /token is configured for this node/);
});

test('LM Studio model discovery uses exact IDs and ignores replies from an earlier node', async () => {
  const ui = await createUI('lmstudio', { settings: { model: 'model-id' }, provider: { models: ['model-id:latest', 'old-node-model'] } });
  const retained = ui.get('connection-model-select').children.find(option => option.value === 'model-id');
  assert.match(retained.textContent, /not in this node’s list/, 'LM Studio IDs do not inherit Ollama latest-tag aliases');
  const pending = ui.click('connection-test');
  ui.set('connection-url', 'http://192.168.1.21:1234/v1', 'input');
  ui.finish(0, { provider: { modelsLoaded: true, models: ['stale-node-model'] } }); await pending;
  assert.equal(choices(ui).includes('stale-node-model'), false);
  assert.equal(choices(ui).includes('old-node-model'), false);
  assert.equal(ui.get('connection-model').value, 'model-id');
  assert.equal(ui.saved().baseUrl, 'http://127.0.0.1:1234');
});

test('LM Studio generation and repair get local time budgets and leave media on Ollama', async () => {
  const ui = await createUI('lmstudio');
  assert.match(ui.get('connection-message').textContent, /chosen local or LAN node/);
  assert.doesNotMatch(ui.get('connection-message').textContent, /sent to this cloud model|API account/);
  assert.equal(ui.get('video-summary-add').disabled, true);
  assert.match(ui.get('asset-media-help').textContent, /No media files are sent to LM Studio/);
  ui.set('prompt', 'A robot waves.', 'input');
  const generating = ui.generate();
  assert.equal(ui.timeouts.at(-1), 1810000);
  assert.match(ui.get('feedback').textContent, /LM Studio.*30 minutes/);
  ui.finish(0, { text: 'A draft with a format issue.', validation: { errors: ['A required section is missing.'], warnings: [] } }); await generating;
  assert.equal(ui.get('repair-button').disabled, false);
  const repairing = ui.click('repair-button');
  assert.equal(ui.timeouts.at(-1), 1810000, 'A part-by-part local fix shares the generation-length budget');
  assert.equal(ui.requests[1].path, '/api/repair');
  ui.finish(1, { error: 'Synthetic repair failure.' }, false); await repairing;
  assert.equal(ui.get('output').value, 'A draft with a format issue.');
  assert.equal(ui.requests.length, 2);
});


test('OpenRouter shows a masked key and tests and saves the entered credential', async () => {
  const ui = await createUI();
  ui.set('connection-kind', 'openrouter');
  assert.equal(ui.get('connection-key-field').hidden, false);
  assert.equal(ui.get('connection-key').disabled, false);
  assert.equal(ui.get('connection-key-label').textContent, 'OpenRouter API key');
  assert.equal(ui.get('connection-model-select').hidden, true);
  ui.set('connection-model', 'vendor/model', 'input');
  ui.set('connection-key', 'fixture-openrouter-key', 'input');
  const tested = ui.click('connection-test');
  assert.equal(ui.requests[0].input.apiKey, 'fixture-openrouter-key');
  ui.finish(0, { provider: { available: true } });
  await tested;
  const saved = ui.save();
  assert.equal(ui.requests[1].input.apiKey, 'fixture-openrouter-key');
  ui.finish(1, { settings: { kind: 'openrouter', baseUrl: '', model: 'vendor/model', hasApiKey: true, credentialSource: 'saved on server' }, provider: { available: true }, connectionFingerprint: 'new-fingerprint' });
  await saved;
  assert.equal(ui.get('connection-key').value, '');
  assert.match(ui.get('connection-key-help').textContent, /Leave blank to keep it/);
  assert.equal(JSON.stringify(ui.capture()).includes('fixture-openrouter-key'), false);
});
