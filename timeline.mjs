// Browser-safe, deterministic reading and editing of the times in a script. No inference.
//
// The script text is the only state. parseTimeline() reads it, and every edit
// takes what was read and returns new text, which the caller reads again. An
// edit replaces the numbers it changes at their exact place and leaves every
// other character alone, so no separate draft can drift away from the script.
export const MIN_BEAT_DURATION = 0.1;
const EPSILON = 1e-7;
// Written times are rounded to the millisecond, so a cue may sit this far outside its shot.
const ROUNDING = 0.0005;
const MAX_SOURCE_LENGTH = 80000;
const MAX_BEATS = 300;
const FPS = 24, OVERLAP = 22;

const FIELD = '(?:integrated_multimodal_description|subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)';
// Lines that start a new part of the script. Quoted wording never reaches past one.
const STRUCTURE = new RegExp(`^(?:\\[(?:shared|chunk [1-9]\\d*)\\][ \\t]*\\r?$|${FIELD}:)`, 'gm');
const FIELDS = new RegExp(`^(${FIELD}):[ \\t]*`, 'gm');
const NARRATIVES = ['integrated_multimodal_description', 'detailed_description'];

// A time is a number of seconds or a clock time. Seconds need their unit, so
// "at 45 degrees" and "from 2 to 4 steps" are never read as times.
const CLOCK = String.raw`\d{1,2}:[0-5]\d(?:\.\d{1,3})?`;
const NUMBER = String.raw`-?\d+(?:\.\d+)?`;
const TIME = `(?:${CLOCK}|${NUMBER})`;
const UNIT = String.raw`\s*(?:seconds?|secs?|s)\b`;
const CUES = [
  // From 1 to 3 seconds · Between 1s and 3s · From 0:01 to 0:03
  String.raw`\b(?:From|Between)\s+(?<from>${TIME})(?:${UNIT})?\s*(?:to|and|until|through|[-–—])\s*(?<to>${TIME})(?<rangeUnit>${UNIT})?`,
  // At 1–3 seconds
  String.raw`\bAt\s+(?<atFrom>${TIME})(?:${UNIT})?\s*[-–—]\s*(?<atTo>${TIME})(?<atRangeUnit>${UNIT})?`,
  // At the 2-second mark
  String.raw`\bAt\s+the\s+(?<mark>${NUMBER})(?<markUnit>[-\s]seconds?)\s+mark\b`,
  // At 2 seconds · At 0:02.500
  String.raw`\bAt\s+(?:(?:about|around|exactly|precisely|roughly|approximately)\s+)?(?<at>${TIME})(?<atUnit>${UNIT})?`,
  // 1–3s: … (only where a sentence starts)
  String.raw`(?<![\w.:])(?<bareFrom>${TIME})(?:${UNIT})?\s*[-–—]\s*(?<bareTo>${TIME})(?<bareUnit>${UNIT})?(?=\s*[:,])`,
].join('|');

// Time wording that an edit leaves as written: a bare number after a time
// preposition ("after 2"), a number with a time unit ("two seconds", "5s") but
// not an age or decade ("in her 30s"), and a clock time. Plain counts ("over
// one shoulder", "three steps") are not times.
const TIME_UNIT = '(?:s|secs?|seconds?|ms|milliseconds?|mins?|minutes?)';
const OTHER_TIMES = new RegExp(
  `(?:\\b(?:for|after|before|until|within|by)\\s+)?(?:\\b(?:at|from|after|before|until|by)\\s+-?\\d+(?:\\.\\d+)?(?![\\d.]*\\d)(?!\\s*(?:[%°]|(?!(?:${TIME_UNIT}|to|and|or|through|until)\\b)\\p{L}))`
  + `|\\b(?!\\d*0s\\b)(?:-?\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\\s*(?:[-–—]\\s*\\d+(?:\\.\\d+)?\\s*)?${TIME_UNIT}\\b`
  + '|\\b\\d{1,2}:\\d{2}(?:\\.\\d+)?\\b)', 'giu');

const same = (a, b) => Math.abs(a - b) < EPSILON;
const near = (a, b) => Math.abs(a - b) <= ROUNDING + EPSILON;
const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
const tidy = value => String(Number(value.toFixed(3)));
const isClock = token => token.includes(':');
function readTime(token) {
  if (!isClock(token)) return Number(token);
  const [minutes, seconds] = token.split(':');
  return Number(minutes) * 60 + Number(seconds);
}

/** Times on the finished video's own clock, as the user thinks of them. */
export const onClock = (track, time) => time + track.offset;

/** Script wording as a person would read it: no tags, speaker IDs or dialogue markup. */
export function readableText(text) {
  return String(text ?? '')
    .replace(/<d>\s*(?:\[[^\]\n]{1,50}\])?\s*([\s\S]*?)<\/d>/gi, (_, words) => `“${words.trim()}”`)
    .replace(/^\s*(?:<(?:Subject|Picture|Video|Audio) \d+>(?:\s*,\s*|\s+and\s+)?)+:\s*/i, '')
    .replace(/<Subject \d+>,\s+(?=\p{Lu})/gu, '')
    .replace(/\s*\(S\d+(?:,\s*S\d+)*\)/g, '')
    .replace(/<(Subject|Picture|Video|Audio) (\d+)>/g, '$1 $2')
    .replace(/<\/?d>|<scenetrans>|<cutoff>/gi, '')
    .replace(/\s+/g, ' ').trim();
}

/** How long the spoken words in some script text take at a natural pace, in seconds. */
export function spokenSeconds(text) {
  let total = 0;
  for (const [, words] of String(text ?? '').matchAll(/<d>\s*(?:\[[^\]\n]{1,50}\])?\s*([\s\S]*?)<\/d>/gi)) {
    const wide = words.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0;
    const spaced = words.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
    total += wide / 4.5 + spaced / 2.5;
  }
  return total;
}

