import { normalizeJob, storyboardPlan, STORYBOARD_FIELDS, validateStoryboard } from './storyboard.mjs';
import { finalizeOutput, maskQuotedTiming, validateOutput } from './prompting.mjs';
import { numberAssets } from './assets.mjs';
import { scanStoryboardSourceTimes } from './storyboard-source-timing.mjs';

// Scene wording is never returned by the model. It only assigns source IDs to
// time windows and supplies the surrounding H3 metadata.
const STYLE = 'The visual style follows the supplied description.';
const SOUND_POLICY = 'Use only sounds and dialogue explicitly described in the scene text or supplied audio references; add no other sounds.';
const MUSIC_POLICY = 'Use only music explicitly requested in the scene text or supplied audio references; otherwise no music.';
const SPEECH_VERB = '(?:says?|said|asks?|asked|repl(?:y|ies|ied)|answers?|answered|whispers?|whispered|shouts?|shouted|yells?|yelled|sings?|sang|narrates?|narrated|exclaims?|exclaimed|announces?|announced)';
const CHARACTER_NAME = '[\\p{L}][\\p{L}\\p{N}_-]*(?:\\s+[\\p{L}][\\p{L}\\p{N}_-]*){0,3}';
const NON_SPEAKER = /\b(?:screen|sign|display|caption|subtitle|title|label|text|poster|billboard|lettering|soundscape|music|camera)\b/i;
const BASE_FIELDS = ['integrated_multimodal_description', 'overall_soundscape', 'non_diegetic_music'];
const RESERVED = /\[(?:Shot\s+\d+|chunk\s+\d+|shared)\]|<(?:\/?d\b|Subject\b|Picture\b|Audio\b|Video\b|scenetrans\b|cutoff\b)|\(S\d+\)|^(?:integrated_multimodal_description|subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music):/im;
const EPSILON = 1e-7;
const fail = message => { throw new Error(`Literal formatting: ${message} Your brief and previous result are unchanged.`); };
const number = value => String(Number(value.toFixed(9)));
const equal = (left, right) => Math.abs(left - right) <= EPSILON;
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const array = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
const proseSchema = (maxLength = 2500) => ({ type: 'string', maxLength });

function quotationSpans(source) {
  const result = [];
  for (let index = 0; index < source.length; index++) {
    const quote = source[index], before = source[index - 1] ?? '';
    if (before === '\\' || !(quote === '"' || quote === '“' || quote === '‘' || quote === "'" && !/[\p{L}\p{N}]/u.test(before))) continue;
    const closing = quote === '“' ? '”' : quote === '‘' ? '’' : quote;
    let end = index + 1;
    for (; end < source.length; end++) {
      if (source[end] !== closing || source[end - 1] === '\\') continue;
      if ((closing === "'" || closing === '’') && /[\p{L}\p{N}]/u.test(source[end - 1]) && /[\p{L}\p{N}]/u.test(source[end + 1] ?? '')) continue;
      break;
    }
    result.push({ quoteStart: index, start: index + 1, end, quoteEnd: Math.min(source.length, end + 1), closed: end < source.length });
    index = end;
  }
  return result;
}

function trailingSpeaker(source) {
  const name = source.match(new RegExp(`^[\\s,]*(${CHARACTER_NAME})\\s+${SPEECH_VERB}\\b`, 'iu'))?.[1];
  return name && !NON_SPEAKER.test(name) ? name : null;
}

