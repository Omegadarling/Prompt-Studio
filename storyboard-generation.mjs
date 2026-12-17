import { normalizeJob, jobPlan, STORYBOARD_FIELDS } from './storyboard.mjs';
import { framesApart } from './storyboard-plan.mjs';
import { FRAME_CUT, cutAtFrames, endAtFrames, framePlanRules, placeFrame, defineFrame, keepFrame } from './storyboard-frames.mjs';
import { rewriteInstructionRules, maskQuotedTiming } from './prompting.mjs';
import { assertStoryboardPlanSourceTiming, assertStoryboardSourceTiming } from './storyboard-source-timing.mjs';
import { normalizeStoryboardPlanSubjects, storyboardPictureSlots } from './storyboard-plan-repair.mjs';
import { spokenSeconds } from './timeline.mjs';
import { parseStoryboardPlanResponse, normalizeStoryboardPlanFormat } from './storyboard-format-repair.mjs';

const MAX_OUTPUT = 80000;
const RETENTION = ['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference'];
const subjectKeys = { type: 'array', items: { type: 'string', minLength: 1, maxLength: 80 }, uniqueItems: true, maxItems: 32 };
const prose = (description, minLength = 1) => ({ type: 'string', minLength, maxLength: 10000, description });
const mostPictures = input => input.outputFormat === 'storyboard' ? 9 : 24;
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const array = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });

