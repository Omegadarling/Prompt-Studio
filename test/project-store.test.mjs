import test from 'node:test';
import assert from 'node:assert/strict';
import { listSavedProjects, saveSavedProject, readSavedProject, duplicateSavedProject, deleteSavedProject, saveDraft, readDraft, listDrafts, deleteDraft } from '../project-store.mjs';

function project() {
  return {
    type: 'prompt-studio-project', schemaVersion: 1, appVersion: '1.7.0', name: 'Fern scene',
    fields: { prompt: 'A robot waters a fern.', mode: 't2v', duration: '5', outputFormat: 'h3', timing: 'cued', secondsPerChunk: '10', chunkCount: '4', creativity: 'faithful', audio: 'natural', music: 'auto', exactText: '', assetNewType: 'picture' },
    previousH3Mode: 't2v', assets: [], characterVoices: [], review: { required: false, changes: [] },
    result: { output: '', sharedContinuity: '', outputFormat: null, mode: null, storyboardSettings: null, report: '' },
    media: [], suggestions: { assets: [], mode: '', base: '' },
  };
}

// Control the browser's commit/abort boundary rather than simulating IndexedDB storage.
function controlledDatabase(t, { autoOpen = true } = {}) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  const state = { opens: [], transactions: [], closeCount: 0 };
  const database = {
    close() { state.closeCount += 1; },
    transaction(storeName, mode) {
      assert.equal(storeName, 'projects');
      const transaction = {
        mode, error: null,
        objectStore() { return {
          put(record) { transaction.record = structuredClone(record); },
          get(key) { transaction.key = key; transaction.request = {}; return transaction.request; },
          delete(key) { transaction.deletedKey = key; },
          openCursor() { transaction.request = {}; return transaction.request; },
        }; },
        abort() { this.onabort?.(); },
      };
      state.transactions.push(transaction);
      return transaction;
    },
  };
  state.database = database;
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: {
    open(name, version) {
      assert.equal(name, 'prompt-studio-projects'); assert.equal(version, 1);
      const request = { result: database };
      state.opens.push(request);
      if (autoOpen) queueMicrotask(() => request.onsuccess());
      return request;
    },
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else delete globalThis.indexedDB;
  });
  return state;
}

const tick = () => new Promise(setImmediate);

test('browser save reports success only after transaction commit and closes the connection', async t => {
  const state = controlledDatabase(t);
  let finished = false;
  const saving = saveSavedProject(project()).then(value => { finished = true; return value; });
  await tick();
  assert.equal(state.transactions.length, 1);
  const transaction = state.transactions[0];
  assert.equal(transaction.mode, 'readwrite');
  assert.equal(transaction.record.project.fields.prompt, 'A robot waters a fern.');
  assert.equal(finished, false, 'issuing put is not a committed save');
  assert.equal(state.closeCount, 0);
  transaction.oncomplete();
  const summary = await saving;
  assert.equal(summary.name, 'Fern scene');
  assert.ok(summary.id);
  assert.deepEqual(Object.keys(summary).sort(), ['id', 'name', 'updatedAt']);
  assert.equal(state.closeCount, 1);
});

test('aborted browser update rejects quota errors instead of claiming a successful save', async t => {
  const state = controlledDatabase(t);
  const saving = saveSavedProject(project(), 'existing-project');
  const rejected = assert.rejects(saving, /Browser storage is full.*Export file/);
  await tick();
  const transaction = state.transactions[0];
  assert.equal(transaction.record.id, 'existing-project');
  transaction.error = new DOMException('The quota was exceeded.', 'QuotaExceededError');
  transaction.onabort();
  await rejected;
  assert.equal(state.closeCount, 1);
});

test('browser read waits for transaction completion and rejects an aborted read', async t => {
  const state = controlledDatabase(t);
  const opening = readSavedProject('existing-project');
  const rejected = assert.rejects(opening, /interrupted.*Export file/);
  await tick();
  const transaction = state.transactions[0];
  transaction.request.result = { project: project() };
  transaction.request.onsuccess();
  transaction.onabort();
  await rejected;
  assert.equal(state.closeCount, 1);
});

test('blocked browser database offers export and closes any later successful open', async t => {
  const state = controlledDatabase(t, { autoOpen: false });
  const listing = listSavedProjects();
  const rejected = assert.rejects(listing, /another tab.*Export file/);
  state.opens[0].onblocked();
  await rejected;
  state.opens[0].onsuccess();
  assert.equal(state.closeCount, 1);
  assert.equal(state.transactions.length, 0);
});

test('malformed projects are rejected before opening browser storage', async t => {
  const state = controlledDatabase(t);
  await assert.rejects(saveSavedProject({}), /project file/);
  await assert.rejects(readSavedProject(''), /Choose a saved project/);
  assert.equal(state.opens.length, 0);
});

function cursorEntries(transaction, entries) {
  let index = 0;
  const next = () => {
    transaction.request.result = index < entries.length ? { value: entries[index++], continue: next } : null;
    transaction.request.onsuccess();
  };
  next();
  transaction.oncomplete();
}

test('the library lists every saved entry without collapsing duplicate names', async t => {
  const state = controlledDatabase(t);
  const listing = listSavedProjects();
  await tick();
  const entries = Array.from({ length: 125 }, (_, i) => ({ id: `scene-${i}`, name: 'Same scene name', updatedAt: new Date(1700000000000 + i * 1000).toISOString() }));
  cursorEntries(state.transactions[0], entries);
  const result = await listing;
  assert.equal(result.length, 125);
  assert.equal(result[0].id, 'scene-124');
  assert.equal(result.at(-1).id, 'scene-0');
});

