import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { appModules, appSource as source } from './app-source.mjs';
import * as voicesModule from '../voices.mjs';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const nodes = node => [node, ...node.children.flatMap(nodes)];
const valid = { errors: [], warnings: [] };

function library() {
  const records = new Map();
  let sequence = 0;
  return {
    records, failSave: false,
    async listSavedProjects() { return [...records].map(([id, project]) => ({ id, name: project.name, updatedAt: '2026-10-28T12:00:00.000Z' })); },
    async saveSavedProject(project, id = null) {
      if (this.failSave) throw new Error('Browser storage is full. Export your project file.');
      const savedId = id || `saved-${++sequence}`;
      records.set(savedId, clone(project));
      return { id: savedId, name: project.name, updatedAt: 1700000000000 };
    },
    async readSavedProject(id) {
      if (!records.has(id)) throw new Error('Saved project was not found.');
      return clone(records.get(id));
    },
    async duplicateSavedProject(id) {
      const project = await this.readSavedProject(id);
      return this.saveSavedProject({ ...project, name: `${project.name} (copy)` });
    },
    async deleteSavedProject(id, updatedAt) {
      assert.equal(updatedAt, '2026-10-28T12:00:00.000Z');
      if (this.failDelete) throw new Error('Delete failed.');
      records.delete(id);
    },
  };
}

// What a browser shares between tabs, and what each tab keeps for itself.
function browser() {
  const drafts = new Map(), channels = new Set();
  return {
    drafts,
    store: {
      async saveDraft(id, draft) { drafts.set(id, { ...draft, project: clone(draft.project), savedAt: new Date().toISOString() }); },
      async readDraft(id) { const draft = drafts.get(id); return draft ? { ...draft, project: clone(draft.project) } : null; },
      async listDrafts() { return [...drafts].filter(([, draft]) => draft.dirty).map(([id, draft]) => ({ id, title: draft.project.name, savedAt: draft.savedAt })); },
      async deleteDraft(id) { drafts.delete(id); },
    },
    BroadcastChannel: class {
      constructor() { channels.add(this); this.listeners = []; }
      addEventListener(_type, listener) { this.listeners.push(listener); }
      postMessage(data) { for (const channel of channels) if (channel !== this) for (const listener of channel.listeners) listener({ data }); }
    },
    closeTabs() { channels.clear(); },
  };
}
const tabStorage = (values = new Map()) => ({ values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) });

async function createUI({ store = library(), available = true, seesPictures, videoDuration = 10, videoFailure = false, collapsible = false, shared = null, tab = null } = {}) {
  // Spy on successful app actions without pretending to verify real audio playback.
  const sounds = { selected: { completion: 'none', error: 'none', repair: 'none' }, volume: 100, calls: 0, completed: [], previews: [] };
  const createCompletionSounds = () => ({
    choices: [],
    getChoice(event) { return sounds.selected[event]; },
    select(event, value) { sounds.selected[event] = value; return value; },
    get volume() { return sounds.volume; },
    setVolume(value) { sounds.volume = value; },
    unlock: async () => true,
    play(event) {
      sounds.calls++;
      if (sounds.volume === 0 || sounds.selected[event] === 'none') return false;
      sounds.completed.push(sounds.selected[event]);
      return true;
    },
    async preview(event) {
      if (sounds.volume === 0 || sounds.selected[event] === 'none') return false;
      sounds.previews.push(sounds.selected[event]);
      return true;
    },
  });
  const downloads = [];
  const blobs = new Map();
  const revokedUrls = [];
  const requests = [];
  const videos = [];
  const frameSamples = [];
  const windowEvents = {};
  let urlSequence = 0;
  const element = (tagName = '') => {
    const item = {
      tagName, value: '', textContent: '', hidden: false, disabled: false, dataset: {}, style: {}, children: [],
      listeners: {}, attributes: {}, classList: { add() {}, remove() {} },
      addEventListener(name, handler) { this.listeners[name] = handler; },
      removeEventListener(name) { delete this.listeners[name]; },
      setAttribute(name, value) { this.attributes[name] = value; }, toggleAttribute() {},
      removeAttribute(name) { delete this.attributes[name]; if (name === 'src') this.src = ''; },
      replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); },
      reportValidity() { return true; }, focus() {}, select() {}, remove() {}, getBoundingClientRect() { return { left: 0, width: 500 }; },
      click() { if (this.tagName === 'a') downloads.push({ name: this.download, blob: blobs.get(this.href) }); },
      set innerHTML(_value) { throw new Error('Project data must render as text.'); },
    };
    if (tagName === 'canvas') {
      item.getContext = () => ({ fillRect() {}, drawImage(source) { if (source.tagName === 'video') frameSamples.push({ time: source.currentTime, width: item.width, height: item.height }); } });
      item.toDataURL = () => 'data:image/jpeg;base64,cGljdHVyZQ==';
    }
    if (tagName === 'video') {
      let currentTime = 0;
      item.duration = videoDuration; item.videoWidth = 1920; item.videoHeight = 1080;
      item.load = () => { if (item.src) queueMicrotask(() => item.listeners[videoFailure ? 'error' : 'loadeddata']?.()); };
      item.pause = () => {};
      Object.defineProperty(item, 'currentTime', { get: () => currentTime, set(value) { currentTime = value; queueMicrotask(() => item.listeners.seeked?.()); } });
      videos.push(item);
    }
    return item;
  };
  const elements = new Map([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, element()]));
  const get = id => elements.get(id) || [...elements.values()].flatMap(nodes).find(node => node.id === id);
  const sections = collapsible ? [...html.matchAll(/<details\b[^>]*>/g)].filter(([tag]) => tag.includes('data-collapse-key=')).map(([tag]) => {
    const item = get(tag.match(/\bid="([^"]+)"/)[1]);
    item.tagName = 'details'; item.dataset.collapseKey = tag.match(/\bdata-collapse-key="([^"]+)"/)[1];
    item.open = /\sopen(?:\s|>)/.test(tag);
    return item;
  }) : [];
  const sectionPreferences = new Map();
  get('prompt').maxLength = 16000;
  for (const [id, value] of Object.entries({ 'output-format': 'h3', timing: 'cued', 'seconds-per-chunk': '10', 'chunk-count': '4', mode: 't2v', duration: '5', creativity: 'faithful', audio: 'natural', music: 'auto', 'connection-kind': 'ollama', 'asset-new-type': 'picture' })) get(id).value = value;
  for (const id of ['example-confirmation', 'asset-review', 'storyboard-report-section', 'project-confirmation', 'video-summary-preview', 'voice-suggestions']) get(id).hidden = true;
  const response = (data, ok = true) => ({ ok, status: ok ? 200 : 502, json: async () => data });
  const context = createContext({ ...appModules, createCompletionSounds,
    listSavedProjects: store.listSavedProjects.bind(store), saveSavedProject: store.saveSavedProject.bind(store), readSavedProject: store.readSavedProject.bind(store),
    duplicateSavedProject: store.duplicateSavedProject.bind(store), deleteSavedProject: store.deleteSavedProject.bind(store),
    ...(shared ? { ...shared.store, BroadcastChannel: shared.BroadcastChannel } : {}),
    document: { getElementById: get, createElement: element, addEventListener() {}, removeEventListener() {}, body: { append() {} },
      ...(collapsible ? { querySelectorAll: selector => selector === 'details[data-collapse-key]' ? sections : [] } : {}) },
    window: { addEventListener(name, callback) { windowEvents[name] = callback; }, confirm() { throw new Error('Use inline confirmation.'); },
      ...(tab ? { sessionStorage: tab } : {}),
      ...(collapsible ? { localStorage: { getItem: key => sectionPreferences.get(key) ?? null, setItem: (key, value) => sectionPreferences.set(key, value) } } : {}) },
    navigator: {}, Blob, File, AbortController, TextEncoder, clearTimeout,
    btoa: value => Buffer.from(value, 'binary').toString('base64'), atob: value => Buffer.from(value, 'base64').toString('binary'),
    URL: class extends URL {
      static createObjectURL(blob) { const url = `blob:project-test-${++urlSequence}`; blobs.set(url, blob); return url; }
      static revokeObjectURL(url) { revokedUrls.push(url); blobs.delete(url); }
    },
    createImageBitmap: async () => ({ width: 2, height: 2, close() {} }),
    setTimeout(fn, ms) { const timer = setTimeout(fn, ms); timer.unref(); return timer; },
    fetch: async (path, options) => {
      if (path === '/api/status?refresh=1') return response({ version: '1.7.0', connectionFingerprint: 'private-fingerprint', hosting: { label: 'Fixture' }, settings: { kind: 'ollama', baseUrl: 'http://private-provider.invalid:11434', model: 'fixture-model' }, provider: { available, model: 'fixture-model', error: available ? '' : 'Offline', models: Object.keys(seesPictures ?? {}), seesPictures } });
      return new Promise(resolve => requests.push({ path, input: JSON.parse(options.body), resolve }));
    },
  });
  runInContext(source, context);
  await new Promise(setImmediate);
  return {
    get, store, downloads, requests, blobs, revokedUrls, sounds, videos, frameSamples, sections, sectionPreferences,
    set(id, value, event = 'input') { get(id).value = value; return get(id).listeners[event](); },
    click(id) { return get(id).listeners.click(); },
    generate() { return get('rewrite-form').listeners.submit({ preventDefault() {} }); },
    finish(index, data, ok = true) { requests[index].resolve(response(data, ok)); },
    async import(project) {
      get('project-file-input').files = [new File([typeof project === 'string' ? project : JSON.stringify(project)], 'scene.promptstudio.json', { type: 'application/json' })];
      await get('project-file-input').listeners.change();
    },
    async export() {
      const count = downloads.length;
      await get('project-export').listeners.click();
      assert.equal(downloads.length, count + 1, get('project-status').textContent);
      return JSON.parse(await downloads.at(-1).blob.text());
    },
    beforeUnload() { let blocked = false; windowEvents.beforeunload({ preventDefault() { blocked = true; } }); return blocked; },
    focusWindow: () => windowEvents.focus(),
  };
}

function addAsset(ui, type, description) {
  ui.get('asset-new-type').value = type;
  ui.click('asset-add');
  const card = ui.get('asset-list').children.at(-1);
  const input = nodes(card).find(node => node.tagName === 'textarea');
  input.value = description; input.listeners.input();
  return card.dataset.assetId;
}
function addVoice(ui, name, presetId, description) {
  ui.click('voice-add');
  const card = ui.get('voice-list').children.at(-1);
  const fields = nodes(card);
  for (const [tag, value, event] of [['input', name, 'input'], ['select', presetId, 'change'], ['textarea', description, 'input']]) {
    const control = fields.find(node => node.tagName === tag);
    control.value = value; control.listeners[event]();
  }
  return card.dataset.voiceId;
}

async function simpleProject(name = 'Reusable scene') {
  const ui = await createUI();
  ui.set('project-name', name);
  ui.set('prompt', 'A ceramic robot waves.');
  return ui.export();
}

test('saved library renders all entries, refreshes on return, and preserves selection and unsaved work', async () => {
  const store = library();
  const project = await simpleProject();
  for (let i = 0; i < 25; i++) store.records.set(`entry-${i}`, clone(project));
  const ui = await createUI({ store });
  assert.equal(ui.get('project-saved').children.length, 26);
  assert.equal(ui.get('project-count').textContent, '25 saved projects');
  ui.set('project-saved', 'entry-3', 'change');
  ui.set('prompt', 'Unsaved workspace');
  store.records.set('new-from-another-tab', { ...clone(project), name: 'New scene' });
  await ui.focusWindow();
  assert.equal(ui.get('project-saved').children.length, 27);
  assert.equal(ui.get('project-saved').value, 'entry-3');
  assert.equal(ui.get('prompt').value, 'Unsaved workspace');
  assert.equal(ui.beforeUnload(), true);
  store.records.delete('entry-3');
  await ui.click('project-refresh');
  assert.equal(ui.get('project-saved').value, '');
  assert.equal(ui.get('project-delete').disabled, true);
});

