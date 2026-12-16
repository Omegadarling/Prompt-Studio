import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { createTimelineEditor } from '../public/timeline-editor.js';
import * as projects from '../projects.mjs';
import { numberAssets, serializeAssets, MAX_ASSETS, MAX_ASSET_DESCRIPTION_LENGTH, MAX_REFERENCE_NOTES_LENGTH } from '../assets.mjs';
import { VOICE_PRESETS, VOICE_GROUPS, MAX_CHARACTER_VOICES, MAX_VOICE_DESCRIPTION_LENGTH, MAX_CHARACTER_NAME_LENGTH } from '../voices.mjs';

const source = (await readFile(new URL('../public/app.js', import.meta.url), 'utf8')).replace(/^import \{[^}]+\} from '\/(?:(?:assets|voices|projects|project-store)\.mjs|(?:timeline-editor|completion-sounds)\.js)';\s*/gm, '');
const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');

// Execute shipped event handlers against a small DOM with deferred synthetic API responses.
async function createUI(providerKind = 'ollama', { clipboardAvailable = true, available = true, models = [], model = 'fixture', statusOverride = {}, virtualClock = false } = {}) {
  // Record which cue each finished action requests. Synthesis is tested separately.
  const sounds = { selected: { completion: 'none', error: 'none', repair: 'none' }, volume: 100, events: [], completed: [], previews: [], get calls() { return this.events.length; } };
  const createCompletionSounds = () => ({
    choices: [],
    getChoice(event) { return sounds.selected[event]; },
    select(event, value) { sounds.selected[event] = value; return value; },
    get volume() { return sounds.volume; },
    setVolume(value) { sounds.volume = value; },
    unlock: async () => true,
    play(event) {
      sounds.events.push(event);
      if (sounds.volume === 0 || sounds.selected[event] === 'none') return false;
      sounds.completed.push(sounds.selected[event]);
      return true;
    },
    async preview(event) {
      if (sounds.volume === 0 || sounds.selected[event] === 'none') return false;
      sounds.previews.push(sounds.selected[event]);
      return sounds.previewResult ? sounds.previewResult() : true;
    },
  });
  const downloads = [];
  const blobs = new Map();
  let selected;
  const element = (tagName = '') => ({
    tagName, value: '', textContent: '', hidden: false, disabled: false, dataset: {}, children: [],
    listeners: {}, attributes: {}, classList: { add() {}, remove() {} },
    addEventListener(name, handler) { this.listeners[name] = handler; },
    setAttribute(name, value) { this.attributes[name] = value; }, toggleAttribute() {},
    replaceChildren(...items) { this.children = items; }, append(...items) { this.children.push(...items); },
    reportValidity() { return true; }, focus() {}, select() { selected = this; },
    click() { if (this.tagName === 'a') downloads.push({ name: this.download, blob: blobs.get(this.href) }); }, remove() {},
  });
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, element()]));
  const get = (id) => elements.get(id);
  for (const [id, value] of Object.entries({ 'output-format': 'h3', timing: 'cued', 'seconds-per-chunk': '10', 'chunk-count': '4', mode: 't2v', duration: '5', creativity: 'faithful', audio: 'natural', music: 'auto', 'connection-kind': 'ollama', 'asset-new-type': 'picture' })) get(id).value = value;
  for (const id of ['example-confirmation', 'asset-review', 'storyboard-report-section']) get(id).hidden = true;
  const requests = [];
  const timeouts = [];
  let now = 1000;
  let timerId = 0;
  const scheduled = new Map();
  const clearUITimeout = timer => virtualClock ? scheduled.delete(timer) : clearTimeout(timer);
  let copied = '';
  const response = (data, ok = true) => ({ ok, status: ok ? 200 : 502, json: async () => data });
  const context = createContext({ createTimelineEditor, createCompletionSounds,
    ...projects, listSavedProjects: async () => [], saveSavedProject: async () => { throw new Error('Unexpected project save'); }, readSavedProject: async () => { throw new Error('Unexpected project open'); },
    document: { getElementById: get, addEventListener() {}, createElement: element, body: { append() {} },
      execCommand(command) { if (command !== 'copy' || !selected) return false; copied = selected.value; return true; } },
    window: {}, navigator: { clipboard: clipboardAvailable ? { writeText: async (text) => { copied = text; } } : undefined },
    URL: class extends URL {
      static createObjectURL(blob) { const url = `blob:synthetic-${blobs.size}`; blobs.set(url, blob); return url; }
      static revokeObjectURL(url) { blobs.delete(url); }
    }, Blob, AbortController, TextDecoder, clearTimeout: clearUITimeout,
    Date: virtualClock ? class extends Date { static now() { return now; } } : Date,
    numberAssets, serializeAssets, MAX_ASSETS, MAX_ASSET_DESCRIPTION_LENGTH, MAX_REFERENCE_NOTES_LENGTH,
    VOICE_PRESETS, VOICE_GROUPS, MAX_CHARACTER_VOICES, MAX_VOICE_DESCRIPTION_LENGTH, MAX_CHARACTER_NAME_LENGTH,
    setTimeout(fn, ms) {
      timeouts.push(ms);
      if (virtualClock) { const id = ++timerId; scheduled.set(id, { fn, at: now + ms }); return id; }
      const timer = setTimeout(fn, ms); timer.unref(); return timer;
    },
    fetch: async (path, options) => {
      if (path === '/api/status?refresh=1') return response({
        version: '1.5.0', connectionFingerprint: 'fixture', hosting: { label: 'test' }, ...statusOverride,
        settings: { kind: providerKind, baseUrl: providerKind === 'ollama' ? 'http://127.0.0.1:11434' : '', model, ...statusOverride.settings },
        provider: { available, model, models, error: available ? '' : 'Offline', ...statusOverride.provider },
      });
      return new Promise((resolve) => requests.push({ path, input: JSON.parse(options.body), options, resolve }));
    },
  });
  runInContext(source, context);
  await new Promise(setImmediate);
  return {
    get, requests, timeouts, downloads, sounds, copied: () => copied,
    set(id, value, event = 'change') { get(id).value = value; get(id).listeners[event](); },
    click: (id) => get(id).listeners.click(),
    saveConnection: () => get('connection-form').listeners.submit({ preventDefault() {} }),
    generate: () => get('rewrite-form').listeners.submit({ preventDefault() {} }),
    finish(index, data, ok = true) { requests[index].resolve(response(data, ok)); },
    stream(index) {
      let controller;
      let cancelled = false;
      const request = requests[index];
      const abort = () => controller.error(new DOMException('The request was aborted.', 'AbortError'));
      const stream = new ReadableStream({
        start(value) { controller = value; request.options.signal.addEventListener('abort', abort, { once: true }); },
        cancel() { cancelled = true; request.options.signal.removeEventListener('abort', abort); },
      });
      request.resolve(new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } }));
      const encoder = new TextEncoder();
      return {
        write(value) { controller.enqueue(typeof value === 'string' ? encoder.encode(value) : value); },
        event(value) { controller.enqueue(encoder.encode(JSON.stringify(value) + '\n')); },
        end() { request.options.signal.removeEventListener('abort', abort); controller.close(); },
        cancelled: () => cancelled,
      };
    },
    advance(milliseconds) {
      assert.ok(virtualClock, 'Enable the virtual clock before advancing time');
      const end = now + milliseconds;
      while (true) {
        const next = [...scheduled].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; scheduled.delete(next[0]); next[1].fn();
      }
      now = end;
    },
    pendingTimers: () => scheduled.size,
  };
}

function nodes(node) { return [node, ...node.children.flatMap(nodes)]; }
function addPicture(ui, description = 'A red robot on a neutral background.') {
  ui.click('asset-add');
  const card = ui.get('asset-list').children.at(-1);
  const input = nodes(card).find((node) => node.tagName === 'textarea');
  input.value = description; input.listeners.input();
  return card.dataset.assetId;
}

const valid = { errors: [], warnings: [] };
const script = '[shared]\nA red robot.\n\n[chunk 1]\nThe robot waves.';
const storyboardInputs = { shared_continuity: 'A red robot.', script: '[chunk 1]\nThe robot waves.' };
const storyboardResult = (extras = {}) => ({ text: script, storyboardInputs, validation: valid, ...extras });
const modelChoices = ui => ui.get('connection-model-select').children.map(option => option.value);
const ollamaSettings = model => ({ kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model });

test('Ollama presents installed model IDs in a native picker and only saves an explicit selection', async () => {
  const ui = await createUI('ollama', { models: ['fixture', 'qwen3.5:9b', 'minicpm-v:latest'] });
  assert.match(html, /<select\b[^>]*id="connection-model-select"/);
  assert.deepEqual(new Set(modelChoices(ui).filter(Boolean)), new Set(['fixture', 'qwen3.5:9b', 'minicpm-v:latest']));
  assert.ok(modelChoices(ui).includes(''), 'Manual entry remains an explicit fallback');
  assert.equal(ui.get('connection-model-select').hidden, false);
  assert.equal(ui.get('connection-model-select').value, 'fixture');
  assert.equal(ui.get('connection-model').hidden, true);
  assert.equal(ui.get('connection-model').disabled, true, 'A hidden model text field must not block native validation');
  assert.equal(ui.get('connection-test').textContent, 'Refresh models');
  ui.set('prompt', 'An unchanged source.', 'input'); ui.set('output', 'An unchanged editable result.', 'input');
  await ui.click('project-export'); const projectBefore = JSON.parse(await ui.downloads.at(-1).blob.text());
  const validationBefore = ui.get('validation-title').textContent;
  ui.set('connection-model-select', 'qwen3.5:9b');
  assert.equal(ui.get('connection-model').value, 'qwen3.5:9b');
  assert.equal(ui.get('connection-model-select').value, 'qwen3.5:9b');
  assert.equal(ui.requests.length, 0, 'Choosing a model neither saves nor starts inference');
  assert.match(ui.get('connection-result').textContent, /unsaved/i);
  assert.match(ui.get('connection-summary').textContent, /fixture/);
  assert.equal(ui.get('generate-button').disabled, true, 'Generation waits for the explicit Save connection');
  await ui.generate(); assert.equal(ui.requests.length, 0);
  await ui.click('project-export');
  assert.deepEqual(JSON.parse(await ui.downloads.at(-1).blob.text()), projectBefore);
  assert.equal(ui.get('validation-title').textContent, validationBefore);
  const saving = ui.saveConnection();
  assert.equal(ui.requests[0].path, '/api/settings');
  assert.deepEqual(ui.requests[0].input, ollamaSettings('qwen3.5:9b'));
  ui.finish(0, { settings: ollamaSettings('qwen3.5:9b'), connectionFingerprint: 'updated-fixture', provider: { available: true, model: 'qwen3.5:9b', models: ['qwen3.5:9b', 'newly-installed:latest'] } }); await saving;
  assert.match(ui.get('connection-summary').textContent, /qwen3\.5:9b/);
  assert.deepEqual(new Set(modelChoices(ui).filter(Boolean)), new Set(['qwen3.5:9b', 'newly-installed:latest']));
  assert.equal(ui.get('generate-button').disabled, false);
  assert.equal(ui.get('prompt').value, 'An unchanged source.');
  assert.equal(ui.get('output').value, 'An unchanged editable result.');
  assert.equal(ui.sounds.calls, 0);
  assert.equal(ui.requests.length, 1);
});

test('missing current Ollama models stay selected and installed alternatives remain available when provider is unavailable', async () => {
  const ui = await createUI('ollama', { available: false, model: 'not-installed:custom', models: [{ name: 'qwen3.5:9b' }, { model: 'minicpm-v:latest' }] });
  assert.equal(ui.get('connection-model').value, 'not-installed:custom');
  assert.equal(ui.get('connection-model-select').value, 'not-installed:custom');
  assert.deepEqual(new Set(modelChoices(ui).filter(Boolean)), new Set(['not-installed:custom', 'qwen3.5:9b', 'minicpm-v:latest']));
  assert.match(ui.get('connection-model-select').children.find(option => option.value === 'not-installed:custom').textContent, /not in.*list|current selection/i);
  ui.set('connection-model-select', 'qwen3.5:9b');
  assert.equal(ui.get('connection-model').value, 'qwen3.5:9b');
  assert.equal(ui.requests.length, 0);
  assert.match(ui.get('connection-summary').textContent, /not-installed:custom/);
  const refreshing = ui.click('connection-test');
  assert.equal(ui.requests[0].path, '/api/connection/test');
  ui.finish(0, { provider: { available: false, model: 'qwen3.5:9b', models: ['available-alternative:latest'], error: 'Requested model is not installed.' } }); await refreshing;
  assert.ok(modelChoices(ui).includes('available-alternative:latest'), 'An unavailable current model must not discard a successful tags response');
  assert.equal(ui.get('connection-model').value, 'qwen3.5:9b');
  assert.equal(ui.get('connection-model-select').value, 'qwen3.5:9b');
  assert.match(ui.get('connection-summary').textContent, /not-installed:custom/, 'Refresh does not replace saved settings');
});

test('Ollama can refresh installed models with a blank model while Save still requires a model', async () => {
  const ui = await createUI('ollama', { model: '', models: ['fixture', 'another:latest'] });
  assert.equal(ui.get('connection-model-select').value, '', 'Initial status never implicitly selects the first installed model');
  assert.equal(ui.get('connection-model').value, '');
  assert.equal(ui.get('connection-model').hidden, false);
  assert.equal(ui.get('connection-model').disabled, false);
  assert.equal(ui.get('connection-model').required, true);
  ui.set('connection-model', '', 'input');
  ui.get('connection-form').reportValidity = () => false;
  const refreshing = ui.click('connection-test');
  assert.equal(ui.requests.length, 1, 'Refresh validates the Ollama URL without requiring a model');
  assert.deepEqual(ui.requests[0].input, ollamaSettings(''));
  ui.finish(0, { provider: { available: false, models: ['installed-without-selection:latest'], error: 'Choose a model.' } }); await refreshing;
  assert.ok(modelChoices(ui).includes('installed-without-selection:latest'));
  assert.equal(ui.get('connection-model').value, '', 'Refreshing never silently chooses the first installed model');
  assert.equal(ui.get('connection-model-select').value, '');
  assert.equal(ui.get('connection-model').hidden, false);
  await ui.saveConnection();
  assert.equal(ui.requests.length, 1, 'Save cannot persist a blank model');
  ui.get('connection-form').reportValidity = () => true;
  await ui.saveConnection();
  assert.equal(ui.requests.length, 1, 'The handler also rejects a blank model independent of native validity');
  ui.get('connection-url').reportValidity = () => false;
  await ui.click('connection-test');
  assert.equal(ui.requests.length, 1, 'Refresh still validates the Ollama URL');
});

