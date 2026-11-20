// Direct cloud APIs use fixed HTTPS hosts. Keys are provided by the server-side
// settings manager and never appear in returned settings, errors, or usage.
const RESPONSE_LIMIT = 2 * 1024 * 1024;
const OUTPUT_TOKENS = 8192;
const MODEL_LIMIT = 10000;
const MODEL_ID = /^[a-z0-9][a-z0-9._:/-]{0,199}$/i;
const CONFIG = {
  openai: { label: 'OpenAI', origin: 'https://api.openai.com/v1', key: 'OPENAI_API_KEY' },
  anthropic: { label: 'Anthropic', origin: 'https://api.anthropic.com/v1', key: 'ANTHROPIC_API_KEY' },
};

// The OpenAI Models API does not advertise endpoint/capability flags. Omit
// known non-text and specialized families from the picker, but retain the full
// catalog for checking manually entered IDs. Availability is not a guarantee
// that a model supports Responses or every instruction in a particular brief.
function textModel(id) {
  return !/(?:^|[-:/])(?:embedding|embeddings|moderation|whisper|tts|transcribe|transcription|realtime|live|audio|image|images|sora|dall-e|davinci|babbage|instruct|search|deep-research)(?:$|[-:/])/i.test(id);
}

function tokenCount(value) { return Number.isSafeInteger(value) && value >= 0 ? value : null; }

function usageFor(result, kind) {
  const usage = result.usage;
  if (!usage || typeof usage !== 'object') return null;
  let input = tokenCount(usage.input_tokens);
  const output = tokenCount(usage.output_tokens);
  if (kind === 'anthropic' && input !== null) {
    input += tokenCount(usage.cache_creation_input_tokens) ?? 0;
    input += tokenCount(usage.cache_read_input_tokens) ?? 0;
  }
  return { prompt_tokens: input, completion_tokens: output, total_tokens: input === null || output === null ? null : input + output };
}

async function boundedJSON(response) {
  if (Number(response.headers?.get('content-length')) > RESPONSE_LIMIT) {
    await response.body?.cancel().catch(() => {});
    throw new Error('response-limit');
  }
  if (!response.body) throw new Error('empty-response');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > RESPONSE_LIMIT) throw new Error('response-limit');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

function validateMessages(messages, context) {
  if (!Array.isArray(messages) || !messages.length || messages.some(message => !message
    || !['system', 'user', 'assistant'].includes(message.role) || typeof message.content !== 'string' || message.images !== undefined)) {
    throw new Error('The rewrite request needs text messages with valid roles. No request was sent.');
  }
  if (context.task === 'storyboard-plan' && (!context.planSchema || typeof context.planSchema !== 'object' || Array.isArray(context.planSchema))) {
    throw new Error('Storyboard generation requires a structured plan schema. No request was sent.');
  }
  return messages.map(({ role, content }) => ({ role, content }));
}