test('Duplicate uses the selected saved version without replacing or saving the open draft', async () => {
  const ui = await createUI();
  ui.set('project-name', 'Original'); ui.set('prompt', 'Saved scene');
  await ui.click('project-save');
  const originalId = ui.get('project-saved').value;
  ui.set('prompt', 'Unsaved scene edits');
  await ui.click('project-duplicate');
  const copyId = ui.get('project-saved').value;
  assert.notEqual(copyId, originalId);
  assert.equal(ui.store.records.get(copyId).fields.prompt, 'Saved scene');
  assert.equal(ui.store.records.get(copyId).name, 'Original (copy)');
  assert.equal(ui.get('prompt').value, 'Unsaved scene edits');
  assert.equal(ui.get('project-name').value, 'Original');
  assert.equal(ui.beforeUnload(), true);
  await ui.click('project-save');
  assert.equal(ui.store.records.get(originalId).fields.prompt, 'Unsaved scene edits');
  assert.equal(ui.store.records.get(copyId).fields.prompt, 'Saved scene');
  assert.equal(ui.requests.length, 0);
});

test('Delete requires inline confirmation, cancels on selection changes, and preserves an open draft', async () => {
  const ui = await createUI();
  ui.set('project-name', 'Delete this scene'); ui.set('prompt', 'Keep the open draft'); ui.set('output', 'Keep the output');
  await ui.click('project-save');
  const id = ui.get('project-saved').value;
  ui.click('project-delete');
  assert.equal(ui.get('project-delete-confirmation').hidden, false);
  assert.match(ui.get('project-delete-message').textContent, /Delete this scene/);
  assert.equal(ui.store.records.size, 1);
  ui.click('project-delete-cancel'); await ui.click('project-delete-confirm');
  assert.equal(ui.store.records.size, 1);
  ui.click('project-delete'); ui.set('project-saved', '', 'change'); await ui.click('project-delete-confirm');
  assert.equal(ui.store.records.size, 1);
  ui.set('project-saved', id, 'change'); ui.click('project-delete');
  await ui.click('project-delete-confirm');
  assert.equal(ui.store.records.size, 0);
  assert.equal(ui.get('project-count').textContent, '0 saved projects');
  assert.equal(ui.get('prompt').value, 'Keep the open draft');
  assert.equal(ui.get('output').value, 'Keep the output');
  assert.equal(ui.beforeUnload(), true);
  await ui.click('project-save');
  assert.equal(ui.store.records.size, 1);
  assert.notEqual(ui.get('project-saved').value, id, 'Saving the retained draft creates a new entry');
});

test('deleting another project keeps the active identity, and failures never claim deletion', async () => {
  const ui = await createUI();
  ui.set('project-name', 'Open scene'); await ui.click('project-save');
  const activeId = ui.get('project-saved').value;
  await ui.click('project-duplicate');
  const copyId = ui.get('project-saved').value;
  ui.store.failDelete = true;
  ui.click('project-delete'); await ui.click('project-delete-confirm');
  assert.equal(ui.store.records.size, 2);
  assert.equal(ui.get('project-status').dataset.state, 'error');
  assert.equal(ui.beforeUnload(), false);
  ui.store.failDelete = false;
  ui.click('project-delete'); await ui.click('project-delete-confirm');
  assert.equal(ui.store.records.has(copyId), false);
  ui.set('prompt', 'Changed open scene'); await ui.click('project-save');
  assert.equal(ui.store.records.size, 1);
  assert.equal(ui.store.records.get(activeId).fields.prompt, 'Changed open scene');
});

test('library actions honor the generation guard even when their handlers are called directly', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A robot waves.'); await ui.click('project-save');
  ui.click('project-delete');
  const generating = ui.generate();
  assert.equal(ui.get('project-duplicate').disabled, true);
  assert.equal(ui.get('project-delete-confirm').disabled, true);
  await ui.click('project-duplicate'); await ui.click('project-delete-confirm');
  assert.equal(ui.store.records.size, 1);
  ui.finish(0, { text: 'Generated scene', validation: valid }); await generating;
});

test('failed refreshes keep the previous list and leave unsaved workspace text untouched', async () => {
  const store = library();
  let fail = false;
  const list = store.listSavedProjects.bind(store);
  store.listSavedProjects = async () => { if (fail) throw new Error('Storage unavailable.'); return list(); };
  const ui = await createUI({ store });
  ui.set('prompt', 'Saved scene'); await ui.click('project-save');
  ui.set('prompt', 'New unsaved draft');
  fail = true; await ui.click('project-refresh');
  assert.equal(ui.get('project-saved').children.length, 2);
  assert.equal(ui.get('prompt').value, 'New unsaved draft');
  assert.match(ui.get('project-list-status').textContent, /Storage unavailable/);
  assert.equal(ui.get('project-refresh').disabled, false);
});

test('a stale refresh failure cannot replace the list or status from a newer completed save', async () => {
  const store = library();
  const list = store.listSavedProjects.bind(store);
  let delayed = false, failOldRead;
  store.listSavedProjects = () => delayed ? new Promise((resolve, reject) => { failOldRead = reject; delayed = false; }) : list();
  const ui = await createUI({ store });
  ui.set('project-name', 'Fresh saved project');
  delayed = true;
  const refreshing = ui.click('project-refresh');
  await ui.click('project-save');
  const status = ui.get('project-status').textContent;
  failOldRead(new Error('Obsolete failure')); await refreshing;
  assert.equal(ui.get('project-count').textContent, '1 saved project');
  assert.equal(ui.get('project-status').textContent, status);
  assert.doesNotMatch(ui.get('project-list-status').textContent, /Obsolete failure/);
});

test('projects save locally, reopen in a fresh page, and update or copy without overwriting the original', async () => {
  const store = library();
  const first = await createUI({ store });
  first.set('project-name', 'Workshop'); first.set('prompt', 'Original scene');
  await first.click('project-save');
  assert.equal(store.records.size, 1);
  const id = first.get('project-saved').value;
  assert.ok(id); assert.equal(first.beforeUnload(), false);
  const fresh = await createUI({ store });
  fresh.set('project-saved', id, 'change'); await fresh.click('project-open');
  assert.equal(fresh.get('prompt').value, 'Original scene');
  fresh.set('prompt', 'Updated scene'); await fresh.click('project-save');
  assert.equal(store.records.size, 1); assert.equal(store.records.get(id).fields.prompt, 'Updated scene');
  fresh.set('prompt', 'Similar new scene'); await fresh.click('project-save-copy');
  assert.equal(store.records.size, 2); assert.equal(store.records.get(id).fields.prompt, 'Updated scene');
  assert.equal(fresh.get('project-name').value, 'Workshop (copy)');
  assert.notEqual(fresh.get('project-saved').value, id);
  assert.equal(fresh.requests.length, 0);
});

test('portable project roundtrip keeps inactive cards, empty and customized voices, exact text, and all scene choices', async () => {
  const first = await createUI();
  first.set('project-name', 'Studio: night / take 2');
  first.set('mode', 'reference', 'change');
  const ids = [addAsset(first, 'picture', '  Character shape.\nKeep this whitespace.  '), addAsset(first, 'audio', '')];
  const voiceId = addVoice(first, 'Mira', voicesModule.VOICE_PRESETS[0].id, '  A customized, quiet voice.  ');
  addVoice(first, '', '', '');
  first.set('prompt', '  Mira waits.\nThen waves.  '); first.set('exact-text', 'Keep punctuation: “Hello!”');
  first.set('duration', '7.5'); first.set('seconds-per-chunk', '12.5'); first.set('chunk-count', '6');
  first.set('timing', 'natural', 'change'); first.set('creativity', 'fluff'); first.set('audio', 'silent'); first.set('music', 'none');
  first.set('output', 'Hand-edited output'); first.set('mode', 't2v', 'change');
  const saved = await first.export();
  assert.match(first.downloads.at(-1).name, /\.promptstudio\.json$/);
  assert.doesNotMatch(first.downloads.at(-1).name, /[:/]/);
  assert.equal(saved.assets.length, 2, 'T2V must preserve inactive reference drafts');
  assert.equal(saved.characterVoices.length, 2, 'Unfinished rows are reusable draft data');
  assert.doesNotMatch(JSON.stringify(saved), /private-fingerprint|private-provider|fixture-model/);
  const restored = await createUI({ available: false });
  await restored.import(saved);
  const resaved = await restored.export();
  assert.deepEqual(resaved, saved);
  assert.deepEqual(restored.get('asset-list').children.map(card => card.dataset.assetId), ids);
  assert.equal(restored.get('voice-list').children[0].dataset.voiceId, voiceId);
  assert.equal(restored.get('validation-title').textContent, 'Changes need a check');
  assert.equal(restored.requests.length, 0, 'Reopening and exporting do not use a model');
  addAsset(restored, 'video', 'Motion reference');
  restored.click('voice-add');
  assert.equal(new Set(restored.get('asset-list').children.map(card => card.dataset.assetId)).size, 3);
  assert.equal(new Set(restored.get('voice-list').children.map(card => card.dataset.voiceId)).size, 3);
});

test('storyboard output retains its own format and timeline after the next scene format changes', async () => {
  const first = await createUI();
  first.set('mode', 'l2v', 'change'); first.set('timing', 'natural', 'change');
  first.set('prompt', 'The robot waves and sits.'); addAsset(first, 'picture', 'Seated robot.');
  first.set('output-format', 'storyboard', 'change');
  first.set('seconds-per-chunk', '8'); first.set('chunk-count', '2');
  const generating = first.generate();
  first.finish(0, { text: '[shared]\nRobot.\n[chunk 1]\nWave.', storyboardInputs: { shared_continuity: 'Robot.', script: '[chunk 1]\nWave.\n[chunk 2]\nSit.' }, storyboardReport: 'Timeline: two clips.', validation: valid });
  await generating;
  first.set('output-format', 'h3', 'change'); first.set('mode', 't2v', 'change');
  first.set('shared-continuity-output', 'Robot in warm light.');
  const saved = await first.export();
  const restored = await createUI(); await restored.import(saved);
  assert.equal(restored.get('output-format').value, 'h3');
  assert.equal(restored.get('mode').value, 't2v');
  assert.equal(restored.get('timing').value, 'natural');
  assert.equal(restored.get('output-heading').textContent, 'Storyboard');
  assert.equal(restored.get('shared-continuity-output').value, 'Robot in warm light.');
  assert.equal(restored.get('storyboard-report').textContent, 'Timeline: two clips.');
  assert.equal(restored.get('paste-seconds-per-chunk').textContent, '8');
  const checking = restored.click('validate-button');
  assert.equal(restored.requests[0].input.outputFormat, 'storyboard');
  assert.equal(restored.requests[0].input.assets.length, 1);
  assert.equal(restored.requests[0].input.storyboardInputs.script, saved.result.output);
  restored.finish(0, valid); await checking;
});

test('opening storyboard drafts restores the preceding H3 mode and natural timing on return', async () => {
  const first = await createUI();
  first.set('mode', 'fl2v', 'change'); first.set('timing', 'natural', 'change');
  first.set('output-format', 'storyboard', 'change');
  const saved = await first.export();
  const restored = await createUI(); await restored.import(saved);
  restored.set('output-format', 'h3', 'change');
  assert.equal(restored.get('mode').value, 'fl2v'); assert.equal(restored.get('timing').value, 'natural');
});

test('original media bytes and pending descriptions survive import/export without inference', async () => {
  const project = await simpleProject();
  const bytes = Buffer.from([0, 1, 2, 200, 255, 42]);
  project.assets = [{ id: 'asset-1', type: 'picture', description: 'Keep my manual description.' }];
  project.media = [{ assetId: 'asset-1', name: 'reference.png', mimeType: 'image/png', lastModified: 1700000000000, data: bytes.toString('base64'), proposal: 'A proposed description', warnings: 'Check identity.', error: false, status: 'Description ready.', edited: true }];
  const restored = await createUI({ available: false }); await restored.import(project);
  assert.equal(restored.get('project-status').dataset.state, '');
  assert.equal(restored.requests.length, 0);
  const preview = nodes(restored.get('asset-list')).find(node => node.tagName === 'img');
  assert.ok(preview);
  const file = restored.blobs.get(preview.src);
  assert.equal(file.name, 'reference.png');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  const roundtrip = await restored.export();
  assert.deepEqual(roundtrip.media, project.media);
  const other = await simpleProject('Another scene');
  await restored.import(other);
  assert.ok(restored.revokedUrls.includes(preview.src), 'Replacing a project releases old preview URLs');
});