test('a malformed manual model cannot block discovery and remains editable after the list loads', async () => {
  const ui = await createUI('ollama', { models: ['fixture'] });
  ui.set('connection-model-select', '');
  ui.set('connection-model', 'qwen 3.5 ???', 'input');
  ui.get('connection-form').reportValidity = () => false;
  ui.get('connection-model').reportValidity = () => false;
  const pending = ui.click('connection-test');
  assert.equal(ui.requests.length, 1, 'A valid node address is sufficient for discovery');
  assert.equal(ui.requests[0].path, '/api/connection/test');
  assert.deepEqual(ui.requests[0].input, ollamaSettings(''), 'Discovery omits the malformed draft instead of sending it to model validation');
  assert.equal(ui.get('connection-model').value, 'qwen 3.5 ???', 'Request normalization must not erase the local draft');
  ui.finish(0, { provider: { available: false, model: 'missing-node-default:latest', models: ['qwen3.5:9b', 'minicpm-v:latest'], error: 'Default model is missing.' } }); await pending;
  assert.ok(modelChoices(ui).includes('qwen3.5:9b'));
  assert.ok(modelChoices(ui).includes('minicpm-v:latest'));
  assert.equal(ui.get('connection-model').value, 'qwen 3.5 ???');
  assert.equal(ui.get('connection-model-select').value, '');
  assert.equal(ui.get('connection-model').hidden, false);
  assert.equal(ui.get('connection-model').disabled, false);
  assert.match(ui.get('connection-summary').textContent, /fixture/);
  assert.equal(ui.requests.length, 1, 'Discovery neither saves the malformed draft nor starts inference');
});

test('model discovery checks the current selection against returned names even when the node default is unavailable', async () => {
  for (const currentModel of ['qwen3.5:latest', 'qwen3.5']) {
    const ui = await createUI('ollama', { model: currentModel, models: ['qwen3.5:latest'] });
    const pending = ui.click('connection-test');
    assert.equal(ui.requests[0].input.model, '', 'Refresh discovers the node without testing a particular model');
    ui.finish(0, { provider: { available: false, model: 'missing-node-default:latest', models: ['qwen3.5:latest', 'minicpm-v:latest'], error: 'Default model is not installed.' } }); await pending;
    assert.equal(ui.get('connection-model').value, currentModel);
    assert.equal(ui.get('connection-model-select').value, currentModel);
    assert.equal(ui.get('connection-result').dataset.state, 'info');
    assert.match(ui.get('connection-result').textContent, /installed.*available.*saved connection is unchanged/i);
    assert.doesNotMatch(ui.get('connection-result').textContent, /current model is not|not installed|unavailable|failed/i, 'The missing node default must not mislabel a listed selection or its :latest alias');
    assert.equal(ui.requests.length, 1);
  }
});

test('manual model entry and OpenRouter keep usable required fields without leaking Ollama choices', async () => {
  const ui = await createUI('ollama', { models: ['fixture', 'vision:latest'] });
  ui.set('connection-model-select', '');
  ui.set('connection-model', 'custom-model:my-tag', 'input');
  assert.equal(ui.get('connection-model').hidden, false);
  assert.equal(ui.get('connection-model').disabled, false);
  assert.equal(ui.get('connection-model').required, true);
  assert.equal(ui.get('connection-model-select').value, '');
  ui.set('connection-kind', 'openrouter');
  assert.equal(ui.get('connection-model-select').hidden, true);
  assert.equal(ui.get('connection-model-select').disabled, true);
  assert.equal(ui.get('connection-model-select').required, false);
  assert.equal(ui.get('connection-model').hidden, false);
  assert.equal(ui.get('connection-model').disabled, false);
  assert.equal(ui.get('connection-model').required, true);
  assert.equal(ui.get('connection-url').disabled, true);
  assert.equal(ui.get('connection-url').required, false);
  assert.equal(ui.get('connection-test').textContent, 'Test connection');
  assert.equal(modelChoices(ui).includes('vision:latest'), false);
  ui.set('connection-model', 'vendor/cloud-model', 'input');
  const testing = ui.click('connection-test');
  assert.deepEqual(ui.requests[0].input, { kind: 'openrouter', baseUrl: '', model: 'vendor/cloud-model' });
  ui.finish(0, { provider: { available: true, model: 'vendor/cloud-model', models: [{ id: 'vendor/another-cloud-model' }] } }); await testing;
  assert.equal(ui.get('connection-model-select').hidden, true);
  assert.equal(ui.get('connection-model').value, 'vendor/cloud-model');
  ui.set('connection-kind', 'ollama');
  assert.equal(ui.get('connection-model').value, 'custom-model:my-tag', 'Provider switching preserves each model draft');
  assert.equal(modelChoices(ui).includes('vendor/another-cloud-model'), false);
  assert.equal(ui.get('connection-test').textContent, 'Refresh models');
  assert.equal(ui.requests.length, 1, 'Provider changes never save or generate');
});

test('empty or failed model refreshes preserve manual drafts and do not select an unrelated model', async () => {
  for (const [result, ok] of [
    [{ provider: { available: false, models: [], error: 'No installed models.' } }, true],
    [{ provider: { available: false, error: 'Tags unavailable.' } }, true],
    [{ error: 'Ollama could not be reached.' }, false],
  ]) {
    const ui = await createUI('ollama', { models: ['fixture', 'another:latest'] });
    ui.set('connection-model-select', ''); ui.set('connection-model', 'keep-this:custom', 'input');
    const pending = ui.click('connection-test'); ui.finish(0, result, ok); await pending;
    assert.equal(ui.get('connection-model').value, 'keep-this:custom');
    assert.equal(ui.get('connection-model').hidden, false);
    assert.equal(ui.get('connection-model').disabled, false);
    assert.equal(ui.get('connection-model-select').value, '');
    assert.match(ui.get('connection-summary').textContent, /fixture/);
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.sounds.calls, 0);
  }
});

test('editing the Ollama address clears old models while preserving the current model draft', async () => {
  const ui = await createUI('ollama', { models: ['fixture', 'other-host-only:latest'] });
  ui.set('connection-model-select', 'other-host-only:latest');
  ui.set('connection-url', 'http://new-host.test:11434', 'input');
  assert.equal(ui.get('connection-model').value, 'other-host-only:latest');
  assert.equal(modelChoices(ui).includes('fixture'), false, 'The old host list is no longer offered');
  assert.ok(modelChoices(ui).includes('other-host-only:latest'), 'The current draft can remain as a retained option');
  const refreshing = ui.click('connection-test');
  assert.equal(ui.requests[0].input.baseUrl, 'http://new-host.test:11434');
  ui.finish(0, { provider: { available: false, models: ['new-host-model:latest'], error: 'Requested model is missing.' } }); await refreshing;
  assert.ok(modelChoices(ui).includes('new-host-model:latest'));
  assert.equal(ui.get('connection-model').value, 'other-host-only:latest');
  assert.match(ui.get('connection-summary').textContent, /fixture/);
});

test('late model refresh results or failures cannot overwrite a changed address, provider, or model draft', async () => {
  for (const [field, value, event] of [
    ['connection-url', 'http://changed-host.test:11434', 'input'],
    ['connection-kind', 'openrouter', 'change'],
    ['connection-model', 'newer-model:manual', 'input'],
  ]) {
    for (const ok of [true, false]) {
      const ui = await createUI('ollama', { models: ['fixture', 'old-list-model:latest'] });
      if (field === 'connection-model') ui.set('connection-model-select', '');
      const pending = ui.click('connection-test');
      ui.set(field, value, event);
      const afterEdit = modelChoices(ui);
      const messageAfterEdit = ui.get('connection-result').textContent;
      ui.finish(0, ok ? { provider: { available: true, model: 'fixture', models: ['late-response-model:latest'] } } : { error: 'Stale host failed.' }, ok); await pending;
      assert.equal(ui.get(field).value, value, field);
      assert.deepEqual(modelChoices(ui), afterEdit, field);
      assert.equal(modelChoices(ui).includes('late-response-model:latest'), false, field);
      assert.equal(ui.get('connection-result').textContent, messageAfterEdit, 'Late failures also leave newer draft feedback intact');
      assert.match(ui.get('connection-summary').textContent, /fixture/, field);
      assert.equal(ui.requests.length, 1);
    }
  }
});

const repairIssues = { errors: ['The output needs a missing format field.'], warnings: ['Review the action timing.'] };
const repairResult = (extras = {}) => ({
  text: 'A repaired draft.', validation: valid, previousValidation: repairIssues,
  repair: { accepted: true, changed: true, reason: 'accepted' }, ...extras,
});
async function checkRepairDraft(ui, issues = repairIssues) {
  const index = ui.requests.length;
  const checking = ui.click('validate-button');
  assert.equal(ui.requests[index].path, '/api/validate');
  ui.finish(index, issues); await checking;
}
const renderedIssues = (ui, className) => ui.get('validation-details').children.find(list => list.className === className)?.children.map(item => item.textContent) || [];

test('an applied AI fix replaces the issue list and summarizes resolved and remaining issues beside validation', async () => {
  assert.ok(html.indexOf('id="validation-repair-summary"') > html.indexOf('id="validation-title"'));
  assert.ok(html.indexOf('id="validation-repair-summary"') < html.indexOf('id="validation-details"'), 'The repair outcome stays above the issue list');
  const before = { errors: ['Missing scene field.', 'Missing sound field.', 'Missing music field.'], warnings: ['Old generation-only warning.', 'Old timing note.'] };
  for (const after of [
    { errors: ['Missing music field.'], warnings: ['Fresh timing review note.'] },
    { errors: [], warnings: [] },
  ]) {
    const ui = await createUI(); ui.set('repair-sound', 'resolve');
    ui.set('prompt', 'A ceramic robot waves.', 'input'); ui.set('output', 'Original draft.', 'input');
    await checkRepairDraft(ui, before);
    assert.match(ui.get('validation-description').textContent, /3 issues need attention/);
    const pending = ui.click('repair-button');
    ui.finish(1, repairResult({ validation: after, previousValidation: before })); await pending;
    assert.deepEqual(renderedIssues(ui, 'validation-errors'), after.errors);
    assert.deepEqual(renderedIssues(ui, 'validation-warnings'), after.warnings);
    assert.doesNotMatch(nodes(ui.get('validation-details')).map(node => node.textContent).join(' '), /Missing scene field|Missing sound field|Old generation-only|Old timing note/);
    assert.equal(ui.get('validation-box').dataset.state, after.errors.length ? 'error' : 'valid');
    if (after.errors.length) assert.match(ui.get('validation-description').textContent, /1 issue needs attention/);
    else assert.equal(ui.get('validation-title').textContent, 'Structural checks passed');
    const summary = ui.get('validation-repair-summary');
    assert.equal(summary.hidden, false);
    assert.match(summary.textContent, /applied/i);
    assert.match(summary.textContent, new RegExp(`${3 - after.errors.length} (?:format )?issues? (?:fixed|resolved)`, 'i'));
    assert.match(summary.textContent, after.errors.length ? /1 (?:format )?issue remains/i : /(?:no|0) (?:format )?issues remain/i);
    assert.deepEqual(ui.sounds.events, ['repair']);
    assert.deepEqual(ui.sounds.completed, ['resolve']);
    await ui.click('repair-undo');
    assert.equal(ui.get('output').value, 'Original draft.');
    assert.deepEqual(renderedIssues(ui, 'validation-errors'), before.errors);
    assert.deepEqual(renderedIssues(ui, 'validation-warnings'), before.warnings);
    assert.equal(summary.hidden, false);
    assert.match(summary.textContent, /undone|restored/i);
    assert.match(ui.get('validation-description').textContent, /3 issues need attention/);
    assert.equal(ui.sounds.calls, 1, 'Refreshing issues and undo never add completion sounds');
    assert.equal(ui.requests.length, 2, 'Undo restores the checked snapshot without another request');
  }
});

test('an improving AI fix identifies new issues using fresh server checks and Undo restores the exact storyboard pair', async () => {
  const before = { errors: ['Missing speaker ID.', 'Missing shot label.'], warnings: ['Old review note.'] };
  const serverBefore = { errors: [...before.errors, 'Missing language tag.', 'Missing style sentence.'], warnings: ['Fresh review note.'] };
  const after = { errors: ['Missing shot label.', 'An event falls outside its shot.'], warnings: ['Review the repaired timing.'] };
  const ui = await createUI(); ui.set('completion-sound', 'chime');
  ui.set('output-format', 'storyboard'); ui.set('prompt', 'A red robot waves.', 'input'); addPicture(ui);
  const generating = ui.generate();
  ui.finish(0, storyboardResult({ validation: before, storyboardReport: 'Original timing report.' })); await generating;
  const soundsBefore = ui.sounds.calls;
  const pending = ui.click('repair-button');
  const repairedPair = { shared_continuity: 'Repaired continuity.', script: 'Repaired chunk script.' };
  ui.finish(1, repairResult({ storyboardInputs: repairedPair, storyboardReport: 'Repaired timing report.', previousValidation: serverBefore, validation: after })); await pending;
  assert.equal(ui.get('output').value, repairedPair.script);
  assert.equal(ui.get('shared-continuity-output').value, repairedPair.shared_continuity);
  assert.equal(ui.get('storyboard-report').textContent, 'Repaired timing report.');
  assert.equal(ui.get('validation-repair-summary').textContent, 'AI fix applied. 3 format issues fixed. 1 new format issue. 2 format issues remain. Issue list updated.');
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), ['Missing shot label.', 'New: An event falls outside its shot.']);
  assert.deepEqual(renderedIssues(ui, 'validation-warnings'), after.warnings);
  assert.equal(ui.get('repair-button').disabled, false, 'Remaining issues can be fixed with another explicit request');
  assert.equal(ui.sounds.calls, soundsBefore + 1);
  await ui.click('repair-undo');
  assert.equal(ui.get('output').value, storyboardInputs.script);
  assert.equal(ui.get('shared-continuity-output').value, storyboardInputs.shared_continuity);
  assert.equal(ui.get('storyboard-report').textContent, 'Original timing report.');
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), before.errors);
  assert.deepEqual(renderedIssues(ui, 'validation-warnings'), before.warnings);
  assert.equal(ui.sounds.calls, soundsBefore + 1, 'Undo is silent');
  assert.equal(ui.requests.length, 2, 'No automatic follow-up request is sent');
});

