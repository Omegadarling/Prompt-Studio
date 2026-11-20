import { validateProject } from './projects.mjs';

const DATABASE_NAME = 'prompt-studio-projects';
const STORE_NAME = 'projects';
const DATABASE_VERSION = 1;
const OPEN_TIMEOUT_MS = 10000;

function storageError(error) {
  if (error?.name === 'QuotaExceededError') return new Error('Browser storage is full. Use Export file to keep a copy of your work.');
  if (error?.name === 'SecurityError' || error?.name === 'InvalidStateError') return new Error('Browser storage is unavailable in this browser. Use Export file to keep a copy of your work.');
  return new Error(`${error?.message || 'The browser could not access saved projects.'} Use Export file to keep a copy of your work.`);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    const timer = setTimeout(() => fail(new Error('Opening saved projects timed out. Close other Prompt Studio tabs and try again.')), OPEN_TIMEOUT_MS);
    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(storageError(error));
    };
    try {
      if (!globalThis.indexedDB) throw new Error('This browser does not support saved projects.');
      request = globalThis.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        try {
          if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
        } catch (error) {
          request.transaction?.abort();
          fail(error);
        }
      };
      request.onerror = () => fail(request.error);
      request.onblocked = () => fail(new Error('Saved projects are busy in another tab. Close other Prompt Studio tabs and try again.'));
      request.onsuccess = () => {
        const database = request.result;
        if (settled) { database.close(); return; }
        settled = true;
        clearTimeout(timer);
        database.onversionchange = () => database.close();
        resolve(database);
      };
    } catch (error) { fail(error); }
  });
}

async function transact(mode, enqueue) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      let transaction;
      let result;
      let requestError;
      try {
        transaction = database.transaction(STORE_NAME, mode);
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => reject(storageError(transaction.error || requestError || new Error('Saving or opening the project was interrupted.')));
        transaction.onerror = (event) => { requestError = event.target?.error; };
        enqueue(transaction.objectStore(STORE_NAME), (value) => { result = value; }, (error) => {
          requestError = error;
          transaction.abort();
        });
      } catch (error) {
        if (transaction) { try { transaction.abort(); } catch {} }
        reject(storageError(error));
      }
    });
  } finally { database.close(); }
}

function projectId(id) {
  if (typeof id !== 'string' || !id || id.length > 200) throw new Error('Choose a saved project first.');
  return id;
}

function newProjectId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `project-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

export async function listSavedProjects() {
  const entries = await transact('readonly', (store, done) => {
    const summaries = [];
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { done(summaries); return; }
      const { id, name, updatedAt } = cursor.value;
      if (typeof id === 'string' && typeof name === 'string' && typeof updatedAt === 'string') summaries.push({ id, name, updatedAt });
      cursor.continue();
    };
  });
  return entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
}

export async function saveSavedProject(project, id = null) {
  const validated = validateProject(project);
  const summary = { id: id === null ? newProjectId() : projectId(id), name: validated.name.trim() || 'Untitled project', updatedAt: new Date().toISOString() };
  return transact('readwrite', (store, done) => {
    store.put({ ...summary, project: validated });
    done(summary);
  });
}

export async function readSavedProject(id) {
  const key = projectId(id);
  const record = await transact('readonly', (store, done) => {
    const request = store.get(key);
    request.onsuccess = () => done(request.result);
  });
  if (!record) throw new Error('That saved project could not be found. Choose another project or open an exported project file.');
  return validateProject(record.project);
}

export async function duplicateSavedProject(id) {
  const project = await readSavedProject(id);
  const existingNames = new Set((await listSavedProjects()).map(entry => entry.name.trim().toLowerCase()));
  const base = (project.name.trim() || 'Untitled project').replace(/ \(copy(?: \d+)?\)$/i, '');
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? ' (copy)' : ` (copy ${number})`;
    const name = base.slice(0, 120 - suffix.length).trimEnd() + suffix;
    if (!existingNames.has(name.toLowerCase())) {
      return saveSavedProject({ ...project, name });
    }
  }
}

export async function deleteSavedProject(id, expectedUpdatedAt) {
  const key = projectId(id);
  if (typeof expectedUpdatedAt !== 'string' || !expectedUpdatedAt) throw new Error('Refresh the saved projects list before deleting.');
  return transact('readwrite', (store, done, fail) => {
    const request = store.get(key);
    request.onsuccess = () => {
      const record = request.result;
      if (!record) { fail(new Error('That saved project was already deleted. Refresh the list.')); return; }
      if (record.updatedAt !== expectedUpdatedAt) { fail(new Error('That project changed in another tab. Refresh the list and review it before deleting.')); return; }
      store.delete(key);
      done({ id: key, name: record.name });
    };
  });
}