/** A creative plan, rather than six strings containing model-authored H3 syntax. */
export function storyboardGenerationTransport(raw) {
  const input = normalizeJob(raw), plan = jobPlan(input);
  const pictureSlots = [...storyboardPictureSlots(input)].filter(slot => slot <= mostPictures(input));
  const schema = object({
    shared_continuity: prose('Persistent identity, setting and style only; no timeline or dialogue.', 0),
    subjects: array(object({
      key: { type: 'string', minLength: 1, maxLength: 80, pattern: '^[A-Za-z][A-Za-z0-9_-]*$', description: 'A short unique internal ID, such as robot_1. Never a URL, sentence, or multiline label.' },
      name: { ...prose('Stable character or content name. Match a selected character voice name exactly.'), maxLength: 200 },
      description: prose('The tracked identity, environment, object or style, including supplied traits and exclusions. No reference tags.'),
      pictures: { ...array(pictureSlots.length ? { type: 'integer', enum: pictureSlots } : { type: 'integer', minimum: 1, maximum: 9 }, pictureSlots.length ? 9 : 0), uniqueItems: true, description: `Only supplied Picture slot numbers: ${pictureSlots.join(', ') || 'none; use []'}. No repeated numbers. Several pictures of the same subject belong to the SAME subject.` },
      retention: { type: 'string', enum: RETENTION },
      reason: prose('Explain retention within the reference role, without shot numbers or labels.'),
    }), 32, 1),
    chunks: array(object({
      style: prose('One or two visual style sentences.'),
      opening: prose('Current untimed composition and pose at this chunk opening; never replay previous actions.'),
      subjects: { ...subjectKeys, minItems: 1, description: 'Keys of tracked subjects actually present in this opening.' },
      summary: prose('Brief summary of this chunk only, without a task prefix.'),
      soundscape: prose('Ambience and physical sounds, without dialogue. N/A only for complete silence.'),
      music: prose('Requested audience-only score, or N/A. Do not invent music.'),
    }), plan.chunkCount, plan.chunkCount),
    events: array(object({
      start: { type: 'number', minimum: 0, description: 'Global finished-video seconds. Preserve explicit source timing exactly; estimate only missing timing.' },
      end: { type: ['number', 'null'], description: 'Global range end, or null for a point event. Do not shorten an explicit range to fit.' },
      subjects: { ...subjectKeys, description: 'Subject keys involved in this action.' },
      action: prose('One distinct action, reaction, camera movement or synchronized sound. No timing or H3 markup.', 0),
      continuation: prose('The continuing phase of this action, without repeating its onset. Required for visual ranges spanning a chunk join or cut; otherwise empty.', 0),
      dialogue: { anyOf: [{ type: 'null' }, object({
        speaker: { type: 'string', minLength: 1, maxLength: 80, description: 'The speaking subject key.' },
        language: { type: 'string', minLength: 1, maxLength: 50 },
        words: prose('Exact spoken words only, with no tags. Preserve punctuation and wording.'),
        delivery: prose('Speaking delivery outside the words, or empty for ordinary speech.', 0),
        voiceover: { type: 'boolean', description: 'True only when explicitly requested as off-screen voiceover.' },
      })] },
    }), 256),
    cuts: array(object({
      time: { type: 'number', minimum: 0, description: 'Global time of an explicitly requested camera cut.' },
      subjects: subjectKeys,
      description: prose('The requested cut and new composition; no timing or shot label.'),
    }), 64),
  });
  const instructions = `Return one JSON storyboard plan matching the response schema. The application generates all H3 fields, labels, speaker IDs and local time cues. Write plain prose in text values; never write H3 field headers, Shot/Subject/Picture tokens, dialogue tags, speaker IDs or numeric event cues there. Use the typed keys, picture slot numbers and event times instead. Dialogue words and quoted visible text remain exact content.
Plan the whole ${plan.duration.toFixed(6)}-second finished video, with exactly ${plan.chunkCount} chunk presentations and one ordered global event list. List EVERY distinct requested action, reaction, spoken line, camera change and synchronized sound in events, in start-time order. Preserve explicit source times/ranges exactly, including an out-of-duration value so the application can report the conflict. Estimate only untimed events around fixed times; estimates are editable scheduling choices, not observed timing. Never retime or omit a fixed event to fit. Do not repeat the whole story per chunk. Complete the requested ending.
Events use GLOBAL finished-video seconds, never local chunk seconds. The app distributes and converts them. For a visual range crossing a chunk join or cut, supply continuation describing ongoing action without restarting its onset. Dialogue must fit within one delivered chunk and shot; if an explicitly timed line crosses a boundary, preserve its times for an actionable conflict instead of truncating or repeating the words. A chunk boundary is not a camera cut. Use cuts only for requested cuts, in increasing global-time order; otherwise use [].
Use one stable subject key for the same tracked identity across moments, including multiple pictures of that identity. Define each key once in subjects; every chunk, event, cut and dialogue speaker must use an exact defined key. Do not repeat a key in a subjects list. Use short IDs such as robot_1, never URLs or multiline labels. Registry order stays stable. Picture numbers retain their supplied slots; pictures are identity/appearance references, not boundary frames. The only available Picture slots are ${pictureSlots.join(', ') || 'none (use pictures: [])'}. Do not invent assets or introduce Audio/Video sources. Reference role exclusions and ownership remain binding. Include only subjects actually present in each opening or action; a referenced environment/style may itself be a subject. Each chunk needs at least one genuinely applicable reference. Shared continuity contains persistent facts only.
Preserve all supplied facts, subject counts, reference traits, exact words, visible text, action order, timing, camera restrictions and ending except specifically authorized editorial changes. ${input.creativity === 'faithful' ? 'Faithful: use only supplied facts and minimal connective motion or ordinary sounds. Do not invent plot, people, props, cuts, dialogue or music.' : input.creativity === 'fluff' ? 'Fluff up: expand each chunk with concrete composition, lighting, texture, atmosphere and mechanics of existing actions; roughly 100–180 narrative words per chunk when useful. Preserve fixed facts and events; do not add plot, dialogue, cuts or music to reach a length.' : 'Enrich: add compatible presentation detail without changing fixed facts, adding plot outcomes or inventing dialogue.'}
Keep exactText verbatim even when editorial instructions request changes. Preserve dialogue once in the appropriate event. Put delivery outside words. Ordinary speech is on-screen; voiceover is allowed only if requested. Match each selected character voice name exactly in the subject registry; the app inserts its exact saved description for that speaker. Never make a silent character speak to use a voice preset.
Audio silent means complete silence and both sound fields N/A; retain any conflicting required dialogue so the app can report the conflict. Music none means N/A. Otherwise follow explicit sound/score constraints and do not invent an unsolicited score. Do not hide action, timing, dialogue or voice descriptions in sound fields, summaries or shared continuity.${framePlanRules(input)}${rewriteInstructionRules(input)}`;
  return { schema, instructions };
}

