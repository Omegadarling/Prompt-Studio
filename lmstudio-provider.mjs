import { localGenerationBudget } from './local-generation-budget.mjs';

const MODEL_ID = /^[a-z0-9][a-z0-9._:/-]{0,199}$/i;
const LOCAL_GENERATION_TIMEOUT_MS = 30 * 60 * 1000;

function visibleText(content) {
  if (typeof content !== 'string') return '';
  // Some local runtimes expose reasoning in content instead of a separate
  // reasoning_content field. Keep only the final answer after leading tagged
  // reasoning; an unfinished/sole reasoning block is never a finished draft.
  let text = content;
  while (/^\s*<(think|analysis)>/i.test(text)) {
    const match = text.match(/^\s*<(think|analysis)>[\s\S]*?<\/\1>/i);
    if (!match) return '';
    text = text.slice(match[0].length).trimStart();
  }
  return text;
}

export function createLMStudioProvider({ settings, env, fetchImpl, resolveAddress }) {
  const { model, baseUrl } = settings;
  const endpoint = new URL(baseUrl);
  const apiKey = env.LMSTUDIO_API_KEY;
  const hasKey = typeof apiKey === 'string' && Boolean(apiKey.trim());
  async function request(path, body, timeoutMs = body ? LOCAL_GENERATION_TIMEOUT_MS : 10000) {
    const signal = AbortSignal.timeout(timeoutMs);
    // The resolver rejects mixed public/private answers; the native transport
    // pins this exact address while retaining the original Host/TLS identity.
    const resolvedAddress = await resolveAddress(endpoint.hostname);
    let response;
    try {
      signal.throwIfAborted();
      response = await fetchImpl(`${baseUrl}/v1/${path}`, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal, resolvedAddress,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(hasKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new Error(body
        ? 'LM Studio did not return a response within the connection or generation limit. Check the server and model memory. Your input and previous result are unchanged. No automatic retry was sent.'
        : 'LM Studio could not be reached. Start its server, enable access from your local network, and check the address and port.');
    }
    if (response.status >= 300 && response.status < 400) throw new Error('LM Studio redirected the request. Use the direct local server address; redirects are not allowed. No automatic retry was sent.');
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || typeof result !== 'object' || Array.isArray(result) || result.error) {
      const status = Number.isInteger(response.status) ? response.status : 'unknown';
      throw new Error(`LM Studio could not complete the ${body ? 'rewrite' : 'model-list check'} (HTTP ${status}). Check the server, selected model, and optional API token. No automatic retry was sent.`);
    }
    return result;
  }
  return {
    model, settings,
    async status() {
      const base = { kind: 'lmstudio', label: 'LM Studio', model, baseUrl, models: [], modelsLoaded: false, credentialSource: hasKey ? 'environment' : null };
      try {
        const result = await request('models');
        if (!Array.isArray(result.data) || result.data.length > 10000
          || result.data.some(item => !item || typeof item.id !== 'string' || !MODEL_ID.test(item.id))) throw new Error('This address did not return a valid LM Studio model list. Check the server address and port.');
        const models = [...new Set(result.data.map(item => item.id))];
        const available = Boolean(model) && models.includes(model);
        return { ...base, available, models, modelsLoaded: true, ...(!available ? { error: model
          ? 'The selected model is not in this LM Studio server’s list. Choose a listed text model or check that it is available on that server.'
          : 'Choose a text model from this LM Studio server, then save the connection.' } : {}) };
      } catch (error) { return { ...base, available: false, error: error.message }; }
    },
    async complete(messages, context = {}) {
      if (!model) throw new Error('Choose an LM Studio model before generating a prompt. No request was sent.');
      if (!Array.isArray(messages) || !messages.length || messages.some(message => !message || !['system', 'user', 'assistant'].includes(message.role)
        || typeof message.content !== 'string' || message.images !== undefined)) throw new Error('The rewrite request needs text messages with valid roles. No request was sent.');
      if (context.task === 'storyboard-plan' && (!context.planSchema || typeof context.planSchema !== 'object' || Array.isArray(context.planSchema))) throw new Error('Storyboard generation requires a structured plan schema. No request was sent.');
      const timeoutMs = context.timeoutMs ?? LOCAL_GENERATION_TIMEOUT_MS;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error('The rewrite time budget must be a positive whole number of milliseconds.');
      const { outputTokens } = localGenerationBudget(context);
      // Preserve all turns and the central prompt/plan contracts. Do not impose
      // Ollama's transport schema or silently retry using another local model.
      const result = await request('chat/completions', { model, messages: messages.map(({ role, content }) => ({ role, content })),
        stream: false, temperature: 0.2, max_tokens: outputTokens }, Math.min(timeoutMs, LOCAL_GENERATION_TIMEOUT_MS));
      const choice = result.choices?.[0];
      if (choice?.finish_reason === 'length') {
        const count = result.usage?.completion_tokens;
        const detail = Number.isSafeInteger(count) && count >= 0 ? ` The model reported ${count.toLocaleString('en-US')} generated tokens.` : '';
        throw Object.assign(new Error(`LM Studio reached its reply limit before finishing the prompt. This request allowed up to ${outputTokens.toLocaleString('en-US')} reply tokens.${detail} This is separate from the generation timeout. Check the model's loaded context size in LM Studio or use fewer storyboard chunks. Incomplete text was not returned, and your input and previous result are unchanged. No automatic retry was sent.`), { code: 'LMSTUDIO_OUTPUT_LIMIT', retryable: true });
      }
      if (choice?.finish_reason !== 'stop') throw new Error('LM Studio did not return a complete rewrite. Your input and previous result are unchanged. No automatic retry was sent.');
      if (choice.message?.refusal || choice.message?.tool_calls?.length) throw new Error('LM Studio did not return a finished text answer. Your input and previous result are unchanged. No automatic retry was sent.');
      const text = visibleText(choice.message?.content);
      if (!text.trim()) throw new Error('LM Studio returned no final prompt text. Reasoning-only or empty replies were not applied. No automatic retry was sent.');
      const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
      const input = count(result.usage?.prompt_tokens), output = count(result.usage?.completion_tokens);
      return { text, provider: 'LM Studio', model: typeof result.model === 'string' && MODEL_ID.test(result.model) ? result.model : model,
        usage: result.usage ? { prompt_tokens: input, completion_tokens: output, total_tokens: input === null || output === null ? null : input + output } : null };
    },
    async describeAssets() { throw new Error('Automatic asset descriptions currently require Ollama and an installed vision model. No LM Studio request was sent.'); },
    async summarizeVideo() { throw new Error('Video summaries currently require Ollama and an installed vision model. No LM Studio request was sent.'); },
  };
}
