import { normalizeInput, buildMessages, validateOutput, rewriteInstructionRules, REWRITE_PRESERVATION_SCOPE, maskQuotedTiming } from './prompting.mjs';
import { checkCharacterVoices } from './voices.mjs';

export const STORYBOARD_FIELDS = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
const FPS = 24;
const OVERLAP = 22;

// Match Python round() in the installed Director, including half-to-even ties.
function roundEven(value) {
  const floor = Math.floor(value);
  return value - floor === 0.5 ? floor + floor % 2 : Math.round(value);
}

export function storyboardPlan(options = {}) {
  const secondsPerChunk = options.secondsPerChunk ?? 10;
  const chunkCount = options.chunkCount ?? 4;
  if (typeof secondsPerChunk !== 'number' || !Number.isFinite(secondsPerChunk) || secondsPerChunk <= 0 || secondsPerChunk > 15) throw new Error('Seconds per chunk must be greater than 0 and at most 15.');
  if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > 8) throw new Error('Choose 1 through 8 storyboard chunks.');
  const frames = Math.max(39, Math.min(362, 17 * Math.ceil((roundEven(secondsPerChunk * FPS) - 5) / 17) + 5));
  const chunks = Array.from({ length: chunkCount }, (_, i) => {
    const sampleStartFrame = i * (frames - OVERLAP);
    const startFrame = sampleStartFrame + (i ? OVERLAP : 0);
    return { index: i + 1, sampleStartFrame, startFrame, endFrame: sampleStartFrame + frames,
      globalStart: startFrame / FPS, globalEnd: (sampleStartFrame + frames) / FPS,
      localStart: (i ? OVERLAP : 0) / FPS, localEnd: frames / FPS };
  });
  return { secondsPerChunk, chunkCount, frames, fps: FPS, overlap: OVERLAP, totalFrames: chunks.at(-1).endFrame,
    duration: chunks.at(-1).globalEnd, chunks };
}

export function normalizeJob(raw) {
  if (raw?.outputFormat !== undefined && !['h3', 'storyboard'].includes(raw.outputFormat)) throw new Error('Choose H3 prompt or ComfyUI Storyboard Director output.');
  if (raw?.outputFormat !== 'storyboard') return normalizeInput(raw);
  if (raw.storyboard !== undefined && (!raw.storyboard || typeof raw.storyboard !== 'object' || Array.isArray(raw.storyboard))) throw new Error('Storyboard settings must contain secondsPerChunk and chunkCount.');
  const plan = storyboardPlan(raw.storyboard);
  const input = normalizeInput({ ...raw, mode: 'reference', duration: plan.frames / FPS });
  if (input.assets?.some(a => a.type !== 'picture') || /<(?:Audio|Video)\s+\d+>|\b(?:Audio|Video)\s*\d+\s*:/i.test(input.referenceNotes)) throw new Error('This storyboard preset connects global Picture references. Use picture assets here; audio/video references require separate connections in ComfyUI.');
  if ((input.assets?.length ?? new Set([...input.referenceNotes.matchAll(/(?:Picture|Image)\s*(\d+)/gi)].map(m => Number(m[1]))).size) > 9 || /(?:Picture|Image)\s*(?:[1-9]\d+)/i.test(input.referenceNotes)) throw new Error('This storyboard workflow supports at most 9 global picture references.');
  return { ...input, outputFormat: 'storyboard', storyboard: { secondsPerChunk: plan.secondsPerChunk, chunkCount: plan.chunkCount } };
}

export function storyboardReport(input, { combined = false } = {}) {
  const plan = storyboardPlan(input.storyboard);
  return [`Set seconds_per_chunk = ${plan.secondsPerChunk} and chunk_count = ${plan.chunkCount}.`,
    combined
      ? 'This CLI export is combined. Paste it into H3 Storyboard Director → script and leave shared_continuity empty; shared facts are already in [shared].'
      : 'Paste the shared_continuity output into H3 Storyboard Director → shared_continuity, and the separate script output into → script. Do not add [shared] to either field.',
    'Shared continuity contains only persistent identity, setting and visual style for every chunk. The [chunk N] sections each contain their own H3 prompt, actions, dialogue and local timing cues.',
    `${plan.frames} sampled frames per chunk at 24 fps. Finished video: ${plan.duration.toFixed(3)} seconds (${plan.totalFrames} frames). Later chunks trim 22 overlap frames.`,
    ...plan.chunks.map(c => `Chunk ${c.index}: final video ${c.globalStart.toFixed(3)}–${c.globalEnd.toFixed(3)}s; new action uses local ${c.localStart.toFixed(3)}–${c.localEnd.toFixed(3)}s.`),
    'Prompt cues are local to each sampled chunk. For a finished-video time, subtract that chunk’s sample start (not its delivered start). Text times guide the model; they do not guarantee frame-exact actions.',
    'Keep global Picture assets in the same numbered workflow slots. Storyboard Image anchors are separate; this script does not wire images or run ComfyUI.'].join('\n');
}