test('reference renumbering gates and pending suggestions remain reviewable after reopening', async () => {
  const project = await simpleProject();
  project.fields.mode = 'reference';
  project.assets = [{ id: 'asset-1', type: 'picture', description: 'First reference.' }];
  project.review = { required: true, changes: ['Picture 2 → Picture 1'] };
  project.suggestions = { assets: [{ type: 'audio', description: 'A guessed audio reference.' }], mode: 'reference', base: JSON.stringify([['asset-1', 'picture']]) };
  const restored = await createUI(); await restored.import(project);
  assert.equal(restored.get('asset-review').hidden, false);
  assert.match(restored.get('asset-review-message').textContent, /Picture 2/);
  assert.equal(restored.get('generate-button').disabled, true);
  assert.equal(restored.get('asset-suggestions').hidden, false);
  assert.equal(restored.get('asset-suggestions-apply').disabled, false);
  const roundtrip = await restored.export();
  assert.deepEqual(roundtrip.review, project.review); assert.deepEqual(roundtrip.suggestions, project.suggestions);
});

test('invalid and unsupported files leave current work and connection intact', async () => {
  const good = await simpleProject();
  const ui = await createUI(); ui.set('prompt', 'Keep this unsaved draft'); ui.set('output', 'Keep result');
  const connection = ui.get('connection-url').value;
  for (const bad of ['{broken json', { ...good, schemaVersion: 999 }, { ...good, assets: [{ id: 'a', type: 'unsupported', description: '' }] }]) {
    await ui.import(bad);
    assert.equal(ui.get('prompt').value, 'Keep this unsaved draft'); assert.equal(ui.get('output').value, 'Keep result');
    assert.equal(ui.get('project-status').dataset.state, 'error');
    assert.equal(ui.get('project-confirmation').hidden, true);
    assert.equal(ui.get('connection-url').value, connection);
  }
  assert.equal(ui.requests.length, 0);
});

test('unsaved workspace replacement is inline, cancelable, and invalidated by later edits', async () => {
  const incoming = await simpleProject('Incoming');
  const ui = await createUI(); ui.set('prompt', 'Current scene');
  await ui.import(incoming);
  assert.equal(ui.get('project-confirmation').hidden, false); assert.equal(ui.get('prompt').value, 'Current scene');
  ui.click('project-cancel'); assert.equal(ui.get('project-confirmation').hidden, true);
  await ui.import(incoming); ui.set('prompt', 'Newer unsaved scene');
  assert.equal(ui.get('project-confirmation').hidden, true);
  ui.click('project-replace'); assert.equal(ui.get('prompt').value, 'Newer unsaved scene');
  await ui.import(incoming); ui.click('project-replace');
  assert.equal(ui.get('prompt').value, incoming.fields.prompt);
  assert.equal(ui.beforeUnload(), false);
});

test('local save failures preserve drafts and allow file export without falsely marking saved', async () => {
  const store = library(); store.failSave = true;
  const ui = await createUI({ store, available: false });
  assert.equal(ui.get('project-save').disabled, false); assert.equal(ui.get('project-export').disabled, false);
  ui.set('prompt', 'Keep this even when browser storage is full');
  await ui.click('project-save');
  assert.equal(ui.get('project-status').dataset.state, 'error'); assert.equal(store.records.size, 0);
  assert.equal(ui.beforeUnload(), true);
  const saved = await ui.export(); assert.equal(saved.fields.prompt, ui.get('prompt').value);
  assert.equal(ui.beforeUnload(), true, 'Export does not claim the browser library was updated');
  assert.equal(ui.requests.length, 0);
});

test('save and open are blocked while generation or validation can change the workspace', async () => {
  const ui = await createUI(); ui.set('prompt', 'A robot waves.');
  const generating = ui.generate();
  assert.equal(ui.get('project-save').disabled, true); assert.equal(ui.get('project-export').disabled, true); assert.equal(ui.get('project-import').disabled, true);
  await ui.click('project-save'); assert.equal(ui.store.records.size, 0);
  ui.finish(0, { text: 'Generated scene', validation: valid }); await generating;
  assert.equal(ui.get('project-save').disabled, false);
  const validating = ui.click('validate-button');
  assert.equal(ui.get('project-save').disabled, true); assert.equal(ui.get('project-import').disabled, true);
  ui.finish(1, valid); await validating;
  assert.equal(ui.get('project-save').disabled, false);
});
test('freshly attached media is included in local saves and cannot be saved halfway through analysis', async () => {
  const store = library();
  const ui = await createUI({ store });
  ui.set('mode', 'reference', 'change'); ui.set('prompt', 'A reference robot waves.');
  const bytes = Buffer.from([3, 9, 27, 81, 200, 255]);
  ui.get('asset-files-input').files = [new File([bytes], 'robot.png', { type: 'image/png', lastModified: 1700000000000 })];
  const importing = ui.get('asset-files-input').listeners.change();
  await new Promise(setImmediate);
  assert.equal(ui.get('project-save').disabled, true);
  assert.equal(ui.get('project-import').disabled, true);
  await ui.click('project-save'); assert.equal(store.records.size, 0);
  assert.equal(ui.requests[0].path, '/api/assets/describe');
  ui.finish(0, { description: 'A synthetic robot reference.', warnings: [] }); await importing;
  await ui.click('project-save');
  const id = ui.get('project-saved').value;
  assert.ok(id, ui.get('project-status').textContent);
  assert.equal(store.records.get(id).media[0].data, bytes.toString('base64'));
  const fresh = await createUI({ store, available: false });
  fresh.set('project-saved', id, 'change'); await fresh.click('project-open');
  const saved = await fresh.export();
  assert.equal(saved.assets[0].description, 'A synthetic robot reference.');
  assert.equal(saved.media[0].data, bytes.toString('base64'));
  assert.equal(fresh.requests.length, 0);
});

test('a delayed project file read cannot replace a newer workspace revision', async () => {
  const incoming = await simpleProject();
  const ui = await createUI(); ui.set('prompt', 'Current draft');
  let completeRead;
  ui.get('project-file-input').files = [{ size: 123, text: () => new Promise(resolve => { completeRead = resolve; }) }];
  const importing = ui.get('project-file-input').listeners.change();
  assert.equal(ui.get('input-fields').disabled, true);
  ui.set('prompt', 'Newer asynchronous change');
  completeRead(JSON.stringify(incoming)); await importing;
  assert.equal(ui.get('prompt').value, 'Newer asynchronous change');
  assert.equal(ui.get('project-confirmation').hidden, true);
  assert.equal(ui.get('project-status').dataset.state, 'error');
  assert.match(ui.get('project-status').textContent, /workspace changed/);
});
test('rewrite instructions survive browser saves and portable roundtrips, including legacy projects', async () => {
  const store = library();
  const first = await createUI({ store });
  first.set('prompt', '  Original script stays intact.  ');
  const instructions = '  Make the camera movement gentler.\nKeep the final pose.  ';
  first.set('rewrite-instructions', instructions);
  await first.click('project-save');
  const id = first.get('project-saved').value;
  assert.equal(store.records.get(id).fields.rewriteInstructions, instructions);
  const fresh = await createUI({ store, available: false });
  fresh.set('project-saved', id, 'change'); await fresh.click('project-open');
  assert.equal(fresh.get('rewrite-instructions').value, instructions);
  assert.equal(fresh.get('prompt').value, '  Original script stays intact.  ');
  const exported = await fresh.export();
  const imported = await createUI({ available: false }); await imported.import(exported);
  assert.equal(imported.get('rewrite-instructions').value, instructions);
  assert.equal(imported.requests.length, 0);
  delete exported.fields.rewriteInstructions;
  const legacy = await createUI(); await legacy.import(exported);
  assert.equal(legacy.get('rewrite-instructions').value, '');
  assert.equal((await legacy.export()).fields.rewriteInstructions, '');
});

test('Verbatim drafts and retained result creativity survive saves, exports, and legacy projects', async () => {
  const first = await createUI();
  first.set('prompt', '  Exact source words.\nA second action.  ');
  first.set('rewrite-instructions', '  Preserved inactive instructions.  ');
  first.set('creativity', 'literal');
  const generating = first.generate();
  first.finish(0, { text: 'Generated Verbatim wrapper.', validation: valid }); await generating;
  first.set('creativity', 'enrich');
  const project = await first.export();
  assert.equal(project.result.creativity, 'literal');
  assert.equal(project.fields.creativity, 'enrich');
  assert.equal(project.fields.rewriteInstructions, '  Preserved inactive instructions.  ');
  await first.click('project-save');
  const fresh = await createUI({ store: first.store });
  fresh.set('project-saved', first.get('project-saved').value, 'change'); await fresh.click('project-open');
  assert.deepEqual(await fresh.export(), project);
  const checking = fresh.click('validate-button');
  assert.equal(fresh.requests[0].input.creativity, 'literal');
  assert.equal(fresh.requests[0].input.rewriteInstructions, '');
  fresh.finish(0, valid); await checking;
  assert.equal(fresh.get('repair-edit-toggle').hidden, true);
  assert.equal(fresh.get('timeline-view-button').disabled, true);
  delete project.result.creativity;
  const legacy = await createUI(); await legacy.import(project);
  assert.equal((await legacy.export()).result.creativity, null);
  const legacyCheck = legacy.click('validate-button');
  assert.equal(legacy.requests[0].input.creativity, 'enrich');
  assert.equal(legacy.requests[0].input.rewriteInstructions, '  Preserved inactive instructions.  ');
  legacy.finish(0, valid); await legacyCheck;
});

test('choosing Verbatim for the next generation leaves the timeline of the script on screen alone', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A robot waves and bows.'); ui.set('output', timelineH3);
  ui.click('timeline-view-button'); retimeFirst(ui, '3');
  assert.match(ui.get('output').value, /From 0 to 3\.000 seconds, it waves/);
  const edited = ui.get('output').value;
  ui.set('creativity', 'literal');
  assert.equal(ui.get('output').value, edited); assert.equal(ui.get('output-timeline-view').hidden, false);
  retimeFirst(ui, '2.5'); assert.match(ui.get('output').value, /From 0 to 2\.500 seconds, it waves/, 'The script on screen was not made by Verbatim');
  assert.equal(ui.get('project-save').disabled, false); assert.equal(ui.requests.length, 0);
});

const timelineH3 = 'integrated_multimodal_description:\n[Shot 1] A robot stands in a room. From 0 to 2 seconds, it waves. From 2 to 5 seconds, it bows.\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A';
const nextTask = () => new Promise(setImmediate);
const timelineRanges = ui => nodes(ui.get('timeline-tracks')).filter(node => node.className === 'timeline-range').map(node => node.textContent);
// Give the first action a new end time, as typing it into its field does.
function retimeFirst(ui, end) {
  const select = nodes(ui.get('timeline-tracks')).find(node => node.id?.startsWith('timeline-select-'));
  select.listeners.click?.();
  const field = nodes(ui.get('timeline-inspector')).find(node => node.id === 'timeline-beat-end');
  field.value = end; field.listeners.change();
}
const repairIssues = { errors: ['A format field needs fixing.'], warnings: ['Review the ending.'] };
const repairResponse = (extras = {}) => ({
  text: 'A repaired result.', validation: valid, previousValidation: repairIssues,
  repair: { accepted: true, changed: true, reason: 'accepted' }, ...extras,
});
async function checkForRepair(ui) {
  const index = ui.requests.length;
  const pending = ui.click('validate-button'); ui.finish(index, repairIssues); await pending;
}

