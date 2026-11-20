import { readFile, writeFile, rename, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { createProvider, normalizeProviderSettings } from './provider.mjs';

/** Non-secret identity for the exact destination/model the browser reviewed. */
export function connectionFingerprint(settings) {
  if (!settings) return null;
  const { kind, baseUrl, model } = normalizeProviderSettings(settings);
  const credentialRevision = ['openai', 'anthropic', 'openrouter', 'lmstudio'].includes(kind) ? settings.credentialRevision || '' : '';
  return createHash('sha256').update(JSON.stringify({ kind, baseUrl, model, ...(credentialRevision ? { credentialRevision } : {}) })).digest('hex');
}

const KEY_ENV = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openrouter: 'OPENROUTER_API_KEY', lmstudio: 'LMSTUDIO_API_KEY' };
const KEY_ID = /^[a-f0-9-]{36}$/;
const NODE_CREDENTIAL = /^lmstudio:[a-f0-9]{64}$/;

// LAN tokens belong to one canonical server, never to the provider globally.
function credentialScope(settings) {
  return settings.kind === 'lmstudio'
    ? `lmstudio:${createHash('sha256').update(settings.baseUrl).digest('hex')}`
    : settings.kind;
}

function validCredentialScope(scope) {
  return scope === 'openai' || scope === 'anthropic' || scope === 'openrouter' || NODE_CREDENTIAL.test(scope);
}

function normalizeApiKey(value) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 2048 || !/^[\x21-\x7e]+$/.test(value.trim())) throw new Error('Enter a valid API key without spaces or line breaks.');
  return value.trim();
}

async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
}