export function buildStoryboardMessages(input) {
  const plan = storyboardPlan(input.storyboard);
  const messages = buildMessages({ ...input, timing: 'cued' });
  if (input.characterVoices?.length) messages[0].content += '\n\nSTORYBOARD CHARACTER VOICES\nKeep each selected character voice and its global speaker ID consistent across all chunks. Persistent voice traits may be included in shared continuity, but repeat the exact selected description beside the named speaker at their first vocal appearance in EACH chunk where they vocalize. Preserve the same matching Subject definition across chunks. Do not require a silent or absent character to speak, repeat dialogue, or reset speaker IDs at a chunk boundary. A voice description only in shared continuity or subject_definitions does not replace its placement in that chunk\'s detailed_description.';
  messages[0].content += `\n\nSTORYBOARD DIRECTOR OUTPUT OVERRIDE\nThe target is MiniMax H3 Storyboard Long Reference to Video - Turbo 4-Step v1.0.0, using H3 Storyboard Director 1.0.0. The whole story is ${plan.duration.toFixed(6)} seconds, not one clip. Divide the requested action into exactly ${plan.chunkCount} sequential chunks. Do NOT repeat the whole story in every chunk. Keep the requested order, all supplied times, dialogue, outcomes and exclusions. Do not put future events or the whole plot into shared continuity.\nReturn a plain script with [shared] followed by persistent identity/style/setting facts only, then [chunk 1] through [chunk ${plan.chunkCount}] on their own lines. Each chunk contains its own complete six-field full-reference H3 prompt. A later transport override may request equivalent JSON. Never put chunk headings inside a field. Shared prose must not contain field headers, dialogue, action beats or timestamps. Each chunk is independently conditioned; retain the SAME Subject/Picture/speaker IDs and exact reference ownership across chunks. Use the same definition text for a recurring Subject. Only apply references actually visible in that chunk. Reference pictures are global identity/appearance assets, NOT first/last frames. Do not invent Video or Audio assets for the generated previous clip.\nEach chunk starts with its current scene/pose and ends in a state the next chunk can continue. Don't replay earlier actions. A chunk boundary is NOT a camera cut: keep continuous camera/pose/motion unless the brief explicitly requests a cut. Restart shot numbering at [Shot 1] in each chunk; the opening composition has no timestamp. Keep global story times OUT of the final prose; use local sampled-clip event cues after the opening composition. Preserve explicitly timed events by converting global time g to local g - sampleStartFrame/24. Never schedule a new event in a continuation's discarded local 0–${(OVERLAP / FPS).toFixed(6)} seconds. Ranges spanning a join must be split into their appropriate continuous phases, without duplicating the event onset. Later cuts also use local times. The final state must be reached in the last delivered chunk.\nUse 'At 2.000 seconds, ...' or 'From 2.000 to 3.000 seconds, ...' for within-shot event cues. Put these only in detailed_description after its style/opening composition. Apply timing cues for storyboard output even when natural timing was selected for ordinary H3 prompts. Keep exact words in their correct chunk only; do not repeat dialogue in every chunk. If the supplied timing cannot fit the actual finished duration, flag that conflict rather than move or omit the event. Keep each chunk concise enough to finish the entire response; never invent detail to reach 350 words.\nThe application-calculated frame plan is authoritative:\n${JSON.stringify(plan)}\nPlain-script output uses only [shared] and [chunk N] top-level headings. Do not emit global [at ...] sections because this format keeps each chunk's events INSIDE its detailed_description field. Do not include a timing report, copy instructions or settings in the script.`;
  messages[0].content += `\n\nCOMPLETE ACTION TIMING FOR EVERY CHUNK\nWhen the brief omits time cues, estimate when EVERY requested action happens across the whole ${plan.duration.toFixed(6)}-second finished story, then assign each event to its appropriate chunk. When only some times are supplied, keep those fixed and estimate only the missing times. Never squeeze the whole story into chunk 1 or repeat it to fill later chunks. Give each successive action its own explicit local start/end seconds or instantaneous onset in that chunk's detailed_description, using three decimals for estimates and retaining supplied precision when converting explicit times. Do not use one broad interval for several sequential actions. Include timing for reactions, spoken lines, requested camera changes and synchronized sounds too. Cover the sequence through its ending with natural pacing; time a sustained action or final hold without inventing extra events. Static composition/appearance prose needs no separate cue. For actions continuing across a join, time only the continuing phase in the next chunk's usable local window, preserving pose and motion rather than restarting the action. Apply the calculated localStart/localEnd bounds for EVERY chunk, including estimated cues; do not put new action into trimmed overlap. Check that every requested event has a cue before returning the script. Guessed seconds are editable scheduling choices, never claims of observed media timing.`;
  if (input.creativity === 'fluff') messages[0].content += '\n\nFLUFF UP FOR STORYBOARD\nExpand the visual description of each chunk individually. Aim for roughly 100–180 words in each detailed_description when constraints allow, instead of the single-clip word target. Keep all chunks within the response budget. Add concrete composition, lighting, texture, atmosphere and mechanics of the already requested action; do not repeat the whole story, introduce extra events, extend its duration or put expansion into shared continuity. Shared continuity remains brief persistent facts, and local event cues, source ownership, exact words and final outcome remain binding.';
  messages[1].content = JSON.stringify({ ...input, timing: 'cued', duration: plan.duration, storyboardPlan: plan });
  messages[0].content += rewriteInstructionRules(input);
  return messages;
}