test('AI fix progress falls back to the checked UI snapshot when an older response omits previous validation', async () => {
  const before = { errors: ['Missing speaker ID.', 'Missing shot label.'], warnings: [] };
  const ui = await createUI(); ui.set('prompt', 'A robot waves.', 'input'); ui.set('output', 'Original draft.', 'input');
  await checkRepairDraft(ui, before);
  const pending = ui.click('repair-button');
  ui.finish(1, repairResult({ previousValidation: undefined, validation: { errors: ['Missing shot label.'], warnings: [] } })); await pending;
  assert.match(ui.get('validation-repair-summary').textContent, /1 format issue fixed\. 1 format issue remains/);
  assert.doesNotMatch(ui.get('validation-repair-summary').textContent, /new format issue/);
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), ['Missing shot label.']);
});

test('a selective AI fix explains that useful portions were kept and remains undoable', async () => {
  const before = { errors: ['Missing speaker ID.', 'Missing shot label.', 'Missing style sentence.'], warnings: [] };
  const after = { errors: ['Missing shot label.'], warnings: ['Review the scene.'] };
  const ui = await createUI(); ui.set('completion-sound', 'bell');
  ui.set('prompt', 'A robot waves.', 'input'); ui.set('output', 'Original draft.', 'input');
  await checkRepairDraft(ui, before);
  const pending = ui.click('repair-button');
  ui.finish(1, repairResult({ previousValidation: before, validation: after, repair: { accepted: true, changed: true, reason: 'accepted', partial: true } })); await pending;
  assert.equal(ui.get('validation-repair-summary').textContent, 'AI fixes applied where they improved the script. 2 format issues fixed. 1 format issue remains. Issue list updated.');
  assert.equal(ui.get('output').value, 'A repaired draft.');
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), after.errors);
  assert.equal(ui.sounds.calls, 1);
  await ui.click('repair-undo');
  assert.equal(ui.get('output').value, 'Original draft.');
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), before.errors);
  assert.equal(ui.sounds.calls, 1);
});

test('automatic format fixes update the paired output and can be undone', async () => {
  const before = { errors: ['Missing speaker ID.', 'Missing summary task prefix.'], warnings: [] };
  const ui = await createUI(); ui.set('output-format', 'storyboard'); ui.set('prompt', 'A robot says Ready.', 'input'); addPicture(ui);
  const generating = ui.generate(); ui.finish(0, storyboardResult({ validation: before })); await generating;
  const pending = ui.click('repair-button');
  const fixed = { shared_continuity: storyboardInputs.shared_continuity, script: 'Automatically formatted script.' };
  ui.finish(1, repairResult({ storyboardInputs: fixed, previousValidation: before,
    validation: { errors: [], warnings: ['Review the scene.'] }, repair: { accepted: true, changed: true, reason: 'accepted', automatic: true } })); await pending;
  assert.equal(ui.get('validation-repair-summary').textContent, 'Format fixes applied automatically. 2 format issues fixed. No format issues remain. Issue list updated.');
  assert.equal(ui.get('output').value, fixed.script);
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), []);
  await ui.click('repair-undo');
  assert.equal(ui.get('output').value, storyboardInputs.script);
  assert.equal(ui.get('shared-continuity-output').value, storyboardInputs.shared_continuity);
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), before.errors);
  assert.equal(ui.requests.length, 2);
});

test('rejected, unchanged, and identical-pair AI replies refresh checks for the kept script without retaining old warnings', async () => {
  const before = { errors: ['Missing scene field.', 'Missing sound field.'], warnings: ['Old automatic-correction warning.'] };
  const after = { errors: ['Missing scene field.', 'Missing sound field.'], warnings: ['Fresh reference review note.'] };
  for (const repair of [
    { accepted: false, changed: false, reason: 'regression' },
    { accepted: false, changed: false, reason: 'unchanged' },
    { accepted: true, changed: true, reason: 'accepted' },
  ]) {
    const ui = await createUI(); ui.set('completion-sound', 'chime');
    ui.set('output-format', 'storyboard'); ui.set('prompt', 'A red robot waves.', 'input'); addPicture(ui);
    const generating = ui.generate();
    ui.finish(0, storyboardResult({ validation: before, storyboardReport: 'Original timing report.' })); await generating;
    ui.get('repair-guidance').value = 'Preserve the subject and ending.';
    const soundsBefore = ui.sounds.calls;
    const pending = ui.click('repair-button');
    ui.finish(1, repairResult({ ...storyboardResult(), validation: after, previousValidation: before, storyboardReport: 'Unapplied candidate timing report.', repair })); await pending;
    assert.equal(ui.get('output').value, storyboardInputs.script);
    assert.equal(ui.get('shared-continuity-output').value, storyboardInputs.shared_continuity);
    assert.equal(ui.get('storyboard-report').textContent, 'Original timing report.');
    assert.equal(ui.get('repair-guidance').value, 'Preserve the subject and ending.');
    assert.deepEqual(renderedIssues(ui, 'validation-errors'), after.errors);
    assert.deepEqual(renderedIssues(ui, 'validation-warnings'), after.warnings);
    assert.doesNotMatch(nodes(ui.get('validation-details')).map(node => node.textContent).join(' '), /Old automatic-correction warning/);
    assert.match(ui.get('validation-description').textContent, /2 issues need attention/);
    const summary = ui.get('validation-repair-summary');
    assert.equal(summary.hidden, false);
    assert.match(summary.textContent, repair.reason === 'regression' ? /not applied/i : /unchanged|same script/i);
    assert.match(summary.textContent, /2.*remain|remain.*2/i);
    assert.equal(ui.get('repair-undo').hidden, true);
    assert.equal(ui.get('repair-button').disabled, false, 'Fresh remaining issues can be addressed by another explicit click');
    assert.deepEqual(ui.sounds.events.slice(soundsBefore), ['repair']);
    assert.equal(ui.requests.length, 2);
  }
});

test('new edits, manual checks, and generation clear the previous AI fix summary', async () => {
  for (const action of ['edit', 'check', 'generate']) {
    const ui = await createUI(); ui.set('prompt', 'A robot waves.', 'input'); ui.set('output', 'Original draft.', 'input');
    await checkRepairDraft(ui);
    const repairing = ui.click('repair-button'); ui.finish(1, repairResult()); await repairing;
    assert.equal(ui.get('validation-repair-summary').hidden, false);
    let pending;
    if (action === 'edit') ui.set('prompt', 'A newer source.', 'input');
    if (action === 'check') pending = ui.click('validate-button');
    if (action === 'generate') pending = ui.generate();
    assert.equal(ui.get('validation-repair-summary').hidden, true, action);
    assert.equal(ui.get('validation-repair-summary').textContent, '', action);
    if (pending) { ui.finish(2, action === 'check' ? valid : { text: 'A fresh generation.', validation: valid }); await pending; }
    assert.equal(ui.get('validation-repair-summary').hidden, true, action);
  }
});

test('AI repair is offered for fresh issues or detected warnings and rejects stale validation', async () => {
  const ui = await createUI();
  assert.equal(ui.get('repair-panel').hidden, true);
  assert.match(html, /id="repair-guidance"[^>]*maxlength="6000"/);
  assert.match(html, /Fix issues with AI/);
  assert.match(html, /Undo AI fix/);
  ui.set('prompt', 'A robot waves.', 'input');
  ui.set('output', 'An editable draft.', 'input');
  await checkRepairDraft(ui, valid);
  assert.equal(ui.get('repair-panel').hidden, true, 'Clean output needs no repair action');
  await ui.click('repair-button');
  assert.equal(ui.requests.length, 1, 'A programmatic click cannot repair a clean result');
  await checkRepairDraft(ui, { errors: [], warnings: ['Subject 1 has different definition wording across chunks.'] });
  assert.equal(ui.get('repair-panel').hidden, false, 'A detected warning allows an explicitly requested repair');
  assert.equal(ui.get('validation-title').textContent, 'Format checked · warnings found');
  assert.equal(ui.get('repair-button').disabled, false);
  const title = ui.get('validation-title').textContent;
  ui.get('repair-guidance').value = 'Keep the ending exactly as written.';
  ui.get('repair-guidance').listeners.input?.();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.get('validation-title').textContent, title);
  assert.equal(ui.get('repair-button').disabled, false);
  ui.set('output', 'A newer editable draft.', 'input');
  assert.equal(ui.get('repair-button').disabled, true, 'Changed output must be checked first');
  await ui.click('repair-button');
  assert.equal(ui.requests.length, 2, 'The event handler also rejects stale validation');
});

test('review reminders alone show structural success in a closed disclosure and never offer an automatic fix', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A robot waves.', 'input'); ui.set('output', 'An editable draft.', 'input');
  const notes = ['Check timing against the rendered video.', 'Review dialogue performance.', 'Compare actual assets.', 'Review requested edits.', 'Review voices.', 'Review continuity.'];
  await checkRepairDraft(ui, { errors: [], warnings: [], reviewNotes: [...notes, notes[0]] });
  assert.equal(ui.get('validation-box').dataset.state, 'valid');
  assert.equal(ui.get('validation-title').textContent, 'Structural checks passed');
  assert.match(ui.get('validation-description').textContent, /No format errors or warnings/);
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), []);
  assert.deepEqual(renderedIssues(ui, 'validation-warnings'), []);
  const details = ui.get('validation-details').children.find(item => item.tagName === 'details');
  assert.equal(details.open, false);
  assert.equal(details.children[0].tagName, 'summary');
  assert.equal(details.children[0].textContent, 'Review reminders (6)');
  assert.equal(details.children[0].attributes['aria-describedby'], details.children[1].id);
  assert.match(details.children[1].textContent, /not detected errors; no manual fix is required/);
  assert.deepEqual(Array.from(details.children[2].children, item => item.textContent), notes);
  assert.equal(ui.get('repair-panel').hidden, true);
  assert.equal(ui.get('repair-button').disabled, true);
  await ui.click('repair-button');
  ui.get('repair-button').disabled = false;
  await ui.click('repair-button');
  assert.equal(ui.requests.length, 1, 'The handler also rejects a reminders-only request');
  assert.equal(ui.get('output').value, 'An editable draft.');
});

test('detected errors and warnings stay visible outside the optional review disclosure', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A robot waves.', 'input'); ui.set('output', 'An editable draft.', 'input');
  const errors = ['Chunk 2: A dialogue block has no speaker ID.'];
  const warnings = ['Subject 1 has different definition wording across chunks.'];
  await checkRepairDraft(ui, { errors, warnings, reviewNotes: ['Review lip sync in the rendered video.'] });
  assert.equal(ui.get('validation-box').dataset.state, 'error');
  assert.deepEqual(renderedIssues(ui, 'validation-errors'), errors);
  assert.deepEqual(renderedIssues(ui, 'validation-warnings'), warnings);
  assert.ok(ui.get('validation-details').children.some(item => item.textContent === 'Detected warnings'));
  assert.equal(ui.get('repair-button').disabled, false);
  assert.equal(ui.get('repair-edit-toggle').hidden, true);
  ui.set('output', 'A revised draft.', 'input');
  assert.equal(ui.get('validation-details').children.length, 0, 'Editing clears both detected issues and stale reminders');
  const checking = ui.click('validate-button');
  ui.set('output', 'An even newer draft.', 'input');
  ui.finish(1, { errors: [], warnings: [], reviewNotes: ['Stale review note.'] }); await checking;
  assert.equal(ui.get('validation-title').textContent, 'Changes need a check');
  assert.equal(ui.get('validation-details').children.length, 0);
});

test('a clean checked result accepts only an explicitly requested guided edit and keeps Undo and review reminders', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A robot waves.', 'input'); ui.set('output', 'Original editable draft.', 'input');
  const originalCheck = { errors: [], warnings: [], reviewNotes: ['Review original timing.'] };
  await checkRepairDraft(ui, originalCheck);
  assert.equal(ui.get('repair-edit-toggle').hidden, false);
  ui.click('repair-edit-toggle');
  assert.equal(ui.get('repair-panel').hidden, false);
  assert.equal(ui.get('repair-edit-toggle').attributes['aria-expanded'], 'true');
  assert.equal(ui.get('repair-button').disabled, true);
  ui.set('repair-guidance', '   ', 'input');
  await ui.click('repair-button');
  assert.equal(ui.requests.length, 1, 'Opening the edit controls and blank guidance never call AI');
  ui.set('repair-guidance', 'Make the lighting warmer.', 'input');
  assert.equal(ui.get('repair-button').disabled, false);
  assert.equal(ui.get('repair-button').textContent, 'Apply requested edit');
  const editing = ui.click('repair-button');
  assert.equal(ui.requests[1].path, '/api/repair');
  assert.equal(ui.requests[1].input.repairGuidance, 'Make the lighting warmer.');
  assert.equal(ui.requests[1].input.text, 'Original editable draft.');
  ui.finish(1, repairResult({ text: 'A warmer editable draft.', previousValidation: originalCheck, validation: { errors: [], warnings: [], reviewNotes: ['Review the new lighting.'] } }));
  await editing;
  assert.equal(ui.get('output').value, 'A warmer editable draft.');
  assert.equal(ui.get('repair-undo').hidden, false);
  assert.equal(ui.get('validation-box').dataset.state, 'valid');
  await ui.click('repair-undo');
  assert.equal(ui.get('output').value, 'Original editable draft.');
  assert.match(nodes(ui.get('validation-details')).map(item => item.textContent).join(' '), /Review original timing/);
  assert.doesNotMatch(nodes(ui.get('validation-details')).map(item => item.textContent).join(' '), /Review the new lighting/);
  assert.equal(ui.requests.length, 2);
  ui.set('output', 'A newer manual draft.', 'input');
  assert.equal(ui.get('repair-button').disabled, true);
  assert.equal(ui.get('repair-edit-toggle').hidden, true);
  await ui.click('repair-button');
  assert.equal(ui.requests.length, 2);
});