test('storyboard AI repair and undo keep both node inputs, report, and retained result metadata together', async () => {
  const ui = await createUI();
  ui.set('completion-sound', 'chime', 'change');
  ui.set('prompt', 'A robot waves, then sits.'); ui.set('output-format', 'storyboard', 'change');
  ui.set('seconds-per-chunk', '8'); ui.set('chunk-count', '2');
  addAsset(ui, 'picture', 'The ceramic robot appearance.');
  const original = { shared_continuity: 'A ceramic robot.', script: '[chunk 1]\nThe robot waves.\n\n[chunk 2]\nThe robot sits.' };
  const generating = ui.generate();
  ui.finish(0, { text: '[shared]\n' + original.shared_continuity + '\n\n' + original.script, storyboardInputs: original, storyboardReport: 'Original two-chunk timing report.', validation: repairIssues }); await generating;
  ui.set('seconds-per-chunk', '12'); ui.set('chunk-count', '4'); ui.set('output-format', 'h3', 'change');
  await checkForRepair(ui);
  const before = await ui.export();
  const soundsBefore = ui.sounds.calls;
  ui.get('repair-guidance').value = 'Keep this as one subject across both pictures.';
  const pending = ui.click('repair-button');
  const request = ui.requests[2];
  assert.equal(request.path, '/api/repair');
  assert.equal(request.input.outputFormat, 'storyboard'); assert.equal(request.input.mode, 'reference');
  assert.deepEqual(request.input.storyboard, { secondsPerChunk: 8, chunkCount: 2 });
  assert.deepEqual(request.input.storyboardInputs, original);
  assert.equal(request.input.text, undefined, 'The pair is the sole editable request representation');
  assert.equal(request.input.assets.length, 1, 'Retained storyboards keep reference cards after selecting T2V');
  assert.equal(ui.get('shared-continuity-output').readOnly, true);
  const repaired = { shared_continuity: 'One ceramic robot in warm light.', script: '[chunk 1]\nThe same robot waves.\n\n[chunk 2]\nThe same robot sits.' };
  ui.finish(2, repairResponse({ text: '[shared]\n' + repaired.shared_continuity + '\n\n' + repaired.script, storyboardInputs: repaired, storyboardReport: 'Repaired two-chunk timing report.' })); await pending;
  assert.equal(ui.get('shared-continuity-output').value, repaired.shared_continuity);
  assert.equal(ui.get('output').value, repaired.script);
  assert.equal(ui.get('storyboard-report').textContent, 'Repaired two-chunk timing report.');
  assert.equal(ui.get('paste-seconds-per-chunk').textContent, '8'); assert.equal(ui.get('paste-chunk-count').textContent, '2');
  assert.equal(ui.get('seconds-per-chunk').value, '12'); assert.equal(ui.get('chunk-count').value, '4');
  const repairedProject = await ui.export();
  assert.deepEqual(repairedProject.fields, before.fields);
  assert.deepEqual(repairedProject.assets, before.assets);
  assert.deepEqual(repairedProject.result.storyboardSettings, before.result.storyboardSettings);
  assert.equal(ui.sounds.calls, soundsBefore + 1);
  await ui.click('project-save'); assert.equal(ui.beforeUnload(), false);
  await ui.click('repair-undo');
  assert.equal(ui.beforeUnload(), true, 'Undo changes the saved project and needs saving');
  const undone = await ui.export();
  assert.deepEqual(undone.result, before.result, 'Undo restores output, continuity, report, and result settings atomically');
  assert.equal(ui.get('storyboard-report').textContent, 'Original two-chunk timing report.');
  assert.match(nodes(ui.get('validation-details')).map(node => node.textContent).join(' '), /format field needs fixing/);
  assert.equal(ui.get('repair-guidance').value, 'Keep this as one subject across both pictures.');
  assert.equal(ui.requests.length, 3, 'Neither undo nor project operations use AI');
  assert.equal(ui.sounds.calls, soundsBefore + 1, 'Undo and project operations stay silent');
  await ui.click('repair-undo');
  assert.equal(ui.get('output').value, original.script, 'Undo is one level only');
});

test('repair guidance is ephemeral and does not dirty saved projects, invalidate checks, or enter project exports', async () => {
  const ui = await createUI();
  ui.set('prompt', 'Original source.'); ui.set('output', 'Original output.');
  await checkForRepair(ui); await ui.click('project-save');
  const before = await ui.export();
  const title = ui.get('validation-title').textContent;
  ui.get('repair-guidance').value = 'Only fix the voice direction; keep all dialogue.';
  ui.get('repair-guidance').listeners.input?.();
  assert.equal(ui.beforeUnload(), false);
  assert.equal(ui.get('validation-title').textContent, title);
  assert.equal(ui.get('repair-button').disabled, false);
  const after = await ui.export();
  assert.deepEqual(after, before);
  assert.doesNotMatch(JSON.stringify(after), /repairGuidance|repair-guidance|Only fix the voice direction/);
  assert.equal(ui.requests.length, 1, 'Writing and exporting guidance does not start inference');
});

test('review reminders and opening optional guided edits do not dirty or enter the saved scene', async () => {
  const ui = await createUI();
  ui.set('prompt', 'Original source.'); ui.set('output', 'Original output.');
  const checking = ui.click('validate-button');
  ui.finish(0, { errors: [], warnings: [], reviewNotes: ['ReviewReminderOnlySentinel'] }); await checking;
  await ui.click('project-save');
  const before = await ui.export();
  ui.click('repair-edit-toggle');
  ui.set('repair-guidance', 'RequestedEditOnlySentinel');
  assert.equal(ui.beforeUnload(), false);
  assert.equal(ui.get('validation-title').textContent, 'Structural checks passed');
  const after = await ui.export();
  assert.deepEqual(after, before);
  assert.doesNotMatch(JSON.stringify(after), /ReviewReminderOnlySentinel|RequestedEditOnlySentinel|reviewNotes|repairGuidance/);
  assert.equal(ui.requests.length, 1);
});

test('saved H3 timing survives reopening and governs repair independently of the next generation settings', async () => {
  const store = library();
  const first = await createUI({ store });
  first.set('prompt', 'A ceramic robot waves.'); first.set('mode', 'i2v', 'change'); first.set('timing', 'natural', 'change');
  addAsset(first, 'picture', 'A ceramic robot in the opening frame.');
  const generating = first.generate(); first.finish(0, { text: 'Original natural-timing draft.', validation: repairIssues }); await generating;
  first.set('timing', 'cued', 'change'); first.set('duration', '12'); first.set('output-format', 'storyboard', 'change');
  await first.click('project-save');
  const id = first.get('project-saved').value;
  assert.equal(store.records.get(id).result.timing, 'natural');
  const ui = await createUI({ store });
  ui.set('project-saved', id, 'change'); await ui.click('project-open');
  const before = await ui.export();
  await checkForRepair(ui);
  assert.equal(ui.requests[0].input.timing, 'natural');
  assert.equal(ui.requests[0].input.mode, 'i2v'); assert.equal(ui.requests[0].input.duration, 5);
  const pending = ui.click('repair-button');
  assert.equal(ui.requests[1].input.outputFormat, 'h3'); assert.equal(ui.requests[1].input.timing, 'natural');
  assert.equal(ui.requests[1].input.mode, 'i2v'); assert.equal(ui.requests[1].input.duration, 5);
  assert.equal(ui.requests[1].input.assets.length, 1);
  ui.finish(1, repairResponse()); await pending;
  const repaired = await ui.export();
  assert.equal(repaired.result.timing, 'natural'); assert.equal(repaired.result.duration, 5);
  assert.equal(repaired.fields.timing, 'cued'); assert.equal(repaired.fields.duration, '12');
  assert.equal(repaired.fields.outputFormat, 'storyboard');
  await ui.click('repair-undo');
  assert.deepEqual((await ui.export()).result, before.result);
  assert.equal(ui.requests.length, 2);
});

test('new generation and project replacement invalidate the previous AI repair undo', async () => {
  const incoming = await simpleProject('Replacement project');
  for (const action of ['generate', 'replace']) {
    const ui = await createUI(); ui.set('prompt', 'Original source.'); ui.set('output', 'Original output.');
    await checkForRepair(ui);
    const pending = ui.click('repair-button'); ui.finish(1, repairResponse()); await pending;
    assert.equal(ui.get('repair-undo').hidden, false);
    if (action === 'generate') {
      const generating = ui.generate();
      assert.equal(ui.get('repair-undo').hidden, true, 'Even a pending replacement generation invalidates the earlier undo');
      ui.finish(2, { error: 'Synthetic generation failure.' }, false); await generating;
    } else {
      await ui.import(incoming); assert.equal(ui.get('project-confirmation').hidden, false);
      ui.click('project-replace');
      assert.equal(ui.get('project-name').value, 'Replacement project');
    }
    assert.equal(ui.get('repair-undo').hidden, true, action);
    const output = ui.get('output').value;
    await ui.click('repair-undo');
    assert.equal(ui.get('output').value, output, action);
  }
});

test('pending AI repair blocks project replacement and save/export handlers until it completes', async () => {
  const ui = await createUI();
  ui.set('project-name', 'Current project'); ui.set('prompt', 'Current source.'); ui.set('output', 'Current output.');
  await checkForRepair(ui); await ui.click('project-save');
  const id = ui.get('project-saved').value;
  const saved = clone(ui.store.records.get(id));
  const pending = ui.click('repair-button');
  for (const action of ['project-save', 'project-save-copy', 'project-export', 'project-open', 'project-import', 'generate-button', 'validate-button', 'asset-add']) assert.equal(ui.get(action).disabled, true, action);
  await ui.click('project-save'); await ui.click('project-save-copy');
  await ui.click('project-export'); await ui.click('project-open');
  await ui.import({ ...saved, name: 'Incoming project' });
  await ui.generate(); await ui.click('validate-button'); await ui.click('repair-button');
  assert.equal(ui.requests.length, 2, 'Busy handler guards prevent duplicate model requests and checks');
  assert.equal(ui.downloads.length, 0); assert.equal(ui.store.records.size, 1);
  assert.deepEqual(ui.store.records.get(id), saved);
  assert.equal(ui.get('project-name').value, 'Current project');
  assert.equal(ui.get('project-confirmation').hidden, true);
  ui.finish(1, { error: 'Synthetic provider error.' }, false); await pending;
  assert.equal(ui.get('project-save').disabled, false);
  assert.equal(ui.get('project-export').disabled, false);
  assert.equal(ui.get('output').value, 'Current output.');
});

test('timeline changes, AI fixes and their undo follow each other without losing anything', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A robot waves and bows.'); ui.set('output', timelineH3);
  ui.click('timeline-view-button'); retimeFirst(ui, '3');
  const retimed = ui.get('output').value; assert.match(retimed, /From 0 to 3\.000 seconds/);
  await checkForRepair(ui);
  const pending = ui.click('repair-button');
  retimeFirst(ui, '1'); assert.equal(ui.get('output').value, retimed, 'A fix in progress locks the timeline');
  const repaired = retimed.replace('Quiet room tone.', 'Soft workshop room tone.');
  ui.finish(1, repairResponse({ text: repaired })); await pending;
  assert.equal(ui.get('output').value, repaired); assert.equal(ui.get('output-timeline-view').hidden, false, 'The timeline stays open and shows the fixed script');
  retimeFirst(ui, '1.5'); assert.match(ui.get('output').value, /From 0 to 1\.500 seconds, it waves[\s\S]*Soft workshop/);
  ui.click('result-undo'); assert.equal(ui.get('output').value, repaired);
  ui.click('result-undo'); assert.equal(ui.get('output').value, retimed);
  ui.click('result-undo'); assert.equal(ui.get('output').value, timelineH3);
  assert.equal(ui.get('result-undo').disabled, true);
  ui.click('result-redo'); ui.click('result-redo'); assert.equal(ui.get('output').value, repaired);
  assert.equal(ui.requests.length, 2);
});

test('project reads and media analysis also block the AI repair event handler', async () => {
  const incoming = await simpleProject('Incoming');
  const ui = await createUI(); ui.set('prompt', 'Current source.'); ui.set('output', 'Current output.');
  await checkForRepair(ui);
  let completeRead;
  ui.get('project-file-input').files = [{ size: 123, text: () => new Promise(resolve => { completeRead = resolve; }) }];
  const importing = ui.get('project-file-input').listeners.change();
  assert.equal(ui.get('repair-button').disabled, true);
  await ui.click('repair-button'); assert.equal(ui.requests.length, 1);
  completeRead(JSON.stringify(incoming)); await importing;
  ui.click('project-cancel');
  ui.set('mode', 'reference', 'change'); await checkForRepair(ui);
  ui.get('asset-files-input').files = [new File([Buffer.from([2, 4, 8])], 'fixture.png', { type: 'image/png' })];
  const analyzing = ui.get('asset-files-input').listeners.change(); await nextTask();
  assert.equal(ui.get('repair-button').disabled, true);
  await ui.click('repair-button');
  assert.equal(ui.requests.at(-1).path, '/api/assets/describe');
  assert.equal(ui.requests.filter(request => request.path === '/api/repair').length, 0);
  ui.finish(ui.requests.length - 1, { description: 'Synthetic robot.', warnings: [] }); await analyzing;
});