export function createCloudProvider({ settings, env, fetchImpl }) {
  const { kind, model } = settings;
  const { label, origin, key: keyName } = CONFIG[kind];
  const apiKey = env[keyName];
  const missingKey = `Enter an ${label === 'OpenAI' ? 'OpenAI' : 'Anthropic'} API key in AI connection, or set ${keyName} on the app server.`;
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json',
    ...(kind === 'openai' ? { Authorization: `Bearer ${apiKey}` } : { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }) };

  async function request(path, body, timeoutMs) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error(missingKey);
    let response;
    try {
      response = await fetchImpl(`${origin}${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs), headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new Error(body
        ? `${label} did not return a response within the connection or generation limit. The request may still incur usage. No automatic retry was sent.`
        : `${label} could not be reached. Check the app server's internet connection.`);
    }
    if (!response.ok || response.status >= 300) {
      await response.body?.cancel().catch(() => {});
      const status = Number.isInteger(response.status) ? response.status : 'unknown';
      throw new Error(`${label} could not complete the request (HTTP ${status}). Check the API key, account access, limits, and selected model. No automatic retry was sent.`);
    }
    let result;
    try { result = await boundedJSON(response); } catch {
      throw new Error(`${label} returned an unreadable or oversized response. Your input and previous result are unchanged. No automatic retry was sent.`);
    }
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.error) {
      throw new Error(`${label} returned an invalid response. Your input and previous result are unchanged. No automatic retry was sent.`);
    }
    return result;
  }

  return {
    model, settings,
    async describeAssets() { throw new Error('Automatic asset descriptions use local Ollama. Choose an installed vision model; no cloud request was sent.'); },
    async summarizeVideo() { throw new Error('Video summaries use local Ollama. Choose an installed vision model; no cloud request was sent.'); },
    async status() {
      const base = { kind, label, model, baseUrl: '', models: [], modelsLoaded: false,
        credentialSource: typeof apiKey === 'string' && apiKey.trim() ? 'environment' : null };
      if (typeof apiKey !== 'string' || !apiKey.trim()) return { ...base, available: false, error: missingKey };
      const allModels = new Set();
      const deadline = Date.now() + 30000;
      const remaining = () => {
        const milliseconds = deadline - Date.now();
        if (milliseconds < 1) throw new Error(`${label} model discovery exceeded its time limit. Refresh models to try again.`);
        return milliseconds;
      };
      try {
        let path = kind === 'anthropic' ? '/models?limit=1000' : '/models';
        const cursors = new Set();
        for (let page = 0; path; page++) {
          if (page >= 10) throw new Error(`${label} returned too many model pages. The complete model list could not be loaded.`);
          const result = await request(path, null, remaining());
          if (!Array.isArray(result.data) || result.data.length > MODEL_LIMIT
            || result.data.some(item => !item || typeof item.id !== 'string' || !MODEL_ID.test(item.id))) {
            throw new Error(`${label} did not return a valid model list.`);
          }
          for (const item of result.data) allModels.add(item.id);
          if (allModels.size > MODEL_LIMIT) throw new Error(`${label} returned too many models. The complete model list could not be loaded.`);
          path = null;
          if (kind === 'anthropic' && result.has_more === true) {
            if (!result.data.length || typeof result.last_id !== 'string' || !MODEL_ID.test(result.last_id) || cursors.has(result.last_id)) {
              throw new Error('Anthropic returned invalid model-list pagination. Refresh models to try again.');
            }
            cursors.add(result.last_id);
            path = `/models?limit=1000&after_id=${encodeURIComponent(result.last_id)}`;
          }
        }
        base.models = [...allModels].filter(id => kind !== 'openai' || textModel(id));
        if (kind === 'openai') base.models.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        base.modelsLoaded = true;
        let available = allModels.has(model);
        if (!available && kind === 'anthropic') {
          // The list contains dated IDs. Resolve a manually selected stable
          // alias through metadata without replacing the user's chosen ID.
          const selected = await request(`/models/${encodeURIComponent(model)}`, null, remaining());
          available = selected.type === 'model' && typeof selected.id === 'string' && MODEL_ID.test(selected.id);
        }
        return { ...base, available, ...(!available ? { error: `The selected model is not available to this ${label} API key. Choose a listed model or enter an available model ID.` } : {}) };
      } catch (error) { return { ...base, available: false, error: error.message }; }
    },
    async complete(messages, context = {}) {
      const prepared = validateMessages(messages, context);
      const timeoutMs = context.timeoutMs ?? 120000;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('The rewrite time budget must be a positive whole number of milliseconds.');
      // The application already includes expansion/plan schemas in the system
      // messages. Keep raw JSON for central validation, and preserve ordinary
      // H3 and repair prose without an Ollama-specific serialization wrapper.
      const body = kind === 'openai'
        ? { model, input: prepared, max_output_tokens: OUTPUT_TOKENS, store: false }
        : { model, system: prepared.filter(message => message.role === 'system').map(message => message.content).join('\n\n'),
            messages: prepared.filter(message => message.role !== 'system'), max_tokens: OUTPUT_TOKENS };
      const result = await request(kind === 'openai' ? '/responses' : '/messages', body, Math.min(timeoutMs, 120000));
      let text;
      if (kind === 'openai') {
        if (result.status !== 'completed' || !Array.isArray(result.output)
          || result.output.some(item => item?.type === 'message' && item.status && item.status !== 'completed')) {
          throw new Error('OpenAI did not return a complete rewrite. Your input and previous result are unchanged. No automatic retry was sent.');
        }
        const content = result.output.filter(item => item?.type === 'message' && item.role === 'assistant').flatMap(item => Array.isArray(item.content) ? item.content : []);
        if (content.some(item => item?.type === 'refusal')) throw new Error('OpenAI declined this request. Your input and previous result are unchanged. No automatic retry was sent.');
        text = content.filter(item => item?.type === 'output_text' && typeof item.text === 'string').map(item => item.text).join('\n');
      } else {
        if (result.stop_reason === 'refusal' || result.stop_details?.type === 'refusal') throw new Error('Anthropic declined this request. Your input and previous result are unchanged. No automatic retry was sent.');
        if (result.stop_reason !== 'end_turn' || !Array.isArray(result.content)) {
          throw new Error('Anthropic did not return a complete rewrite. Your input and previous result are unchanged. No automatic retry was sent.');
        }
        text = result.content.filter(item => item?.type === 'text' && typeof item.text === 'string').map(item => item.text).join('\n');
      }
      if (!text.trim()) throw new Error(`${label} returned no prompt text. Your input and previous result are unchanged. No automatic retry was sent.`);
      return { text, provider: label, model: typeof result.model === 'string' && MODEL_ID.test(result.model) ? result.model : model, usage: usageFor(result, kind) };
    },
  };
}