test('AI repair uses the displayed H3 result settings and preserves the source, constraints, and guidance', async () => {
  const ui = await createUI();
  ui.set('completion-sound', 'bell');
  ui.set('prompt', 'A ceramic robot waves and says “Ready.”', 'input');
  ui.set('rewrite-instructions', 'Keep the workshop setting.', 'input');
  ui.set('exact-text', 'Ready.', 'input');
  ui.set('mode', 'i2v'); ui.set('timing', 'natural');
  const assetId = addPicture(ui, 'The ceramic robot in its workshop.');
  const generating = ui.generate();
  ui.finish(0, { text: 'Generated draft.', validation: repairIssues }); await generating;
  ui.set('output', 'My manually edited draft.', 'input');
  ui.set('duration', '12', 'input'); ui.set('output-format', 'storyboard');
  await checkRepairDraft(ui);
  ui.get('repair-guidance').value = 'Only fix the missing field; preserve the exact dialogue.';
  const soundsBefore = ui.sounds.calls;
  const pending = ui.click('repair-button');
  assert.equal(ui.requests.length, 3, 'One explicit repair click creates one request');
  const request = ui.requests[2];
  assert.equal(request.path, '/api/repair');
  assert.equal(request.input.text, 'My manually edited draft.');
  assert.equal(request.input.storyboardInputs, undefined);
  assert.equal(request.input.outputFormat, 'h3');
  assert.equal(request.input.mode, 'i2v');
  assert.equal(request.input.timing, 'natural');
  assert.equal(request.input.duration, 5, 'The displayed five-second result is independent of the next duration');
  assert.equal(request.input.prompt, ui.get('prompt').value);
  assert.equal(request.input.rewriteInstructions, 'Keep the workshop setting.');
  assert.equal(request.input.exactText, 'Ready.');
  assert.equal(request.input.assets[0].description, 'The ceramic robot in its workshop.');
  assert.equal(request.input.repairGuidance, ui.get('repair-guidance').value);
  assert.equal(request.input.connectionFingerprint, 'fixture');
  assert.equal(ui.get('input-fields').disabled, true);
  assert.equal(ui.get('output').readOnly, true);
  assert.equal(ui.get('repair-button').disabled, true);
  await ui.click('repair-button'); await ui.generate(); await ui.click('validate-button');
  assert.equal(ui.requests.length, 3, 'Programmatic handlers also block overlapping actions');
  assert.equal(ui.sounds.calls, soundsBefore);
  ui.finish(2, repairResult({ validation: { errors: [], warnings: ['Review the action timing.'] } })); await pending;
  assert.equal(ui.get('output').value, 'A repaired draft.');
  assert.equal(ui.get('prompt').value, 'A ceramic robot waves and says “Ready.”');
  assert.equal(ui.get('rewrite-instructions').value, 'Keep the workshop setting.');
  assert.equal(ui.get('asset-list').children[0].dataset.assetId, assetId);
  assert.equal(ui.get('repair-guidance').value, 'Only fix the missing field; preserve the exact dialogue.');
  assert.equal(ui.get('duration').value, '12'); assert.equal(ui.get('output-format').value, 'storyboard');
  assert.equal(ui.get('repair-undo').hidden, false);
  assert.equal(ui.sounds.calls, soundsBefore + 1, 'An applied repair has exactly one completion cue');
  assert.match(nodes(ui.get('validation-details')).map(node => node.textContent).join(' '), /Review the action timing/);
  await ui.click('repair-undo');
  assert.equal(ui.get('output').value, 'My manually edited draft.');
  assert.equal(ui.get('repair-undo').hidden, true);
  assert.equal(ui.requests.length, 3, 'Undo does not use AI or run another check');
  assert.equal(ui.sounds.calls, soundsBefore + 1, 'Undo is silent');
  assert.match(nodes(ui.get('validation-details')).map(node => node.textContent).join(' '), /missing format field/);
});

test('failed and unchanged AI repairs preserve the draft and use their respective cues', async () => {
  for (const [label, result, ok] of [
    ['provider failure', { error: 'Synthetic repair failure.' }, false],
    ['missing result', {}, true],
    ['empty text', repairResult({ text: '' }), true],
    ['invalid validation', repairResult({ validation: { errors: 'not an array', warnings: [] } }), true],
    ['missing pair', repairResult(), true],
    ['empty script', repairResult({ storyboardInputs: { shared_continuity: 'New continuity.', script: '' } }), true],
    ['regression', repairResult({ ...storyboardResult(), validation: repairIssues, repair: { accepted: false, changed: false, reason: 'regression' } }), true],
    ['unchanged', repairResult({ ...storyboardResult(), validation: repairIssues, repair: { accepted: false, changed: false, reason: 'unchanged' } }), true],
  ]) {
    const ui = await createUI();
    ui.set('completion-sound', 'chime');
    ui.set('error-sound', 'double-beep');
    ui.set('repair-sound', 'resolve');
    ui.set('output-format', 'storyboard'); ui.set('prompt', 'A red robot waves.', 'input'); addPicture(ui);
    const generating = ui.generate();
    ui.finish(0, storyboardResult({ validation: repairIssues, storyboardReport: 'Original timing report.' })); await generating;
    ui.get('repair-guidance').value = 'Preserve the identity and ending.';
    const soundsBefore = ui.sounds.calls;
    const pending = ui.click('repair-button');
    assert.equal(ui.requests[1].path, '/api/repair', label);
    ui.finish(1, result, ok); await pending;
    assert.equal(ui.get('output').value, storyboardInputs.script, label);
    assert.equal(ui.get('shared-continuity-output').value, storyboardInputs.shared_continuity, label);
    assert.equal(ui.get('storyboard-report').textContent, 'Original timing report.', label);
    assert.equal(ui.get('repair-guidance').value, 'Preserve the identity and ending.', label);
    assert.equal(ui.get('repair-undo').hidden, true, label);
    const finished = label === 'regression' || label === 'unchanged';
    assert.deepEqual(ui.sounds.events.slice(soundsBefore), [finished ? 'repair' : 'error'], label);
    assert.deepEqual(ui.sounds.completed, ['chime', finished ? 'resolve' : 'double-beep'], label);
    assert.equal(ui.get('repair-button').disabled, false, label);
    assert.equal(ui.requests.length, 2, 'A failed repair never silently retries');
  }
});

test('AI repair cannot start while checking, generating, offline, or using an unsaved connection', async () => {
  for (const condition of ['checking', 'generating', 'offline', 'connection']) {
    const ui = await createUI('ollama', { available: condition !== 'offline' });
    ui.set('prompt', 'A robot waves.', 'input'); ui.set('output', 'Existing output.', 'input');
    await checkRepairDraft(ui);
    let pending;
    if (condition === 'checking') pending = ui.click('validate-button');
    if (condition === 'generating') pending = ui.generate();
    if (condition === 'connection') ui.set('connection-model', 'unsaved-model', 'input');
    assert.equal(ui.get('repair-button').disabled, true, condition);
    const count = ui.requests.length;
    await ui.click('repair-button');
    assert.equal(ui.requests.length, count, condition);
    if (pending) { ui.finish(count - 1, condition === 'checking' ? repairIssues : { text: 'New generation.', validation: valid }); await pending; }
  }
});

test('late AI repair responses cannot overwrite edits or publish stale failures', async () => {
  for (const [field, result, ok] of [
    ['prompt', repairResult(), true],
    ['output', repairResult(), true],
    ['rewrite-instructions', { error: 'Old request failed.' }, false],
  ]) {
    const ui = await createUI(); ui.set('completion-sound', 'bell');
    ui.set('prompt', 'Original source.', 'input'); ui.set('output', 'Original output.', 'input');
    await checkRepairDraft(ui);
    const pending = ui.click('repair-button');
    ui.set(field, 'A newer asynchronous edit.', 'input');
    ui.finish(1, result, ok); await pending;
    assert.equal(ui.get(field).value, 'A newer asynchronous edit.');
    assert.equal(ui.get('output').value, field === 'output' ? 'A newer asynchronous edit.' : 'Original output.');
    assert.equal(ui.get('validation-title').textContent, 'Changes need a check');
    assert.equal(ui.get('repair-undo').hidden, true);
    assert.equal(ui.sounds.calls, 0);
    assert.equal(ui.get('error-message').hidden, true, 'The old request cannot publish an error about a newer draft');
  }
});

test('editing source, output, or settings invalidates AI repair undo while guidance alone keeps it', async () => {
  for (const [field, value, event] of [['prompt', 'Changed source.', 'input'], ['output', 'Changed result.', 'input'], ['duration', '9', 'input']]) {
    const ui = await createUI();
    ui.set('prompt', 'Original source.', 'input'); ui.set('output', 'Original output.', 'input');
    await checkRepairDraft(ui);
    const pending = ui.click('repair-button'); ui.finish(1, repairResult()); await pending;
    ui.get('repair-guidance').value = 'A different repair direction.'; ui.get('repair-guidance').listeners.input?.();
    assert.equal(ui.get('repair-undo').hidden, false);
    ui.set(field, value, event);
    assert.equal(ui.get('repair-undo').hidden, true, field);
    await ui.click('repair-undo');
    assert.equal(ui.get('output').value, field === 'output' ? value : 'A repaired draft.', field);
    assert.equal(ui.requests.length, 2);
  }
});

test('completion sounds wait for accepted H3 or storyboard output and play once even with review notes', async () => {
  for (const outputFormat of ['h3', 'storyboard']) {
    const ui = await createUI();
    assert.equal(ui.sounds.calls, 0, 'Page setup stays silent');
    assert.equal(ui.get('completion-sound').value, 'none');
    ui.set('completion-sound', 'chime');
    assert.equal(ui.sounds.calls, 0, 'Selecting a preference does not play it');
    ui.get('prompt').value = 'A robot waves.';
    if (outputFormat === 'storyboard') { ui.set('output-format', 'storyboard'); addPicture(ui); }
    const pending = ui.generate();
    assert.equal(ui.sounds.calls, 0, 'Starting a request is not completion');
    const review = { errors: ['Review the timing.'], warnings: ['Check the scene.'] };
    ui.finish(0, outputFormat === 'storyboard' ? storyboardResult({ validation: review }) : { text: 'A finished H3 draft.', validation: review });
    await pending;
    assert.deepEqual(ui.sounds.completed, ['chime']);
    assert.equal(ui.sounds.calls, 1, 'A delivered draft has one completion cue, independent of format review');
    assert.equal(ui.requests.length, 1, 'Completion audio does not start another request');
  }
});

test('failed and malformed generation responses play only the selected error cue', async () => {
  for (const [outputFormat, result, ok] of [
    ['h3', { error: 'Synthetic failure' }, false],
    ['h3', { text: '', validation: valid }, true],
    ['storyboard', { text: 'Combined script only.', validation: valid }, true],
    ['storyboard', storyboardResult({ storyboardInputs: { shared_continuity: 'A robot.', script: '' } }), true],
  ]) {
    const ui = await createUI(); ui.set('completion-sound', 'bell');
    ui.set('error-sound', 'double-beep');
    ui.get('prompt').value = 'A robot waves.';
    ui.get('output').value = 'Previous output';
    if (outputFormat === 'storyboard') { ui.set('output-format', 'storyboard'); addPicture(ui); }
    const pending = ui.generate(); ui.finish(0, result, ok); await pending;
    assert.deepEqual(ui.sounds.events, ['error']);
    assert.deepEqual(ui.sounds.completed, ['double-beep']);
    assert.equal(ui.get('output').value, 'Previous output');
    assert.equal(ui.get('error-message').hidden, false);
  }
});

test('each cue has a Preview and changing the shared volume stays silent', async () => {
  const ui = await createUI();
  assert.equal(ui.get('completion-sound-preview').disabled, true);
  ui.set('completion-sound', 'pop');
  assert.equal(ui.get('completion-sound-preview').disabled, false);
  assert.deepEqual(ui.sounds.previews, []);
  await ui.click('completion-sound-preview');
  assert.deepEqual(ui.sounds.previews, ['pop']);
  assert.equal(ui.sounds.calls, 0);
  ui.set('error-sound', 'double-beep');
  ui.set('repair-sound', 'resolve');
  ui.set('notification-volume', '0', 'input');
  assert.equal(ui.get('notification-volume-value').textContent, '0%');
  for (const event of ['completion', 'error', 'repair']) assert.equal(ui.get(`${event}-sound-preview`).disabled, true);
  ui.set('notification-volume', '350', 'input');
  assert.equal(ui.get('notification-volume-value').textContent, '350%');
  assert.equal(ui.get('notification-volume').attributes['aria-valuetext'], '350%');
  assert.deepEqual(ui.sounds.previews, ['pop'], 'Moving the slider plays no sound');
  await ui.click('error-sound-preview');
  await ui.click('repair-sound-preview');
  assert.deepEqual(ui.sounds.previews, ['pop', 'double-beep', 'resolve']);
  ui.set('completion-sound', 'none');
  assert.equal(ui.get('completion-sound-preview').disabled, true);
  ui.get('prompt').value = 'A robot waves.';
  const pending = ui.generate(); ui.finish(0, { text: 'A finished draft.', validation: valid }); await pending;
  assert.deepEqual(ui.sounds.completed, []);
  assert.deepEqual(ui.sounds.previews, ['pop', 'double-beep', 'resolve']);
});

