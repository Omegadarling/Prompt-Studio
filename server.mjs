import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { createProvider } from './provider.mjs';
import { createProviderManager, connectionFingerprint } from './settings.mjs';
import { normalizeInput, buildMessages, finalizeOutput, validateOutput } from './prompting.mjs';
import { describeMediaAsset, suggestAssetsFromBrief } from './asset-drafting.mjs';
import { summarizeVideo } from './video-summary.mjs';
import { normalizeJob, validateStoryboard, storyboardReport, storyboardPlan, splitStoryboardText, combineStoryboardText } from './storyboard.mjs';
import { storyboardGenerationTransport, buildStoryboardGenerationMessages, compileStoryboardGeneration, prepareStoryboardGenerationPlan } from './storyboard-generation.mjs';
import { buildStoryboardSubjectCorrection } from './storyboard-subject-correction.mjs';
import { buildStoryboardFormatCorrection } from './storyboard-format-correction.mjs';
import { assertStoryboardSourceTiming } from './storyboard-source-timing.mjs';
import { literalGenerationTransport, buildLiteralGenerationMessages, compileLiteralGeneration, validateLiteralOutput } from './literal-generation.mjs';
import { normalizeGeneratedFormat } from './format-output.mjs';
import { buildExpansionMessages, parseExpansion, useExpansion } from './expansion.mjs';
import { prepareRepair, repairPrepared } from './repair.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const LOCAL_GENERATION_TIMEOUT_MS = 30 * 60 * 1000;
const CLOUD_REWRITE_TIMEOUT_MS = 5 * 60 * 1000;
export const VERSION = '2.1.0';
export const APP_ID = 'minimax-h3-prompt-studio';
const SOURCES = [
  { label: 'Base & keyframe guide', url: 'https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md' },
  { label: 'Full-reference guide', url: 'https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md' }
];