export function buildStoryboardGenerationMessages(raw) {
  const input = normalizeJob(raw), { schema, instructions } = storyboardGenerationTransport(input);
  return [
    { role: 'system', content: `${instructions}\n\nResponse schema:\n${JSON.stringify(schema)}` },
    { role: 'user', content: JSON.stringify({ ...input, ...(input.frames ? { assets: undefined, frameAssets: undefined } : {}), duration: jobPlan(input).duration, storyboardPlan: jobPlan(input) }) },
  ];
}

function fail(message, code) { throw Object.assign(new Error(`Storyboard plan: ${message} Your existing result is unchanged.`), code ? { code } : {}); }
function subjectFailure(message) { fail(message, 'STORYBOARD_SUBJECT_METADATA'); }
function record(value, keys, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) fail(`${path} has missing or extra fields.`);
}
function list(value, path, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(`${path} must contain ${min}–${max} items.`);
  return value;
}
function text(value, path, { empty = false, words = false, max = 10000 } = {}) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()) || /\0/.test(value)) fail(`${path} must be ${empty ? 'plain' : 'nonempty'} text of at most ${max} characters.`);
  const normalized = value.replace(/\r\n?/g, '\n');
  // Spoken words may literally discuss a shot or time. Tags which could escape
  // their dialogue block and top-level headings are never safe literal content.
  const structural = /<\/?(?:d|scenetrans|cutoff)\b|<(?:Subject|Picture|Image|Video|Audio)\s*\d+>|^\s*(?:subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music)\s*:|^\s*\[(?:shared|chunk\b)[^\]]*\]/im;
  const proseOnly = /\[Shot\s*\d+\]|\(S\d+(?:,S\d+)*\)|\b(?:At\s+\d+(?:\.\d+)?|From\s+\d+(?:\.\d+)?\s+to\s+\d+(?:\.\d+)?)\s+seconds?\b|\bAt\s+\d{1,2}:\d{2}/i;
  if (structural.test(normalized) || (!words && proseOnly.test(maskQuotedTiming(normalized)))) fail(`${path} contains reserved H3 syntax or a prose time cue; use the structured fields instead.`);
  return words ? normalized : normalized.trim();
}
const identity = name => name.normalize('NFKC').trim().toLowerCase();
const sentence = value => /[.!?]$/.test(value) ? value : `${value}.`;
function seconds(value) {
  const [whole, fraction = ''] = value.toFixed(9).replace(/0+$/, '').replace(/\.$/, '').split('.');
  return `${whole}.${fraction.padEnd(3, '0')}`;
}
function cutTime(value) {
  const ms = Math.round(value * 1000);
  return `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

/**
 * Models round times. One that just misses a chunk join, a cut or the end of the
 * video belongs there, and is not a reason to throw a finished plan away. Nor is
 * a spoken line that runs across a join or cut: it is said whole, on the side
 * with room for it. Times the user wrote keep their exact value.
 */
function settleTimes(data, plan, fixedTimes, frameTimes) {
  if (!Array.isArray(data?.events) || !Array.isArray(data.cuts)) return data;
  const number = value => typeof value === 'number' && Number.isFinite(value), isFixed = value => fixedTimes.some(time => Math.abs(time - value) < 0.001);
  const joins = plan.chunks.slice(1).map(chunk => chunk.globalStart), near = (value, places, reach) => places.find(place => value !== place && Math.abs(value - place) <= reach);
  const settle = (value, places) => !number(value) || isFixed(value) ? value : value > plan.duration && value <= plan.duration + 0.5 ? plan.duration : near(value, places, 0.15) ?? value;
  const cuts = data.cuts.map(cut => number(cut?.time) && cut.time < plan.duration && !frameTimes.includes(cut.time) ? { ...cut, time: settle(cut.time, joins) } : cut);
  const edges = [...joins, ...cuts.map(cut => cut?.time).filter(number)];
  const marks = [...new Set([0, ...edges, plan.duration])].sort((a, b) => a - b), windows = marks.slice(1).map((end, i) => [marks[i], end]);
  const sayWhole = (event, start, end) => {
    const shared = ([from, to]) => Math.min(end, to) - Math.max(start, from), crossed = windows.filter(window => shared(window) > 0);
    if (typeof event.dialogue?.words !== 'string' || !number(end) || crossed.length < 2 || isFixed(event.start) || isFixed(event.end)) return [start, end];
    const need = spokenSeconds(`<d>${event.dialogue.words}</d>`), holds = ([from, to]) => to - from >= need;
    const [from, to] = crossed.sort((a, b) => holds(b) - holds(a) || shared(b) - shared(a))[0], begins = Math.max(start, from), ends = Math.min(end, to);
    if (ends - begins >= need) return [begins, ends];
    return begins === from ? [begins, Math.min(to, Math.max(ends, begins + need))] : [Math.max(from, ends - need), ends];
  };
  const events = data.events.map(event => {
    if (!number(event?.start)) return event;
    const start = settle(event.start, edges), end = number(event.end) ? settle(event.end, [...edges, plan.duration]) : event.end;
    // An action too short to survive the move is a moment.
    if (number(end) && number(event.end) && event.end > event.start && end <= start) return { ...event, start, end: isFixed(event.end) ? event.end : null };
    const [from, to] = sayWhole(event, start, end);
    return { ...event, start: from, end: to };
  });
  return { ...data, cuts, events: events.map((event, order) => ({ event, order })).sort((a, b) => a.event?.start - b.event?.start || a.order - b.order).map(item => item.event) };
}

export function prepareStoryboardGenerationPlan(source, raw) {
  const input = normalizeJob(raw);
  if (typeof source !== 'string' || source.length > 160000) fail('The response is missing or too long; use fewer chunks or a shorter brief.');
  let parsed;
  try { parsed = parseStoryboardPlanResponse(source); } catch { fail('The response is incomplete or invalid JSON.'); }
  const formatted = normalizeStoryboardPlanFormat(parsed.plan);
  const data = formatted.plan;
  record(data, ['shared_continuity', 'subjects', 'chunks', 'events', 'cuts'], 'response');
  const normalized = normalizeStoryboardPlanSubjects(data, storyboardPictureSlots(input));
  const fixedTimes = assertStoryboardSourceTiming(input).flatMap(cue => [cue.start, cue.end]);
  if (input.frames) normalized.plan = cutAtFrames(normalized.plan, input);
  normalized.plan = settleTimes(normalized.plan, jobPlan(input), fixedTimes, (input.frames ?? []).map(frame => frame.start));
  if (input.frames) normalized.plan = endAtFrames(normalized.plan, input, fixedTimes);
  return { input, data: normalized.plan, fixes: normalized.fixes, formatFixes: [...parsed.fixes, ...formatted.fixes] };
}

export function compileStoryboardGeneration(source, raw, { onSubjectFix, onFormatFix } = {}) {
  const { input, data, fixes, formatFixes } = prepareStoryboardGenerationPlan(source, raw);
  const plan = jobPlan(input), single = input.outputFormat !== 'storyboard';
  // Frames the script names as pictures. In ComfyUI exact frames are wired up separately.
  const pictured = input.frames && !framesApart(input) ? input.frames : [], use = input.frameUse;
  const shared = text(data.shared_continuity, 'shared_continuity', { empty: true });
  const availablePictures = storyboardPictureSlots(input);
  const subjects = new Map(), names = new Set();
  list(data.subjects, 'subjects', 32, 1).forEach((subject, i) => {
    record(subject, ['key', 'name', 'description', 'pictures', 'retention', 'reason'], `subjects[${i}]`);
    let key;
    try { key = text(subject.key, 'subject key', { max: 80 }); }
    catch (error) { error.code = 'STORYBOARD_SUBJECT_METADATA'; throw error; }
    if (/[\r\n]/.test(key) || subjects.has(key)) subjectFailure('Subject keys must be unique single-line text.');
    const name = text(subject.name, `${key}.name`, { max: 200 });
    if (/[\r\n]/.test(name) || names.has(identity(name))) fail('Subject names must be unique single-line text; use one subject for different pictures of the same identity.');
    names.add(identity(name));
    let pictures;
    try { pictures = list(subject.pictures, `${key}.pictures`, 9); }
    catch (error) { error.code = 'STORYBOARD_SUBJECT_METADATA'; throw error; }
    if (pictures.some(slot => !Number.isInteger(slot) || slot < 1 || slot > mostPictures(input) || !availablePictures.has(slot)) || new Set(pictures).size !== pictures.length) subjectFailure(`${key} refers to a missing, duplicate or invalid Picture slot.`);
    if (!RETENTION.includes(subject.retention)) fail(`${key} has an invalid retention marker.`);
    const voice = input.characterVoices.find(voice => identity(voice.name) === identity(name));
    subjects.set(key, { key, name, label: `<Subject ${i + 1}>`, description: text(subject.description, `${key}.description`), pictures, retention: subject.retention, reason: text(subject.reason, `${key}.reason`), voice });
  });
  const refs = (value, path, min = 0) => {
    list(value, path, 32, min);
    if (value.some(key => typeof key !== 'string' || !subjects.has(key)) || new Set(value).size !== value.length) subjectFailure(`${path} contains an unknown or duplicate subject key.`);
    return value;
  };
  const time = (value, path) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail(`${path} must be a finite nonnegative global time.`);
    if (value > plan.duration) fail(`${path} is ${value} seconds, beyond the finished ${plan.duration.toFixed(3)}-second video. Increase the chunk count or change the requested timing; fixed events are not shortened or moved.`);
    return value;
  };
  const chunks = list(data.chunks, 'chunks', plan.chunkCount, plan.chunkCount).map((chunk, i) => {
    record(chunk, ['style', 'opening', 'subjects', 'summary', 'soundscape', 'music'], `chunks[${i}]`);
    return Object.fromEntries(Object.entries(chunk).map(([key, value]) => [key, key === 'subjects' ? refs(value, `chunks[${i}].subjects`, 1) : text(value, `chunks[${i}].${key}`)]));
  });
  let previousCut = 0;
  const cuts = list(data.cuts, 'cuts', 64).map((cut, i) => {
    record(cut, ['time', 'subjects', 'description'], `cuts[${i}]`);
    const at = time(cut.time, `cuts[${i}].time`);
    if (at <= previousCut || at >= plan.duration) fail('Cuts must be strictly increasing and inside the finished video.');
    previousCut = at;
    return { time: at, subjects: refs(cut.subjects, `cuts[${i}].subjects`), description: text(cut.description, `cuts[${i}].description`) };
  });
  const boundaries = [...new Set([...plan.chunks.slice(1).map(chunk => chunk.globalStart), ...cuts.map(cut => cut.time)])].sort((a, b) => a - b);
  const speakers = new Map();
  let previousStart = -1;
  const events = list(data.events, 'events', 256).map((event, i) => {
    record(event, ['start', 'end', 'subjects', 'action', 'continuation', 'dialogue'], `events[${i}]`);
    const start = time(event.start, `events[${i}].start`), end = event.end === null ? null : time(event.end, `events[${i}].end`);
    if (start < previousStart) fail('Events must be ordered by increasing global start time; simultaneous starts are allowed.');
    previousStart = start;
    if (end !== null && end <= start) fail(`events[${i}] must end after it starts, or use null for a point event.`);
    const involved = refs(event.subjects, `events[${i}].subjects`);
    const action = text(event.action, `events[${i}].action`, { empty: true });
    const continuation = text(event.continuation, `events[${i}].continuation`, { empty: true });
    const crosses = end !== null && boundaries.some(boundary => start < boundary && end > boundary);
    let dialogue = null;
    if (event.dialogue !== null) {
      record(event.dialogue, ['speaker', 'language', 'words', 'delivery', 'voiceover'], `events[${i}].dialogue`);
      const d = event.dialogue;
      if (typeof d.speaker !== 'string' || !subjects.has(d.speaker)) subjectFailure(`events[${i}].dialogue has an unknown speaker key.`);
      const language = text(d.language, `events[${i}].dialogue.language`, { max: 50 });
      if (/[\[\]\r\n<>]/.test(language) || typeof d.voiceover !== 'boolean') fail(`events[${i}].dialogue has an invalid language or voiceover flag.`);
      dialogue = { speaker: d.speaker, language, words: text(d.words, `events[${i}].dialogue.words`, { words: true }), delivery: text(d.delivery, `events[${i}].dialogue.delivery`, { empty: true }), voiceover: d.voiceover };
      if (crosses) fail(`Dialogue at ${start}–${end} seconds spans a chunk join or camera cut. Give its exact words separate timed segments at the boundary, or adjust the requested speech timing/chunk settings; no words were repeated or truncated.`);
      if (!speakers.has(d.speaker)) speakers.set(d.speaker, `S${speakers.size + 1}`);
    }
    if (!action && !dialogue) fail(`events[${i}] needs an action or dialogue.`);
    if (crosses && !continuation) fail(`events[${i}] crosses a chunk join or cut and needs continuation prose describing the ongoing action without restarting it.`);
    return { start, end, subjects: involved, action, continuation, dialogue };
  });
  assertStoryboardPlanSourceTiming([...events, ...cuts.map(cut => ({ start: cut.time, end: null }))], input);
  const tags = keys => keys.map(key => subjects.get(key).label).join(', ');
  const explicitlySilent = !input.rewriteInstructions && /\b(?:complete|total|absolute) silence\b|\b(?:completely|entirely|fully) silent\b|\bsilent video\b|\bno audio\b/i.test(input.prompt);
  const silent = input.audio === 'silent' || explicitlySilent;
  const noMusic = silent || input.music === 'none' || !input.rewriteInstructions && /\b(?:no|without|omit) (?:background |non-diegetic )?(?:music|score)\b/i.test(input.prompt);
  const output = [`[shared]\n${shared}`];
  for (const [index, chunk] of plan.chunks.entries()) {
    const presentation = chunks[index], offset = chunk.sampleStartFrame / plan.fps;
    const chunkCuts = cuts.filter(cut => cut.time >= chunk.globalStart && cut.time < chunk.globalEnd);
    const joinCut = chunkCuts.find(cut => cut.time === chunk.globalStart);
    const innerCuts = chunkCuts.filter(cut => cut.time > chunk.globalStart);
    let previousCutTime = 0;
    for (const cut of innerCuts) {
      const renderedTime = Math.round((cut.time - offset) * 1000) / 1000;
      if (renderedTime <= previousCutTime || renderedTime >= chunk.localEnd) fail(`A camera cut in chunk ${chunk.index} cannot be represented as a distinct interior millisecond timestamp. Separate those cut times or move the cut away from the clip endpoint.`);
      previousCutTime = renderedTime;
    }
    const windows = [chunk.globalStart, ...innerCuts.map(cut => cut.time), chunk.globalEnd];
    const appearances = new Map(), voiced = new Set();
    const mark = (keys, shot) => { for (const key of keys) { if (!appearances.has(key)) appearances.set(key, new Set()); appearances.get(key).add(shot); } };
    const narrative = [[presentation.style, ...(single && shared ? [shared] : [])].map(sentence).join(' ')], framed = [];
    const frameAt = (frame, where, shot) => { framed.push({ frame, where, shot, time: seconds(frame.start - offset) }); return placeFrame(frame, use, where); };
    for (let shot = 1; shot < windows.length; shot++) {
      const from = windows[shot - 1], to = windows[shot], shown = pictured.filter(frame => frame.start >= from && (frame.start < to || to === plan.duration && frame.start === to));
      const opens = shown.find(frame => frame.start === from);
      if (shot === 1) {
        mark(presentation.subjects, shot);
        narrative.push(`[Shot 1] ${opens ? `${frameAt(opens, 'opens', shot)} ` : ''}${tags(presentation.subjects)}: ${sentence(presentation.opening)}`);
        if (joinCut && joinCut.description !== FRAME_CUT) { mark(joinCut.subjects, shot); narrative.push(`${tags(joinCut.subjects)}${joinCut.subjects.length ? ': ' : ''}${sentence(joinCut.description)}`); }
      } else {
        const cut = innerCuts[shot - 2]; mark(cut.subjects, shot);
        const described = opens && cut.description === FRAME_CUT ? '' : `${tags(cut.subjects)}${cut.subjects.length ? ': ' : ''}${sentence(cut.description)}`;
        narrative.push(`[Shot ${shot}] At ${cutTime(from - offset)}, ${[opens ? frameAt(opens, 'cut', shot) : '', described].filter(Boolean).join(' ')}`);
      }
      // A frame in the middle of a shot is a moment of its own, told before the action that starts with it.
      const passing = shown.filter(frame => frame !== opens);
      const passUntil = time => { while (passing.length && passing[0].start <= time) { const frame = passing.shift(); narrative.push(`At ${seconds(frame.start - offset)} seconds, ${frameAt(frame, frame.start === plan.duration ? 'ends' : 'passes', shot)}`); } };
      for (const event of events) {
        const isPoint = event.end === null;
        const atFinalEnd = to === plan.duration && event.start === to;
        if (isPoint ? event.start < from || event.start >= to && !atFinalEnd : event.end <= from || event.start >= to) continue;
        const start = Math.max(event.start, from), end = isPoint ? null : Math.min(event.end, to);
        passUntil(start);
        if (end !== null && Number(seconds(end - offset)) <= Number(seconds(start - offset))) fail('An event segment is too short to express at nanosecond precision. Use a point event or separate its times.');
        const eventText = start > event.start ? event.continuation : event.action;
        mark(event.subjects, shot);
        const cue = end === null ? `At ${seconds(start - offset)} seconds,` : `From ${seconds(start - offset)} to ${seconds(end - offset)} seconds,`;
        let rendered = eventText ? `${tags(event.subjects)}${event.subjects.length ? ': ' : ''}${sentence(eventText)}` : '';
        if (event.dialogue) {
          const d = event.dialogue, subject = subjects.get(d.speaker); mark([d.speaker], shot);
          const voice = subject.voice && !voiced.has(d.speaker) && !silent ? ` (speaking voice: ${subject.voice.description})` : '';
          voiced.add(d.speaker);
          const delivery = d.voiceover ? `says in an off-screen voiceover${d.delivery ? `, ${d.delivery}` : ''}` : d.delivery || 'says with synchronized mouth movement';
          rendered += `${rendered ? ' ' : ''}${subject.label}, ${subject.name} (${speakers.get(d.speaker)})${voice} ${delivery}, <d>[${d.language}] ${d.words}</d>${d.voiceover ? ` ${subject.name}'s lips remain completely closed.` : ''}`;
        }
        narrative.push(`${cue} ${rendered}`);
      }
      passUntil(Infinity);
    }
    const used = [...subjects.values()].filter(subject => appearances.has(subject.key));
    const tasks = [...(framed.length && use === 'exact' ? ['keyframe completion'] : []), ...(!framed.length || use === 'layout' || used.some(subject => subject.pictures.length) ? ['reference generation'] : [])];
    const fields = {
      subject_definitions: [...used.map(subject => `${subject.label} is ${sentence(subject.name)} ${sentence(subject.description)}${subject.pictures.length ? ` Reference sources: ${subject.pictures.map(slot => `<Picture ${slot}>`).join(', ')}.` : ''}${subject.voice && !silent ? ` Speaking voice: ${subject.voice.description}` : ''}`), ...framed.map(item => defineFrame(item.frame, use, item.where, item.shot, item.time))].join('\n'),
      summary: `[${tasks.join(' + ')}] ${presentation.summary}`,
      retention_analysis: [...used.map(subject => `${subject.label} (appears in ${[...appearances.get(subject.key)].map(shot => `[Shot ${shot}]`).join(', ')}): ${subject.retention} - ${subject.reason}`), ...framed.map(item => keepFrame(item.frame, use, item.shot))].join('\n'),
      detailed_description: narrative.join('\n'),
      overall_soundscape: silent ? 'N/A' : presentation.soundscape,
      non_diegetic_music: noMusic ? 'N/A' : presentation.music,
    };
    const sections = STORYBOARD_FIELDS.map(field => `${field}:\n${fields[field]}`).join('\n\n');
    if (single) output.splice(0, 1, sections); else output.push(`[chunk ${chunk.index}]\n${sections}`);
  }
  const result = output.join('\n\n');
  if (result.length > MAX_OUTPUT) fail('The compiled storyboard is too long; use fewer chunks or a shorter brief.');
  if (fixes.length) { try { onSubjectFix?.(fixes); } catch { /* Reporting must not change the compiled scene. */ } }
  if (formatFixes.length) { try { onFormatFix?.(formatFixes); } catch { /* Reporting must not change the compiled scene. */ } }
  return result;
}