test('cancelled previews cannot publish stale playback errors after selection changes or a newer preview', async () => {
  const ui = await createUI();
  const pending = [];
  ui.sounds.previewResult = () => new Promise(resolve => pending.push(resolve));
  ui.set('completion-sound', 'chime');
  const first = ui.click('completion-sound-preview');
  ui.set('completion-sound', 'bell');
  pending.shift()(false); await first;
  assert.equal(ui.get('notification-sound-status').textContent, '', 'Changing the sound cancels the old preview status');
  const older = ui.click('completion-sound-preview');
  const newer = ui.click('completion-sound-preview');
  const finishOlder = pending.shift(); const finishNewer = pending.shift();
  finishNewer(true); await newer;
  finishOlder(false); await older;
  assert.equal(ui.get('notification-sound-status').textContent, '', 'A cancelled older preview cannot overwrite a newer success');
  const blocked = ui.click('completion-sound-preview');
  pending.shift()(false); await blocked;
  assert.match(ui.get('notification-sound-status').textContent, /could not play/i, 'The current blocked preview still explains its failure');
});

test('Fluff up is discoverable beside the brief while faithful remains the default', async () => {
  const ui = await createUI();
  const select = html.match(/<select id="creativity"[^>]*>([\s\S]*?)<\/select>/)?.[1];
  assert.ok(select);
  assert.deepEqual([...select.matchAll(/<option value="([^"]+)"/g)].map(m => m[1]), ['literal', 'faithful', 'enrich', 'fluff']);
  assert.match(select, /<option value="faithful" selected>/, 'Adding the first option must not change the native default');
  assert.match(select, /Verbatim — split and time only/);
  assert.equal(ui.get('creativity').value, 'faithful');
  assert.ok(html.indexOf('id="creativity"') < html.indexOf('id="more-options"'), 'Creative freedom is outside the collapsed options');
  assert.match(html, /aria-describedby="creativity-help"/);
  assert.match(html, /expands your idea first, then formats it for H3/);
  assert.match(html, /two AI passes when you format/);
  assert.match(html, /follows your script changes above and preserves everything else/);
  assert.match(html, /without adding unrequested plot, characters, or dialogue/);
  assert.equal(ui.requests.length, 0);
});

test('Verbatim preserves inactive rewrite instructions and sends the untouched source through every output mode', async () => {
  for (const mode of ['t2v', 'i2v', 'fl2v', 'l2v', 'reference', 'storyboard']) {
    const ui = await createUI();
    const original = '  Mira says, “Ready.”\nAt 2 seconds, she waves.  ';
    ui.set('prompt', original, 'input');
    ui.set('rewrite-instructions', '  Make it more dramatic.  ', 'input');
    ui.set('timing', 'natural');
    if (mode === 'storyboard') ui.set('output-format', 'storyboard');
    else ui.set('mode', mode);
    if (mode !== 't2v') addPicture(ui);
    if (mode === 'fl2v') addPicture(ui, 'The final pose.');
    ui.set('creativity', 'literal', 'input');
    assert.equal(ui.get('rewrite-instructions').disabled, true);
    assert.equal(ui.get('timing').disabled, true);
    assert.equal(ui.get('timing').value, 'natural');
    assert.match(ui.get('timing-help').textContent, /always adds timing ranges.*preference is kept/);
    assert.equal(ui.get('rewrite-instructions').value, '  Make it more dramatic.  ');
    assert.match(ui.get('creativity-help').textContent, /wording unchanged/);
    assert.match(ui.get('creativity-help').textContent, /H3 fields and timed chunks/);
    assert.match(ui.get('creativity-help').textContent, /Missing times are estimates.*source times stay protected/);
    assert.match(ui.get('rewrite-instructions-help').textContent, /inactive.*instructions stay/i);
    assert.equal(ui.requests.length, 0);
    const pending = ui.generate();
    assert.equal(ui.requests[0].input.creativity, 'literal', mode);
    assert.equal(ui.requests[0].input.rewriteInstructions, '', mode);
    assert.equal(ui.requests[0].input.timing, 'cued', mode);
    assert.equal(ui.requests[0].input.prompt, original, mode);
    assert.match(ui.get('feedback').textContent, /keeping your source wording/);
    ui.finish(0, { error: 'Synthetic unavailable model.' }, false); await pending;
    assert.equal(ui.get('prompt').value, original);
    ui.set('creativity', 'faithful', 'input');
    assert.equal(ui.get('rewrite-instructions').disabled, false);
    assert.equal(ui.get('timing').value, 'natural');
    assert.equal(ui.get('timing').disabled, mode === 'storyboard');
    assert.equal(ui.get('rewrite-instructions').value, '  Make it more dramatic.  ');
  }
});

test('validation, repair, and timeline use retained result creativity after the next generation selector changes', async () => {
  for (const creativity of ['literal', 'faithful']) {
    const ui = await createUI();
    ui.set('prompt', 'A robot waves.', 'input');
    ui.set('rewrite-instructions', 'Make the lighting warmer.', 'input');
    ui.set('creativity', creativity, 'input');
    const generating = ui.generate();
    ui.finish(0, { text: 'A retained result.', validation: repairIssues }); await generating;
    ui.set('creativity', creativity === 'literal' ? 'faithful' : 'literal', 'input');
    await checkRepairDraft(ui);
    assert.equal(ui.requests[1].input.creativity, creativity);
    assert.equal(ui.requests[1].input.rewriteInstructions, creativity === 'literal' ? '' : 'Make the lighting warmer.');
    assert.equal(ui.get('timeline-view-button').disabled, creativity === 'literal');
    assert.equal(ui.get('literal-result-help').hidden, creativity !== 'literal');
    if (creativity === 'literal') {
      assert.equal(ui.get('repair-panel').hidden, true);
      assert.equal(ui.get('repair-button').disabled, true);
      assert.equal(ui.get('repair-edit-toggle').hidden, true);
      assert.match(ui.get('validation-description').textContent, /AI repair is disabled for Verbatim/);
      ui.get('repair-button').disabled = false;
      await ui.click('repair-button');
      ui.click('timeline-view-button');
      assert.equal(ui.get('output-script-view').hidden, false);
      assert.equal(ui.requests.length, 2);
    } else {
      assert.equal(ui.get('repair-button').disabled, false);
      const repairing = ui.click('repair-button');
      assert.equal(ui.requests[2].input.creativity, 'faithful');
      assert.equal(ui.requests[2].input.rewriteInstructions, 'Make the lighting warmer.');
      ui.finish(2, repairResult()); await repairing;
      await ui.click('repair-undo');
      await checkRepairDraft(ui);
      assert.equal(ui.requests[3].input.creativity, 'faithful', 'Undo restores the original result mode');
      assert.equal(ui.get('literal-result-help').hidden, true);
    }
  }
});

test('Fluff up travels through every H3 mode and storyboard using the normal rewrite request', async () => {
  for (const mode of ['t2v', 'i2v', 'fl2v', 'l2v', 'reference', 'storyboard']) {
    const ui = await createUI();
    ui.get('prompt').value = 'A red robot waves.';
    if (mode === 'storyboard') ui.set('output-format', 'storyboard');
    else ui.set('mode', mode);
    if (mode !== 't2v') addPicture(ui);
    if (mode === 'fl2v') addPicture(ui, 'The same red robot with its hand lowered.');
    ui.set('creativity', 'fluff', 'input');
    assert.equal(ui.requests.length, 0, 'Selecting Fluff up never starts a request');
    const pending = ui.generate();
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.requests[0].path, '/api/rewrite');
    assert.equal(ui.requests[0].input.creativity, 'fluff', mode);
    assert.equal(ui.requests[0].input.mode, mode === 'storyboard' ? 'reference' : mode);
    assert.equal(ui.requests[0].input.outputFormat, mode === 'storyboard' ? 'storyboard' : 'h3');
    assert.equal(ui.get('input-fields').disabled, true);
    ui.finish(0, mode === 'storyboard' ? storyboardResult() : { text: 'Expanded prompt.', validation: valid });
    await pending;
  }
});

test('local script generation gets 30 minutes while cloud generation retains its limits', async () => {
  for (const [providerKind, creativity, timeout, wording] of [
    ['openrouter', 'fluff', 310000, /Both AI passes can take up to five minutes/],
    ['ollama', 'fluff', 1810000, /Both AI passes can take up to 30 minutes/],
    ['lmstudio', 'fluff', 1810000, /Both AI passes can take up to 30 minutes/],
    ['openrouter', 'faithful', 130000, /up to two minutes/],
    ['openrouter', 'enrich', 130000, /up to two minutes/],
    ['ollama', 'faithful', 1810000, /up to 30 minutes/],
    ['lmstudio', 'faithful', 1810000, /up to 30 minutes/],
    ['ollama', 'literal', 1810000, /up to 30 minutes/],
    ['openai', 'faithful', 130000, /up to two minutes/],
    ['anthropic', 'faithful', 130000, /up to two minutes/],
  ]) {
    const ui = await createUI(providerKind);
    ui.get('prompt').value = 'A red robot waves.';
    ui.set('creativity', creativity, 'input');
    const pending = ui.generate();
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.timeouts.at(-1), timeout, `${providerKind}/${creativity}`);
    assert.match(ui.get('feedback').textContent, wording);
    ui.finish(0, { text: 'Completed prompt.', validation: valid }); await pending;
    assert.equal(ui.get('output').value, 'Completed prompt.');
  }
});

test('detail choices preserve drafts across formats and failures, and invalidate pending checks', async () => {
  const ui = await createUI();
  ui.set('mode', 'i2v');
  ui.get('prompt').value = 'Mira waves beside a red robot.';
  ui.get('exact-text').value = 'Ready.';
  ui.get('output').value = 'Earlier result';
  const assetId = addPicture(ui);
  ui.click('voice-add');
  const voice = ui.get('voice-list').children[0];
  const voiceNodes = nodes(voice);
  const name = voiceNodes.find(node => node.tagName === 'input');
  name.value = 'Mira'; name.listeners.input();
  const preset = voiceNodes.find(node => node.tagName === 'select');
  preset.value = VOICE_PRESETS[0].id; preset.listeners.change();
  const description = voiceNodes.find(node => node.tagName === 'textarea');
  description.value = 'An edited warm speaking voice.'; description.listeners.input();
  const checking = ui.click('validate-button');
  ui.set('creativity', 'fluff', 'input');
  ui.finish(0, valid); await checking;
  assert.equal(ui.get('validation-title').textContent, 'Changes need a check');
  ui.set('output-format', 'storyboard');
  ui.set('output-format', 'h3');
  assert.equal(ui.get('mode').value, 'i2v');
  assert.equal(ui.get('creativity').value, 'fluff');
  for (const choice of ['enrich', 'faithful', 'fluff']) ui.set('creativity', choice, 'input');
  assert.equal(ui.requests.length, 1);
  const generating = ui.generate();
  assert.equal(ui.requests[1].input.characterVoices[0].description, 'An edited warm speaking voice.');
  ui.finish(1, { error: 'Synthetic unavailable model.' }, false); await generating;
  assert.equal(ui.get('creativity').value, 'fluff');
  assert.equal(ui.get('prompt').value, 'Mira waves beside a red robot.');
  assert.equal(ui.get('exact-text').value, 'Ready.');
  assert.equal(ui.get('output').value, 'Earlier result');
  assert.equal(ui.get('asset-list').children[0].dataset.assetId, assetId);
  assert.equal(ui.get('voice-list').children[0].dataset.voiceId, voice.dataset.voiceId);
  assert.equal(description.value, 'An edited warm speaking voice.');
});

test('format switches preserve all drafts and restore the previous H3 mode without requests', async () => {
  const ui = await createUI();
  ui.set('mode', 'l2v');
  ui.set('timing', 'natural');
  ui.get('prompt').value = 'A robot reaches its seated final pose.';
  ui.get('exact-text').value = 'Keep this exact text.';
  ui.get('output').value = 'Previous output';
  ui.get('duration').value = '7.5';
  const id = addPicture(ui, 'Seated robot final frame.');
  ui.set('output-format', 'storyboard');
  assert.equal(ui.get('mode').value, 'reference');
  assert.equal(ui.get('mode').disabled, true);
  assert.equal(ui.get('timing').disabled, true);
  assert.equal(ui.get('timing-field').hidden, true);
  assert.match(ui.get('timing-help').textContent, /whole video’s clock/);
  assert.equal(ui.get('duration').disabled, true);
  assert.equal(ui.get('duration-field').hidden, true);
  assert.equal(ui.get('seconds-per-chunk').disabled, false);
  assert.equal(ui.get('storyboard-settings').hidden, false);
  assert.equal(ui.get('reference-field').hidden, false);
  assert.equal(ui.get('output').value, 'Previous output');
  ui.set('output-format', 'h3');
  assert.equal(ui.get('mode').value, 'l2v');
  assert.equal(ui.get('mode').disabled, false);
  assert.equal(ui.get('timing').disabled, false);
  assert.equal(ui.get('timing-field').hidden, false);
  assert.equal(ui.get('timing').value, 'natural');
  assert.equal(ui.get('duration').value, '7.5');
  assert.equal(ui.get('duration').disabled, false);
  assert.equal(ui.get('seconds-per-chunk').disabled, true);
  assert.equal(ui.get('chunk-count').disabled, true);
  assert.equal(ui.get('asset-list').children[0].dataset.assetId, id);
  assert.equal(ui.get('prompt').value, 'A robot reaches its seated final pose.');
  assert.equal(ui.get('exact-text').value, 'Keep this exact text.');
  assert.equal(ui.get('output').value, 'Previous output');
  assert.equal(ui.requests.length, 0);
});