test('duplicating copies saved media and output to a distinct entry without changing the source', async t => {
  const state = controlledDatabase(t);
  const original = project();
  original.assets = [{ id: 'asset-1', type: 'picture', description: 'Reference' }];
  original.media = [{ assetId: 'asset-1', name: 'reference.png', mimeType: 'image/png', lastModified: 1, data: 'YQ==', proposal: '', warnings: '', error: false, status: '', edited: false }];
  original.result.output = 'Saved result';
  const copying = duplicateSavedProject('source-id');
  await tick();
  state.transactions[0].request.result = { project: original };
  state.transactions[0].request.onsuccess();
  state.transactions[0].oncomplete();
  await tick();
  cursorEntries(state.transactions[1], [{ id: 'source-id', name: original.name, updatedAt: '2026-10-28' }, { id: 'earlier-copy', name: 'Fern scene (copy)', updatedAt: '2026-10-28' }]);
  await tick();
  const saved = state.transactions[2].record;
  assert.notEqual(saved.id, 'source-id');
  assert.equal(saved.name, 'Fern scene (copy 2)');
  assert.deepEqual(saved.project.media, original.media);
  assert.equal(saved.project.result.output, 'Saved result');
  assert.equal(original.name, 'Fern scene');
  state.transactions[2].oncomplete();
  assert.equal((await copying).id, saved.id);
});

test('delete checks the reviewed revision and reports success only after committing the exact selected ID', async t => {
  const state = controlledDatabase(t);
  let finished = false;
  const deleting = deleteSavedProject('chosen-id', 'saved-date').then(value => { finished = true; return value; });
  await tick();
  const tx = state.transactions[0];
  tx.request.result = { id: 'chosen-id', name: 'Chosen scene', updatedAt: 'saved-date' };
  tx.request.onsuccess();
  assert.equal(tx.deletedKey, 'chosen-id');
  assert.equal(finished, false);
  tx.oncomplete();
  assert.equal((await deleting).name, 'Chosen scene');
  assert.equal(state.closeCount, 1);
});

test('delete refuses a missing or concurrently updated project and preserves failed transactions', async t => {
  const state = controlledDatabase(t);
  for (const record of [undefined, { updatedAt: 'newer-date' }, { updatedAt: 'saved-date' }]) {
    const deleting = deleteSavedProject('chosen-id', 'saved-date');
    const rejected = assert.rejects(deleting, /already deleted|changed in another tab|interrupted/);
    await tick();
    const tx = state.transactions.at(-1);
    tx.request.result = record;
    tx.request.onsuccess();
    if (record?.updatedAt === 'saved-date') tx.onabort();
    else assert.equal(tx.deletedKey, undefined);
    await rejected;
  }
});

// Walk a cursor over records, the way the browser does, until it reports the end.
async function walk(transaction, records) {
  const deleted = [];
  for (const value of [...records, null]) {
    transaction.request.result = value && { value, delete: () => deleted.push(value.id), continue() {} };
    transaction.request.onsuccess();
  }
  transaction.oncomplete(); await tick();
  return deleted;
}

test('a draft keeps its files and state under the tab, and never shows up as a project', async t => {
  const db = controlledDatabase(t), file = { name: 'frame.png' };
  const saving = saveDraft('tab-abc123', { project: project(), files: [{ assetId: 'asset-1', file }], projectId: 'saved-1', dirty: true }); await tick();
  const { record } = db.transactions[0]; assert.equal(record.id, 'draft:tab-abc123'); assert.equal(record.title, 'Fern scene'); assert.equal('name' in record, false); assert.deepEqual(record.files[0].file, file);
  db.transactions[0].oncomplete(); assert.equal((await saving).savedAt, record.savedAt);
  const reading = readDraft('tab-abc123'); await tick(); assert.equal(db.transactions[1].key, 'draft:tab-abc123'); db.transactions[1].request.result = record; db.transactions[1].request.onsuccess(); db.transactions[1].oncomplete();
  const draft = await reading; assert.equal(draft.projectId, 'saved-1'); assert.equal(draft.dirty, true); assert.equal(draft.project.fields.prompt, 'A robot waters a fern.'); assert.equal(draft.files.length, 1);
  const listing = listSavedProjects(); await tick(); await walk(db.transactions[2], [record, { id: 'p1', name: 'Real project', updatedAt: '2026-12-01T00:00:00.000Z' }]);
  assert.deepEqual((await listing).map(item => item.name), ['Real project']);
});

test('drafts with unsaved work are listed newest first, and old ones are cleared away', async t => {
  const db = controlledDatabase(t), now = Date.parse('2026-12-16T12:00:00Z'), listing = listDrafts(now); await tick();
  const deleted = await walk(db.transactions[0], [
    { id: 'draft:tab-older1', title: 'Older', savedAt: '2026-12-10T00:00:00.000Z', dirty: true }, { id: 'draft:tab-newer1', title: 'Newer', savedAt: '2026-12-15T00:00:00.000Z', dirty: true },
    { id: 'draft:tab-saved1', title: 'Saved', savedAt: '2026-12-15T00:00:00.000Z', dirty: false }, { id: 'draft:tab-stale1', title: 'Stale', savedAt: '2026-10-01T00:00:00.000Z', dirty: true }, { id: 'p1', name: 'Project', updatedAt: '2026-01-01T00:00:00.000Z' },
  ]);
  assert.deepEqual((await listing).map(item => [item.id, item.title]), [['tab-newer1', 'Newer'], ['tab-older1', 'Older']]); assert.deepEqual(deleted, ['draft:tab-stale1'], 'projects are never cleared');
  const removing = deleteDraft('tab-older1'); await tick(); assert.equal(db.transactions[1].deletedKey, 'draft:tab-older1'); db.transactions[1].oncomplete(); await removing;
  await assert.rejects(saveDraft('../x', { project: project() }), /cannot be kept/);
});