/** Settings contain non-secret credential references; actual keys live outside the project. */
export async function createProviderManager({ env = process.env, path: suppliedPath, credentialsDirectory, providerFactory = createProvider } = {}) {
  const path = suppliedPath || env.H3_SETTINGS_PATH || fileURLToPath(new URL('./.runtime/settings.json', import.meta.url));
  const credentialDir = credentialsDirectory || env.H3_CREDENTIALS_DIR || (suppliedPath || env.H3_SETTINGS_PATH
    ? join(dirname(path), 'credentials')
    : join(env.LOCALAPPDATA || join(homedir(), '.config'), 'Prompt Studio', 'credentials'));
  const defaults = {
    kind: env.H3_PROVIDER || 'ollama',
    baseUrl: env.H3_PROVIDER === 'lmstudio' ? env.H3_LMSTUDIO_URL || 'http://127.0.0.1:1234' : env.H3_OLLAMA_URL || 'http://127.0.0.1:11434',
    model: ({ openrouter: env.H3_REWRITE_MODEL, openai: env.H3_OPENAI_MODEL, anthropic: env.H3_ANTHROPIC_MODEL, lmstudio: env.H3_LMSTUDIO_MODEL }[env.H3_PROVIDER] || (env.H3_PROVIDER === 'ollama' || !env.H3_PROVIDER ? env.H3_OLLAMA_MODEL : undefined))
  };
  let settings, credentialRefs = {};
  try {
    const stored = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
    settings = normalizeProviderSettings(stored);
    if (stored.credentialRefs !== undefined) {
      if (!stored.credentialRefs || typeof stored.credentialRefs !== 'object' || Array.isArray(stored.credentialRefs)
        || Object.entries(stored.credentialRefs).some(([scope, id]) => !validCredentialScope(scope) || typeof id !== 'string' || !KEY_ID.test(id))) throw new Error('Invalid credential references.');
      credentialRefs = { ...stored.credentialRefs };
    }
  }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error('The saved AI settings could not be read. Restore the settings file or move it aside before restarting; it was not overwritten.');
    settings = normalizeProviderSettings(defaults);
  }
  const keys = {};
  for (const [scope, id] of Object.entries(credentialRefs)) {
    try {
      const record = JSON.parse(await readFile(join(credentialDir, `${id}.json`), 'utf8'));
      if (!record || typeof record !== 'object' || !normalizeApiKey(record.apiKey)) throw new Error('Invalid credential.');
      if (NODE_CREDENTIAL.test(scope)) {
        if (record.kind !== 'lmstudio' || typeof record.baseUrl !== 'string') throw new Error('Invalid node credential.');
        const node = normalizeProviderSettings({ kind: 'lmstudio', baseUrl: record.baseUrl, model: '' });
        if (credentialScope(node) !== scope || node.baseUrl !== record.baseUrl) throw new Error('Mismatched node credential.');
      } else if (record.kind !== scope) throw new Error('Invalid credential.');
      keys[scope] = normalizeApiKey(record.apiKey);
    } catch { throw new Error('A saved API key could not be read. Restore the private credentials directory before restarting; no settings were overwritten.'); }
  }
  const environmentRevision = randomUUID();
  function environmentKey(candidate) {
    const key = env[KEY_ENV[candidate.kind]] || '';
    if (candidate.kind !== 'lmstudio' || !key) return key;
    try {
      const node = normalizeProviderSettings({ kind: 'lmstudio', baseUrl: env.H3_LMSTUDIO_URL || 'http://127.0.0.1:1234', model: '' });
      return node.baseUrl === candidate.baseUrl ? key : '';
    } catch { return ''; }
  }
  function publicSettings(candidate, key = keys[credentialScope(candidate)], refs = credentialRefs) {
    const variable = KEY_ENV[candidate.kind];
    if (!variable) return { ...candidate };
    const source = key ? 'saved on server' : environmentKey(candidate) ? 'environment' : '';
    return { ...candidate, hasApiKey: Boolean(source), credentialSource: source,
      credentialRevision: key ? refs[credentialScope(candidate)] || 'unsaved' : source ? environmentRevision : '' };
  }
  function build(candidate, key = keys[credentialScope(candidate)]) {
    const variable = KEY_ENV[candidate.kind];
    return providerFactory({ env: variable ? { ...env, [variable]: key || environmentKey(candidate) } : env, settings: candidate });
  }
  async function statusOf(instance, candidate, key = keys[credentialScope(candidate)]) {
    const status = await instance.status();
    return Object.hasOwn(KEY_ENV, candidate.kind) ? { ...status, credentialSource: publicSettings(candidate, key).credentialSource } : status;
  }
  let current = build(settings);
  return {
    get settings() { return publicSettings(settings); },
    get connectionFingerprint() { return connectionFingerprint(publicSettings(settings)); },
    get model() { return current.model; },
    status: () => statusOf(current, settings),
    complete: (messages, context) => current.complete(messages, context),
    describeAssets: (messages, context) => {
      if (typeof current.describeAssets !== 'function') throw new Error('This provider does not support asset descriptions. Choose Ollama.');
      return current.describeAssets(messages, context);
    },
    summarizeVideo: (messages, context) => {
      if (typeof current.summarizeVideo !== 'function') throw new Error('This provider does not support video summaries. Choose Ollama and an installed vision model.');
      return current.summarizeVideo(messages, context);
    },
    async test(raw) {
      const candidate = normalizeProviderSettings(raw);
      const enteredKey = Object.hasOwn(KEY_ENV, candidate.kind) ? normalizeApiKey(raw.apiKey) : '';
      const key = enteredKey || keys[credentialScope(candidate)];
      const settings = publicSettings(candidate, key);
      const provider = await statusOf(build(candidate, key), candidate, key);
      if (enteredKey) {
        settings.credentialSource = provider.credentialSource = 'entered for test';
        settings.credentialRevision = 'unsaved';
      }
      return { settings, provider };
    },
    async configure(raw) {
      const candidate = normalizeProviderSettings(raw);
      const newKey = Object.hasOwn(KEY_ENV, candidate.kind) ? normalizeApiKey(raw.apiKey) : '';
      const scope = credentialScope(candidate);
      const key = newKey || keys[scope];
      const next = build(candidate, key);
      const nextRefs = { ...credentialRefs };
      const oldId = credentialRefs[scope];
      const newId = newKey && newKey !== keys[scope] ? randomUUID() : null;
      if (newId) nextRefs[scope] = newId;
      try {
        // Commit the key first at a fresh ID. Until settings are atomically
        // replaced, all existing connections still reference their old keys.
        if (newId) await atomicJson(join(credentialDir, `${newId}.json`), { kind: candidate.kind, ...(candidate.kind === 'lmstudio' ? { baseUrl: candidate.baseUrl } : {}), apiKey: newKey });
        await atomicJson(path, { ...candidate, ...(Object.keys(nextRefs).length ? { credentialRefs: nextRefs } : {}) });
      } catch {
        if (newId) await rm(join(credentialDir, `${newId}.json`), { force: true }).catch(() => {});
        throw new Error('Could not save the AI connection. The previous connection is unchanged.');
      }
      settings = candidate; current = next; credentialRefs = nextRefs;
      if (newKey) keys[scope] = newKey;
      if (newId && oldId) await rm(join(credentialDir, `${oldId}.json`), { force: true }).catch(() => {});
      return { settings: publicSettings(settings), connectionFingerprint: connectionFingerprint(publicSettings(settings)), provider: await statusOf(current, settings) };
    }
  };
}