test('timeline changes are silent and take effect at once', async () => {
  const ui = await createUI();
  ui.set('completion-sound', 'arcade', 'change');
  ui.set('output', timelineH3);
  ui.click('timeline-view-button'); ui.click('script-view-button'); assert.equal(ui.get('output').value, timelineH3, 'Looking changes nothing');
  ui.click('timeline-view-button'); retimeFirst(ui, '3');
  assert.match(ui.get('output').value, /From 3\.000 to 5 seconds, it bows/, 'The action touching it followed');
  ui.get('output').value = timelineH3 + '\n'; retimeFirst(ui, '4');
  assert.match(ui.get('timeline-status').textContent, /script changed/i);
  assert.equal(ui.get('output').value, timelineH3 + '\n', 'A timeline read from an older script never overwrites the newer one');
  retimeFirst(ui, '4'); assert.match(ui.get('output').value, /From 0 to 4\.000 seconds/);
  assert.equal(ui.sounds.calls, 0);
});

test('a change is checked by itself a moment later without locking the page', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A robot waves and bows.'); ui.set('output', timelineH3);
  ui.click('timeline-view-button'); retimeFirst(ui, '3');
  assert.equal(ui.requests.length, 0); assert.equal(ui.get('validation-title').textContent, 'Changes need a check');
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(ui.requests.length, 1); assert.equal(ui.requests[0].path, '/api/validate'); assert.equal(ui.requests[0].input.text, ui.get('output').value);
  for (const id of ['generate-button', 'project-save', 'copy-button', 'result-undo']) assert.equal(ui.get(id).disabled, false, id);
  ui.finish(0, valid); await nextTask(); assert.equal(ui.get('validation-title').textContent, 'Structural checks passed');
  await new Promise(resolve => setTimeout(resolve, 1000)); assert.equal(ui.requests.length, 1, 'One check is enough');
});

test('collapsing every section preserves project cleanliness, scene exports, and selected connection', async () => {
  const ui = await createUI({ collapsible: true });
  ui.set('project-name', 'Scene with view preferences');
  ui.set('prompt', 'A red robot waves once.');
  ui.set('rewrite-instructions', 'Keep the ending.');
  ui.set('output', 'My current editable output.');
  await ui.click('project-save');
  assert.equal(ui.beforeUnload(), false);
  const before = await ui.export();
  const connectionBefore = ['connection-kind', 'connection-url', 'connection-model'].map(id => ui.get(id).value);
  assert.ok(ui.sections.length >= 5, 'Exercise the actual collapsible markup');
  for (const section of ui.sections) {
    section.open = !section.open;
    section.listeners.toggle();
    assert.equal(ui.beforeUnload(), false, section.dataset.collapseKey);
  }
  assert.deepEqual(await ui.export(), before, 'Layout changes do not enter portable scene data');
  assert.deepEqual(['connection-kind', 'connection-url', 'connection-model'].map(id => ui.get(id).value), connectionBefore);
  assert.equal(ui.store.records.size, 1);
  assert.equal(ui.requests.length, 0);
  const preference = ui.sectionPreferences.get('prompt-studio:sections:v2');
  assert.equal(Object.keys(JSON.parse(preference)).length, ui.sections.length);
  assert.doesNotMatch(preference, /red robot|ending|editable output|fixture-model/);
});

test('completion-sound preferences stay outside scene edits and portable project state', async () => {
  const ui = await createUI();
  ui.set('project-name', 'Sound preference isolation'); ui.set('prompt', 'A quiet room.');
  await ui.click('project-save');
  const id = ui.get('project-saved').value;
  const before = await ui.export();
  const validationTitle = ui.get('validation-title').textContent;
  assert.equal(ui.beforeUnload(), false);
  ui.set('completion-sound', 'bell', 'change');
  await ui.click('completion-sound-preview');
  assert.equal(ui.beforeUnload(), false, 'Changing or previewing app audio must not dirty the scene');
  assert.equal(ui.get('validation-title').textContent, validationTitle);
  assert.equal(ui.requests.length, 0);
  const after = await ui.export();
  assert.deepEqual(after, before, 'The portable project does not capture interface sound preferences');
  assert.deepEqual(ui.store.records.get(id), before, 'The saved project remains untouched');
  ui.set('project-saved', id, 'change'); await ui.click('project-open');
  assert.equal(ui.get('completion-sound').value, 'bell', 'Opening a scene preserves the app preference');
  assert.equal(ui.sounds.calls, 0, 'Saving, exporting and opening are outside the requested completion cues');
});

test('generated timing stays separate from the next draft, and a timeline change is saved with the result it belongs to', async () => {
  const ui = await createUI();
  ui.set('project-name', 'Five second take'); ui.set('prompt', 'A robot waves and bows.');
  ui.set('rewrite-instructions', 'Keep the workshop setting.');
  const generating = ui.generate();
  assert.equal(ui.requests[0].input.duration, 5);
  ui.finish(0, { text: timelineH3, validation: valid }); await generating;
  ui.set('duration', '12');
  await ui.click('project-save');
  assert.equal(ui.beforeUnload(), false);
  ui.click('timeline-view-button');
  assert.deepEqual(timelineRanges(ui), ['0–5 s'], 'The timeline follows the result on screen, not the next twelve-second draft');
  retimeFirst(ui, '3');
  assert.match(ui.get('output').value, /From 0 to 3\.000 seconds, it waves/);
  assert.match(ui.get('output').value, /From 3\.000 to 5 seconds, it bows/);
  assert.equal(ui.get('project-status').textContent.includes('Unsaved changes'), true); assert.equal(ui.beforeUnload(), true);
  for (const action of ['generate-button', 'project-save', 'project-save-copy', 'project-export', 'project-open', 'project-import']) assert.equal(ui.get(action).disabled, false, action);
  assert.equal(ui.get('prompt').value, 'A robot waves and bows.');
  assert.equal(ui.get('rewrite-instructions').value, 'Keep the workshop setting.');
  assert.equal(ui.get('duration').value, '12');
  ui.set('timeline-length', '10', 'change');
  assert.match(ui.get('output').value, /From 6\.000 to 10\.000 seconds, it bows/, 'A new clip length stretches the actions');
  const exported = await ui.export();
  assert.equal(exported.result.duration, 10); assert.equal(exported.fields.duration, '12');
  assert.equal(exported.result.output, ui.get('output').value);
  ui.click('result-undo'); assert.equal((await ui.export()).result.duration, 5, 'Undo brings back the length with the times');
  assert.equal(ui.requests.length, 1, 'None of this uses the AI');
});

test('a storyboard is timed and checked by the plan it was made with after the next plan changes', async () => {
  const ui = await createUI();
  ui.set('prompt', 'A robot waves, then bows.');
  ui.set('output-format', 'storyboard', 'change');
  ui.set('seconds-per-chunk', '8'); ui.set('chunk-count', '2');
  addAsset(ui, 'picture', 'The ceramic robot appearance.');
  const script = '[chunk 1]\ndetailed_description:\n[Shot 1] A robot stands in a room. From 0 to 2 seconds, it waves. From 2 to 8 seconds, it bows.\n\noverall_soundscape:\nRoom tone.\n\nnon_diegetic_music:\nN/A\n\n[chunk 2]\ndetailed_description:\n[Shot 1] The robot remains in the room. From 1 to 4 seconds, it looks up.\n\noverall_soundscape:\nRoom tone.\n\nnon_diegetic_music:\nN/A';
  const generating = ui.generate();
  ui.finish(0, { text: '[shared]\nA ceramic robot.\n' + script, storyboardInputs: { shared_continuity: 'A ceramic robot.', script }, storyboardReport: 'Two eight-second chunks.', validation: valid });
  await generating;
  ui.set('seconds-per-chunk', '12'); ui.set('chunk-count', '4');
  ui.click('timeline-view-button');
  const [first, second] = timelineRanges(ui); assert.match(first, /^0–8(\.\d+)? s$/); assert.match(second, /^8(\.\d+)?–15(\.\d+)? s$/, 'Times follow the whole video');
  retimeFirst(ui, '3');
  const pending = ui.click('validate-button');
  assert.equal(ui.requests[1].input.outputFormat, 'storyboard');
  assert.deepEqual(ui.requests[1].input.storyboard, { secondsPerChunk: 8, chunkCount: 2 });
  assert.equal(ui.requests[1].input.storyboardInputs.shared_continuity, 'A ceramic robot.');
  assert.match(ui.requests[1].input.storyboardInputs.script, /From 3\.000 to 8 seconds, it bows/);
  ui.finish(1, valid); await pending;
  assert.equal(ui.get('seconds-per-chunk').value, '12'); assert.equal(ui.get('chunk-count').value, '4');
  assert.equal(ui.get('shared-continuity-output').value, 'A ceramic robot.');
  const saved = await ui.export();
  assert.deepEqual(saved.result.storyboardSettings, { secondsPerChunk: 8, chunkCount: 2 });
  assert.equal(saved.fields.secondsPerChunk, '12'); assert.equal(saved.fields.chunkCount, '4');
  assert.equal(ui.requests.filter(request => request.path === '/api/rewrite').length, 1);
});

test('timing a pasted script gives it a length of its own, kept through saving and reopening', async () => {
  const store = library();
  const ui = await createUI({ store });
  ui.set('project-name', 'Pasted script'); ui.set('prompt', 'Keep the original source.');
  ui.set('mode', 'l2v', 'change'); ui.set('output', timelineH3);
  const before = await ui.export();
  assert.equal(before.result.duration, null); assert.equal(before.result.outputFormat, null);
  ui.click('timeline-view-button');
  assert.match(nodes(ui.get('timeline-warnings')).map(node => node.textContent).join(' '), /no saved length/);
  retimeFirst(ui, '2.5');
  ui.set('duration', '12'); await ui.click('project-save');
  const id = ui.get('project-saved').value;
  const saved = store.records.get(id);
  assert.equal(saved.result.duration, 5); assert.equal(saved.result.mode, 'l2v'); assert.equal(saved.result.outputFormat, 'h3');
  assert.equal(saved.fields.duration, '12'); assert.equal(saved.fields.prompt, 'Keep the original source.');
  assert.equal(ui.beforeUnload(), false);
  const fresh = await createUI({ store, available: false });
  fresh.set('project-saved', id, 'change'); await fresh.click('project-open');
  assert.equal(fresh.get('output').value, saved.result.output);
  assert.equal(fresh.get('duration').value, '12');
  fresh.click('timeline-view-button');
  assert.deepEqual(timelineRanges(fresh), ['0–5 s']);
  assert.doesNotMatch(nodes(fresh.get('timeline-warnings')).map(node => node.textContent).join(' '), /no saved length/);
  fresh.click('script-view-button');
  const exported = await fresh.export();
  assert.deepEqual(exported.result, saved.result);
  assert.equal(fresh.requests.length, 0, 'Reopening and viewing a saved timeline use no inference');
});

const summaryText = 'A red ball starts on the left side of a white tabletop. It rolls toward a blue cube, comes to rest beside it, and remains there in the final view.';
const summaryReply = { summary: summaryText, characters: [], warnings: ['Only sampled video frames were analyzed. Audio was not analyzed.'], provider: 'Ollama', model: 'fixture-model' };
function beginVideoSummary(ui, file = new File(['synthetic video bytes'], 'clip.mp4', { type: 'video/mp4' })) {
  ui.get('video-summary-input').files = [file];
  return ui.get('video-summary-input').listeners.change();
}