test('storyboard generation sends typed chunk settings, timing, and full references', async () => {
  const ui = await createUI();
  ui.set('output-format', 'storyboard');
  ui.get('prompt').value = 'A red robot waves, walks, and sits.';
  addPicture(ui);
  ui.set('seconds-per-chunk', '8.5', 'input');
  ui.set('chunk-count', '3', 'input');
  ui.set('timing', 'natural');
  const pending = ui.generate();
  assert.equal(ui.requests[0].path, '/api/rewrite');
  assert.equal(ui.requests[0].input.outputFormat, 'storyboard');
  assert.equal(ui.requests[0].input.mode, 'reference');
  assert.equal(ui.requests[0].input.timing, 'cued');
  assert.deepEqual(ui.requests[0].input.storyboard, { secondsPerChunk: 8.5, chunkCount: 3 });
  assert.equal(ui.requests[0].input.assets.length, 1);
  assert.equal(ui.requests[0].input.connectionFingerprint, 'fixture');
  assert.equal(ui.get('input-fields').disabled, true);
  ui.finish(0, storyboardResult({ storyboardReport: '24 fps; overlap22; timeline details.' }));
  await pending;
  assert.equal(ui.get('output').value, storyboardInputs.script);
  assert.equal(ui.get('shared-continuity-output').value, storyboardInputs.shared_continuity);
  assert.equal(ui.get('shared-continuity-section').hidden, false);
  assert.equal(ui.get('storyboard-report').textContent, '24 fps; overlap22; timeline details.');
  assert.equal(ui.get('storyboard-report-section').hidden, false);
  assert.equal(ui.get('paste-seconds-per-chunk').textContent, '8.5');
  assert.equal(ui.get('paste-chunk-count').textContent, '3');
  await ui.click('copy-button');
  assert.equal(ui.copied(), storyboardInputs.script, 'Shared continuity, reports and help must not enter the copied script');
  assert.doesNotMatch(ui.copied(), /\[shared\]/);
  await ui.click('copy-shared-button');
  assert.equal(ui.copied(), storyboardInputs.shared_continuity, 'Copy only the plain shared_continuity value');
  assert.doesNotMatch(ui.copied(), /\[shared\]|\[chunk/);
});

test('normal H3 generation defaults to cued timing and omits storyboard settings', async () => {
  const ui = await createUI();
  ui.get('prompt').value = 'A paper boat floats through a puddle.';
  const pending = ui.generate();
  assert.equal(ui.requests[0].input.outputFormat, 'h3');
  assert.equal(ui.requests[0].input.timing, 'cued');
  assert.equal(ui.requests[0].input.mode, 't2v');
  assert.equal(ui.requests[0].input.storyboard, undefined);
  ui.finish(0, { text: 'H3 formatted prompt.', validation: valid }); await pending;
  assert.equal(ui.get('storyboard-report-section').hidden, true);
  assert.equal(ui.get('shared-continuity-section').hidden, true);
  assert.equal(ui.get('shared-continuity-output').value, '');
});

test('new controls invalidate in-flight validation and preserve the output', async () => {
  for (const [id, value, event] of [['output-format', 'storyboard', 'change'], ['timing', 'natural', 'change'], ['seconds-per-chunk', '6', 'input'], ['chunk-count', '2', 'input']]) {
    const ui = await createUI();
    ui.get('output').value = 'An existing output to check.';
    const pending = ui.click('validate-button');
    ui.set(id, value, event);
    ui.finish(0, { validation: valid }); await pending;
    assert.equal(ui.get('validation-title').textContent, 'Changes need a check', id);
    assert.equal(ui.get('output').value, 'An existing output to check.');
  }
});

test('old storyboard reports and paste settings remain attached to their script after edits or failures', async () => {
  const ui = await createUI();
  ui.set('output-format', 'storyboard');
  ui.get('prompt').value = 'A red robot waves.'; addPicture(ui);
  let pending = ui.generate();
  ui.finish(0, storyboardResult({ storyboardReport: 'Original timeline.' })); await pending;
  ui.set('seconds-per-chunk', '12', 'input');
  ui.set('chunk-count', '2', 'input');
  assert.equal(ui.get('paste-seconds-per-chunk').textContent, '10');
  assert.equal(ui.get('paste-chunk-count').textContent, '4');
  assert.match(ui.get('storyboard-settings-note').textContent, /last generated script/);
  assert.match(ui.get('storyboard-report-status').textContent, /changed/);
  pending = ui.generate();
  ui.finish(1, { error: 'Synthetic provider failure' }, false); await pending;
  assert.equal(ui.get('output').value, storyboardInputs.script);
  assert.equal(ui.get('shared-continuity-output').value, storyboardInputs.shared_continuity);
  assert.equal(ui.get('storyboard-report').textContent, 'Original timeline.');
  ui.set('output-format', 'h3');
  assert.equal(ui.get('storyboard-paste-help').hidden, false, 'Old script keeps its paste instructions');
  assert.equal(ui.get('storyboard-report-section').hidden, false);
  assert.equal(ui.get('shared-continuity-section').hidden, false, 'The last generated pair remains visible after mode changes');
  await ui.click('copy-button');
  assert.equal(ui.copied(), storyboardInputs.script);
  await ui.click('copy-shared-button');
  assert.equal(ui.copied(), storyboardInputs.shared_continuity);
  const checking = ui.click('validate-button');
  assert.equal(ui.requests[2].input.outputFormat, 'storyboard', 'Check the displayed result even after the generation selector changes');
  assert.equal(ui.requests[2].input.mode, 'reference');
  assert.deepEqual(ui.requests[2].input.storyboard, { secondsPerChunk: 10, chunkCount: 4 }, 'Use the settings attached to the visible pair after switching away');
  assert.deepEqual(ui.requests[2].input.storyboardInputs, storyboardInputs);
  assert.equal(ui.requests[2].input.assets.length, 1, 'Retain the references needed to check a storyboard after restoring t2v');
  ui.finish(2, valid); await checking;
});

test('storyboard downloads contain exactly the matching node input without report or headings from the other input', async () => {
  const ui = await createUI();
  ui.set('output-format', 'storyboard');
  ui.get('prompt').value = 'A red robot waves.'; addPicture(ui);
  const pending = ui.generate();
  ui.finish(0, storyboardResult({ storyboardReport: 'Timeline is separate.' })); await pending;
  ui.click('download-shared-button');
  ui.click('download-button');
  assert.equal(ui.downloads.length, 2);
  assert.match(ui.downloads[0].name, /^prompt-studio-shared-continuity-\d{4}-\d{2}-\d{2}\.txt$/);
  assert.match(ui.downloads[1].name, /^prompt-studio-script-\d{4}-\d{2}-\d{2}\.txt$/);
  assert.equal(await ui.downloads[0].blob.text(), storyboardInputs.shared_continuity);
  assert.equal(await ui.downloads[1].blob.text(), storyboardInputs.script);
});

test('LAN clipboard fallback copies the chosen storyboard field independently', async () => {
  const ui = await createUI('ollama', { clipboardAvailable: false });
  ui.set('output-format', 'storyboard');
  ui.get('prompt').value = 'A red robot waves.'; addPicture(ui);
  const pending = ui.generate();
  ui.finish(0, storyboardResult()); await pending;
  await ui.click('copy-shared-button');
  assert.equal(ui.copied(), storyboardInputs.shared_continuity);
  await ui.click('copy-button');
  assert.equal(ui.copied(), storyboardInputs.script);
  assert.equal(ui.get('shared-continuity-output').value, storyboardInputs.shared_continuity);
  assert.equal(ui.get('output').value, storyboardInputs.script);
});

test('storyboard rechecks send both current input values and stale checks cannot validate edited continuity or script', async () => {
  for (const [field, replacement] of [['shared-continuity-output', 'The same red robot in a blue room.'], ['output', '[chunk 1]\nThe robot lowers its hand.']]) {
    const ui = await createUI();
    ui.set('output-format', 'storyboard');
    ui.get('prompt').value = 'A red robot waves.'; addPicture(ui);
    const generating = ui.generate();
    ui.finish(0, storyboardResult({ storyboardReport: 'Original timeline.' })); await generating;
    const checking = ui.click('validate-button');
    assert.deepEqual(ui.requests[1].input.storyboardInputs, storyboardInputs);
    assert.equal(ui.requests[1].input.text, undefined, 'The two node inputs have one unambiguous validation representation');
    ui.set(field, replacement, 'input');
    ui.finish(1, valid); await checking;
    assert.equal(ui.get('validation-title').textContent, 'Changes need a check', field);
    assert.equal(ui.get(field).value, replacement);
    assert.equal(ui.get('storyboard-report').textContent, 'Original timeline.');
    assert.match(ui.get('storyboard-report-status').textContent, /changed/);
    const rechecking = ui.click('validate-button');
    assert.deepEqual(ui.requests[2].input.storyboardInputs, {
      shared_continuity: ui.get('shared-continuity-output').value,
      script: ui.get('output').value,
    });
    ui.finish(2, valid); await rechecking;
    const staleChecking = ui.click('validate-button');
    const replacing = ui.generate();
    const nextInputs = { shared_continuity: 'A blue robot.', script: '[chunk 1]\nThe blue robot bows.' };
    ui.finish(4, storyboardResult({ text: `[shared]\n${nextInputs.shared_continuity}\n\n${nextInputs.script}`, storyboardInputs: nextInputs })); await replacing;
    ui.finish(3, { error: 'The old format check failed.' }, false); await staleChecking;
    assert.equal(ui.get('error-message').hidden, true, 'A failed stale check must not show an unrelated error after a new result succeeds');
    assert.equal(ui.get('validation-title').textContent, 'Structural checks passed');
    assert.equal(ui.get('shared-continuity-output').value, nextInputs.shared_continuity);
    assert.equal(ui.get('output').value, nextInputs.script);
  }
});

test('malformed storyboard responses preserve both prior input drafts and the associated report', async () => {
  for (const malformed of [undefined, null, {}, { shared_continuity: 42, script: storyboardInputs.script }, { shared_continuity: 'New identity', script: '' }]) {
    const ui = await createUI();
    ui.set('output-format', 'storyboard');
    ui.get('prompt').value = 'A red robot waves.'; addPicture(ui);
    let pending = ui.generate();
    ui.finish(0, storyboardResult({ storyboardReport: 'Original timeline.' })); await pending;
    ui.set('shared-continuity-output', 'Edited red robot identity.', 'input');
    pending = ui.generate();
    ui.finish(1, storyboardResult({ storyboardInputs: malformed, storyboardReport: 'Replacement timeline.' })); await pending;
    assert.equal(ui.get('shared-continuity-output').value, 'Edited red robot identity.');
    assert.equal(ui.get('output').value, storyboardInputs.script);
    assert.equal(ui.get('storyboard-report').textContent, 'Original timeline.');
  }
});

test('an empty continuity value remains valid for script-only results and successful H3 replaces the pair', async () => {
  const ui = await createUI();
  ui.set('output-format', 'storyboard');
  ui.get('prompt').value = 'A red robot waves.'; addPicture(ui);
  let pending = ui.generate();
  ui.finish(0, storyboardResult({ text: storyboardInputs.script, storyboardInputs: { ...storyboardInputs, shared_continuity: '' } })); await pending;
  assert.equal(ui.get('shared-continuity-output').value, '');
  assert.equal(ui.get('output').value, storyboardInputs.script);
  assert.equal(ui.get('copy-shared-button').disabled, true);
  assert.equal(ui.get('download-shared-button').disabled, true);
  let checking = ui.click('validate-button');
  assert.equal(ui.requests[1].input.storyboardInputs.shared_continuity, '');
  ui.finish(1, valid); await checking;
  ui.set('shared-continuity-output', 'Keep this until the next success.', 'input');
  ui.set('output-format', 'h3');
  pending = ui.generate();
  ui.finish(2, { error: 'Synthetic H3 failure.' }, false); await pending;
  assert.equal(ui.get('shared-continuity-output').value, 'Keep this until the next success.');
  assert.equal(ui.get('output').value, storyboardInputs.script);
  ui.set('timing', 'natural');
  pending = ui.generate();
  ui.finish(3, { text: 'H3 formatted prompt.', validation: valid }); await pending;
  assert.equal(ui.get('shared-continuity-output').value, '');
  assert.equal(ui.get('shared-continuity-section').hidden, true);
  assert.equal(ui.get('output').value, 'H3 formatted prompt.');
  checking = ui.click('validate-button');
  assert.equal(ui.requests[4].input.text, 'H3 formatted prompt.');
  assert.equal(ui.requests[4].input.storyboardInputs, undefined);
  ui.finish(4, valid); await checking;
  ui.set('output-format', 'storyboard');
  checking = ui.click('validate-button');
  assert.equal(ui.requests[5].input.outputFormat, 'h3', 'The displayed H3 result keeps its own format after switching the generation selector');
  assert.equal(ui.requests[5].input.mode, 't2v');
  assert.equal(ui.requests[5].input.timing, 'natural', 'The storyboard selector must not add cue requirements to the retained Natural H3 result');
  assert.equal(ui.requests[5].input.text, 'H3 formatted prompt.');
  assert.equal(ui.requests[5].input.storyboardInputs, undefined);
  ui.finish(5, valid); await checking;
});

test('rewrite instructions are visible beneath the script and reach both output formats without changing the original', async () => {
  assert.ok(html.indexOf('id="rewrite-instructions"') > html.indexOf('id="prompt"'));
  assert.ok(html.indexOf('id="rewrite-instructions"') < html.indexOf('id="creativity"'));
  assert.match(html, /id="rewrite-instructions"[^>]*maxlength="6000"/);
  assert.match(html, /Your original script stays unchanged/);
  for (const format of ['h3', 'storyboard']) {
    const ui = await createUI();
    const original = 'A ceramic fox waits by a doorway.';
    const directions = 'Make the lighting colder and use a close-up. Keep the ending.';
    ui.set('prompt', original, 'input');
    ui.set('rewrite-instructions', directions, 'input');
    if (format === 'storyboard') { ui.set('output-format', 'storyboard'); addPicture(ui); }
    assert.equal(ui.requests.length, 0, 'Entering instructions never starts inference');
    ui.get('output').value = 'Previous editable result';
    const pending = ui.generate();
    assert.equal(ui.requests[0].input.rewriteInstructions, directions);
    assert.equal(ui.requests[0].input.prompt, original);
    assert.equal(ui.requests[0].input.outputFormat, format);
    ui.finish(0, { error: 'Synthetic generation failure.' }, false); await pending;
    assert.equal(ui.get('rewrite-instructions').value, directions);
    assert.equal(ui.get('prompt').value, original);
    assert.equal(ui.get('output').value, 'Previous editable result');
    ui.set('output-format', format === 'h3' ? 'storyboard' : 'h3');
    assert.equal(ui.get('rewrite-instructions').value, directions);
  }
});

test('editing rewrite instructions invalidates in-flight format checks', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  ui.set('output', 'Earlier output.', 'input');
  ui.set('rewrite-instructions', 'Make the lighting cooler.', 'input');
  const checking = ui.click('validate-button');
  assert.equal(ui.requests[0].input.rewriteInstructions, 'Make the lighting cooler.');
  ui.set('rewrite-instructions', 'Make the lighting warmer instead.', 'input');
  ui.finish(0, valid); await checking;
  assert.equal(ui.get('validation-title').textContent, 'Changes need a check');
  assert.equal(ui.get('output').value, 'Earlier output.');
});