// Classify only explicit quoted speech. Unquoted narration and visible text
// cannot become dialogue merely because the model selects their offsets.
function spokenQuotationSpans(source) {
  const quotations = quotationSpans(source), masked = source.split('');
  for (const quote of quotations) for (let at = quote.quoteStart; at < quote.quoteEnd; at++) masked[at] = ' ';
  const mask = masked.join(''), spoken = [];
  for (const quote of quotations) {
    const before = mask.slice(0, quote.quoteStart).match(/[^.!?;\n]*$/)?.[0] ?? '';
    const colonName = before.match(new RegExp(`^\\s*(${CHARACTER_NAME})\\s*:\\s*$`, 'u'))?.[1];
    const speech = new RegExp(`\\b${SPEECH_VERB}\\b`, 'i').test(before)
      || /\b(?:voiceover|narration|dialogue)\s*[:,-]?\s*$/i.test(before)
      || Boolean(colonName && !NON_SPEAKER.test(colonName)) || Boolean(trailingSpeaker(mask.slice(quote.quoteEnd)));
    const visible = /\b(?:screen|sign|display|caption|subtitle|title|label|text|poster|billboard|lettering)\b[^.!?;\n]*\b(?:reads?|says?|shows?|displays?|spells?)\b/i.test(before);
    const negated = /\b(?:never|not|without|doesn['’]t|don['’]t)\b[^.!?;\n]*\b(?:say|says|speak|speaks|sing|sings)\b/i.test(before);
    if (!speech || visible || negated) continue;
    if (!quote.closed) fail('Close the quotation marks around spoken words before literal formatting.');
    if (source.slice(quote.start, quote.end).trim()) spoken.push({ start: quote.start, end: quote.end });
  }
  return spoken;
}