test('video summary samples the full clip, fills an empty brief, and saves only the accepted text', async () => {
  const store = library();
  const ui = await createUI({ store });
  ui.set('project-name', 'Summary scene');
  const summarizing = beginVideoSummary(ui); await nextTask();
  assert.equal(ui.requests.length, 1);
  const { path, input } = ui.requests[0];
  assert.equal(path, '/api/video/summarize');
  assert.equal(input.connectionFingerprint, 'private-fingerprint');
  assert.equal(input.video.type, 'video'); assert.equal(input.video.durationSeconds, 10);
  assert.equal(input.video.frames.length, 6);
  assert.equal(input.video.frames[0].timestampSeconds, 0);
  assert.ok(input.video.frames.at(-1).timestampSeconds >= 9.8);
  assert.ok(input.video.frames.at(-1).timestampSeconds < 10);
  assert.ok(input.video.frames.every((frame, index, frames) => frame.data && frame.mimeType === 'image/jpeg' && (!index || frame.timestampSeconds > frames[index - 1].timestampSeconds)));
  assert.equal(ui.frameSamples.length, 6);
  assert.ok(ui.frameSamples.every(frame => frame.width <= 1280 && frame.height <= 1280));
  assert.equal(input.prompt, undefined, 'The creative brief is not visual evidence');
  assert.equal(input.video.name, undefined, 'The filename is not visual evidence');
  ui.finish(0, summaryReply); await summarizing;
  assert.equal(ui.get('prompt').value, summaryText);
  assert.equal(ui.get('video-summary-preview').hidden, true);
  assert.match(ui.get('video-summary-status').textContent, /sample|audio/i);
  assert.equal(ui.get('asset-list').children.length, 0);
  assert.equal(ui.videos[0].src, '');
  assert.equal(ui.blobs.size, 0); assert.equal(ui.revokedUrls.length, 1);
  await ui.click('project-save');
  const id = ui.get('project-saved').value;
  assert.equal(store.records.get(id).fields.prompt, summaryText);
  assert.equal(store.records.get(id).media.length, 0);
  const reopened = await createUI({ store, available: false });
  reopened.set('project-saved', id, 'change'); await reopened.click('project-open');
  assert.equal(reopened.get('prompt').value, summaryText);
  assert.equal(reopened.requests.length, 0);
});

test('video summary previews over an existing brief and replaces only that field after explicit use', async () => {
  const ui = await createUI();
  ui.set('prompt', 'Keep this original source.'); ui.set('output', 'Keep the generated result.');
  ui.set('rewrite-instructions', 'Keep my editorial instructions.');
  ui.set('duration', '12'); ui.set('exact-text', 'EXACT');
  const assetId = addAsset(ui, 'picture', 'Keep this reference.');
  const summarizing = beginVideoSummary(ui); await nextTask();
  ui.finish(0, summaryReply); await summarizing;
  assert.equal(ui.get('prompt').value, 'Keep this original source.');
  assert.equal(ui.get('video-summary-preview').hidden, false);
  assert.equal(ui.get('video-summary-text').textContent, summaryText);
  ui.click('video-summary-use');
  assert.equal(ui.get('prompt').value, summaryText);
  assert.equal(ui.get('output').value, 'Keep the generated result.');
  assert.equal(ui.get('rewrite-instructions').value, 'Keep my editorial instructions.');
  assert.equal(ui.get('duration').value, '12'); assert.equal(ui.get('exact-text').value, 'EXACT');
  assert.equal(ui.get('asset-list').children[0].dataset.assetId, assetId);
  assert.equal(ui.get('video-summary-preview').hidden, true);
  assert.equal(ui.get('validation-title').textContent, 'Changes need a check');
  assert.equal(ui.requests.length, 1, 'Accepting a summary does not format it or make another AI call');
});

test('edits during video analysis are preserved and its pending summary can be dismissed', async () => {
  const ui = await createUI();
  const summarizing = beginVideoSummary(ui); await nextTask();
  ui.set('prompt', 'A newer source typed while analysis was running.');
  ui.finish(0, summaryReply); await summarizing;
  assert.equal(ui.get('prompt').value, 'A newer source typed while analysis was running.');
  assert.equal(ui.get('video-summary-preview').hidden, false);
  ui.click('video-summary-dismiss');
  assert.equal(ui.get('video-summary-preview').hidden, true);
  ui.click('video-summary-use');
  assert.equal(ui.get('prompt').value, 'A newer source typed while analysis was running.');
  assert.equal(ui.requests.length, 1);
});

test('video analysis blocks overlapping generation, project writes, connection changes and additional analysis', async () => {
  const ui = await createUI(); ui.set('prompt', 'Existing source.');
  const summarizing = beginVideoSummary(ui); await nextTask();
  for (const id of ['generate-button', 'project-save', 'project-export', 'project-import', 'connection-fields', 'video-summary-add', 'asset-files-add']) assert.equal(ui.get(id).disabled, true, id);
  await ui.generate(); await ui.click('project-save');
  await beginVideoSummary(ui);
  assert.equal(ui.requests.length, 1); assert.equal(ui.store.records.size, 0);
  ui.finish(0, summaryReply); await summarizing;
  assert.equal(ui.get('project-save').disabled, false); assert.equal(ui.get('video-summary-add').disabled, false);
});

test('format checks cannot race an empty-brief video summary and hide its completed result', async () => {
  const ui = await createUI(); ui.set('output', 'Previous output remains available.');
  const summarizing = beginVideoSummary(ui); await nextTask();
  assert.equal(ui.get('validate-button').disabled, true);
  await ui.click('validate-button');
  assert.equal(ui.requests.length, 1, 'The handler also blocks programmatic checks during analysis');
  ui.finish(0, summaryReply); await summarizing;
  assert.equal(ui.get('prompt').value, summaryText);
  assert.equal(ui.get('output').value, 'Previous output remains available.');
  assert.equal(ui.get('validate-button').disabled, false);
});

test('failed and malformed video summaries preserve source and output, release resources and allow another attempt', async () => {
  for (const [reply, ok] of [[{ error: 'Vision model is unavailable.' }, false], [{ summary: '', warnings: [] }, true], [{ summary: 42, warnings: [] }, true]]) {
    const ui = await createUI(); ui.set('prompt', 'Original source.'); ui.set('output', 'Original result.');
    const summarizing = beginVideoSummary(ui); await nextTask();
    ui.finish(0, reply, ok); await summarizing;
    assert.equal(ui.get('prompt').value, 'Original source.'); assert.equal(ui.get('output').value, 'Original result.');
    assert.equal(ui.get('video-summary-preview').hidden, true);
    assert.equal(ui.get('video-summary-add').disabled, false);
    assert.equal(ui.blobs.size, 0); assert.equal(ui.videos[0].src, '');
    assert.equal(ui.requests.length, 1, 'Failures do not trigger automatic retries');
  }
});

test('large source videos still send only six bounded frames and never read the whole file into JavaScript', async () => {
  for (const size of [24 * 1024 * 1024 + 1, 2 * 1024 * 1024 * 1024 + 1]) {
    const ui = await createUI();
    const file = new File(['synthetic video bytes'], 'large.mp4', { type: 'video/mp4' });
    // Exercise realistic File metadata without allocating gigabytes or claiming
    // that the synthetic video decoder proves hardware/codec performance.
    Object.defineProperty(file, 'size', { value: size });
    file.arrayBuffer = async () => assert.fail('Video analysis must use the blob URL, not copy all source bytes');
    const summarizing = beginVideoSummary(ui, file); await nextTask();
    assert.equal(ui.requests.length, 1);
    const { path, input } = ui.requests[0];
    assert.equal(path, '/api/video/summarize');
    assert.equal(input.video.frames.length, 6);
    assert.equal(input.video.data, undefined);
    assert.equal(input.video.size, undefined);
    assert.ok(JSON.stringify(input).length < 2000, 'Request size depends on samples, not source file size');
    assert.ok(ui.frameSamples.every(frame => frame.width <= 1280 && frame.height <= 1280));
    ui.finish(0, summaryReply); await summarizing;
    assert.equal(ui.get('prompt').value, summaryText);
    assert.equal(ui.blobs.size, 0);
    assert.equal(ui.videos[0].src, '');
    assert.equal(ui.store.records.size, 0);
  }
  assert.match(html, /id="video-summary-help">[^<]*no fixed source-file size cap/);
});

test('invalid, unreadable and overlong video files never reach inference regardless of source size', async () => {
  const cases = [
    [{}, new File(['text'], 'brief.txt', { type: 'text/plain' })],
    [{}, new File([], 'empty.mp4', { type: 'video/mp4' })],
    [{ videoDuration: 121 }, new File(['video'], 'long.mp4', { type: 'video/mp4' })],
    [{ videoDuration: 121 }, { name: 'large-long.mp4', type: 'video/mp4', size: 2 * 1024 * 1024 * 1024 }],
    [{ videoDuration: Infinity }, new File(['video'], 'live.mp4', { type: 'video/mp4' })],
    [{ videoFailure: true }, new File(['video'], 'broken.mp4', { type: 'video/mp4' })],
  ];
  for (const [options, file] of cases) {
    const ui = await createUI(options); ui.set('prompt', 'Preserved source.');
    await beginVideoSummary(ui, file);
    assert.equal(ui.requests.length, 0, file.name);
    assert.equal(ui.get('prompt').value, 'Preserved source.');
    assert.equal(ui.get('video-summary-add').disabled, false);
    assert.equal(ui.blobs.size, 0);
    assert.ok(ui.videos.every(video => video.src === ''));
  }
});

test('opening a different project clears a pending video summary so it cannot overwrite that project', async () => {
  const incoming = await simpleProject('Different scene');
  const ui = await createUI(); ui.set('prompt', 'Current source.');
  const summarizing = beginVideoSummary(ui); await nextTask();
  ui.finish(0, summaryReply); await summarizing;
  assert.equal(ui.get('video-summary-preview').hidden, false);
  await ui.import(incoming); ui.click('project-replace');
  assert.equal(ui.get('prompt').value, incoming.fields.prompt);
  assert.equal(ui.get('video-summary-preview').hidden, true);
  ui.click('video-summary-use');
  assert.equal(ui.get('prompt').value, incoming.fields.prompt);
});

test('video character suggestions appear automatically and add blank voice choices while preserving existing voices', async () => {
  const store = library();
  const ui = await createUI({ store });
  ui.set('project-name', 'Video cast');
  const existingId = addVoice(ui, 'Narrator', voicesModule.VOICE_PRESETS[0].id, 'Keep this custom delivery.');
  const summarizing = beginVideoSummary(ui); await nextTask();
  ui.finish(0, { ...summaryReply, characters: [{ name: 'Red robot' }, { name: 'Blue bird' }] }); await summarizing;
  assert.equal(ui.get('prompt').value, summaryText);
  assert.equal(ui.get('voice-suggestions').hidden, false);
  assert.equal(ui.get('voice-suggestions-list').textContent, 'Red robot · Blue bird');
  assert.equal(ui.get('voice-list').children.length, 1, 'Suggestions do not silently alter existing character rows');
  ui.click('voice-suggestions-add');
  assert.equal(ui.get('voice-suggestions').hidden, true);
  const saved = await ui.export();
  assert.deepEqual(saved.characterVoices, [
    { id: existingId, name: 'Narrator', presetId: voicesModule.VOICE_PRESETS[0].id, description: 'Keep this custom delivery.' },
    { id: saved.characterVoices[1].id, name: 'Red robot', presetId: '', description: '' },
    { id: saved.characterVoices[2].id, name: 'Blue bird', presetId: '', description: '' },
  ]);
  assert.equal(new Set(saved.characterVoices.map(voice => voice.id)).size, 3);
  assert.equal(ui.requests.length, 1, 'Adding suggested characters makes no new inference request');
  await ui.click('project-save');
  const reopened = await createUI({ store, available: false });
  reopened.set('project-saved', ui.get('project-saved').value, 'change'); await reopened.click('project-open');
  assert.deepEqual((await reopened.export()).characterVoices, saved.characterVoices);
});