export function storyboardTransport(chunkCount, descriptions = {}, options = {}) {
  const properties = { shared_continuity: { type: 'string', description: 'Persistent identity, setting and style only. No action timeline, dialogue, timestamps or H3 field headers.' } };
  const plan = storyboardPlan({ ...options, chunkCount });
  for (const c of plan.chunks) {
    const sections = Object.fromEntries(STORYBOARD_FIELDS.map(key => [key, { type: 'string', minLength: 1, description: descriptions[key] || key }]));
    sections.detailed_description.description += ` This chunk covers ONLY final-video ${c.globalStart.toFixed(6)} to ${c.globalEnd.toFixed(6)} seconds. Do not copy the whole brief. Include only events occurring here. Convert each global time to local by subtracting ${(c.sampleStartFrame / FPS).toFixed(6)}. New events use local ${c.localStart.toFixed(3)} through ${c.localEnd.toFixed(3)} seconds. Start with style, then [Shot 1] composition and <Subject N> labels, then local event cues. EVERY distinct action needs its own explicit local seconds: 'From X.XXX to Y.YYY seconds, ...' or 'At X.XXX seconds, ...'. Estimate missing times even when the brief contains no time cues; preserve supplied times after local conversion. Separate sequential actions, allow explicitly simultaneous actions to share a range, and continue earlier motion without replaying it. Include the final state or ongoing hold through this chunk's end. Complete silence means no audible events.`;
    if (options.hasRewriteInstructions) sections.detailed_description.description += ' ' + REWRITE_PRESERVATION_SCOPE;
    properties[`chunk_${c.index}`] = { type: 'object', properties: sections, required: STORYBOARD_FIELDS, additionalProperties: false };
  }
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

export function serializeStoryboardReply(text, count) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Ollama returned incomplete or invalid storyboard JSON. Your existing result is unchanged.'); }
  const keys = ['shared_continuity', ...Array.from({ length: count }, (_, i) => `chunk_${i + 1}`)];
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== keys.length || keys.some(k => !Object.hasOwn(data, k)) || typeof data.shared_continuity !== 'string') throw new Error('Ollama returned missing or extra storyboard sections. Your existing result is unchanged.');
  const heading = /^\s*\[(?:chunk\b|shared\b|at\b|\d)/im;
  if (heading.test(data.shared_continuity)) throw new Error('Ollama placed storyboard headings inside shared continuity. Your existing result is unchanged.');
  const script = [`[shared]\n${data.shared_continuity.trim()}`];
  for (let i = 1; i <= count; i++) {
    const chunk = data[`chunk_${i}`];
    if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk) || Object.keys(chunk).length !== STORYBOARD_FIELDS.length || STORYBOARD_FIELDS.some(k => typeof chunk[k] !== 'string' || !chunk[k].trim() || heading.test(chunk[k]))) throw new Error(`Ollama returned incomplete or malformed sections in chunk ${i}. Your existing result is unchanged.`);
    script.push(`[chunk ${i}]\n${STORYBOARD_FIELDS.map(k => `${k}:\n${chunk[k].trim()}`).join('\n\n')}`);
  }
  const result = script.join('\n\n');
  if (result.length > 80000) throw new Error('The storyboard is too long. Use fewer chunks or a shorter brief.');
  return result;
}