/** Contiguous source slices: quotes stay whole and no source character is lost. */
export function literalSourceUnits(source) {
  if (typeof source !== 'string' || !source.trim() || source.length > 16000 || source.includes('\0')) fail('Use a nonempty brief of at most 16,000 characters.');
  if (RESERVED.test(source) || /```|~~~/.test(source)) fail('Use plain scene prose in this mode, without existing H3 fields, reference/speaker tags, Shot/chunk headings or code fences. Those cannot be safely distinguished from added formatting.');
  const masked = source.split(''), quoteEnds = new Set(), ends = [];
  for (const quote of quotationSpans(source)) {
    if (quote.closed && /[.!?]/.test(source[quote.end - 1]) && (quote.quoteEnd === source.length || /\s/.test(source[quote.quoteEnd]))
      && !trailingSpeaker(source.slice(quote.quoteEnd))) quoteEnds.add(quote.quoteEnd);
    for (let at = quote.quoteStart; at < quote.quoteEnd; at++) masked[at] = ' ';
  }
  const mask = masked.join('');
  for (let i = 0; i < source.length; i++) {
    // Punctuation inside a quotation is masked; its closing quote can still
    // finish a sentence. Abbreviations and decimal points do not split it.
    let end = -1;
    if (/[.!?]/.test(mask[i]) && (i === mask.length - 1 || /\s/.test(mask[i + 1]))) {
      const word = mask.slice(0, i).match(/([\p{L}.]+)$/u)?.[1] ?? '';
      if (!(mask[i] === '.' && (/^(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)$/i.test(word) || /^[A-Z]$/.test(word)))) end = i + 1;
    }
    if (quoteEnds.has(i + 1)) end = i + 1;
    if (mask[i] === '\n' && /^\s*\n/.test(mask.slice(i + 1))) end = i + 1;
    if (end >= 0) {
      while (end < source.length && /\s/.test(source[end])) end++;
      if (end > (ends.at(-1) ?? 0)) ends.push(end);
      i = end - 1;
    }
  }
  if (ends.at(-1) !== source.length) ends.push(source.length);
  const units = [];
  let start = 0;
  for (const end of ends) {
    if (source.slice(start, end).trim()) { units.push({ id: units.length + 1, start, end, text: source.slice(start, end) }); start = end; }
  }
  if (start < source.length && units.length) { units.at(-1).end = source.length; units.at(-1).text = source.slice(units.at(-1).start); }
  if (units.length > 256) fail('Use at most 256 source sentences or paragraphs.');
  if (units.map(unit => unit.text).join('') !== source) fail('The brief could not be divided without changing its text.');
  return units;
}

function sourceLabels(input) {
  return input.assets ? numberAssets(input.assets).map(asset => asset.label)
    : [...new Set([...input.referenceNotes.matchAll(/\b(Picture|Image|Video|Audio)\s*([1-9]\d*)\b/gi)].map(match => `${/^image$/i.test(match[1]) ? 'Picture' : match[1][0].toUpperCase() + match[1].slice(1).toLowerCase()} ${Number(match[2])}`))];
}

function prepared(raw) {
  const input = normalizeJob(raw);
  if (input.creativity !== 'literal') fail('Choose the literal creative-freedom option.');
  if (input.rewriteInstructions?.trim()) fail('Clear script editing instructions to keep the original scene unchanged, or select another creative-freedom option.');
  const units = literalSourceUnits(input.prompt);
  for (const unit of units) spokenQuotationSpans(unit.text);
  const plan = input.outputFormat === 'storyboard' ? storyboardPlan(input.storyboard) : {
    duration: input.duration, chunks: [{ index: 1, globalStart: 0, globalEnd: input.duration, sampleStartFrame: 0, localStart: 0, localEnd: input.duration }], fps: 24,
  };
  for (const cue of scanStoryboardSourceTimes(input.prompt)) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end > plan.duration + EPSILON || cue.kind === 'range' && cue.end <= cue.start) fail(`The original timing cue “${cue.raw}” does not fit the ${number(plan.duration)}-second finished duration. Revise the brief or duration; its timing will not be changed.`);
  }
  return { input, units, plan };
}

export function literalGenerationTransport(raw) {
  const { input, units, plan } = prepared(raw);
  const key = { type: 'string', minLength: 1, maxLength: 80 };
  const keys = array(key, 32);
  const startSeconds = { type: 'number', minimum: 0, maximum: plan.duration, description: 'GLOBAL FINISHED-VIDEO SECONDS, never a text position. Choose a start within this unit\'s chunkWindows startSeconds/endSeconds. Preserve an original fixed cue.' };
  const endSeconds = { type: ['number', 'null'], minimum: 0, maximum: plan.duration, description: 'GLOBAL FINISHED-VIDEO SECONDS, never a text position. End must be greater than start and no later than this chunk\'s endSeconds. Use null only for an original point cue.' };
  const schema = object({
    shared_continuity: proseSchema(),
    subjects: array(object({ key, name: key, description: proseSchema(), sources: array({ type: 'string', enum: sourceLabels(input).length ? sourceLabels(input) : [''] }, 32), retention: { type: 'string', enum: ['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference'] }, reason: proseSchema() }), 32),
    chunks: array(object({ subjects: keys, summary: proseSchema(),
      soundscape: { type: 'string', enum: [silent(input) ? 'N/A' : SOUND_POLICY] },
      music: { type: 'string', enum: [noMusic(input) ? 'N/A' : MUSIC_POLICY] },
    }), plan.chunks.length, plan.chunks.length),
    units: array(object({ id: { type: 'integer', minimum: 1, maximum: units.length }, chunk: { type: 'integer', minimum: 1, maximum: plan.chunks.length }, start: startSeconds, end: endSeconds, subjects: keys, cut: { type: 'boolean' }, dialogues: array(object({
      start: { type: 'integer', minimum: 0, maximum: 16000, description: 'Copy spokenQuotes.start exactly from this source unit: a local UTF-16 character offset, not seconds or an absolute brief position.' },
      end: { type: 'integer', minimum: 1, maximum: 16000, description: 'Copy the matching spokenQuotes.end exactly: the exclusive local UTF-16 character offset. Do not count or estimate it.' },
      speaker: key, language: key,
    }), 32) }), units.length, units.length),
  });
  const instructions = `Format the supplied source literally as H3 metadata and timing. Return only the response-schema JSON. The application copies original source text itself; you MUST NOT return replacement scene prose. Return every source-unit id once in its original order. Assign each whole unit to one chunk. Do not split, repeat, omit or reorder units. Empty chunks may carry reference metadata but no new source action. Give every untimed source unit a sensible global finished-video start/end range for its assigned scene passage; only an original point cue may use a null end. Units must stay entirely within their delivered chunk window. Respect supplied numeric source times exactly. A source unit containing an original numeric time must remain in chunk 1 because copying it into a later local-clock chunk would change its meaning; do not conceal an impossible conflict. Preserve chronological source order. Use cut:true only for a source unit explicitly requesting a camera cut, never merely for a chunk boundary.
Subjects identify only supplied people, objects, environment or reference roles. Keep stable keys, exact character names and supplied source labels. All descriptions, summaries and shared continuity must be concise, based only on supplied facts and role exclusions, with no new scene events, style, sounds or music. Summaries describe their own chunk. Copy the exact soundscape and music values allowed by the schema. The application supplies fixed source-only sound policies; do not author ambient sound, room tone, mechanical noises or a score. Metadata must contain plain prose, without H3 fields, Shot/Subject/Picture tokens, speaker IDs, numeric timing cues or dialogue. Shared continuity contains persistent facts only.
Each source unit includes application-computed spokenQuotes. For each supplied quotation, copy its start/end character offsets EXACTLY into dialogues and assign only its matching subject key and language. Every supplied quotation needs exactly one span; use dialogues:[] when spokenQuotes is empty. Do not count characters or choose replacement spans. These LOCAL TEXT OFFSETS apply only inside dialogues; the unit's own start/end values are GLOBAL VIDEO SECONDS. Never copy dialogue offsets into unit timing. Never select a partial quotation, unquoted narrative, or visible screen/sign text. Dialogue tags never change words. Keep quoted speech together and do not add speaking events to use a selected voice. Offsets and timing are checked; invalid or impossible plans fail rather than rewriting the source. No editorial edits, enrichment, explanation or tools.`;
  return { schema, instructions, units, plan, input };
}

export function buildLiteralGenerationMessages(raw) {
  const { schema, instructions, units, plan, input } = literalGenerationTransport(raw);
  // Absolute source positions are internal slicing data, not model planning
  // inputs. Sending them beside identically named timing keys caused a live
  // local model to copy character positions into video seconds.
  const sourceUnits = units.map(({ id, text }) => ({ id, text,
    spokenQuotes: spokenQuotationSpans(text).map(span => ({ ...span, words: text.slice(span.start, span.end) })),
  }));
  const chunkWindows = plan.chunks.map(chunk => ({ chunk: chunk.index, startSeconds: chunk.globalStart, endSeconds: chunk.globalEnd }));
  return [{ role: 'system', content: `${instructions}\n\nResponse schema:\n${JSON.stringify(schema)}` },
    { role: 'user', content: JSON.stringify({ ...input, duration: plan.duration, sourceUnits, chunkWindows }) }];
}

function record(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) fail(`${label} has missing or extra fields.`);
}
function list(value, max, label) {
  if (!Array.isArray(value) || value.length > max) fail(`${label} must be a bounded list.`);
  return value;
}
function prose(value, label, { empty = false, max = 2500 } = {}) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || !empty && !value.trim() || RESERVED.test(value) || /```|~~~/.test(value)) fail(`${label} must contain plain metadata, without H3 formatting.`);
  if (scanStoryboardSourceTimes(value).length) fail(`${label} cannot contain timed actions. Keep all original scene actions in the source assignments.`);
  return value.trim();
}
function keys(value, subjects, label) {
  const result = list(value, 32, label);
  if (new Set(result).size !== result.length || result.some(key => !subjects.has(key))) fail(`${label} contains an unknown or duplicate subject.`);
  return result;
}
function silent(input) { return input.audio === 'silent' || /\b(?:complete|total|absolute) silence\b|\b(?:completely|entirely|fully) silent\b|\bsilent video\b|\bno audio\b/i.test(input.prompt); }
function noMusic(input) { return silent(input) || input.music === 'none' || /\b(?:no|without|omit) (?:background |non-diegetic )?(?:music|score)\b/i.test(input.prompt); }
function sourceCue(unit) { return scanStoryboardSourceTimes(unit.text); }
function safeOffset(source, offset) { return Number.isInteger(offset) && offset >= 0 && offset <= source.length && !(offset && /[\uD800-\uDBFF]/.test(source[offset - 1]) && /[\uDC00-\uDFFF]/.test(source[offset] ?? '')); }

export function compileLiteralGeneration(source, raw) {
  const { input, units, plan } = prepared(raw);
  if (typeof source !== 'string' || source.length > 160000) fail('The model plan is missing or too long.');
  let data; try { data = JSON.parse(source); } catch { fail('The model did not return a complete JSON plan.'); }
  record(data, ['shared_continuity', 'subjects', 'chunks', 'units'], 'The plan');
  const shared = prose(data.shared_continuity, 'Shared continuity', { empty: true });
  if (scanStoryboardSourceTimes(shared).length) fail('Shared continuity must not contain timed actions.');
  const subjects = new Map(), allowedSources = new Set(sourceLabels(input));
  for (const item of list(data.subjects, 32, 'Subjects')) {
    record(item, ['key', 'name', 'description', 'sources', 'retention', 'reason'], 'A subject');
    const key = prose(item.key, 'Subject key', { max: 80 }), name = prose(item.name, 'Subject name', { max: 80 });
    if (subjects.has(key)) fail('Subject keys must be unique.');
    const sources = list(item.sources, 32, 'Subject sources');
    if (new Set(sources).size !== sources.length || sources.some(label => !allowedSources.has(label))) fail('A subject uses an unavailable or repeated source asset.');
    if (!['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference'].includes(item.retention)) fail('A subject has an invalid retention marker.');
    subjects.set(key, { key, name, description: prose(item.description, 'Subject description'), sources, retention: item.retention, reason: prose(item.reason, 'Retention reason'), label: `<Subject ${subjects.size + 1}>`,
      voice: input.characterVoices.find(voice => voice.name.trim().toLowerCase() === name.toLowerCase()) });
  }
  const chunks = list(data.chunks, 8, 'Chunk metadata');
  if (chunks.length !== plan.chunks.length) fail('The plan must include the selected number of chunks.');
  for (const chunk of chunks) {
    record(chunk, ['subjects', 'summary', 'soundscape', 'music'], 'Chunk metadata');
    keys(chunk.subjects, subjects, 'Chunk subjects');
    for (const field of ['summary', 'soundscape', 'music']) prose(chunk[field], `Chunk ${field}`);
    if (input.mode === 'reference' && !chunk.subjects.length) fail('Each full-reference chunk needs an applicable reference subject.');
  }
  const assignments = list(data.units, 256, 'Source assignments');
  if (assignments.length !== units.length) fail('Every original source unit must appear exactly once.');
  let previousChunk = 1, previousStart = 0;
  const speakers = new Map();
  for (const [index, item] of assignments.entries()) {
    record(item, ['id', 'chunk', 'start', 'end', 'subjects', 'cut', 'dialogues'], 'A source assignment');
    if (item.id !== units[index].id) fail('Source units were omitted, duplicated or reordered.');
    if (!Number.isInteger(item.chunk) || item.chunk < previousChunk || item.chunk > chunks.length) fail('Source chunks must preserve the original order.');
    previousChunk = item.chunk;
    keys(item.subjects, subjects, 'Source subjects');
    const window = plan.chunks[item.chunk - 1], unit = units[index], cues = sourceCue(unit);
    if (item.start === null || !cues.length && item.end === null) fail(`Source unit ${item.id} needs a timing range; original point cues may keep a point time.`);
    if (item.start !== null && (typeof item.start !== 'number' || !Number.isFinite(item.start) || item.start < window.globalStart - EPSILON || item.start > window.globalEnd + EPSILON || item.start < previousStart - EPSILON)) fail(`Source unit ${item.id} has an invalid or reordered time.`);
    if (item.end !== null && (item.start === null || typeof item.end !== 'number' || !Number.isFinite(item.end) || item.end <= item.start || item.end > window.globalEnd + EPSILON)) fail(`Source unit ${item.id} crosses a chunk boundary or has an invalid range. A literal unit cannot be repeated or shortened to fit.`);
    if (item.start !== null) previousStart = item.start;
    if (typeof item.cut !== 'boolean' || item.cut && (item.start === null || !/\bcut(?:s|ting)?\b/i.test(maskQuotedTiming(unit.text)))) fail('A camera cut must be explicitly requested in its source unit and have a time.');
    if (cues.length) {
      if (window.sampleStartFrame !== 0) fail(`Source unit ${item.id} contains an original global time. A later chunk uses a different local clock; move the unit to chunk 1 or use Faithful mode to convert the timing.`);
      if (item.start === null || !equal(item.start, cues[0].start) || cues.some(cue => cue.start < window.globalStart - EPSILON || cue.end > window.globalEnd + EPSILON) || cues.at(-1).kind === 'range' && (item.end === null || !equal(item.end, cues.at(-1).end))) fail(`Source unit ${item.id} did not retain its original timing.`);
    }
    let lastEnd = 0;
    for (const dialogue of list(item.dialogues, 32, 'Dialogue spans')) {
      record(dialogue, ['start', 'end', 'speaker', 'language'], 'A dialogue span');
      if (!safeOffset(unit.text, dialogue.start) || !safeOffset(unit.text, dialogue.end) || dialogue.start < lastEnd || dialogue.end <= dialogue.start || !unit.text.slice(dialogue.start, dialogue.end).trim() || !subjects.has(dialogue.speaker)) fail(`Source unit ${item.id} has an invalid, overlapping or unknown dialogue span.`);
      prose(dialogue.language, 'Dialogue language', { max: 50 });
      if (/[\[\]\r\n]/.test(dialogue.language)) fail('Dialogue language cannot contain markup.');
      if (silent(input)) fail('Complete silence conflicts with source dialogue; change the sound setting or source before literal formatting.');
      lastEnd = dialogue.end;
      if (!speakers.has(dialogue.speaker)) speakers.set(dialogue.speaker, `S${speakers.size + 1}`);
    }
    const spoken = spokenQuotationSpans(unit.text);
    if (item.dialogues.length !== spoken.length || item.dialogues.some((dialogue, index) => dialogue.start !== spoken[index].start || dialogue.end !== spoken[index].end)) fail(`Source unit ${item.id} must tag each complete explicit spoken quotation exactly once. Narrative, visible text and partial quotations cannot become speech.`);
  }
  const output = [], reference = input.mode === 'reference';
  for (const [chunkIndex, window] of plan.chunks.entries()) {
    const metadata = chunks[chunkIndex], assigned = assignments.filter(item => item.chunk === window.index);
    const usedKeys = [...new Set([...metadata.subjects, ...assigned.flatMap(item => [...item.subjects, ...item.dialogues.map(dialogue => dialogue.speaker)])])];
    const used = usedKeys.map(key => subjects.get(key)), offset = window.sampleStartFrame / plan.fps;
    const tags = selected => reference ? selected.map(key => subjects.get(key).label).join(' ') : '';
    const narrative = reference ? [STYLE, `[Shot 1] ${tags(metadata.subjects)}`] : [`[Shot 1] ${STYLE}`];
    const appearances = new Map(metadata.subjects.map(key => [key, new Set([1])]));
    const voiced = new Set(); let shot = 1, priorCut = 0;
    for (const item of assigned) {
      const unit = units[item.id - 1];
      let text = unit.text, cursor = 0, rendered = '';
      for (const dialogue of item.dialogues) {
        rendered += text.slice(cursor, dialogue.start) + `<d>[${dialogue.language}]` + text.slice(dialogue.start, dialogue.end) + '</d>';
        cursor = dialogue.end;
      }
      rendered += text.slice(cursor);
      const identities = [];
      for (const key of new Set(item.dialogues.map(dialogue => dialogue.speaker))) {
        const subject = subjects.get(key), id = speakers.get(key);
        if (subject.voice && !voiced.has(key)) {
          narrative.push(`${subject.voice.name} (${id}) (speaking voice: ${subject.voice.description}).`);
          voiced.add(key);
        }
        identities.push(`${reference ? `${subject.label} ` : ''}(${id})`);
      }
      let prefix = [...new Set([tags(item.subjects), ...identities].filter(Boolean))].join(' ');
      if (prefix) prefix += ': ';
      if (item.cut && item.start > window.globalStart + EPSILON) {
        const local = Math.round((item.start - offset) * 1000);
        if (local <= priorCut || local >= Math.round(window.localEnd * 1000)) fail('Camera cuts must have distinct interior millisecond times.');
        priorCut = local; shot++;
        prefix = `[Shot ${shot}] At ${String(Math.floor(local / 60000)).padStart(2, '0')}:${String(Math.floor(local / 1000) % 60).padStart(2, '0')}.${String(local % 1000).padStart(3, '0')}, ${prefix}`;
      } else if (!sourceCue(unit).length && item.start !== null && (input.outputFormat === 'storyboard' || input.timing !== 'natural')) {
        prefix = (item.end === null ? `At ${number(item.start - offset)} seconds, ` : `From ${number(item.start - offset)} to ${number(item.end - offset)} seconds, `) + prefix;
      }
      for (const key of [...item.subjects, ...item.dialogues.map(dialogue => dialogue.speaker)]) {
        if (!appearances.has(key)) appearances.set(key, new Set());
        appearances.get(key).add(shot);
      }
      narrative.push(prefix + rendered);
    }
    const fields = {
      subject_definitions: used.map(subject => `${subject.label} is ${subject.name}. ${subject.description}${subject.sources.length ? ` Sources: ${subject.sources.map(label => `<${label}>`).join(', ')}.` : ''}${subject.voice && !silent(input) ? ` Speaking voice: ${subject.voice.description}` : ''}`).join('\n'),
      summary: `[reference generation] ${metadata.summary}`,
      retention_analysis: used.map(subject => `${subject.label} (appears in ${[...appearances.get(subject.key)].map(index => `[Shot ${index}]`).join(', ')}): ${subject.retention} - ${subject.reason}`).join('\n'),
      detailed_description: narrative.join('\n'), integrated_multimodal_description: narrative.join('\n'),
      overall_soundscape: silent(input) ? 'N/A' : SOUND_POLICY,
      non_diegetic_music: noMusic(input) ? 'N/A' : MUSIC_POLICY,
    };
    output.push((input.outputFormat === 'storyboard' ? `[chunk ${window.index}]\n` : '') + (reference ? STORYBOARD_FIELDS : BASE_FIELDS).map(field => `${field}:\n${fields[field]}`).join('\n\n'));
  }
  const text = input.outputFormat === 'storyboard' ? `[shared]\n${shared}\n\n${output.join('\n\n')}` : finalizeOutput(output[0], input);
  if (text.length > 80000) fail('The formatted result exceeds 80,000 characters.');
  const preservation = literalPreservationErrors(text, input);
  if (preservation.length) fail(preservation[0]);
  return text;
}

function literalPreservationErrors(text, input) {
  const units = literalSourceUnits(input.prompt);
  const fields = [...text.matchAll(/^(?:integrated_multimodal_description|detailed_description):[ \t]*\n?([\s\S]*?)(?=\n(?:overall_soundscape|non_diegetic_music):|(?![\s\S]))/gm)];
  let projected = fields.map(match => match[1]
    .replace(new RegExp(`^\\s*${escape(STYLE)}\\s*(?=\\[Shot 1\\])`), '')
    .replace(new RegExp(`^(\\s*\\[Shot 1\\]\\s*)${escape(STYLE)}`), '$1')).join('\n');
  // Remove only compiler-owned formatting. Scene text containing these tokens
  // is rejected on input, so stripping cannot hide a change to source wording.
  for (const voice of input.characterVoices) projected = projected.replace(new RegExp(`${escape(voice.name)} \\(S[1-9]\\d*\\) \\(speaking voice: ${escape(voice.description)}\\)\\.`, 'g'), '');
  projected = projected.replace(/\[Shot [1-9]\d*\](?: At \d{2}:[0-5]\d\.\d{3},)?/g, '')
    .replace(/<Subject [1-9]\d*>|\(S[1-9]\d*\)/g, '');
  const dialogueSpans = []; let plain = '', at = 0, open = null;
  for (const tag of projected.matchAll(/<d>\[[^\]\n]{1,50}\]|<\/d>/g)) {
    plain += projected.slice(at, tag.index); at = tag.index + tag[0].length;
    if (tag[0] === '</d>') {
      if (open !== null) dialogueSpans.push({ start: open, end: plain.length });
      open = null;
    } else open = plain.length;
  }
  plain += projected.slice(at); projected = plain;
  let cursor = 0;
  const expectedDialogueSpans = [];
  for (const unit of units) {
    const expected = unit.text.trim();
    let remainder = projected.slice(cursor).replace(/^[\s:]*/, '');
    if (!remainder.startsWith(expected) && !sourceCue(unit).length) {
      remainder = remainder.replace(/^(?:At \d+(?:\.\d+)?|From \d+(?:\.\d+)? to \d+(?:\.\d+)?) seconds,\s*/, '').replace(/^[\s:]*/, '');
    }
    if (!remainder.startsWith(expected)) return ['The scene text was changed, omitted, duplicated or reordered. Literal output must retain every original source unit in order.'];
    const start = projected.length - remainder.length, leading = unit.text.length - unit.text.trimStart().length;
    expectedDialogueSpans.push(...spokenQuotationSpans(unit.text).map(span => ({ start: start + span.start - leading, end: start + span.end - leading })));
    cursor = start + expected.length;
  }
  if (projected.slice(cursor).replace(/[\s:]/g, '')) return ['Extra scene prose was added after the original source. Literal output can add only H3 formatting and selected voice directions.'];
  if (dialogueSpans.length !== expectedDialogueSpans.length || dialogueSpans.some((span, index) => span.start !== expectedDialogueSpans[index].start || span.end !== expectedDialogueSpans[index].end)) return ['Literal dialogue tags must cover each complete explicit spoken quotation exactly once; narrative, visible text and partial quotations cannot become speech.'];
  return [];
}

/** Rechecking needs no model plan/cache: source prose is projected and compared. */
export function validateLiteralOutput(text, raw) {
  const { input } = prepared(raw);
  const validation = input.outputFormat === 'storyboard' ? validateStoryboard(text, input) : validateOutput(text, input);
  const errors = typeof text === 'string' ? literalPreservationErrors(text, input) : ['Literal output must be text.'];
  if (typeof text === 'string') {
    const metadata = [...text.matchAll(/^(subject_definitions|summary|retention_analysis|overall_soundscape|non_diegetic_music):[ \t]*\n?([\s\S]*?)(?=\n[a-z]+(?:_[a-z]+)+:|\n\[chunk [1-8]\]|(?![\s\S]))/gm)];
    if (input.outputFormat === 'storyboard') metadata.push(['', 'shared continuity', text.match(/^\[shared\]\s*([\s\S]*?)(?=\n\[chunk 1\]|(?![\s\S]))/)?.[1] ?? '']);
    for (const [, label, value] of metadata) if (scanStoryboardSourceTimes(value).length) errors.push(`Literal ${label} cannot contain timed actions. Keep scene actions in the original narrative.`);
  }
  return { ...validation, errors: [...new Set([...validation.errors, ...errors])], warnings: validation.warnings.filter(warning => !/350–500/.test(warning)),
    reviewNotes: [...new Set([...(validation.reviewNotes ?? []), 'Literal formatting checks source wording separately from the estimated timing, reference assignments, dialogue tagging and surrounding H3 metadata; review those assignments.'])] };
}