// ---- Reading -------------------------------------------------------------

function checkedOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Timeline settings must be an object.');
  const outputFormat = options.outputFormat ?? 'h3';
  if (!['h3', 'storyboard'].includes(outputFormat)) throw new Error('Choose H3 or storyboard for the timeline.');
  const duration = options.duration ?? 5;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > 600) throw new Error('Set a clip length between 0 and 600 seconds to use the timeline.');
  const secondsPerChunk = options.storyboard?.secondsPerChunk ?? 10;
  if (typeof secondsPerChunk !== 'number' || !Number.isFinite(secondsPerChunk) || secondsPerChunk <= 0 || secondsPerChunk > 15) throw new Error('Set the seconds per chunk between 0 and 15 to use the timeline.');
  return { outputFormat, duration, secondsPerChunk, chunkCount: options.storyboard?.chunkCount, durationEstimated: options.durationEstimated === true };
}

// Director uses Python round() (ties to even), 17-frame steps and a 22-frame overlap.
function chunkFrames(secondsPerChunk) {
  const value = secondsPerChunk * FPS, floor = Math.floor(value);
  const rounded = value - floor === 0.5 ? floor + floor % 2 : Math.round(value);
  return Math.max(39, Math.min(362, 17 * Math.ceil((rounded - 5) / 17) + 5));
}