test('video character additions deduplicate trimmed case-insensitive names and leave voice choices intact', async () => {
  const ui = await createUI();
  const existingId = addVoice(ui, '  RED ROBOT  ', voicesModule.VOICE_PRESETS[1].id, 'Original voice.');
  const summarizing = beginVideoSummary(ui); await nextTask();
  ui.finish(0, { ...summaryReply, characters: [{ name: 'Red robot' }, { name: 'Blue bird' }, { name: ' blue BIRD ' }] }); await summarizing;
  ui.click('voice-suggestions-add');
  let saved = await ui.export();
  assert.equal(saved.characterVoices.length, 2);
  assert.equal(saved.characterVoices[0].id, existingId);
  assert.equal(saved.characterVoices[0].name, '  RED ROBOT  ');
  assert.equal(saved.characterVoices[0].description, 'Original voice.');
  assert.equal(saved.characterVoices[1].name, 'Blue bird');
  const duplicate = beginVideoSummary(ui); await nextTask();
  ui.finish(1, { ...summaryReply, characters: [{ name: 'red robot' }] }); await duplicate;
  ui.click('voice-suggestions-add');
  assert.match(ui.get('voice-suggestions-status').textContent, /already in your list/);
  saved = await ui.export(); assert.equal(saved.characterVoices.length, 2);
});

test('video character additions reject an over-capacity group without partially adding or changing rows', async () => {
  const ui = await createUI();
  for (let index = 0; index < voicesModule.MAX_CHARACTER_VOICES - 1; index++) addVoice(ui, `Existing ${index}`, '', '');
  const before = (await ui.export()).characterVoices;
  const summarizing = beginVideoSummary(ui); await nextTask();
  ui.finish(0, { ...summaryReply, characters: [{ name: 'Red robot' }, { name: 'Blue bird' }] }); await summarizing;
  ui.click('voice-suggestions-add');
  assert.match(ui.get('voice-suggestions-status').textContent, /room for 1 more/);
  assert.equal(ui.get('voice-suggestions').hidden, false);
  assert.deepEqual((await ui.export()).characterVoices, before);
});

test('video character suggestions are cleared on dismissal, another video, and project replacement', async () => {
  const incoming = await simpleProject('Other cast');
  const ui = await createUI(); ui.set('prompt', 'Keep existing source.');
  const reply = { ...summaryReply, characters: [{ name: 'Red robot' }] };
  let summarizing = beginVideoSummary(ui); await nextTask();
  ui.finish(0, reply); await summarizing;
  ui.click('voice-suggestions-dismiss');
  assert.equal(ui.get('voice-suggestions').hidden, true);
  assert.equal(ui.get('video-summary-preview').hidden, false, 'Character dismissal does not discard the summary');
  summarizing = beginVideoSummary(ui); await nextTask();
  ui.finish(1, reply); await summarizing;
  ui.click('video-summary-dismiss');
  assert.equal(ui.get('voice-suggestions').hidden, true);
  summarizing = beginVideoSummary(ui); await nextTask();
  ui.finish(2, reply); await summarizing;
  const nextVideo = beginVideoSummary(ui); await nextTask();
  assert.equal(ui.get('voice-suggestions').hidden, true);
  ui.finish(3, reply); await nextVideo;
  await ui.import(incoming); ui.click('project-replace');
  assert.equal(ui.get('voice-suggestions').hidden, true);
  ui.click('voice-suggestions-add');
  assert.equal(ui.get('voice-list').children.length, 0);
  assert.equal(ui.get('prompt').value, incoming.fields.prompt);
});

// ---- Storyboard pictures ------------------------------------------------------

const picture = name => new File([Buffer.from([1, 2, 3])], name, { type: 'image/png' });
const frameRow = (ui, index) => {
  const row = ui.get('frame-list').children[index], all = nodes(row), labelled = text => all.find(node => node.attributes['aria-label']?.startsWith(text));
  return { row, id: row.dataset.frameId, start: labelled('Start of'), text: labelled('What happens in'), begins: labelled('How frame'), up: all.find(node => node.textContent === '↑'), down: all.find(node => node.textContent === '↓'), remove: labelled('Remove frame'), aside: labelled('Use frame'), image: all.find(node => node.tagName === 'img') };
};
const enter = (control, value, event = 'input') => { control.value = value; control.listeners[event](); };
async function createStoryboard({ names = ['shot_10.png', 'shot_2.png', 'shot_1.png'], duration = '12', ...options } = {}) {
  const ui = await createUI({ available: false, ...options });
  ui.set('prompt', 'Rook wakes in an empty station.'); ui.set('mode', 'frames', 'change'); ui.set('duration', duration);
  ui.get('frames-input').files = names.map(picture);
  const adding = ui.get('frames-input').listeners.change();
  // An AI that can see describes the pictures first; the test answers for it.
  await (options.available ? nextTask() : adding);
  return ui;
}
const framePlan = `subject_definitions:\n<Subject 1> is Rook. A red robot.\n<Picture 1> is the first frame of [Shot 1].\n<Picture 2> is a keyframe of [Shot 1], reached at 4.000 seconds.\n\nsummary:\n[keyframe completion] Rook wakes.\n\nretention_analysis:\n<Subject 1> (appears in [Shot 1]): fully_preserved - same.\n\ndetailed_description:\nQuiet look.\n[Shot 1] The shot begins from <Picture 1>. Rook sleeps.\nFrom 0.500 to 3.000 seconds, Rook snores.\nAt 4.000 seconds, the shot's keyframe corresponds to <Picture 2>.\nFrom 4.500 to 8.000 seconds, Rook sits up.\n\noverall_soundscape:\nHum.\n\nnon_diegetic_music:\nN/A`;

test('storyboard pictures line up by name, with even times until one is typed', async () => {
  const ui = await createStoryboard();
  assert.equal(ui.get('frames-field').hidden, false); assert.equal(ui.get('prompt-label').textContent, 'The whole story');
  assert.deepEqual([0, 1, 2].map(i => frameRow(ui, i).start.placeholder), ['0', '4', '8']); assert.equal(ui.get('frames-note').textContent, '3 pictures · 12 s');
  const exported = await ui.export(); assert.deepEqual(exported.media.map(item => item.name), ['shot_1.png', 'shot_2.png', 'shot_10.png'], 'shot 2 comes before shot 10');
  assert.equal(frameRow(ui, 0).begins, undefined, 'nothing comes before the first frame');
  enter(frameRow(ui, 1).start, '2', 'change'); assert.deepEqual([0, 1, 2].map(i => frameRow(ui, i).start.placeholder), ['0', '2', '7']);
  ui.set('duration', '22'); assert.equal(frameRow(ui, 2).start.placeholder, '12');
  enter(frameRow(ui, 2).start, '1', 'change'); assert.match(ui.get('frames-status').textContent, /Frame 3 starts at 1 s, so it must come after frame 2/); assert.equal(ui.get('frames-note').textContent, 'Check the times');
  ui.click('frames-even'); assert.equal(ui.get('frames-status').textContent, ''); assert.equal(frameRow(ui, 1).start.value, ''); assert.equal(ui.get('frames-even').hidden, true);
});

test('the request carries the story, each picture’s text and time, and the other references apart', async () => {
  const ui = await createStoryboard({ available: true });
  ui.finish(0, { description: 'A bench.', warnings: [] }); await nextTask(); await nextTask(); ui.finish(1, { description: 'A clock.', warnings: [] }); await nextTask(); await nextTask(); ui.finish(2, { description: 'A door.', warnings: [] }); await nextTask(); await nextTask();
  assert.deepEqual([0, 1, 2].map(i => frameRow(ui, i).text.value), ['A bench.', 'A clock.', 'A door.'], 'an AI that can see drafts the empty texts');
  enter(frameRow(ui, 1).text, 'The clock strikes six.'); enter(frameRow(ui, 1).begins, 'cut', 'change'); enter(frameRow(ui, 2).start, '9', 'change');
  addAsset(ui, 'picture', 'Rook, front view.'); assert.match(nodes(ui.get('asset-list').children[0]).map(node => node.textContent).join(' '), /<Picture 4>/, 'references are numbered after the frames');
  const generating = ui.generate(), { input } = ui.requests[3];
  assert.equal(input.mode, 'reference'); assert.equal(input.timing, 'cued'); assert.equal(input.frameUse, 'exact'); assert.deepEqual(input.assets.map(asset => asset.description), ['Rook, front view.']);
  assert.deepEqual(input.frames, [{ start: null, cut: false, description: 'A bench.' }, { start: null, cut: true, description: 'The clock strikes six.' }, { start: 9, cut: false, description: 'A door.' }]);
  ui.finish(3, { text: framePlan, validation: valid }); await generating;
  ui.click('timeline-view-button');
  const strip = nodes(ui.get('timeline-tracks')).filter(node => node.className === 'timeline-frame'); assert.deepEqual(strip.map(node => node.title), ['Frame 1 at 0 s', 'Frame 2 at 4 s', 'Frame 3 at 9 s'], 'each picture sits where the script puts it');
  ui.click('frames-even'); ui.set('duration', '30');
  const checking = ui.click('validate-button'); assert.deepEqual(ui.requests[4].input.frames.map(frame => frame.start), [0, 4.5, 9], 'a result is checked against the times it was made with'); assert.equal(ui.requests[4].input.assets.length, 1);
  ui.finish(4, valid); await checking;
  const saved = await ui.export(); assert.deepEqual(saved.result.frames.map(frame => [frame.start, frame.cut]), [[0, false], [4.5, true], [9, false]]);
});

test('frames keep their times in place when the pictures change order, and move to and from the references', async () => {
  const ui = await createStoryboard(); for (const [i, text] of ['One.', 'Two.', 'Three.'].entries()) enter(frameRow(ui, i).text, text);
  enter(frameRow(ui, 1).start, '3', 'change'); enter(frameRow(ui, 2).begins, 'cut', 'change');
  const order = () => ui.get('frame-list').children.map((_, i) => frameRow(ui, i)).map(row => `${row.text.value}${row.start.value ? `@${row.start.value}` : ''}${row.begins?.value === 'cut' ? ' cut' : ''}`);
  frameRow(ui, 2).up.listeners.click(); assert.deepEqual(order(), ['One.', 'Three.@3 cut', 'Two.']); assert.match(ui.get('frames-status').textContent, /Frame 3 is now frame 2/);
  frameRow(ui, 0).aside.listeners.click(); assert.deepEqual(order(), ['Three.@3', 'Two.']); assert.equal(ui.get('asset-list').children.length, 1);
  nodes(ui.get('asset-list')).find(node => node.textContent === 'Make it a frame').listeners.click(); assert.deepEqual(order(), ['Three.@3', 'Two.', 'One.']); assert.equal(ui.get('asset-list').children.length, 0);
  frameRow(ui, 1).remove.listeners.click(); assert.deepEqual(order(), ['Three.@3', 'One.']);
  ui.set('mode', 'reference', 'change'); assert.equal(ui.get('frames-field').hidden, true); assert.equal(ui.get('asset-list').children.length, 2, 'the pictures stay when the storyboard is put away'); assert.equal(ui.get('pictures-to-frames').hidden, false);
  ui.click('pictures-to-frames'); assert.equal(ui.get('mode').value, 'frames'); assert.deepEqual(order(), ['Three.@3', 'One.']);
});

test('typing a picture’s time leaves the rows in place, so the next click lands, and Enter only sets the time', async () => {
  const ui = await createStoryboard(), rows = [...ui.get('frame-list').children];
  enter(frameRow(ui, 1).start, '3', 'change'); enter(frameRow(ui, 1).begins, 'cut', 'change');
  assert.deepEqual(ui.get('frame-list').children, rows); assert.equal(frameRow(ui, 2).start.placeholder, '7.5'); assert.match(nodes(rows[0]).map(node => node.textContent).join(' '), / to 3 s/); assert.equal(ui.get('frames-even').hidden, false);
  let stopped = 0; const key = { key: 'Enter', preventDefault() { stopped++; } };
  frameRow(ui, 2).start.value = '8'; frameRow(ui, 2).start.listeners.keydown(key); assert.equal(stopped, 1, 'the form is not sent'); assert.match(nodes(rows[1]).map(node => node.textContent).join(' '), / to 8 s/);
  frameRow(ui, 2).start.listeners.keydown({ ...key, ctrlKey: true }); assert.equal(stopped, 1, 'Ctrl+Enter still generates');
});