export async function rewrite(raw, provider = createProvider(), { onProgress } = {}) {
  // Progress describes completed transitions in this orchestration, never a
  // guessed percentage or the provider's internal reasoning/token activity.
  const progress = (stage, label, detail) => {
    try { onProgress?.({ stage, label, detail }); } catch { /* An observer must not change generation. */ }
  };
  progress('preparing', 'Preparing your request', 'Checking the brief, selected settings, and output format.');
  const input = normalizeJob(raw);
  const storyboard = input.outputFormat === 'storyboard';
  // Storyboards, and single clips that follow storyboard pictures, are planned
  // as data. The application writes the labels, cuts and times itself.
  const planned = storyboard || Boolean(input.frames);
  const providerKind = provider.settings?.kind ?? provider.kind;
  // Local models may need much longer for large scripts. Cloud adapters retain
  // their existing per-call limits; all passes still share one rewrite budget.
  const generationTimeoutMs = ['openrouter', 'openai', 'anthropic'].includes(providerKind)
    ? CLOUD_REWRITE_TIMEOUT_MS : LOCAL_GENERATION_TIMEOUT_MS;
  if (input.creativity === 'literal') {
    const transport = literalGenerationTransport(input);
    progress('generating', 'Planning verbatim timing', 'The model is assigning source passages, timing, and reference metadata. Your original wording will be preserved by the app.');
    const result = await provider.complete(buildLiteralGenerationMessages(input), { task: 'storyboard-plan', planSchema: transport.schema,
      mode: input.mode, creativity: 'literal', timing: input.timing, outputFormat: storyboard ? 'storyboard' : 'h3', timeoutMs: generationTimeoutMs });
    assertCompleteStoryboardResult(result);
    progress('formatting', 'Assembling the verbatim prompt', 'Placing the original source passages into the selected H3 format.');
    const text = compileLiteralGeneration(result.text, input);
    // Exact source projection is an invariant, so no heuristic prose finalizer,
    // expansion or automatic model correction may run after this compiler.
    progress('validating', 'Checking wording and format', 'Checking source wording, timing, required sections, and reference structure.');
    return { ...result, text, creativity: 'literal', validation: validateLiteralOutput(text, input),
      ...(storyboard ? { storyboardReport: storyboardReport(input), storyboardInputs: splitStoryboardText(text) } : {}) };
  }
  // Check original global anchors before an optional expansion or model call.
  if (planned) assertStoryboardSourceTiming(input);
  let messages = planned ? buildStoryboardGenerationMessages(input) : buildMessages(input);
  const context = { hasRewriteInstructions: Boolean(input.rewriteInstructions), mode: input.mode, creativity: input.creativity, timing: storyboard ? 'cued' : input.timing, ...(planned ? { task: 'storyboard-plan', planSchema: storyboardGenerationTransport(input).schema } : {}), ...(storyboard ? { outputFormat: 'storyboard', chunkCount: input.storyboard.chunkCount, storyboard: input.storyboard } : {}) };
  // A typed plan already owns identities, voices and grammar. Running the
  // heuristic legacy prose normalizer again could invent a second speaker ID.
  const subjectFixes = new Set();
  const formatFixes = new Set();
  let subjectRepair = null;
  let formatRepair = null;
  const finalize = text => planned ? compileStoryboardGeneration(text, input, { onSubjectFix: fixes => {
    fixes.forEach(fix => subjectFixes.add(fix));
    progress('cleaning_subjects', 'Cleaning up subject IDs and references', 'Applying unambiguous fixes without another model request.');
  }, onFormatFix: fixes => {
    fixes.forEach(fix => formatFixes.add(fix));
    progress('cleaning_format', 'Cleaning up storyboard formatting', 'Correcting field formatting and event ordering while preserving the scene and its timestamps.');
  } }) : normalizeGeneratedFormat(finalizeOutput(text, input), input);
  const validate = text => storyboard ? validateStoryboard(text, input) : validateOutput(text, input);
  const extra = text => storyboard ? { storyboardReport: storyboardReport(input), storyboardInputs: splitStoryboardText(text) } : {};
  const annotateRepairs = output => {
    if (formatRepair || formatFixes.size) {
      const note = formatRepair?.modelAssisted
        ? 'Storyboard formatting was repaired automatically. Review the completed descriptions and continuation text; existing scene wording, dialogue and timing were kept.'
        : 'Storyboard formatting was cleaned up automatically without another model request. Event timestamps and dialogue were kept.';
      output = { ...output, formatRepair: { applied: true, modelAssisted: Boolean(formatRepair?.modelAssisted), fixes: [...formatFixes] },
        validation: { ...output.validation, reviewNotes: [...new Set([...(output.validation.reviewNotes || []), note])] } };
    }
    if (!subjectRepair && !subjectFixes.size) return output;
    const note = subjectRepair?.modelAssisted
      ? 'Subject IDs and reference lists were repaired automatically. Review the chosen reference ownership and dialogue speakers; the scene wording and timing were kept.'
      : 'Subject IDs and reference lists were cleaned up automatically without another model request.';
    return { ...output, subjectRepair: { applied: true, modelAssisted: Boolean(subjectRepair?.modelAssisted), fixes: [...subjectFixes] },
      validation: { ...output.validation, reviewNotes: [...new Set([...(output.validation.reviewNotes || []), note])] } };
  };
  const deadline = Date.now() + generationTimeoutMs;
  let expansionUsage = null;
  if (input.creativity === 'fluff') {
    const expansionInput = storyboard ? { ...input, duration: storyboardPlan(input.storyboard).duration, durationScope: 'whole finished story; keep supplied event times global' } : input;
    progress('expanding', 'Expanding your scene', 'The model is adding presentation detail before the final formatting pass.');
    const expanded = await provider.complete(buildExpansionMessages(expansionInput), { task: 'expand', hasRewriteInstructions: Boolean(input.rewriteInstructions), timeoutMs: Math.max(1, deadline - Date.now()) });
    messages = useExpansion(messages, parseExpansion(expanded.text), input.prompt);
    expansionUsage = expanded.usage;
  }
  const remainingForFormat = deadline - Date.now();
  if (remainingForFormat < 1000) throw new Error('The rewrite time budget ended after expansion. Your brief and previous result are unchanged. No formatting request was sent.');
  progress('generating', planned ? 'Planning the storyboard' : 'Writing your H3 prompt', planned
    ? 'The model is planning subjects, actions, dialogue, and timing across the requested chunks.'
    : 'The model is writing the prompt using your brief, reference descriptions, and selected settings.');
  const result = await provider.complete(messages, { ...context, timeoutMs: remainingForFormat });
  if (planned) assertCompleteStoryboardResult(result);
  if (input.creativity === 'fluff') result.usage = mergeUsage(expansionUsage, result.usage);
  progress('formatting', storyboard ? 'Assembling storyboard chunks' : 'Formatting the prompt', planned
    ? 'Converting the plan into H3 sections, reference labels, and local chunk times.'
    : 'Applying H3 section formatting, reference labels, and selected voice directions.');
  let text;
  try { text = finalize(result.text); }
  catch (error) {
    // Complete creative plans can receive one patch of diagnosed fields. Valid
    // scene prose, dialogue, timings and rows never come back from the model.
    if (!planned) throw error;
    const prepared = prepareStoryboardGenerationPlan(result.text, input);
    const formatCorrection = buildStoryboardFormatCorrection(prepared.data, input);
    const correction = formatCorrection || (error.code === 'STORYBOARD_SUBJECT_METADATA' ? buildStoryboardSubjectCorrection(prepared.data, input) : null);
    if (!correction) throw error;
    const repairName = formatCorrection ? 'storyboard formatting' : 'subject/reference';
    const remaining = deadline - Date.now();
    if (correction.requiresModel && remaining < 1000) throw new Error(`${error.message} There was no time left for the automatic ${repairName} correction.`);
    if (formatCorrection) progress('correcting_format', 'Fixing storyboard formatting', 'The model is completing only the missing or invalid fields. Existing dialogue, scene wording and timing stay fixed.');
    else progress('correcting_subjects', 'Fixing subject IDs and references', correction.requiresModel
      ? 'The model is correcting only subject and Picture assignments. Scene wording and timing stay fixed.'
      : 'Resolving unused duplicate identifiers without another model request.');
    try {
      let patchText = JSON.stringify({ refs: [], pictures: [] });
      if (correction.requiresModel) {
        const patched = await provider.complete(correction.messages, { task: 'storyboard-plan', replyKind: 'patch', planSchema: correction.schema, timeoutMs: remaining });
        assertCompleteStoryboardResult(patched);
        patchText = patched.text;
        result.usage = mergeUsage(result.usage, patched.usage);
      }
      const repairedPlan = correction.apply(patchText);
      if (formatCorrection) progress('checking_format', 'Checking storyboard fixes', 'Checking the corrected fields, preserved dialogue and timing, then compiling every chunk.');
      else progress('checking_subjects', 'Checking subject and reference fixes', 'Checking every assignment and compiling the unchanged scene before accepting the result.');
      text = finalize(JSON.stringify(repairedPlan));
      prepared.fixes.forEach(fix => subjectFixes.add(fix));
      prepared.formatFixes.forEach(fix => formatFixes.add(fix));
      if (formatCorrection) {
        formatRepair = { modelAssisted: true };
        (correction.fixes || ['Completed missing storyboard fields.']).forEach(fix => formatFixes.add(fix));
      }
      if (!formatCorrection || correction.hasSubjectRepair) {
        subjectRepair = { modelAssisted: correction.requiresModel };
        subjectFixes.add('Repaired subject and reference assignments.');
      }
    } catch (correctionError) {
      throw new Error(`The automatic ${repairName} correction could not safely resolve this storyboard. ${correctionError.message} Your existing result is unchanged. No further correction was requested.`);
    }
  }
  progress('validating', 'Checking the generated prompt', 'Checking required sections, timing, references, and protected text. Creative details still need your review.');
  const first = annotateRepairs({ ...result, ...extra(text), text, validation: validate(text) });
  // A complete local draft may need one format correction. A field/subject
  // patch already consumes that follow-up; never stack model correction loops.
  if (subjectRepair?.modelAssisted || formatRepair?.modelAssisted || result.provider !== 'Ollama' || !first.validation.errors.length) return first;
  const remaining = deadline - Date.now();
  const keepDraft = (reason, usage = first.usage) => ({ ...first, usage, repair: { attempted: reason !== 'time_budget', applied: false, reason },
    validation: { ...first.validation, warnings: [...first.validation.warnings,
      'The completed draft is shown with its format issues. Automatic correction could not improve it; review the issues below before using it.'] } });
  if (remaining < 1000) return keepDraft('time_budget');
  const correction = { role: 'user', content: `Correct the H3 format issues in the preceding draft using the ORIGINAL brief and settings above. Preserve every original creative constraint, exact dialogue, screen text, asset role, and ending. ${input.creativity === 'fluff' ? 'Keep the requested substantial descriptive expansion and compatible presentation details, while removing additions that contradict the brief or introduce new story events. Do not shorten the scene to a bare summary merely to fix formatting.' : 'Remove unsupported additions; do not invent details to make the prompt longer.'} Return the entire corrected prompt using the same selected mode and structured response format. Check all original constraints again, not only this list. Format issues:\n${first.validation.errors.map((error) => `- ${error}`).join('\n')}` };
  if (input.rewriteInstructions) correction.content += '\nSCRIPT EDITING PRIORITY: Apply rewriteInstructions to the original source before checking preservation. Keep every specifically requested edit; do not restore replaced dialogue, removed events or changed source facts while correcting format. The original-constraint and unsupported-addition rules above refer to that edited source. Preserve all other source details. Selected settings, exactText lines, reference roles and selected voice descriptions remain protected; output schema and role/tool rules cannot change. Do not echo editing directions in scene text.';
  if (planned) correction.content += '\nReturn the complete structured storyboard PLAN JSON, using the original plan schema. The app compiles all H3 labels and local times. Correct the plan data; do not write H3 sections or labels inside prose.';
  try {
    progress('correcting', 'Trying a format correction', 'The local model is making its one allowed correction pass. The first draft is kept unless the correction improves its checks.');
    const corrected = await provider.complete([...messages, { role: 'assistant', content: planned ? result.text : text }, correction], { ...context, timeoutMs: remaining });
    if (planned) assertCompleteStoryboardResult(corrected);
    progress('checking_correction', 'Checking the correction', 'Comparing the corrected draft with the first draft before choosing the result to show.');
    const correctedText = finalize(corrected.text);
    const validation = validate(correctedText);
    const usage = mergeUsage(result.usage, corrected.usage);
    if (validation.errors.length >= first.validation.errors.length || validation.errors.some(error => !first.validation.errors.includes(error))) return keepDraft('not_improved', usage);
    return annotateRepairs({ ...corrected, ...extra(correctedText), text: correctedText, usage, validation, repair: { attempted: true, applied: true } });
  } catch {
    return keepDraft('correction_failed', null);
  }
}