// Hide quoted wording and dialogue without moving any position in the text, so a
// time someone says or a sign shows is never taken for a cue. Quotes are matched
// within one part of the script; one left open hides only the rest of its shot.
function protect(source) {
  const chars = source.split('');
  const ends = new Set(), open = [];
  const bounds = [...new Set([0, ...[...source.matchAll(STRUCTURE)].map(match => match.index), source.length])];
  for (let b = 0; b + 1 < bounds.length; b++) {
    const part = source.slice(bounds[b], bounds[b + 1]), lower = part.toLowerCase();
    for (let i = 0; i < part.length;) {
      const block = quotedBlock(part, lower, i);
      if (!block) { i++; continue; }
      if (block.open) open.push(bounds[b] + i);
      else if (/(?:[.!?]["”’']|[.!?]<\/d>)$/.test(part.slice(i, block.end)) && /^\s+[A-Z<\d]/.test(part.slice(block.end))) ends.add(bounds[b] + block.end);
      for (let at = i; at < block.end; at++) if (part[at] !== '\n' && part[at] !== '\r') chars[bounds[b] + at] = ' ';
      i = block.end;
    }
  }
  return { mask: chars.join(''), ends, open };
}

const isWordCharacter = value => /[\p{L}\p{N}]/u.test(value ?? '');
function quotedBlock(part, lower, i) {
  const rest = () => { const shot = part.slice(i + 1).search(/\[Shot \d+\]/); return { end: shot < 0 ? part.length : i + 1 + shot, open: true }; };
  if (lower.startsWith('<d>', i)) {
    const close = lower.indexOf('</d>', i + 3), another = lower.indexOf('<d>', i + 3);
    if (another >= 0 && (close < 0 || another < close)) return { end: another, open: true };
    return close < 0 ? rest() : { end: close + 4 };
  }
  const quote = part[i], previous = part[i - 1];
  if (!'"“‘\''.includes(quote) || previous === '\\') return null;
  const single = quote === '\'' || quote === '‘';
  // A quote mark after a letter or digit closes something or is an apostrophe or inch mark.
  if (quote !== '“' && quote !== '‘' && isWordCharacter(previous)) return null;
  if (single && (!/\S/.test(part[i + 1] ?? '') || /^(?:\d0s|til|em|cause|n|round|bout|tis|twas)\b/i.test(part.slice(i + 1, i + 9)))) return null;
  const closing = quote === '“' ? '”' : quote === '‘' ? '’' : quote;
  for (let at = i + 1; at < part.length; at++) {
    if (part[at] !== closing || part[at - 1] === '\\') continue;
    if (single && isWordCharacter(part[at - 1]) && isWordCharacter(part[at + 1])) continue;
    return { end: at + 1 };
  }
  // A lone single quote is an apostrophe ('90s, ’til), not an unfinished quotation.
  return single ? null : rest();
}

function sentenceSpans(source, mask, ends, from, to) {
  const spans = [];
  let start = from;
  for (let i = from; i < to; i++) {
    let boundary = ends.has(i + 1) ? i + 1 : -1;
    if (/[.!?]/.test(mask[i]) && (i === to - 1 || /\s/.test(mask[i + 1]))) {
      const word = mask.slice(Math.max(from, i - 24), i).match(/([\p{L}.]+)$/u)?.[1] ?? '';
      const abbreviation = mask[i] === '.' && (/^(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)$/i.test(word) || /^[A-Z]$/.test(word));
      if (!abbreviation) boundary = i + 1;
    }
    if (mask[i] === '\n' && /^\s*\n/.test(mask.slice(i + 1, to))) boundary = i + 1;
    if (boundary >= 0 && source.slice(start, boundary).trim()) {
      while (boundary < to && /\s/.test(source[boundary])) boundary++;
      spans.push(trimmedSpan(source, start, boundary)); start = boundary; i = boundary - 1;
    }
  }
  if (source.slice(start, to).trim()) spans.push(trimmedSpan(source, start, to));
  return spans;
}

/** Wording that holds for a whole shot, such as “No subtitles.” or “Keep the camera locked.”, is no action with a time. */
export function holdsThroughout(text) {
  const value = text.trim();
  return /^(?:no|nobody|nothing|none|do not|don['’]t|never|avoid|without|keep|preserve|maintain|ensure|there (?:is|are) no)\b/i.test(value) && !/\b(?:until|then)\b/i.test(value)
    || /\bthroughout\b|\bremains? (?:\w+ly )?(?:consistent|unchanged|constant|static|locked|fixed|the same)\b/i.test(value) && !/\b(?:while|as|until|then|before|after)\b/i.test(value);
}
// Sentences grouped into actions: what holds throughout stays with the action before it.
function actionSpans(source, spans) {
  const actions = [];
  for (const span of spans) if (actions.length && holdsThroughout(source.slice(span.start, span.end))) actions.at(-1).end = span.end; else actions.push({ ...span });
  return actions;
}
/** The sentences of some script wording, without splitting quotations or dialogue. */
export function splitSentences(text) {
  const { mask, ends } = protect(text);
  return sentenceSpans(text, mask, ends, 0, text.length).map(span => text.slice(span.start, span.end));
}

function trimmedSpan(source, start, end) {
  while (start < end && /\s/.test(source[start])) start++;
  while (end > start && /\s/.test(source[end - 1])) end--;
  return { start, end };
}

// Every timing cue between two positions, with the exact place of each number.
function readCues(source, mask, from, to) {
  const part = mask.slice(from, to), cues = [];
  for (const match of part.matchAll(new RegExp(CUES, 'dgi'))) {
    const groups = match.groups, where = match.indices.groups;
    const names = groups.from !== undefined ? ['from', 'to', 'rangeUnit'] : groups.atFrom !== undefined ? ['atFrom', 'atTo', 'atRangeUnit']
      : groups.mark !== undefined ? ['mark', null, 'markUnit'] : groups.at !== undefined ? ['at', null, 'atUnit'] : ['bareFrom', 'bareTo', 'bareUnit'];
    const last = groups[names[1] ?? names[0]];
    if (groups[names[2]] === undefined && !isClock(last)) continue;
    const before = source.slice(from, from + match.index);
    const sentence = !before.trim() || /[.!?:;>"”’)\]]\s*$/.test(before) || /\n[ \t]*$/.test(before);
    if (names[0] === 'bareFrom' && !sentence) continue;
    const after = part.slice(match.index + match[0].length);
    if (isClock(last) && /^\s*(?:[ap]\.?m\b|o['’]clock)/i.test(after)) continue;
    const spans = names.slice(0, 2).filter(Boolean).map(name => ({ start: from + where[name][0], end: from + where[name][1], text: groups[name] }));
    cues.push({
      start: readTime(spans[0].text), end: readTime(spans.at(-1).text), kind: spans.length > 1 ? 'range' : 'point', spans, sentence,
      cueStart: from + match.index, cueEnd: from + match.index + match[0].length + after.match(/^[ \t]*[,:]?[ \t]*/)[0].length,
    });
  }
  return cues;
}

// The time that says when a shot after the first begins, in its usual form or a looser one.
function readCut(mask, from, to) {
  const part = mask.slice(from, to);
  const match = part.match(new RegExp(String.raw`^\s*(?<phrase>\(?(?:At\s+)?(?<time>${TIME})(?<unit>${UNIT})?\)?(?!\s*(?:[-–—]|to\b|and\b|until\b|through\b))(?:[ \t]*[,:])?)[ \t]*`, 'di'));
  if (!match || (match.groups.unit === undefined && !isClock(match.groups.time))) return null;
  const [start, end] = match.indices.groups.phrase;
  return { time: readTime(match.groups.time), start: from + start, end: from + end, contentStart: from + match[0].length };
}

// Every shot needs a window. A cut the script does not give, or gives in an
// impossible place, is estimated from the actions around it until the user sets it.
function resolveCuts(shots, window) {
  shots[0].start = window.start;
  let last = window.start;
  for (const shot of shots.slice(1)) {
    const at = shot.cut?.time;
    if (at > last + 0.001 && at < window.end - 0.001) { shot.start = at; last = at; }
  }
  for (let i = 1; i < shots.length; i++) {
    const shot = shots[i];
    if (shot.start !== undefined) continue;
    let next = i + 1;
    while (next < shots.length && shots[next].start === undefined) next++;
    const from = shots[i - 1].start, to = shots[next]?.start ?? window.end;
    const hint = [shot.cues[0]?.start, shots[i - 1].cues.at(-1)?.end].find(value => value > from + MIN_BEAT_DURATION && value < to - MIN_BEAT_DURATION);
    shot.start = hint ?? from + (to - from) / (next - i + 1);
    shot.estimatedCut = true;
  }
  shots.forEach((shot, i) => { shot.end = shots[i + 1]?.start ?? window.end; });
}

// Share a window between actions that have no times of their own. Spoken lines
// get the time they need when there is room; everything else shares the rest.
function shareTime(texts, start, end, offset) {
  const total = end - start, needs = texts.map(spokenSeconds);
  let lengths = texts.map(() => total / texts.length);
  const tight = needs.map((need, i) => need > lengths[i]);
  if (tight.some(Boolean)) {
    const spoken = needs.reduce((sum, need, i) => sum + (tight[i] ? need : 0), 0), others = tight.filter(value => !value).length;
    if (others ? (total - spoken) / others >= 0.5 : spoken <= total) lengths = needs.map((need, i) => tight[i] ? need : (total - spoken) / others);
    else { const weights = needs.map(need => Math.max(need, 1)), sum = weights.reduce((a, b) => a + b, 0); lengths = weights.map(weight => total * weight / sum); }
  }
  const edges = [start];
  for (const length of lengths) edges.push(edges.at(-1) + length);
  // They land on tenths of the video's clock when there is room, and otherwise
  // on the milliseconds they would be written as.
  const tenths = Math.min(...lengths) >= 0.3;
  for (let i = 1; i < edges.length - 1; i++) edges[i] = milliseconds(tenths ? Math.round((edges[i] + offset) * 10) / 10 - offset : edges[i], { start, end });
  edges[edges.length - 1] = end;
  return texts.map((_, i) => [edges[i], edges[i + 1]]);
}

function describe(beat, text) {
  return { ...beat, text, label: readableText(text) || 'Timed moment', spoken: spokenSeconds(text) };
}

function readTrack(source, protectedText, shot, index) {
  const { mask, ends, open } = protectedText;
  const track = { id: `track-${index + 1}`, label: shot.label, group: shot.group, chunk: shot.chunk, number: shot.number, start: shot.start, end: shot.end, offset: shot.offset,
    cut: shot.first ? null : { time: shot.start, estimated: Boolean(shot.estimatedCut), written: shot.cut?.time ?? null, start: shot.cut?.start ?? shot.labelEnd, end: shot.cut?.end ?? shot.labelEnd },
    sourceStart: shot.labelStart, sourceEnd: shot.contentEnd, editable: true, estimated: false, reason: '', notes: [], opening: '', beats: [],
    text: source.slice(shot.contentStart, shot.contentEnd).trim() };
  const readOnly = reason => ({ ...track, editable: false, estimated: false, beats: [], reason });
  if (track.end - track.start < 0.001) return readOnly('This shot has no time of its own.');
  if (open.some(at => at >= shot.contentStart && at < shot.contentEnd)) track.notes.push('A quotation or <d> line here is never closed, so nothing after it can be timed. Close it in the script.');
  const cues = shot.cues.filter(cue => !cue.spans.every(span => isClock(span.text) && !span.text.includes('.') && readTime(span.text) >= 60 && readTime(span.text) > track.end));
  let rest = mask.slice(shot.contentStart, shot.contentEnd);
  for (const cue of cues) rest = rest.slice(0, cue.cueStart - shot.contentStart) + ' '.repeat(cue.cueEnd - cue.cueStart) + rest.slice(cue.cueEnd - shot.contentStart);
  const others = [...new Set([...rest.matchAll(OTHER_TIMES)].map(match => match[0].replace(/\s+/g, ' ')))];
  if (others.length) track.notes.push(`The text also says ${others.slice(0, 3).map(value => `“${value}”`).join(', ')}. Timing changes leave that as written, so check that it still fits.`);
  if (cues.length > MAX_BEATS) return readOnly(`This shot has more than ${MAX_BEATS} timed actions. Split it into shorter shots in the script.`);
  if (cues.length) {
    track.opening = source.slice(shot.contentStart, cues[0].cueStart).trim();
    track.beats = cues.map((cue, i) => {
      const span = trimmedSpan(source, cue.cueEnd, cues[i + 1]?.cueStart ?? shot.contentEnd);
      const valid = cue.start >= track.start - ROUNDING - EPSILON && cue.end <= track.end + ROUNDING + EPSILON && (cue.kind === 'point' || cue.end > cue.start);
      return describe({ id: `beat-${i + 1}`, kind: cue.kind, start: cue.start, end: cue.end, valid, estimated: false, sentence: cue.sentence,
        spans: cue.spans, cueStart: cue.cueStart, textStart: span.start, textEnd: span.end }, source.slice(span.start, span.end));
    });
    return track;
  }
  const sentences = sentenceSpans(source, mask, ends, shot.contentStart, shot.contentEnd);
  let lead = Math.min(1, sentences.length);
  while (lead < sentences.length && holdsThroughout(source.slice(sentences[lead].start, sentences[lead].end))) lead++;
  track.opening = lead ? source.slice(sentences[0].start, sentences[lead - 1].end) : '';
  const actions = actionSpans(source, sentences.slice(lead));
  if (!actions.length) return readOnly(sentences.length ? 'This shot describes one continuous moment, so there is nothing inside it to time.' : 'This shot has no text yet.');
  if (actions.length > MAX_BEATS || (track.end - track.start) / actions.length < 0.01) return readOnly('This shot has too many sentences for its length. Shorten it in the script.');
  const texts = actions.map(span => source.slice(span.start, span.end));
  // Estimates are exactly what an edit would write, even where a shot's edge falls between two milliseconds.
  const times = shareTime(texts, track.start, track.end, track.offset).map(pair => pair.map(time => milliseconds(time, track)));
  track.beats = actions.map((span, i) => describe({ id: `beat-${i + 1}`, kind: 'range', start: times[i][0], end: times[i][1], valid: true, estimated: true, sentence: true,
    spans: [], cueStart: span.start, textStart: span.start, textEnd: span.end }, texts[i]));
  track.estimated = true;
  return track;
}

/**
 * Read a script's shots, cuts and timed actions. Works on H3 prompts, on
 * storyboard scripts with [chunk N] headings, and on plain prose.
 */
export function parseTimeline(source, rawOptions = {}) {
  if (typeof source !== 'string' || source.length > MAX_SOURCE_LENGTH || source.includes('\0')) throw new Error('Use script text of at most 80,000 characters for the timeline.');
  const options = checkedOptions(rawOptions);
  const protectedText = protect(source), { mask } = protectedText;
  const warnings = [];
  const headings = [...mask.matchAll(/^\[chunk ([1-9]\d*)\][ \t]*\r?$/gm)];
  const storyboard = headings.length > 0 || options.outputFormat === 'storyboard';
  const frames = chunkFrames(options.secondsPerChunk);
  const fields = [...mask.matchAll(FIELDS)];
  // Each chunk, or the whole script when there are none, holds one narrative.
  const bodies = headings.length ? headings.map((heading, i) => ({ chunk: Number(heading[1]), start: heading.index + heading[0].length, end: headings[i + 1]?.index ?? source.length }))
    : [{ chunk: storyboard ? 1 : null, start: 0, end: source.length }];
  const parts = bodies.flatMap(({ chunk, start, end }) => {
    const inside = fields.filter(field => field.index >= start && field.index < end);
    const narratives = inside.map((field, i) => ({ chunk, name: field[1], start: field.index + field[0].length, end: inside[i + 1]?.index ?? end })).filter(part => NARRATIVES.includes(part.name));
    // Wording without H3 headings is still a script with times in it.
    return narratives.length ? narratives : [{ chunk, start, end: inside[0]?.index ?? end }].filter(part => source.slice(part.start, part.end).trim());
  });
  if (!parts.length && source.trim()) warnings.push('The main description is missing from this script, so there is nothing to time.');
  const shots = [];
  for (const part of parts) {
    const { chunk } = part;
    const labels = [...mask.slice(part.start, part.end).matchAll(/\[Shot (\d+)\]/g)];
    const found = labels.map((label, i) => ({ number: Number(label[1]), first: i === 0, labelStart: part.start + label.index, labelEnd: part.start + label.index + label[0].length,
      contentEnd: part.start + (labels[i + 1]?.index ?? part.end - part.start) }));
    if (!found.length) found.push({ number: 1, first: true, labelStart: part.start, labelEnd: part.start, contentEnd: part.end });
    for (const shot of found) {
      shot.cut = shot.first ? null : readCut(mask, shot.labelEnd, shot.contentEnd);
      shot.contentStart = shot.cut?.contentStart ?? shot.labelEnd;
      shot.cues = readCues(source, mask, shot.contentStart, shot.contentEnd);
      shot.group = shots.length;
      shot.chunk = chunk;
      shot.label = storyboard ? `Chunk ${chunk}${found.length > 1 ? ` · Shot ${shot.number}` : ''}` : labels.length ? `Shot ${shot.number}` : 'Scene';
      shot.offset = storyboard ? (chunk - 1) * (frames - OVERLAP) / FPS : 0;
    }
    shots.push({ chunk, found });
  }
  // A script whose length was never saved is at least as long as its last time.
  const latest = Math.max(0, ...shots.flatMap(group => group.found.flatMap(shot => [shot.cut?.time ?? 0, ...shot.cues.map(cue => cue.end)])).filter(Number.isFinite));
  const duration = options.durationEstimated && !storyboard && latest > options.duration && latest <= 600 ? Math.ceil(latest * 10) / 10 : options.duration;
  const tracks = [];
  for (const group of shots) {
    resolveCuts(group.found, storyboard ? { start: group.chunk > 1 ? OVERLAP / FPS : 0, end: frames / FPS } : { start: 0, end: duration });
    for (const shot of group.found) tracks.push(readTrack(source, protectedText, shot, tracks.length));
  }
  const chunkCount = headings.length || 1;
  if (storyboard && headings.length && Number.isInteger(options.chunkCount) && options.chunkCount !== headings.length && options.outputFormat === 'storyboard') warnings.push(`This script has ${headings.length} ${headings.length === 1 ? 'chunk' : 'chunks'}, and its settings say ${options.chunkCount}. The timeline follows the script.`);
  if (headings.some((heading, i) => Number(heading[1]) !== i + 1)) warnings.push('The [chunk] headings are not numbered 1, 2, 3 in order. Times follow the numbers as written.');
  for (const track of tracks) {
    if (track.cut?.estimated) {
      const where = `The cut to ${track.label} at ${tidy(onClock(track, track.start))} s is an estimate`;
      warnings.push(track.cut.written === null ? `${where}, because the script does not say when it happens. Your next timing change writes it in.`
        : `${where}, because the script says ${tidy(track.cut.written + track.offset)} s, which is not between its neighbours. Set a new time to correct it.`);
    }
    const misplaced = track.beats.filter(beat => !beat.valid).length;
    if (misplaced) warnings.push(`${track.label}: ${misplaced === 1 ? 'one action is' : `${misplaced} actions are`} timed outside the shot or end${misplaced === 1 ? 's' : ''} before starting. Select ${misplaced === 1 ? 'it' : 'each one'} and set new times.`);
  }
  return { source, tracks, warnings,
    options: { outputFormat: storyboard ? 'storyboard' : 'h3', duration, storyboard: { secondsPerChunk: options.secondsPerChunk, chunkCount } },
    duration: storyboard ? Math.max(0, ...tracks.map(track => track.end + track.offset)) : duration };
}

// ---- Deciding new times --------------------------------------------------

const leastLength = beat => Math.min(MIN_BEAT_DURATION, Math.max(0.001, beat.end - beat.start));
const windowText = track => `${tidy(onClock(track, track.start))} to ${tidy(onClock(track, track.end))} seconds`;

function findBeat(track, beatId) {
  const beat = track?.beats.find(item => item.id === beatId);
  if (!beat) throw new Error('Choose an action in this shot.');
  return beat;
}

/** Where an action sits once it is brought inside its shot. Actions in place are unchanged. */
export function usableTimes(track, beat) {
  if (beat.valid) return [beat.start, beat.end];
  const length = beat.kind === 'point' ? 0 : Math.min(track.end - track.start, beat.end > beat.start ? beat.end - beat.start : 1);
  const start = clamp(beat.start, track.start, track.end - length);
  return [start, start + length];
}

// The actions that a change to one action also moves. With 'link', those that
// touch it follow its edges; with 'push', everything after it keeps its
// distance; with 'free', nothing else moves.
function companions(track, beat, behaviour) {
  const others = track.beats.filter(other => other !== beat && other.valid);
  if (!beat.valid || behaviour === 'free') return { before: [], after: [], later: [] };
  if (behaviour === 'push') return { before: [], after: [], later: others.filter(other => other.start >= beat.end - ROUNDING - EPSILON && !near(other.start, beat.start)) };
  return {
    before: others.filter(other => other.kind === 'range' && near(other.end, beat.start) && other.start < beat.start - EPSILON),
    after: beat.kind === 'point' ? [] : others.filter(other => near(other.start, beat.end) && (other.kind === 'point' || other.end > beat.end + EPSILON)),
    later: [],
  };
}

/** How far an edge ('start', 'end') or a whole action ('move', by its start) can go. */
export function timeLimits(track, beatId, part, behaviour = 'link') {
  const beat = findBeat(track, beatId), [start, end] = usableTimes(track, beat), { before, after, later } = companions(track, beat, behaviour);
  const length = end - start, least = beat.kind === 'point' ? 0 : leastLength({ start, end });
  const room = later.length ? track.end - Math.max(...later.map(other => other.end)) : Infinity;
  const earliest = Math.max(track.start, ...before.map(other => other.start + leastLength(other)));
  const latestEnd = Math.min(track.end, end + room, ...after.filter(other => other.kind === 'range').map(other => other.end - leastLength(other)));
  if (part === 'start') return { min: earliest, max: Math.max(earliest, end - least) };
  if (part === 'end') return { min: start + least, max: Math.max(start + least, latestEnd) };
  return { min: earliest, max: Math.max(earliest, latestEnd - length) };
}

/**
 * The times every affected action gets when one action is given new ones.
 * Leave start or end out to keep that edge. Refuses what cannot be done and
 * says why; returns a Map of action id to { start, end }.
 */
export function planTimes(track, beatId, wanted, behaviour = 'link') {
  const beat = findBeat(track, beatId), point = beat.kind === 'point';
  // A typed time that names a shot's edge to the millisecond means that edge.
  const snap = value => Math.abs(value - track.start) <= ROUNDING + EPSILON ? track.start : Math.abs(value - track.end) <= ROUNDING + EPSILON ? track.end : value;
  // Less than a millisecond cannot be written, so it is no change at all.
  const choose = (value, current) => value === undefined || typeof value === 'number' && near(value, current) ? current : snap(value);
  const start = choose(wanted.start, beat.start), end = point ? start : choose(wanted.end, beat.end);
  if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)) throw new Error('Enter a time in seconds.');
  const low = track.start - (same(start, beat.start) ? ROUNDING : 0) - EPSILON, high = track.end + (same(end, beat.end) ? ROUNDING : 0) + EPSILON;
  if (!point && end - start < 0.001 - EPSILON && start >= low && end <= high) throw new Error('The end must come after the start.');
  if (start < low || end > high) throw new Error(`Keep this action inside its shot, from ${windowText(track)}.`);
  const times = new Map();
  if (!same(start, beat.start) || !same(end, beat.end)) times.set(beat.id, { start, end });
  const { before, after, later } = companions(track, beat, behaviour);
  const shift = end - beat.end;
  if (later.length && !same(shift, 0)) {
    const free = track.end - Math.max(...later.map(other => other.end));
    if (shift > free + EPSILON) throw new Error(`Only ${tidy(Math.max(0, free))} seconds are free after the last action in this shot, so the later actions cannot move that far.`);
    for (const other of later) times.set(other.id, { start: other.start + shift, end: other.end + shift });
  }
  if (!same(start, beat.start)) for (const other of before) {
    if (start - other.start < leastLength(other) - EPSILON) throw new Error(`That leaves too little time for the action before it (“${shorten(other.label)}”).`);
    times.set(other.id, { start: other.start, end: start });
  }
  if (!same(end, beat.end)) for (const other of after) {
    if (other.kind === 'range' && other.end - end < leastLength(other) - EPSILON) throw new Error(`That leaves too little time for the action after it (“${shorten(other.label)}”).`);
    times.set(other.id, { start: end, end: other.kind === 'point' ? end : other.end });
  }
  return times;
}

const shorten = text => text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;

// ---- Writing -------------------------------------------------------------

function edited(source, edits) {
  let text = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
  if (text.length > MAX_SOURCE_LENGTH) throw new Error('The timed script would exceed 80,000 characters. Shorten it first.');
  return text;
}

// Milliseconds, kept inside the shot even where its edge falls between two of them.
function milliseconds(time, window) {
  const low = Math.ceil((window.start - EPSILON) * 1000) / 1000, high = Math.floor((window.end + EPSILON) * 1000) / 1000;
  return clamp(Math.round(time * 1000) / 1000, low, high);
}

// Write a time the way the script wrote the one it replaces: seconds or a clock.
function written(time, window, like = '') {
  const value = milliseconds(time, window);
  if (!isClock(like)) return value.toFixed(3);
  const whole = Math.floor(value + EPSILON), thousandths = Math.round((value - whole) * 1000);
  const clock = `${String(Math.floor(whole / 60)).padStart(like.indexOf(':'), '0')}:${String(whole % 60).padStart(2, '0')}`;
  return thousandths || like.includes('.') ? `${clock}.${String(thousandths).padStart(3, '0')}` : clock;
}

const cutText = time => {
  const ms = Math.round(time * 1000);
  return `At ${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};

function numberEdits(beat, next, window) {
  const start = same(next.start, beat.start) ? beat.spans[0].text : written(next.start, window, beat.spans[0].text);
  const edits = start === beat.spans[0].text ? [] : [{ ...beat.spans[0], value: start }];
  if (beat.kind === 'point') return edits;
  const end = same(next.end, beat.end) ? beat.spans[1].text : written(next.end, window, beat.spans[1].text);
  if (readTime(end) <= readTime(start)) throw new Error('That action would be too short to write in milliseconds.');
  if (end !== beat.spans[1].text) edits.push({ ...beat.spans[1], value: end });
  return edits;
}

function editableTrack(model, trackId) {
  const track = model?.tracks?.find(item => item.id === trackId);
  if (!track?.editable) throw new Error(track?.reason || 'Choose a shot with actions to time.');
  return track;
}

// Only words that are plainly not names lose their capital after a cue.
const LOWERABLE = /^(?:The|An?|It|Its|He|She|They|His|Her|Their|Then|As|While|When|Both|This|That|These|Those|There|In|On|With|After|Before|Slowly|Suddenly|Finally|Meanwhile|Next|Now|Soon|Another|Each|Every|All)\b/;
function cuedSentence(source, at, start, end, window) {
  const lower = LOWERABLE.test(source.slice(at, at + 16));
  return { start: at, end: at + (lower ? 1 : 0), value: `From ${written(start, window)} to ${written(end, window)} seconds, ${lower ? source[at].toLowerCase() : ''}` };
}

const cutEdit = (track, time) => ({ start: track.cut.start, end: track.cut.end, value: `${track.cut.start === track.cut.end ? ' ' : ''}${cutText(time)},` });

// Estimates become real with the first edit, so the windows they define stop
// depending on the times being edited: every cut the script leaves out gets its
// estimated time, and an untimed shot's actions get their cues.
function withWrittenTimes(model, trackId, cues = true) {
  const track = model.tracks.find(item => item.id === trackId);
  const edits = model.tracks.filter(item => item.group === track.group && item.cut?.estimated).map(item => cutEdit(item, item.start));
  const timed = cues && track.estimated;
  if (timed) edits.push(...track.beats.map(beat => cuedSentence(model.source, beat.textStart, beat.start, beat.end, track)));
  if (!edits.length) return { model, track };
  const next = parseTimeline(edited(model.source, edits), model.options), ready = next.tracks.find(item => item.id === trackId);
  if (next.tracks.length !== model.tracks.length || ready.beats.length !== track.beats.length || timed && ready.estimated) throw new Error('These sentences could not be timed automatically. Add “From 0.000 to 2.000 seconds,” before an action in the script.');
  return { model: next, track: ready };
}

/** Give an action a new start or end, or both. Returns the new script text. */
export function retimeBeat(model, trackId, beatId, wanted, behaviour = 'link') {
  // Refuse before writing anything, against the times the user was looking at.
  if (!planTimes(editableTrack(model, trackId), beatId, wanted, behaviour).size) return { text: model.source, beatId };
  const ready = withWrittenTimes(model, trackId), times = planTimes(ready.track, beatId, wanted, behaviour);
  const edits = ready.track.beats.flatMap(beat => times.has(beat.id) ? numberEdits(beat, times.get(beat.id), ready.track) : []);
  return { text: edited(ready.model.source, edits), beatId };
}

/** Whether an action can trade places with the one before (-1) or after it (1). */
export function canMoveBeat(track, beatId, step) {
  const index = track.beats.findIndex(beat => beat.id === beatId);
  const [first, second] = [track.beats[Math.min(index, index + step)], track.beats[Math.max(index, index + step)]];
  return index >= 0 && Boolean(first && second && first !== second && first.sentence && second.sentence && first.text && second.text
    && first.valid && second.valid && first.end <= second.start + ROUNDING + EPSILON);
}

/** Swap an action with its neighbour. Each keeps its wording, its length and the pause between them. */
export function moveBeat(model, trackId, beatId, step) {
  if (step !== 1 && step !== -1) throw new Error('Move an action one place at a time.');
  if (!canMoveBeat(editableTrack(model, trackId), beatId, step)) throw new Error('These two actions overlap or share a sentence, so they cannot trade places. Change their times instead.');
  const { model: ready, track } = withWrittenTimes(model, trackId), { source } = ready;
  const index = track.beats.findIndex(beat => beat.id === beatId), first = track.beats[Math.min(index, index + step)], second = track.beats[Math.max(index, index + step)];
  const unit = (beat, start, end) => {
    const edits = numberEdits(beat, { start, end }, track).map(edit => ({ ...edit, start: edit.start - beat.cueStart, end: edit.end - beat.cueStart }));
    return edited(source.slice(beat.cueStart, beat.textEnd), edits);
  };
  const moved = unit(second, first.start, first.start + second.end - second.start), kept = unit(first, second.end - (first.end - first.start), second.end);
  // A cue must start its sentence, so wording without a full stop ends its line.
  const open = text => !/[.!?:;>"”’)\]]$/.test(text);
  const between = source.slice(first.textEnd, second.cueStart), after = source.slice(second.textEnd, track.sourceEnd);
  return { beatId: `beat-${index + step + 1}`, text: edited(source, [
    { start: first.cueStart, end: first.textEnd, value: moved },
    { start: first.textEnd, end: second.cueStart, value: open(moved) && !between.includes('\n') ? '\n' : between },
    { start: second.cueStart, end: second.textEnd, value: kept + (open(kept) && after.trim() && !/^[ \t]*\r?\n/.test(after) ? '\n' : '') },
  ]) };
}

const sentencesOf = (model, beat) => {
  const { mask, ends } = protect(model.source);
  return actionSpans(model.source, sentenceSpans(model.source, mask, ends, beat.textStart, beat.textEnd));
};

/** How many separate things happen in one action's time; more than one can be split up. */
export function splitCount(model, trackId, beatId) {
  const track = model.tracks.find(item => item.id === trackId), beat = track?.beats.find(item => item.id === beatId);
  return !beat || track.estimated || beat.kind !== 'range' || !beat.valid || !beat.sentence ? 0 : sentencesOf(model, beat).length;
}

/** Give each sentence inside one action its own share of that action's time. */
export function splitBeat(model, trackId, beatId) {
  findBeat(editableTrack(model, trackId), beatId);
  if (splitCount(model, trackId, beatId) < 2) throw new Error('This is a single action, so there is nothing to split.');
  const { model: ready, track } = withWrittenTimes(model, trackId), beat = findBeat(track, beatId), { source } = ready;
  const spans = sentencesOf(ready, beat), times = shareTime(spans.map(span => source.slice(span.start, span.end)), beat.start, beat.end, track.offset);
  return { beatId, text: edited(source, [
    ...numberEdits(beat, { start: beat.start, end: times[0][1] }, track),
    ...spans.slice(1).map((span, i) => cuedSentence(source, span.start, times[i + 1][0], times[i + 1][1], track)),
  ]) };
}

/** Whether a shot's actions follow one another, so they can be spread across it. */
export function canSpread(track) {
  return track.editable && track.beats.length > 1 && track.beats.every((beat, i) => beat.kind === 'range' && beat.valid && (!i || beat.start >= track.beats[i - 1].end - ROUNDING - EPSILON));
}

/** Share a shot's whole time between its actions, with enough for each spoken line. */
export function spreadBeats(model, trackId) {
  if (!canSpread(editableTrack(model, trackId))) throw new Error('Some actions in this shot overlap or are single moments, so they cannot be spread evenly.');
  const { model: ready, track } = withWrittenTimes(model, trackId), times = shareTime(track.beats.map(beat => beat.text), track.start, track.end, track.offset);
  return { text: edited(ready.source, track.beats.flatMap((beat, i) => numberEdits(beat, { start: times[i][0], end: times[i][1] }, track))) };
}

function cutPair(model, trackId) {
  const index = model.tracks.findIndex(track => track.id === trackId), track = model.tracks[index];
  if (!track?.cut) throw new Error('Only a shot that follows another has a cut to move.');
  return { previous: model.tracks[index - 1], track };
}

/** How early and how late a cut can go before it would squeeze out an action. */
export function cutLimits(model, trackId) {
  const { previous, track } = cutPair(model, trackId), at = track.start;
  const held = shot => shot.estimated ? [] : shot.beats.filter(beat => beat.valid);
  const min = Math.max(previous.start + MIN_BEAT_DURATION, ...held(previous).map(beat => beat.kind === 'point' ? beat.start : beat.start + leastLength(beat)));
  const max = Math.min(track.end - MIN_BEAT_DURATION, ...held(track).filter(beat => beat.kind === 'range' || !near(beat.start, at)).map(beat => beat.kind === 'point' ? beat.start : beat.end - leastLength(beat)));
  return { min: Math.min(min, at), max: Math.max(max, at) };
}

/**
 * Move the cut that starts a shot. Actions that run up to the cut follow it, and
 * actions in its way are trimmed, never removed.
 */
export function moveCut(model, trackId, time) {
  cutPair(model, trackId);
  const { model: ready } = withWrittenTimes(model, trackId, false), { previous, track } = cutPair(ready, trackId), { min, max } = cutLimits(ready, trackId), at = track.start;
  if (typeof time !== 'number' || !Number.isFinite(time)) throw new Error('Enter a time in seconds.');
  if (time < min - ROUNDING - EPSILON || time > max + ROUNDING + EPSILON) throw new Error(`This cut can go from ${tidy(onClock(track, min))} to ${tidy(onClock(track, max))} seconds without squeezing out an action.`);
  const cut = milliseconds(clamp(time, min, max), { start: previous.start, end: track.end });
  const edits = [cutEdit(track, cut)];
  if (!previous.estimated) for (const beat of previous.beats) if (beat.valid && beat.kind === 'range' && (near(beat.end, at) || beat.end > cut)) edits.push(...numberEdits(beat, { start: beat.start, end: cut }, { start: previous.start, end: cut }));
  if (!track.estimated) for (const beat of track.beats) if (beat.valid && (near(beat.start, at) || beat.start < cut)) edits.push(...numberEdits(beat, { start: cut, end: beat.kind === 'point' ? cut : beat.end }, { start: cut, end: track.end }));
  return { text: edited(ready.source, edits) };
}

/**
 * Change how long the clip is. Stretching moves every cut and action in
 * proportion; otherwise times stay put and the clip just ends elsewhere.
 */
export function setClipLength(model, seconds, { stretch = true } = {}) {
  if (model?.options.outputFormat === 'storyboard') throw new Error('A storyboard’s length comes from its chunks. Change the chunk settings in your brief and generate again.');
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || seconds > 600) throw new Error('Use a clip length between 0 and 600 seconds.');
  const before = model.options.duration, duration = Math.round(seconds * 1000) / 1000, factor = duration / before;
  const edits = [];
  if (stretch && !same(factor, 1)) for (const track of model.tracks) {
    if (track.cut) edits.push(cutEdit(track, track.start * factor));
    if (track.estimated) continue;
    // A time that is already out of place scales too, and stays marked for correction.
    for (const beat of track.beats) edits.push(...beat.valid ? numberEdits(beat, { start: beat.start * factor, end: beat.end * factor }, { start: track.start * factor, end: track.end * factor })
      : beat.spans.map(span => ({ ...span, value: written(readTime(span.text) * factor, { start: -Infinity, end: Infinity }, span.text) })));
  }
  // The line that pins a last frame names the clip's length.
  const preamble = model.source.slice(0, model.source.search(new RegExp(`^${FIELD}:`, 'm')) >>> 0);
  for (const match of preamble.matchAll(/(aligns with the )(\d+(?:\.\d+)?)(?=-second mark)/g)) {
    if (same(Number(match[2]), Number(before.toFixed(2)))) edits.push({ start: match.index + match[1].length, end: match.index + match[0].length, value: duration.toFixed(2) });
  }
  return { text: edited(model.source, edits), duration };
}