test('reference mentions in rewrite instructions require review after asset renumbering', async () => {
  const ui = await createUI();
  ui.set('mode', 'reference');
  addPicture(ui, 'The courier robot.'); addPicture(ui, 'The railway platform.');
  ui.set('rewrite-instructions', 'Use Picture 2 for the entire environment.', 'input');
  const firstCard = ui.get('asset-list').children[0];
  nodes(firstCard).find(node => node.attributes['aria-label'] === 'Remove Picture 1').listeners.click();
  assert.equal(ui.get('asset-review').hidden, false);
  assert.equal(ui.get('generate-button').disabled, true);
  assert.match(ui.get('asset-review-message').textContent, /rewrite instructions/);
  assert.equal(ui.get('rewrite-instructions').value, 'Use Picture 2 for the entire environment.');
});

const progressEvent = (stage, label = stage, detail = `Working on ${stage}.`) => ({ type: 'progress', stage, label, detail });
const progressRows = ui => ui.get('generation-progress-steps').children;
const progressLabels = ui => progressRows(ui).map(row => row.children[1].textContent);
const settleStream = () => new Promise(setImmediate);

test('generation streams actual stages before accepting output and plays completion only after the result', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  ui.set('output', 'Previous output.', 'input');
  const pending = ui.generate();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].path, '/api/rewrite');
  assert.equal(ui.requests[0].options.headers.Accept, 'application/x-ndjson');
  assert.equal(ui.get('generation-progress').hidden, false);
  assert.equal(ui.get('generation-progress').dataset.state, 'running');
  const stream = ui.stream(0);
  stream.event(progressEvent('preparing', 'Checking the scene'));
  await settleStream();
  assert.equal(progressLabels(ui).at(-1), 'Checking the scene');
  assert.equal(progressRows(ui).at(-1).attributes['aria-current'], 'step');
  assert.equal(ui.get('output').value, 'Previous output.');
  assert.equal(ui.sounds.calls, 0);
  stream.event(progressEvent('generating', 'Planning the scene'));
  await settleStream();
  assert.equal(progressLabels(ui).at(-1), 'Planning the scene');
  assert.equal(progressRows(ui).at(-2).dataset.state, 'done');
  assert.equal(progressRows(ui).at(-2).attributes['aria-current'], 'false');
  assert.equal(ui.get('generate-button').disabled, true);
  stream.event(progressEvent('validating', 'Checking the finished prompt'));
  stream.event({ type: 'result', result: { text: 'Finished prompt.', validation: valid } });
  await pending;
  assert.equal(ui.get('output').value, 'Finished prompt.');
  assert.equal(ui.get('generation-progress').dataset.state, 'done');
  assert.equal(progressRows(ui).at(-1).dataset.state, 'done');
  assert.equal(ui.get('generation-progress-title').textContent, 'Ready for review');
  assert.equal(ui.get('generate-button').disabled, false);
  assert.equal(ui.sounds.calls, 1);
  assert.equal(ui.requests.length, 1, 'Streaming must not add a second generation request');
  assert.equal(stream.cancelled(), true, 'The reader is released after its terminal result');
});

test('generation stream handles split UTF-8, split JSON lines, coalesced events, and a final line without a newline', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A paper fox waits.', 'input');
  const pending = ui.generate();
  const stream = ui.stream(0);
  const first = progressEvent('generating', 'Planning café dialogue 🦊', 'Keep “hello” intact.');
  for (const byte of new TextEncoder().encode(JSON.stringify(first) + '\n')) stream.write(Uint8Array.of(byte));
  await settleStream();
  assert.equal(progressLabels(ui).at(-1), first.label);
  assert.equal(ui.get('generation-progress-detail').textContent, `${first.label}. ${first.detail}`);
  const text = 'A café fox says “hello” 🦊.';
  stream.write('\n' + JSON.stringify(progressEvent('formatting')) + '\n' + JSON.stringify(progressEvent('validating')) + '\n' + JSON.stringify({ type: 'result', result: { text, validation: valid } }));
  stream.end();
  await pending;
  assert.equal(ui.get('output').value, text);
  assert.deepEqual(progressLabels(ui).slice(-2), ['formatting', 'validating']);
  assert.equal(ui.sounds.calls, 1);
});

test('streamed errors mark the active stage stopped and play the error cue', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  ui.set('output', 'Keep this output.', 'input');
  const pending = ui.generate();
  const stream = ui.stream(0);
  stream.event(progressEvent('generating', 'Planning the scene'));
  stream.event({ type: 'error', error: 'The selected model stopped before finishing.', code: 'OLLAMA_OUTPUT_LIMIT', retryable: true });
  await pending;
  assert.equal(ui.get('output').value, 'Keep this output.');
  assert.equal(ui.get('prompt').value, 'A ceramic fox waits.');
  assert.equal(ui.get('generation-progress').dataset.state, 'error');
  assert.equal(progressRows(ui).at(-1).dataset.state, 'error');
  assert.equal(ui.get('generation-progress-title').textContent, 'Generation stopped');
  assert.equal(ui.get('generation-progress-detail').textContent, 'The selected model stopped before finishing.');
  assert.equal(ui.get('error-message').textContent, 'The selected model stopped before finishing.');
  assert.equal(ui.get('generate-button').disabled, false);
  assert.deepEqual(ui.sounds.events, ['error']);
  assert.equal(ui.requests.length, 1, 'An error does not trigger an automatic retry');
  assert.equal(stream.cancelled(), true);
});

test('truncated and malformed generation streams fail safely rather than replacing the last output', async () => {
  for (const [wire, expected] of [
    [JSON.stringify(progressEvent('generating')) + '\n', /connection ended before a complete prompt/i],
    ['{"type": "result",\n', /unreadable generation update/i],
    [JSON.stringify({ type: 'progress', stage: 'generating', label: 'Missing detail' }) + '\n', /invalid generation update/i],
  ]) {
    const ui = await createUI();
    ui.set('prompt', 'A ceramic fox waits.', 'input');
    ui.set('output', 'Previous output.', 'input');
    const pending = ui.generate();
    const stream = ui.stream(0);
    stream.write(wire); stream.end();
    await pending;
    assert.equal(ui.get('output').value, 'Previous output.');
    assert.match(ui.get('error-message').textContent, expected);
    assert.equal(ui.get('generation-progress').dataset.state, 'error');
    assert.deepEqual(ui.sounds.events, ['error']);
    assert.equal(ui.requests.length, 1);
  }
});

test('a terminal storyboard response is only marked ready after its required inputs are accepted', async () => {
  const ui = await createUI();
  ui.set('output-format', 'storyboard'); addPicture(ui);
  ui.set('prompt', 'The robot waves.', 'input');
  ui.set('output', 'Previous script.', 'input');
  ui.set('shared-continuity-output', 'Previous continuity.', 'input');
  const pending = ui.generate();
  const stream = ui.stream(0);
  stream.event(progressEvent('validating'));
  stream.event({ type: 'result', result: { text: 'Incomplete response.', validation: valid } });
  await pending;
  assert.equal(ui.get('output').value, 'Previous script.');
  assert.equal(ui.get('shared-continuity-output').value, 'Previous continuity.');
  assert.equal(ui.get('generation-progress').dataset.state, 'error');
  assert.match(ui.get('error-message').textContent, /separate storyboard inputs/i);
  assert.deepEqual(ui.sounds.events, ['error']);
});

test('legacy JSON replies remain compatible with the progress UI without resending generation', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  const pending = ui.generate();
  ui.finish(0, { text: 'Legacy completed prompt.', validation: valid });
  await pending;
  assert.equal(ui.get('output').value, 'Legacy completed prompt.');
  assert.equal(ui.get('generation-progress').dataset.state, 'done');
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.sounds.calls, 1);
  assert.deepEqual(progressLabels(ui), ['Sending your request'], 'Do not invent unreported server stages');
});

test('elapsed time and long-model waits track the current stage, freeze on completion, and reset for a new run', async () => {
  const ui = await createUI('ollama', { virtualClock: true });
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  let pending = ui.generate();
  const stream = ui.stream(0);
  stream.event(progressEvent('generating', 'Planning the scene'));
  await settleStream();
  ui.advance(14000);
  assert.equal(ui.get('generation-progress-wait').hidden, true);
  ui.advance(1000);
  assert.equal(ui.get('generation-progress-wait').hidden, false);
  assert.equal(ui.get('generation-progress-elapsed').textContent, '15s elapsed');
  assert.equal(progressRows(ui).at(-1).children[2].textContent, '15s');
  stream.event(progressEvent('generating', 'Planning the scene', 'The model is still working.'));
  await settleStream();
  assert.equal(progressRows(ui).length, 2, 'Repeated status for the same stage must not add duplicate steps');
  assert.equal(progressRows(ui).at(-1).children[2].textContent, '15s', 'Repeated status does not reset the step timer');
  stream.event(progressEvent('formatting'));
  await settleStream();
  assert.equal(ui.get('generation-progress-wait').hidden, true);
  ui.advance(2000);
  stream.event({ type: 'result', result: { text: 'Completed prompt.', validation: valid } });
  await pending;
  assert.equal(ui.get('generation-progress-elapsed').textContent, '17s elapsed');
  assert.equal(ui.pendingTimers(), 0, 'Both request and progress timers stop at completion');
  ui.advance(60000);
  assert.equal(ui.get('generation-progress-elapsed').textContent, '17s elapsed');
  pending = ui.generate();
  assert.deepEqual(progressLabels(ui), ['Sending your request']);
  assert.equal(ui.get('generation-progress-elapsed').textContent, '0s elapsed');
  assert.equal(ui.get('generation-progress').dataset.state, 'running');
  ui.finish(1, { error: 'A second-run failure.' }, false); await pending;
  assert.equal(ui.pendingTimers(), 0);
  assert.equal(ui.get('output').value, 'Completed prompt.');
});

test('local generation remains active beyond five minutes and accepts the eventual script', async () => {
  for (const kind of ['ollama', 'lmstudio']) {
    const ui = await createUI(kind, { virtualClock: true });
    ui.set('prompt', 'A ceramic fox waits.', 'input');
    ui.set('output', 'Previous output.', 'input');
    const pending = ui.generate();
    const stream = ui.stream(0);
    stream.event(progressEvent('generating'));
    await settleStream();
    ui.advance(10 * 60 * 1000);
    await settleStream();
    assert.equal(ui.get('generation-progress').dataset.state, 'running', kind);
    assert.equal(ui.get('generation-progress-elapsed').textContent, '10m 00s elapsed');
    assert.equal(ui.get('output').value, 'Previous output.');
    assert.equal(ui.sounds.calls, 0);
    stream.event({ type: 'result', result: { text: 'The completed script after ten minutes.', validation: valid } });
    await pending;
    assert.equal(ui.get('output').value, 'The completed script after ten minutes.');
    assert.equal(ui.get('generation-progress').dataset.state, 'done');
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.pendingTimers(), 0);
    assert.equal(ui.sounds.calls, 1);
  }
});

test('a stalled generation stream still times out after thirty minutes and cleans up its progress timer', async () => {
  const ui = await createUI('ollama', { virtualClock: true });
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  ui.set('output', 'Previous output.', 'input');
  const pending = ui.generate();
  const stream = ui.stream(0);
  stream.event(progressEvent('generating'));
  await settleStream();
  ui.advance(1810000);
  await pending;
  assert.match(ui.get('error-message').textContent, /timed out/i);
  assert.equal(ui.get('output').value, 'Previous output.');
  assert.equal(ui.get('generation-progress').dataset.state, 'error');
  assert.equal(ui.get('generation-progress-wait').hidden, true);
  assert.equal(ui.pendingTimers(), 0);
  assert.deepEqual(ui.sounds.events, ['error']);
  assert.equal(ui.requests.length, 1);
});

test('completed first drafts explain skipped, failed, or unhelpful automatic corrections accurately', async () => {
  for (const [reason, message] of [
    ['correction_failed', /first draft was kept.*correction could not finish/i],
    ['not_improved', /first draft was kept.*correction did not improve/i],
    ['time_budget', /first draft.*no time left for a format correction/i],
  ]) {
    const ui = await createUI('ollama', { virtualClock: true });
    ui.set('prompt', 'A ceramic fox waits.', 'input');
    const pending = ui.generate();
    const stream = ui.stream(0);
    stream.event(progressEvent('validating'));
    if (reason !== 'time_budget') stream.event(progressEvent('correcting', 'Trying a format correction'));
    if (reason === 'not_improved') stream.event(progressEvent('checking_correction', 'Checking the correction'));
    stream.event({ type: 'result', result: {
      text: 'The first complete draft.', validation: { errors: ['A format issue remains.'], warnings: [] },
      repair: { attempted: reason !== 'time_budget', applied: false, reason },
    } });
    await pending;
    assert.equal(ui.get('output').value, 'The first complete draft.');
    assert.equal(ui.get('generation-progress').dataset.state, 'done', 'A retained complete draft remains an accepted result');
    assert.match(ui.get('generation-progress-detail').textContent, message);
    assert.equal(progressRows(ui).at(-1).dataset.state, reason === 'correction_failed' ? 'warning' : 'done');
    assert.equal(progressRows(ui).at(-1).children[0].textContent, reason === 'correction_failed' ? '!' : '✓');
    assert.equal(progressLabels(ui).includes('Trying a format correction'), reason !== 'time_budget');
    assert.equal(ui.get('generation-progress-wait').hidden, true);
    assert.equal(ui.pendingTimers(), 0);
    assert.equal(ui.sounds.calls, 1, 'Completion means a usable draft arrived, even when format issues remain');
  }
});