// Keep the combined representation for providers, validation and legacy exports.
// Only extract a leading canonical shared section; leave malformed sections
// visible so existing validation can report them instead of dropping content.
export function splitStoryboardText(text) {
  if (typeof text !== 'string') throw new Error('Storyboard output must be text.');
  const value = text.replace(/\r\n?/g, '\n').trim();
  const heading = value.match(/^\[shared\][ \t]*(?:\n|$)/);
  if (!heading) return { shared_continuity: '', script: value };
  const rest = value.slice(heading[0].length);
  const boundary = rest.search(/^[ \t]*\[(?:chunk\b|shared\b|at\b|\d)[^\n]*$/im);
  return {
    shared_continuity: (boundary < 0 ? rest : rest.slice(0, boundary)).trim(),
    script: boundary < 0 ? '' : rest.slice(boundary).trim(),
  };
}

export function combineStoryboardText(parts) {
  if (!parts || typeof parts !== 'object' || Array.isArray(parts) || typeof parts.shared_continuity !== 'string' || typeof parts.script !== 'string') throw new Error('Storyboard shared_continuity and script must both be text.');
  const shared = parts.shared_continuity.replace(/\r\n?/g, '\n').trim();
  const script = parts.script.replace(/\r\n?/g, '\n').trim();
  if (/^[ \t]*\[(?:chunk\b|shared\b|at\b|\d)[^\n]*$/im.test(shared)) throw new Error('shared_continuity must contain persistent prose only, without [shared], [chunk N] or timeline headings. Put chunk actions in script.');
  if (/^[ \t]*\[shared\b[^\n]*$/im.test(script)) throw new Error('Move the [shared] section from script into shared_continuity, without its heading, to avoid repeating shared facts.');
  const text = `[shared]\n${shared}\n\n${script}`.trim();
  if (text.length > 80000) throw new Error('The storyboard is too long. Use fewer chunks or a shorter brief.');
  return text;
}

export function validateStoryboard(text, input) {
  const errors = [], warnings = [], reviewNotes = [];
  const plan = storyboardPlan(input.storyboard);
  const value = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : '';
  const headings = [...value.matchAll(/^\[(shared|chunk ([1-8]))\]\s*$/gm)];
  if (headings.map(m => m[1]).join('|') !== ['shared', ...plan.chunks.map(c => `chunk ${c.index}`)].join('|') || value.slice(0, headings[0]?.index).trim()) errors.push('Use [shared] once, then exactly the selected [chunk 1] through [chunk N] sections in order.');
  const shared = headings[0]?.[1] === 'shared' ? value.slice(headings[0].index + headings[0][0].length, headings[1]?.index).trim() : '';
  if (STORYBOARD_FIELDS.some(f => new RegExp(`^${f}:`, 'm').test(shared))) errors.push('Shared continuity must contain persistent prose only, not H3 field headers.');
  if (/<d>/.test(shared) || /\b(?:At|From) \d+(?:\.\d+)? seconds?\b/.test(maskQuotedTiming(shared))) errors.push('Move dialogue and timed events out of [shared] into their individual chunks.');
  const chunkTexts = [];
  const narratives = [], allDefinitions = [];
  const definitions = new Map();
  for (const c of plan.chunks) {
    const index = headings.findIndex(m => m[1] === `chunk ${c.index}`);
    if (index < 0) continue;
    const body = value.slice(headings[index].index + headings[index][0].length, headings[index + 1]?.index).trim();
    chunkTexts.push(body);
    const perChunk = validateOutput(body, { ...input, prompt: input.prompt.replace(/<d>[\s\S]*?<\/d>/g, ''), exactText: '', duration: plan.frames / FPS, timing: 'cued' });
    errors.push(...perChunk.errors.map(e => `Chunk ${c.index}: ${e}`));
    warnings.push(...perChunk.warnings.filter(w => !/350–500|^Voice preset for /.test(w)).map(w => `Chunk ${c.index}: ${w}`));
    reviewNotes.push(...perChunk.reviewNotes);
    const desc = body.match(/(?:^|\n)detailed_description:\s*([\s\S]*?)(?=\noverall_soundscape:|$)/)?.[1] ?? '';
    narratives.push(desc);
    const unquoted = maskQuotedTiming(desc);
    if (c.index > 1) {
      for (const time of unquoted.matchAll(/\b(?:At|From)\s+(\d+(?:\.\d+)?)(?:\s+to\s+\d+(?:\.\d+)?)?\s+seconds?\b/gi)) {
        // Three-decimal seconds may round down by less than one millisecond.
        if (Number(time[1]) + 0.0005 < c.localStart) errors.push(`Chunk ${c.index}: a new action starts in the discarded overlap; use local times at or after ${c.localStart.toFixed(3)} seconds.`);
      }
    }
    const defs = body.match(/(?:^|\n)subject_definitions:\s*([\s\S]*?)(?=\nsummary:|$)/)?.[1] ?? '';
    allDefinitions.push(defs);
    for (const d of defs.matchAll(/^<(Subject \d+)>\s*([^\n]+)/gm)) {
      const definition = d[2].trim();
      if (definitions.has(d[1]) && definitions.get(d[1]) !== definition) warnings.push(`<${d[1]}> has different definition wording across chunks. Check that identity and source ownership remain unchanged.`);
      else definitions.set(d[1], definition);
    }
  }
  for (const match of value.matchAll(/^\s*\[(?:at\b|\d|chunk\b|shared\b)[^\n]*$/gmi)) {
    if (!/^\[(?:shared|chunk [1-8])\]$/.test(match[0].trim())) errors.push('Use only [shared] and [chunk N] top-level headings in this export. Keep local event times inside detailed_description.');
  }
  const all = chunkTexts.join('\n');
  const voiceCheck = checkCharacterVoices(narratives.join('\n'), allDefinitions.join('\n'), input.characterVoices ?? [], {
    silent: input.audio === 'silent' || !input.rewriteInstructions && /\b(?:complete|total|absolute) silence\b|\b(?:completely|entirely|fully) silent\b|\bsilent video\b|\bno audio\b/i.test(input.prompt),
  });
  // Missing per-chunk descriptions are already checked above; this catches IDs
  // changing or being reassigned across independently conditioned chunks.
  errors.push(...voiceCheck.errors.filter(e => /multiple speaker IDs|assigned to more than one/.test(e)));
  warnings.push(...voiceCheck.warnings);
  reviewNotes.push(...voiceCheck.reviewNotes);
  for (const line of input.exactText.split('\n').map(s => s.trim()).filter(Boolean)) {
    if (!all.includes(line)) errors.push(`Required exact text is missing or changed across the storyboard: ${JSON.stringify(line)}.`);
  }
  for (const match of input.prompt.matchAll(/<d>\[[^\]]+\]\s*([\s\S]*?)<\/d>/g)) {
    const line = match[1].trim();
    if (line && !all.includes(line)) (input.rewriteInstructions ? warnings : errors).push(input.rewriteInstructions
      ? `Original dialogue is missing or changed across the storyboard: ${JSON.stringify(line)}. Review this against the script editing instructions; Exact text remains required.`
      : `Required exact text is missing or changed across the storyboard: ${JSON.stringify(line)}.`);
  }
  reviewNotes.push('Review chunk-to-chunk pose, camera and audio continuity, placement of explicit story times, and shared facts. Format checks cannot prove semantic fidelity or exact action timing.');
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)], reviewNotes: [...new Set(reviewNotes)], wordCount: value ? value.split(/\s+/).length : 0, charCount: value.length };
}