const describeRequests = ui => ui.requests.filter(request => request.path === '/api/assets/describe');
const statuses = ui => nodes(ui.get('frame-list')).filter(node => node.className === 'asset-media-status').map(node => [node.textContent, node.dataset.state]);

test('pictures are added without a fuss when the AI cannot see them', async () => {
  const ui = await createStoryboard({ available: true, seesPictures: { 'fixture-model': false, 'eyes:latest': true } });
  assert.equal(ui.requests.length, 0, 'nothing is asked of it'); assert.deepEqual(statuses(ui), []); assert.equal(ui.get('error-message').hidden, true);
  assert.equal(ui.get('frames-status').textContent, '3 pictures added. Say what happens in each one. Your AI model can’t see pictures, so these texts are yours to write. Models marked “sees pictures” in Settings can draft them.');
  assert.equal(ui.get('frames-describe').hidden, true); assert.equal(ui.get('generate-button').disabled, false);
  assert.equal(ui.get('video-summary-add').disabled, true); assert.match(ui.get('video-summary-add').title, /can’t see pictures or video/); assert.match(ui.get('asset-media-help').textContent, /^fixture-model can’t see pictures or video/);
  assert.deepEqual(ui.get('connection-model-select').children.map(option => option.textContent).filter(text => /fixture|eyes/.test(text)), ['eyes:latest · sees pictures', 'fixture-model']);
  // A model that can see takes over: one click drafts what is still empty.
  enter(frameRow(ui, 1).text, 'My own words.');
  ui.set('connection-model-select', 'eyes:latest', 'change'); const saving = ui.get('connection-form').listeners.submit({ preventDefault() {} });
  ui.finish(0, { settings: { kind: 'ollama', baseUrl: 'http://private-provider.invalid:11434', model: 'eyes:latest' }, connectionFingerprint: 'other', provider: { available: true, model: 'eyes:latest', models: ['eyes:latest', 'fixture-model'], seesPictures: { 'fixture-model': false, 'eyes:latest': true } } }); await saving;
  assert.equal(ui.get('frames-describe').hidden, false); const describing = ui.click('frames-describe'); await nextTask();
  assert.equal(ui.get('frames-describe').hidden, true); assert.match(ui.get('frames-status').textContent, /one by one/);
  ui.finish(1, { description: 'A bench.', warnings: [] }); await nextTask(); await nextTask(); ui.finish(2, { description: 'A door.', warnings: [] }); await describing;
  assert.deepEqual([0, 1, 2].map(i => frameRow(ui, i).text.value), ['A bench.', 'My own words.', 'A door.']); assert.equal(describeRequests(ui).length, 2); assert.equal(describeRequests(ui)[0].input.connectionFingerprint, 'other');
  assert.equal(ui.get('frames-status').textContent, ''); assert.match(ui.get('feedback').textContent, /has described the files/); assert.equal(ui.get('frames-describe').hidden, true);
});

test('an AI that turns out not to see is asked only once', async () => {
  const ui = await createUI(); ui.set('prompt', 'Rook wakes.'); ui.set('mode', 'reference', 'change');
  ui.get('asset-files-input').files = [picture('a.png'), picture('b.png')]; const adding = ui.get('asset-files-input').listeners.change(); await nextTask();
  ui.finish(0, { error: 'fixture-model can’t see pictures.', code: 'cannot_see' }, false); await adding;
  assert.equal(describeRequests(ui).length, 1); assert.equal(ui.get('asset-notice').textContent, 'Your AI model can’t see pictures, so these texts are yours to write.');
  assert.ok(!nodes(ui.get('asset-list')).some(node => node.dataset.state === 'error' && node.textContent)); assert.ok(!nodes(ui.get('asset-list')).some(node => node.textContent === 'Try describing again')); assert.doesNotMatch(ui.get('feedback').textContent, /described|looked/);
});

test('the notice at the end says how many descriptions worked', async () => {
  const ui = await createStoryboard({ available: true });
  ui.finish(0, { description: 'A bench.', warnings: [] }); await nextTask(); await nextTask(); ui.finish(1, { error: 'This picture could not be read.' }, false); await nextTask(); await nextTask(); ui.finish(2, { description: 'A door.', warnings: [] }); await nextTask(); await nextTask();
  assert.match(ui.get('feedback').textContent, /described 2 of 3 files/); assert.deepEqual(statuses(ui)[1], ['This picture could not be read.', 'error']);
  assert.equal(ui.get('frames-describe').hidden, false, 'and it can be tried again'); const again = ui.click('frames-describe'); await nextTask(); ui.finish(3, { error: 'Still not.' }, false); await again;
  assert.match(ui.get('feedback').textContent, /could not describe the file\. You can write the text yourself/);
});

test('projects saved with the old “does not advertise image support” errors open without them', async () => {
  const ui = await createStoryboard(), saved = await ui.export();
  for (const media of saved.media) Object.assign(media, { error: true, status: 'Model hf.co/x:Q4 does not advertise image support. Choose an installed vision model to describe uploaded pictures or sampled video frames. Your existing description has been kept.' });
  saved.media[2].status = 'This picture could not be read.';
  const fresh = await createUI({ available: false }); await fresh.import(saved); assert.deepEqual(statuses(fresh), [['This picture could not be read.', 'error']]);
});

test('a storyboard survives saving and reopening, pictures and all', async () => {
  const store = library(), ui = await createStoryboard({ store }); enter(frameRow(ui, 1).start, '5', 'change'); enter(frameRow(ui, 1).begins, 'cut', 'change'); enter(frameRow(ui, 0).text, 'Rook sleeps.'); ui.set('frame-use', 'layout', 'change');
  ui.set('project-name', 'Station'); await ui.click('project-save');
  const fresh = await createUI({ store, available: false }); fresh.set('project-saved', fresh.get('project-saved').children.at(-1).value, 'change'); await fresh.click('project-open');
  assert.equal(fresh.get('mode').value, 'frames'); assert.equal(fresh.get('frame-use').value, 'layout'); assert.equal(fresh.get('frame-list').children.length, 3);
  assert.equal(frameRow(fresh, 0).text.value, 'Rook sleeps.'); assert.equal(frameRow(fresh, 1).start.value, '5'); assert.equal(frameRow(fresh, 1).begins.value, 'cut'); assert.ok(frameRow(fresh, 2).image);
});

test('ComfyUI gets node settings for exact frames, and problems are named before anything is sent', async () => {
  const ui = await createStoryboard({ available: true, names: [] });
  await ui.generate(); assert.match(ui.get('error-message').textContent, /Add your storyboard pictures first/); assert.equal(ui.requests.length, 0);
  ui.set('output-format', 'storyboard', 'change'); assert.equal(ui.get('mode').value, 'frames', 'ComfyUI keeps the storyboard'); ui.set('seconds-per-chunk', '10'); ui.set('chunk-count', '2');
  ui.get('frames-input').files = ['a.png', 'b.png'].map(picture); const adding = ui.get('frames-input').listeners.change(); await nextTask();
  ui.get('frames-input').files = [picture('c.png')]; await ui.get('frames-input').listeners.change(); assert.equal(ui.get('frame-list').children.length, 3, 'more can be added while others are described');
  for (let i = 0; i < 3; i++) { ui.finish(i, { error: 'No vision.' }, false); await nextTask(); await nextTask(); } await adding;
  assert.equal(ui.requests.length, 3); assert.match(nodes(ui.get('frame-list').children[2]).map(node => node.textContent).join(' '), /No vision/);
  ui.set('creativity', 'literal'); await ui.generate(); assert.match(ui.get('error-message').textContent, /Verbatim cannot be combined with a storyboard/); ui.set('creativity', 'faithful');
  const generating = ui.generate(), script = '[chunk 1]\ndetailed_description:\nLook.\n[Shot 1] Rook sleeps. From 1 to 4 seconds, Rook snores.\n\n[chunk 2]\ndetailed_description:\nLook.\n[Shot 1] Rook sits. From 2 to 4 seconds, Rook waves.';
  assert.equal(ui.requests[3].input.outputFormat, 'storyboard'); assert.equal(ui.requests[3].input.frames.length, 3);
  ui.finish(3, { text: script, storyboardInputs: { shared_continuity: '', script }, storyboardReport: 'Times.', validation: valid }); await generating;
  assert.match(ui.get('storyboard-frames-note').textContent, /“global time” and enter these seconds: frame 1 at 0\.00, frame 2 at 6\.40, frame 3 at 12\.90\./); assert.equal(ui.get('storyboard-frames-note').hidden, false);
  ui.set('frame-use', 'layout', 'change'); assert.match(ui.get('frame-use-help').textContent, /not how it is drawn/);
});

// ---- Work that was never saved --------------------------------------------------

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('unsaved work comes back in the same tab, files included, and leaving it needs no warning', async () => {
  const shared = browser(), tab = tabStorage(), ui = await createStoryboard({ shared, tab }); ui.set('output', timelineH3);
  assert.equal(ui.beforeUnload(), true, 'not kept yet'); await pause(1150); assert.equal(ui.beforeUnload(), false, 'kept, so nothing can be lost');
  shared.closeTabs();
  const again = await createUI({ shared, tab, available: false }); await pause(250);
  assert.equal(again.get('prompt').value, 'Rook wakes in an empty station.'); assert.equal(again.get('output').value, timelineH3); assert.equal(again.get('frame-list').children.length, 3); assert.ok(frameRow(again, 0).image);
  assert.match(again.get('project-status').textContent, /Unsaved changes/); assert.match(again.get('feedback').textContent, /Picked up where you left off/);
  again.set('prompt', ''); again.set('output', ''); for (let i = 0; i < 3; i++) frameRow(again, 0).remove.listeners.click(); await pause(1150); assert.equal(shared.drafts.size, 0, 'an empty page keeps nothing');
});

test('a new tab offers work from a closed one, and a duplicated tab never shares a draft', async () => {
  const shared = browser(), tab = tabStorage(), first = await createUI({ shared, tab }); first.set('project-name', 'Harbour'); first.set('prompt', 'A boat leaves.'); await pause(1150);
  const copy = tabStorage(new Map(tab.values)), twin = await createUI({ shared, tab: copy }); await pause(250);
  assert.equal(twin.get('prompt').value, 'A boat leaves.'); assert.notEqual(copy.values.get('prompt-studio:tab'), tab.values.get('prompt-studio:tab'));
  twin.set('prompt', 'A boat returns.'); await pause(1150); assert.deepEqual([...shared.drafts.values()].map(draft => draft.project.fields.prompt).sort(), ['A boat leaves.', 'A boat returns.']);
  const open = await createUI({ shared, tab: tabStorage() }); await pause(250); assert.equal(open.get('result-drafts').hidden, true, 'work in open tabs is not up for grabs');
  shared.closeTabs(); const later = await createUI({ shared, tab: tabStorage() }); await pause(250);
  assert.equal(later.get('result-drafts').children.length, 2); const row = later.get('result-drafts').children[0]; assert.match(row.children[0].textContent, /Unsaved work from .*“Harbour”/);
  await row.children[1].listeners.click(); assert.equal(later.get('prompt').value, 'A boat leaves.'); assert.equal(shared.drafts.size, 2, 'it moved to this tab'); assert.equal(later.get('result-drafts').hidden, true);
});

test('a check that cannot run says so, and an empty reference card never blocks one', async () => {
  const ui = await createUI(); ui.set('prompt', 'A robot waves.'); ui.set('mode', 'reference', 'change'); ui.click('asset-add'); ui.set('output', timelineH3);
  await pause(1000); assert.equal(ui.requests[0].path, '/api/validate'); assert.equal(ui.requests[0].input.assets[0].description, 'Not described yet.');
  ui.finish(0, { error: 'The app is restarting.' }, false); await nextTask();
  assert.equal(ui.get('validation-title').textContent, 'Not checked'); assert.match(ui.get('validation-description').textContent, /could not run\. The app is restarting\./); assert.equal(ui.get('error-message').textContent, '', 'and it does not interrupt');
  const again = ui.click('validate-button'); ui.finish(1, valid); await again; assert.equal(ui.get('validation-title').textContent, 'Structural checks passed');
});