test('an applied automatic correction finishes normally without claiming the first draft was kept', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  const pending = ui.generate();
  const stream = ui.stream(0);
  stream.event(progressEvent('correcting', 'Trying a format correction'));
  stream.event(progressEvent('checking_correction', 'Checking the correction'));
  stream.event({ type: 'result', result: {
    text: 'Corrected prompt.', validation: valid, repair: { attempted: true, applied: true },
  } });
  await pending;
  assert.equal(ui.get('output').value, 'Corrected prompt.');
  assert.equal(ui.get('generation-progress').dataset.state, 'done');
  assert.equal(progressRows(ui).at(-1).dataset.state, 'done');
  assert.doesNotMatch(ui.get('generation-progress-detail').textContent, /first draft|could not finish|did not improve/i);
  assert.equal(ui.sounds.calls, 1);
});

test('restoring a project hides transient generation history only when replacement is accepted', async () => {
  const ui = await createUI('ollama', { virtualClock: true });
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  const pending = ui.generate();
  ui.finish(0, { text: 'Completed prompt.', validation: valid }); await pending;
  assert.equal(ui.get('generation-progress').hidden, false);
  await ui.click('project-export');
  const project = JSON.parse(await ui.downloads.at(-1).blob.text());
  assert.equal(Object.hasOwn(project, 'generationProgress'), false, 'Progress is not persisted in the project');
  project.name = 'Another project';
  project.fields.prompt = 'A paper owl flies.';
  project.result.output = 'Saved owl prompt.';
  const file = new Blob([JSON.stringify(project)], { type: 'application/json' });
  ui.get('project-file-input').files = [file];
  await ui.get('project-file-input').listeners.change();
  assert.equal(ui.get('project-confirmation').hidden, false);
  assert.equal(ui.get('generation-progress').hidden, false, 'The offered replacement has not changed the workspace');
  ui.click('project-replace');
  assert.equal(ui.get('prompt').value, 'A paper owl flies.');
  assert.equal(ui.get('output').value, 'Saved owl prompt.');
  assert.equal(ui.get('generation-progress').hidden, true);
  ui.advance(60000);
  assert.equal(ui.get('generation-progress').hidden, true);
  assert.equal(ui.pendingTimers(), 0);
  assert.equal(ui.sounds.calls, 1, 'Opening a project must not play another completion cue');
});

test('subject/reference recovery appears in live progress and only signals completion after the accepted result', async () => {
  const ui = await createUI('ollama', { virtualClock: true });
  ui.set('prompt', 'A ceramic fox waits.', 'input');
  ui.set('output', 'Previous output.', 'input');
  const pending = ui.generate();
  const stream = ui.stream(0);
  stream.event(progressEvent('correcting_subjects', 'Fixing subject IDs and references'));
  await settleStream();
  ui.advance(15000);
  assert.equal(ui.get('generation-progress-wait').hidden, false);
  assert.equal(ui.get('output').value, 'Previous output.');
  assert.equal(ui.sounds.calls, 0);
  stream.event(progressEvent('checking_subjects', 'Checking subject and reference fixes'));
  stream.event({ type: 'result', result: { text: 'Accepted repaired script.', validation: valid,
    subjectRepair: { applied: true, modelAssisted: true, fixes: ['Repaired subject and reference assignments.'] } } });
  await pending;
  assert.equal(ui.get('output').value, 'Accepted repaired script.');
  assert.match(ui.get('feedback').textContent, /Subject IDs and reference lists were fixed automatically/);
  assert.match(ui.get('generation-progress-detail').textContent, /fixed automatically/);
  assert.equal(ui.get('generation-progress-wait').hidden, true);
  assert.equal(ui.sounds.calls, 1);
  assert.equal(ui.pendingTimers(), 0);
});

test('a part-by-part AI fix streams its progress, applies what was fixed and names the parts left alone', async () => {
  const ui = await createUI(); ui.set('completion-sound', 'chime');
  ui.set('output-format', 'storyboard'); ui.set('prompt', 'A red robot waves.', 'input'); addPicture(ui);
  const generating = ui.generate();
  const before = { errors: ['Chunk 1: Missing shot label.', 'Chunk 2: Missing shot label.', 'Chunk 3: Missing shot label.'], warnings: [] };
  ui.finish(0, storyboardResult({ validation: before, storyboardReport: 'Original timing report.' })); await generating;
  const pending = ui.click('repair-button');
  assert.equal(ui.timeouts.at(-1), 1810000, 'The browser waits for the whole shared local budget');
  assert.match(ui.get('repair-status').textContent, /one part at a time.*up to 30 minutes/);
  const request = ui.requests[1];
  assert.equal(request.path, '/api/repair');
  assert.match(request.options.headers.Accept, /application\/x-ndjson/);
  const stream = ui.stream(1);
  stream.event(progressEvent('repair_chunk1', 'Fixing chunk 1 (part 1 of 3)', '0 parts fixed so far. Each part is kept as soon as it passes the checks.'));
  await settleStream();
  assert.equal(ui.get('repair-status').textContent, 'Fixing chunk 1 (part 1 of 3). 0 parts fixed so far. Each part is kept as soon as it passes the checks.');
  assert.equal(ui.get('output').value, storyboardInputs.script, 'Nothing is shown until the server has checked the assembled script');
  stream.event(progressEvent('repair_chunk2', 'Fixing chunk 2 (part 2 of 3)', '1 part fixed so far.'));
  await settleStream();
  assert.match(ui.get('repair-status').textContent, /^Fixing chunk 2/);
  const repaired = { shared_continuity: storyboardInputs.shared_continuity, script: '[chunk 1]\nThe robot waves, repaired.' };
  const notes = ['Chunk 2 was left as it was: Ollama reached its reply limit before finishing the prompt.', "Chunk 3 was left as it was: the model's reply was incomplete or not in the required format."];
  stream.event({ type: 'result', result: repairResult({ text: 'combined', storyboardInputs: repaired, previousValidation: before,
    validation: { errors: before.errors.slice(1), warnings: [] }, repair: { accepted: true, changed: true, reason: 'accepted', partial: true, notes } }) });
  await pending;
  assert.equal(ui.get('output').value, repaired.script);
  assert.equal(ui.get('validation-repair-summary').textContent, 'AI fixes applied where they improved the script. 1 format issue fixed. 2 format issues remain. Issue list updated.');
  assert.equal(ui.get('repair-status').textContent, `${ui.get('validation-repair-summary').textContent} ${notes.join(' ')} Review the remaining issues and notes. You can undo this fix.`);
  assert.equal(ui.get('repair-undo').hidden, false);
  assert.equal(ui.sounds.calls, 2, 'One cue for generation and one for the applied fix');
  assert.equal(ui.requests.length, 2);
});

test('a streamed AI fix that keeps nothing explains each part, and a streamed failure keeps the draft', async () => {
  for (const kind of ['kept nothing', 'failed']) {
    const ui = await createUI('openai');
    ui.set('output-format', 'storyboard'); ui.set('prompt', 'A red robot waves.', 'input'); addPicture(ui);
    const generating = ui.generate();
    ui.finish(0, storyboardResult({ validation: repairIssues, storyboardReport: 'Original timing report.' })); await generating;
    ui.get('repair-guidance').value = 'Keep the wave.';
    const pending = ui.click('repair-button');
    assert.equal(ui.timeouts.at(-1), 610000, 'A hosted fix waits for its ten-minute overall window');
    assert.match(ui.get('repair-status').textContent, /up to ten minutes/);
    const stream = ui.stream(1);
    stream.event(progressEvent('repair_script', 'Fixing the script', 'The model is revising the whole script in one request.'));
    await settleStream();
    if (kind === 'failed') stream.event({ type: 'error', error: 'OpenAI did not return a complete rewrite.' });
    else stream.event({ type: 'result', result: repairResult({ ...storyboardResult(), validation: repairIssues,
      repair: { accepted: false, changed: false, reason: 'regression', notes: ["Chunk 1 was left as it was: the model's changes did not pass the format checks.", 42, ''] } }) });
    await pending;
    assert.equal(ui.get('output').value, storyboardInputs.script, kind);
    assert.equal(ui.get('repair-guidance').value, 'Keep the wave.', kind);
    assert.equal(ui.get('repair-undo').hidden, true, kind);
    assert.equal(ui.get('repair-button').disabled, false, kind);
    assert.equal(ui.get('repair-status').textContent, kind === 'failed'
      ? 'The fix could not be applied. Your draft and guidance have been kept.'
      : "AI could not apply a useful fix. Your draft is unchanged; add guidance or edit the remaining issues yourself. Chunk 1 was left as it was: the model's changes did not pass the format checks.", kind);
    if (kind === 'failed') assert.equal(ui.get('error-message').textContent, 'OpenAI did not return a complete rewrite.');
    assert.deepEqual(ui.sounds.events, ['completion', kind === 'failed' ? 'error' : 'repair']);
    assert.equal(ui.requests.length, 2);
  }
});

test('cloud storyboards keep the browser open for the bounded metadata correction after initial generation', async () => {
  const ui = await createUI('openai', { virtualClock: true });
  ui.set('output-format', 'storyboard');
  addPicture(ui);
  ui.set('prompt', 'Mira waves and says Ready.', 'input');
  const pending = ui.generate();
  assert.ok(ui.timeouts.includes(310000));
  assert.match(ui.get('feedback').textContent, /automatic formatting correction.*five minutes/);
  const stream = ui.stream(0);
  stream.event(progressEvent('generating'));
  await settleStream();
  ui.advance(110000);
  stream.event(progressEvent('correcting_subjects'));
  await settleStream();
  ui.advance(110000);
  assert.equal(ui.get('generation-progress').dataset.state, 'running');
  stream.event({ type: 'result', result: storyboardResult({ subjectRepair: { applied: true, modelAssisted: true, fixes: [] } }) });
  await pending;
  assert.equal(ui.get('output').value, storyboardInputs.script);
  assert.equal(ui.get('generation-progress').dataset.state, 'done');
  assert.equal(ui.pendingTimers(), 0);
  assert.equal(ui.requests.length, 1);
});

test('storyboard formatting recovery shows cleanup, model correction and checking before accepting the result', async () => {
  const ui = await createUI('ollama', { virtualClock: true });
  ui.set('output-format', 'storyboard');
  addPicture(ui);
  ui.set('prompt', 'Mira waves and says Ready.', 'input');
  ui.set('output', 'Previous script.', 'input');
  const pending = ui.generate();
  const stream = ui.stream(0);
  stream.event(progressEvent('cleaning_format', 'Cleaning up storyboard formatting'));
  await settleStream();
  ui.advance(16000);
  assert.equal(ui.get('generation-progress-wait').hidden, true, 'Mechanical cleanup is not a model wait');
  stream.event(progressEvent('correcting_format', 'Fixing storyboard formatting'));
  await settleStream();
  ui.advance(15000);
  assert.equal(ui.get('generation-progress-wait').hidden, false);
  assert.equal(ui.get('output').value, 'Previous script.');
  assert.equal(ui.sounds.calls, 0);
  stream.event(progressEvent('checking_format', 'Checking storyboard formatting fixes'));
  await settleStream();
  assert.equal(ui.get('generation-progress-wait').hidden, true);
  stream.event({ type: 'result', result: storyboardResult({
    formatRepair: { applied: true, modelAssisted: true, fixes: ['Added missing continuation description.'] },
    subjectRepair: { applied: true, modelAssisted: true, fixes: ['Repaired subject reference.'] },
  }) });
  await pending;
  assert.equal(ui.get('output').value, storyboardInputs.script);
  assert.deepEqual(progressLabels(ui).slice(-3), ['Cleaning up storyboard formatting', 'Fixing storyboard formatting', 'Checking storyboard formatting fixes']);
  assert.match(ui.get('feedback').textContent, /Storyboard formatting was fixed automatically/);
  assert.match(ui.get('generation-progress-detail').textContent, /Storyboard formatting was fixed automatically/);
  assert.equal(ui.get('generation-progress').dataset.state, 'done');
  assert.equal(ui.sounds.calls, 1);
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.pendingTimers(), 0);
});

test('a failed storyboard formatting correction preserves both previous outputs and clears progress timers', async () => {
  const ui = await createUI('ollama', { virtualClock: true });
  ui.set('output-format', 'storyboard');
  addPicture(ui);
  ui.set('prompt', 'Mira waves and says Ready.', 'input');
  ui.set('output', 'Previous script.', 'input');
  ui.set('shared-continuity-output', 'Previous continuity.', 'input');
  const pending = ui.generate();
  const stream = ui.stream(0);
  stream.event(progressEvent('correcting_format', 'Fixing storyboard formatting'));
  await settleStream();
  ui.advance(15000);
  stream.event({ type: 'error', error: 'The automatic formatting correction could not safely resolve this storyboard. Your existing result is unchanged.' });
  await pending;
  assert.equal(ui.get('output').value, 'Previous script.');
  assert.equal(ui.get('shared-continuity-output').value, 'Previous continuity.');
  assert.equal(ui.get('generation-progress').dataset.state, 'error');
  assert.equal(progressRows(ui).at(-1).dataset.state, 'error');
  assert.equal(ui.get('generation-progress-wait').hidden, true);
  assert.equal(ui.get('generate-button').disabled, false);
  assert.deepEqual(ui.sounds.events, ['error']);
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.pendingTimers(), 0);
});