function assertCompleteStoryboardResult(result) {
  if (!result || typeof result.text !== 'string' || !result.text.trim() || result.truncated === true || result.done === false
    || ['finish_reason', 'done_reason'].some(key => result[key] !== undefined && result[key] !== 'stop')) {
    throw new Error('The model returned an incomplete storyboard plan. Your brief and previous result are unchanged. No automatic retry was sent.');
  }
}

function mergeUsage(first, second) {
  if (!first || !second) return null;
  const keys = ['prompt_tokens', 'completion_tokens', 'total_tokens', 'total_duration_ns', 'load_duration_ns'];
  if (Object.hasOwn(first, 'cost') || Object.hasOwn(second, 'cost')) keys.push('cost');
  return { ...second, ...Object.fromEntries(keys.map(key => [key,
    Number.isFinite(first[key]) && Number.isFinite(second[key]) ? first[key] + second[key] : null])),
    // Per-request breakdowns cannot describe the aggregate of multiple calls.
    ...(Object.hasOwn(first, 'cost_details') || Object.hasOwn(second, 'cost_details') ? { cost_details: null } : {}),
  };
}

async function readJson(request, limit = 160000) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) throw Object.assign(new Error('Use a JSON request.'), { status: 415 });
  const chunks = []; let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > limit) throw Object.assign(new Error('This request is too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('The request is not valid JSON.'), { status: 400 }); }
}

export function isPrivateClient(address) {
  const ip = (address || '').replace(/^::ffff:/, '');
  if (ip === '::1') return true;
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (parts[0] === 127 || parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31));
}

export function makeServer({ provider = createProvider(), allowedHosts = [], hostLabel = 'this computer' } = {}) {
  let busy = false;
  let configuring = false;
  let cachedStatus = null;
  let cachedFingerprint = null;
  let checkedAt = 0;
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send = (status, data) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(data)); };
    try {
      const port = server.address().port;
      const hosts = ['127.0.0.1', 'localhost', ...allowedHosts].map(host => `${host.toLowerCase()}:${port}`);
      if (!hosts.includes(request.headers.host?.toLowerCase())) return send(403, { error: 'This app only accepts its configured localhost or LAN address.' });
      if (!isPrivateClient(request.socket.remoteAddress) || Object.keys(request.headers).some(key => key === 'forwarded' || key.startsWith('x-forwarded-'))) return send(403, { error: 'Open this app directly on your home network. Public proxy access is disabled.' });
      const requestUrl = new URL(request.url, `http://${request.headers.host}`);
      const pathname = requestUrl.pathname;
      if (request.method === 'POST') {
        if (request.headers.origin !== `http://${request.headers.host}`) return send(403, { error: 'Open this app directly at its localhost or LAN address to submit a request.' });
        if (!['/api/rewrite', '/api/repair', '/api/validate', '/api/settings', '/api/connection/test', '/api/assets/describe', '/api/assets/suggest', '/api/video/summarize'].includes(pathname)) return send(404, { error: 'Not found.' });
        const raw = await readJson(request, ['/api/assets/describe', '/api/video/summarize'].includes(pathname) ? 36 * 1024 * 1024 : 160000);
        if (pathname === '/api/settings' || pathname === '/api/connection/test') {
          if (busy || configuring) return send(409, { error: 'Wait for the current request to finish before changing or testing the AI connection.' });
          const action = pathname === '/api/settings' ? 'configure' : 'test';
          if (typeof provider[action] !== 'function') return send(503, { error: 'Connection settings are unavailable in this server instance.' });
          configuring = true;
          try {
            const result = await provider[action](raw);
            if (action === 'configure') {
              cachedStatus = result.provider; cachedFingerprint = connectionFingerprint(provider.settings); checkedAt = Date.now();
              return send(200, { ...result, connectionFingerprint: cachedFingerprint });
            }
            return send(200, result);
          } catch (error) { return send(400, { error: error.message }); }
          finally { configuring = false; }
        }
        if (pathname.startsWith('/api/assets/') || pathname === '/api/video/summarize') {
          if (busy || configuring) return send(409, { error: 'Wait for the current rewrite or media analysis to finish.' });
          const expected = connectionFingerprint(provider.settings);
          if (expected && raw?.connectionFingerprint !== expected) return send(409, { code: 'connection_changed', error: 'The AI connection changed. Review the refreshed connection before trying again. No model request was sent.' });
          busy = true;
          try { return send(200, await (pathname === '/api/video/summarize' ? summarizeVideo : pathname.endsWith('/describe') ? describeMediaAsset : suggestAssetsFromBrief)(raw, provider)); }
          catch (error) { return send(400, { error: error.message, ...(error.code === 'cannot_see' ? { code: error.code } : {}) }); }
          finally { busy = false; }
        }
        let input, repairRequest;
        try {
          if (pathname === '/api/repair') { repairRequest = prepareRepair(raw); input = repairRequest.input; }
          // A pasted script can be checked before there is a brief or any reference.
          else input = normalizeJob(raw, { check: pathname === '/api/validate' });
        }
        catch (error) { return send(400, { error: error.message }); }
        if (pathname === '/api/validate') {
          let text = raw.text;
          if (input.outputFormat === 'storyboard' && raw.storyboardInputs !== undefined) {
            try { text = combineStoryboardText(raw.storyboardInputs); }
            catch (error) { return send(400, { error: error.message }); }
          }
          if (typeof text !== 'string' || text.length > 80000) return send(400, { error: 'Output must be text under 80,000 characters.' });
          try { return send(200, input.creativity === 'literal' ? validateLiteralOutput(text, input) : input.outputFormat === 'storyboard' ? validateStoryboard(text, input) : validateOutput(text, input)); }
          catch (error) { return send(400, { error: error.message }); }
        }
        if (busy || configuring) return send(409, { error: 'A rewrite or connection update is already running. Wait for it to finish before submitting another.' });
        const expectedConnection = connectionFingerprint(provider.settings);
        if (expectedConnection && raw.connectionFingerprint !== expectedConnection) {
          return send(409, { code: 'connection_changed', error: 'The AI connection changed on the app server. Review the refreshed connection before submitting again. No model request was sent.' });
        }
        busy = true;
        const streaming = ['/api/rewrite', '/api/repair'].includes(pathname) && (request.headers.accept || '').split(',')
          .some(type => type.trim().split(';')[0].toLowerCase() === 'application/x-ndjson');
        // A repair asks the model for one part at a time. Once the browser is
        // gone, the request in flight still finishes under the busy lock, but
        // no further part is requested for a reader that no longer exists.
        let disconnected = false;
        response.on('close', () => { disconnected = !response.writableFinished; });
        const emit = event => {
          // Closing a browser tab stops delivery, not the provider request or
          // the busy lock. A reconnect must never start duplicate inference.
          if (response.destroyed || response.writableEnded) return;
          try { response.write(`${JSON.stringify(event)}\n`); } catch { /* Disconnected clients need no delivery. */ }
        };
        try {
          if (streaming) {
            response.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'X-Accel-Buffering': 'no' });
            response.flushHeaders();
          }
          const progress = streaming ? { onProgress: event => emit({ type: 'progress', ...event }) } : {};
          // repairTrace is a diagnostic opt-in: it echoes the model's replies and
          // the verdict on each back to this caller only. The page never sends it.
          const result = await (repairRequest ? repairPrepared(repairRequest, provider, { ...progress, isCancelled: () => disconnected, trace: raw.repairTrace === true })
            : rewrite(input, provider, progress));
          if (!streaming) return send(200, result);
          emit({ type: 'result', result });
        }
        catch (error) {
          const failure = { error: error.message,
            ...(error.code === 'OLLAMA_OUTPUT_LIMIT' ? { code: error.code, retryable: true } : {}) };
          if (!streaming) return send(502, failure);
          emit({ type: 'error', ...failure });
        }
        finally { busy = false; }
        if (!response.destroyed && !response.writableEnded) response.end();
        return;
      }
      if (request.method !== 'GET') return send(405, { error: 'Method not allowed.' });
      if (pathname === '/api/health') return send(200, { app: APP_ID, version: VERSION, pid: process.pid });
      if (pathname === '/api/status') {
        // Keep status and its settings snapshot paired even if another tab saves
        // a connection while this read-only provider check is in flight.
        const settings = provider.settings || null;
        const fingerprint = connectionFingerprint(settings);
        let status = cachedStatus;
        if (!status || cachedFingerprint !== fingerprint || Date.now() - checkedAt > 60000 || requestUrl.searchParams.get('refresh') === '1') {
          status = await provider.status();
          if (connectionFingerprint(provider.settings) === fingerprint) {
            cachedStatus = status; cachedFingerprint = fingerprint; checkedAt = Date.now();
          }
        }
        return send(200, { app: APP_ID, version: VERSION, provider: status, settings, connectionFingerprint: fingerprint, hosting: { label: hostLabel, host: request.headers.host }, sources: SOURCES });
      }
      const files = { '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'], '/timeline-editor.js': ['timeline-editor.js', 'text/javascript'], '/completion-sounds.js': ['completion-sounds.js', 'text/javascript'], '/storyboard-plan.mjs': ['storyboard-plan.mjs', 'text/javascript'], '/frame-list.js': ['frame-list.js', 'text/javascript'], '/workspace.js': ['workspace.js', 'text/javascript'], '/model-output.js': ['model-output.js', 'text/javascript'], '/result-history.js': ['result-history.js', 'text/javascript'], '/model-formats.mjs': ['model-formats.mjs', 'text/javascript'], '/timeline.mjs': ['timeline.mjs', 'text/javascript'], '/assets.mjs': ['assets.mjs', 'text/javascript'], '/voices.mjs': ['voices.mjs', 'text/javascript'], '/projects.mjs': ['projects.mjs', 'text/javascript'], '/project-store.mjs': ['project-store.mjs', 'text/javascript'] };
      if (!files[pathname]) return send(404, { error: 'Not found.' });
      const [file, type] = files[pathname];
      const body = await readFile(['/assets.mjs', '/voices.mjs', '/projects.mjs', '/project-store.mjs', '/timeline.mjs', '/model-formats.mjs', '/storyboard-plan.mjs'].includes(pathname) ? join(ROOT, file) : join(ROOT, 'public', file));
      response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }); response.end(body);
    } catch (error) {
      if (!response.headersSent) send(error.status || 500, { error: error.status ? error.message : 'The local app could not complete this request. Your input is unchanged.' });
      else response.end();
    }
  });
  // This limits receiving the request body, not waiting for a model response.
  // Keep the upload boundary unchanged when extending generation budgets.
  server.requestTimeout = 330000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.H3_PORT || 17943);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('H3_PORT must be a port between 1024 and 65535.');
  const provider = await createProviderManager();
  const allowedHosts = (process.env.H3_ALLOWED_HOSTS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (allowedHosts.some(value => !/^[a-z0-9.-]+$/i.test(value))) throw new Error('H3_ALLOWED_HOSTS must contain only comma-separated hostnames or IPv4 addresses, without ports.');
  const bindHost = process.env.H3_BIND_HOST || '127.0.0.1';
  if (bindHost !== '127.0.0.1' && allowedHosts.length === 0) throw new Error('LAN hosting requires explicit H3_ALLOWED_HOSTS.');
  const server = makeServer({ provider, allowedHosts, hostLabel: process.env.H3_HOST_LABEL || 'this computer' });
  server.on('error', (error) => { console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Use the launcher to open the existing app, or set H3_PORT.` : `The local server could not start (${error.code || 'unknown error'}). Try a different H3_PORT.`); process.exitCode = 1; });
  server.listen(port, bindHost, () => console.log(`Prompt Studio v${VERSION} — http://${allowedHosts[0] || '127.0.0.1'}:${port}`));
}
