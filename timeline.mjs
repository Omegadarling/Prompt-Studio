// Browser-safe, deterministic editing of generated narrative timing. No inference.
export const MIN_BEAT_DURATION = 0.1;
const EPSILON = 1e-7;
const MAX_SOURCE_LENGTH = 80000;
const FIELDS = /^(integrated_multimodal_description|subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music):[ \t]*/gm;
const CUES = /\b(?:From\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)|At\s+(-?\d+(?:\.\d+)?))\s+seconds?\b[ \t]*,?[ \t]*/gi;
// Time wording that moving or timing a sentence would leave stale. Three forms:
// a bare number after a time preposition ("after 2", "from 2 to 4", "At 2–3"),
// unless another kind of unit follows it ("at 45 degrees", "by 2 metres"); a
// number or number word with a time unit ("two seconds", "5s"), but not an age
// or decade ("in her 30s"); and a clock time. Plain counts ("over one shoulder",
// "three steps", "between two plants") are not times.
const TIME_UNIT = '(?:s|secs?|seconds?|ms|milliseconds?|mins?|minutes?)';
const OTHER_TIMES = new RegExp(
  `\\b(?:at|from|after|before|until|by)\\s+-?\\d+(?:\\.\\d+)?(?![\\d.]*\\d)(?!\\s*(?:[%°]|(?!(?:${TIME_UNIT}|to|and|or|through|until)\\b)\\p{L}))`
  + `|\\b(?!\\d*0s\\b)(?:-?\\d+(?:\\.\\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\\s*(?:[-–—]\\s*\\d+(?:\\.\\d+)?\\s*)?${TIME_UNIT}\\b`
  + '|\\b\\d{1,2}:\\d{2}(?:\\.\\d+)?\\b', 'iu');
// Written times are rounded to the millisecond, so a cue may sit this far outside its shot.
const ROUNDING = 0.0005;
const sameNumber = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < EPSILON;

function checkedOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Timeline settings must be an object.');
  const outputFormat = options.outputFormat ?? 'h3';
  if (!['h3', 'storyboard'].includes(outputFormat)) throw new Error('Choose H3 or storyboard for the timeline.');
  const duration = options.duration ?? 5;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > 600) throw new Error('Timeline duration must be greater than zero and at most 600 seconds.');
  // Shots the user chose to time action by action instead of as blocks that share time.
  const chosen = options.independent ?? [];
  if (!Array.isArray(chosen) || chosen.length > 1000 || chosen.some(id => typeof id !== 'string' || !/^track-\d{1,4}$/.test(id))) throw new Error('The timeline’s per-shot choices are invalid. Open the script timeline again.');
  const independent = chosen.length ? { independent: [...new Set(chosen)].sort() } : {};
  if (outputFormat === 'h3') return { outputFormat, duration, ...independent };
  const secondsPerChunk = options.storyboard?.secondsPerChunk ?? 10;
  const chunkCount = options.storyboard?.chunkCount ?? 4;
  if (typeof secondsPerChunk !== 'number' || !Number.isFinite(secondsPerChunk) || secondsPerChunk <= 0 || secondsPerChunk > 15 || !Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > 8) throw new Error('Choose valid storyboard chunk timing before editing the timeline.');
  return { outputFormat, duration, storyboard: { secondsPerChunk, chunkCount }, ...independent };
}

function chunkWindow(options, index) {
  if (options.outputFormat === 'h3') return { start: 0, end: options.duration };
  // Director uses Python round() (ties to even), 17-frame quantization and 22-frame overlap.
  const value = options.storyboard.secondsPerChunk * 24, floor = Math.floor(value);
  const rounded = value - floor === 0.5 ? floor + floor % 2 : Math.round(value);
  const frames = Math.max(39, Math.min(362, 17 * Math.ceil((rounded - 5) / 17) + 5));
  return { start: index > 1 ? 22 / 24 : 0, end: frames / 24 };
}

// Hide source-owned quoted wording and dialogue without changing any string offsets.
function protectedMask(text) {
  // Use UTF-16 code units, matching RegExp indices and String.slice even for emoji.
  const masked = text.split(''), lower = text.toLowerCase(), sentenceEnds = [];
  let incomplete = false;
  for (let i = 0; i < text.length;) {
    let end = -1;
    if (lower.slice(i, i + 3) === '<d>') {
      const close = lower.indexOf('</d>', i + 3);
      if (close === -1) { incomplete = true; end = text.length; }
      else end = close + 4;
    } else {
      const quote = text[i], previous = text[i - 1] ?? '', next = text[i + 1] ?? '';
      const opening = quote === '"' || quote === '“' || quote === '‘' || (quote === "'" && !/[\p{L}\p{N}]/u.test(previous) && /\S/.test(next));
      if (opening) {
        const closing = quote === '“' ? '”' : quote === '‘' ? '’' : quote;
        let at = i + 1;
        for (; at < text.length; at++) {
          if (text[at] !== closing || text[at - 1] === '\\') continue;
          if ((closing === "'" || closing === '’') && /[\p{L}\p{N}]/u.test(text[at - 1] ?? '') && /[\p{L}\p{N}]/u.test(text[at + 1] ?? '')) continue;
          break;
        }
        if (at === text.length) { incomplete = true; end = text.length; }
        else end = at + 1;
      }
    }
    if (end < 0) { i++; continue; }
    if (/(?:[.!?]["”’']|[.!?]<\/d>)$/.test(text.slice(i, end)) && /^\s+[A-Z<]/.test(text.slice(end))) sentenceEnds.push(end);
    for (let at = i; at < end; at++) if (masked[at] !== '\n' && masked[at] !== '\r') masked[at] = ' ';
    i = end;
  }
  return { text: masked.join(''), incomplete, sentenceEnds };
}

function sentenceSpans(text, mask, protectedEnds = []) {
  const spans = [];
  const quotedEnds = new Set(protectedEnds);
  let start = 0;
  for (let i = 0; i < mask.length; i++) {
    let boundary = quotedEnds.has(i + 1) ? i + 1 : -1;
    if (/[.!?]/.test(mask[i]) && (i === mask.length - 1 || /\s/.test(mask[i + 1]))) {
      const word = mask.slice(0, i).match(/([\p{L}.]+)$/u)?.[1] ?? '';
      const abbreviation = mask[i] === '.' && (/^(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e)$/i.test(word) || /^[A-Z]$/.test(word));
      if (!abbreviation) boundary = i + 1;
    }
    if (mask[i] === '\n' && /^\s*\n/.test(mask.slice(i + 1))) boundary = i + 1;
    if (boundary >= 0 && text.slice(start, boundary).trim()) {
      while (boundary < text.length && /\s/.test(text[boundary])) boundary++;
      spans.push({ start, end: boundary }); start = boundary; i = boundary - 1;
    }
  }
  if (text.slice(start).trim()) spans.push({ start, end: text.length });
  return spans;
}

function previewBlocks(sourceText) {
  const protectedText = protectedMask(sourceText), cues = [...protectedText.text.matchAll(CUES)];
  const spans = cues.length
    ? [{ start: 0, end: cues[0].index }, ...cues.map((cue, index) => ({ start: cue.index, end: cues[index + 1]?.index ?? sourceText.length, cue }))]
    : sentenceSpans(sourceText, protectedText.text, protectedText.sentenceEnds);
  return spans.filter(span => sourceText.slice(span.start, span.end).trim()).map((span, index) => ({
    id: `preview-${index + 1}`, kind: 'preview',
    sourceText: sourceText.slice(span.start, span.end),
    timingText: span.cue ? sourceText.slice(span.start, span.start + span.cue[0].length).trim() : '',
    text: sourceText.slice(span.start + (span.cue?.[0].length ?? 0), span.end).trim(),
  }));
}

function disabled(track, reason) {
  return { mode: 'sequence', note: '', switchable: false, ...track, editable: false, reason, estimated: false, beats: [], previewBlocks: previewBlocks(track.sourceText ?? '') };
}

const actionBeat = (id, text, start, end, cueKind, estimated) => ({ id, kind: 'action', label: text.replace(/\s+/g, ' ').slice(0, 100), text, start, end, duration: end - start, cueKind, estimated, minDuration: cueKind === 'point' && start === end ? 0 : Math.min(MIN_BEAT_DURATION, end - start) });
const gapBeat = (id, start, end) => ({ id, kind: 'gap', label: 'Unspecified interval', text: '', start, end, duration: end - start, cueKind: 'gap', estimated: false, minDuration: 0 });

// Blocks that tile the shot one after another. They can be resized against a
// neighbour and reordered, because each cue owns a whole sentence. Returns why
// not when the cues cannot be read that way.
function sequenceBeats(source, segment, content, contentStart, cues) {
  if (!content.slice(0, cues[0].index).trim()) return { why: 'its first cue comes before any opening composition' };
  const written = cues.map(cue => ({ range: cue[3] === undefined, start: Number(cue[3] ?? cue[1]), end: Number(cue[3] ?? cue[2]) }));
  if (written.some(time => time.start < segment.start - ROUNDING || time.end > segment.end + ROUNDING)) return { why: 'an action is timed outside the shot' };
  if (written.some(time => time.range && time.end <= time.start)) return { why: 'an action ends before it starts' };
  const beats = [];
  let cursor = segment.start;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i], point = cue[3] !== undefined;
    const clampBoundary = value => value >= segment.start - 0.0005 && value <= segment.end + 0.0005 && value >= 0 ? Math.min(segment.end, Math.max(segment.start, value)) : value;
    const start = clampBoundary(Number(point ? cue[3] : cue[1]));
    const nextStart = i + 1 < cues.length ? clampBoundary(Number(cues[i + 1][3] ?? cues[i + 1][1])) : segment.end;
    const end = point ? nextStart : clampBoundary(Number(cue[2]));
    const before = content.slice(0, cue.index).trimEnd();
    if (before && !/[.!?:;>"”’']$/.test(before) && !/\n[ \t]*$/.test(content.slice(0, cue.index))) return { why: 'a cue sits inside a sentence' };
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < segment.start - EPSILON || end > segment.end + EPSILON || start < cursor - EPSILON || end < start || (!point && end === start) || nextStart < end - EPSILON || (point && nextStart === start && i + 1 < cues.length)) return { why: 'some of its actions overlap or are written out of time order' };
    const text = content.slice(cue.index + cue[0].length, cues[i + 1]?.index ?? content.length).trim();
    if (!text) return { why: 'a cue has no action text of its own' };
    if (end > start && end - start < 0.001) return { why: 'an action is shorter than one millisecond' };
    if (start - cursor > EPSILON) beats.push(gapBeat(`gap-${i + 1}`, cursor, start));
    beats.push(actionBeat(`beat-${i + 1}`, text, start, end, point ? 'point' : 'range', point));
    cursor = end;
  }
  if (segment.end - cursor > EPSILON) beats.push(gapBeat('gap-end', cursor, segment.end));
  // An empty trailing interval lets a lone range action become shorter without
  // changing the clip length or inventing hold prose.
  if (beats.length === 1 && beats[0].cueKind === 'range') beats.push(gapBeat('gap-end', segment.end, segment.end));
  if (beats.length < 2) return { why: 'it has a single timed action' };
  return { beats, prefix: source.slice(segment.sourceStart, contentStart + cues[0].index) };
}

// Every canonical cue as its own block with a start and an end. Nothing is
// re-ordered or re-written: Apply replaces only the numbers that changed, at
// their exact place in the script. This is what keeps a shot editable when a
// line is spoken during an action, when two things happen at once, or when a
// cue is out of bounds and needs correcting.
function freeBeats(segment, content, contentStart, cues) {
  return cues.map((cue, i) => {
    const point = cue[3] !== undefined;
    let from = 0;
    const spans = (point ? [cue[3]] : [cue[1], cue[2]]).map(number => {
      const at = cue[0].indexOf(number, from);
      from = at + number.length;
      return { start: contentStart + cue.index + at, end: contentStart + cue.index + at + number.length, text: number };
    });
    const start = Number(spans[0].text), end = point ? start : Number(spans[1].text);
    const text = content.slice(cue.index + cue[0].length, cues[i + 1]?.index ?? content.length).trim();
    const valid = start >= segment.start - ROUNDING && end <= segment.end + ROUNDING && (point || end > start);
    return { id: `cue-${i + 1}`, kind: 'action', label: (text || 'Timed cue').replace(/\s+/g, ' ').slice(0, 100), text, start, end, duration: end - start,
      cueKind: point ? 'point' : 'range', estimated: false, minDuration: point ? 0 : 0.001, valid, spans };
  });
}

const FREE_NOTE = ' Only the numbers change in the script; its wording and order stay as written.';

function parseTrack(source, mask, segment, index, independent) {
  const track = { id: `track-${index + 1}`, label: `${segment.chunk ? `Chunk ${segment.chunk} · ` : ''}Shot ${segment.number}`,
    start: segment.start, end: segment.end, sourceStart: segment.sourceStart, sourceEnd: segment.sourceEnd,
    prefix: '', suffix: '', editable: true, mode: 'sequence', switchable: false, reason: '', note: '', estimated: false, beats: [], previewBlocks: [],
    sourceText: source.slice(segment.contentStart, segment.sourceEnd) };
  if (segment.reason) return disabled(track, segment.reason);
  if (segment.end - segment.start < 0.001) return disabled(track, 'This shot has no editable time window.');
  const contentStart = segment.contentStart;
  const content = source.slice(contentStart, segment.sourceEnd);
  const protectedContent = protectedMask(content);
  if (protectedContent.incomplete) return disabled(track, 'Unclosed dialogue or quoted text must be fixed in Script before timeline editing.');
  const contentMask = mask.slice(contentStart, segment.sourceEnd);
  const cues = [...contentMask.matchAll(CUES)];
  if (cues.length > 200) return disabled(track, 'This shot has more than 200 timeline blocks. Edit a shorter section in Script.');
  const erased = contentMask.split('');
  for (const cue of cues) erased.fill(' ', cue.index, cue.index + cue[0].length);
  const otherTimes = OTHER_TIMES.test(erased.join(''));
  if (cues.length) {
    const sequence = otherTimes ? { why: 'it also contains other time wording, which stays as written' } : sequenceBeats(source, segment, content, contentStart, cues);
    if (sequence.beats?.length > 200) return disabled(track, 'This shot has more than 200 timeline blocks. Edit a shorter section in Script.');
    // A shot that reads as a sequence can be timed either way; the user chooses.
    track.switchable = Boolean(sequence.beats);
    if (sequence.beats && !independent.includes(track.id)) {
      track.prefix = sequence.prefix;
      track.suffix = content.match(/\s*$/)[0];
      track.beats = sequence.beats;
      track.estimated = track.beats.some(beat => beat.estimated);
      return track;
    }
    track.mode = 'free';
    track.beats = freeBeats(segment, content, contentStart, cues);
    track.note = (sequence.beats ? 'Each action here has its own start and end, so actions can overlap or leave a pause.' : `Each action here has its own start and end, because ${sequence.why}.`) + FREE_NOTE;
    return track;
  }
  // Without cues there is nothing to retime in place, and text that carries its
  // own times cannot be given estimated ones safely.
  if (otherTimes) return disabled(track, 'This shot uses timing that the simple timeline cannot safely edit. Use canonical At/From … seconds cues in Script.');
  const spans = sentenceSpans(content, contentMask, protectedContent.sentenceEnds);
  if (spans.length < 2) return disabled(track, 'This shot has only an opening sentence. Add separate action sentences or time cues in Script to edit them here.');
  track.suffix = content.match(/\s*$/)[0];
  track.prefix = source.slice(segment.sourceStart, contentStart + spans[0].end);
  const actions = spans.slice(1), duration = (segment.end - segment.start) / actions.length;
  if (duration < 0.001) return disabled(track, 'There are too many action sentences for this shot’s time window.');
  track.beats = actions.map((span, i) => actionBeat(`beat-${i + 1}`, content.slice(span.start, span.end).trim(), segment.start + i * duration, i === actions.length - 1 ? segment.end : segment.start + (i + 1) * duration, 'range', true));
  track.estimated = true;
  if (track.beats.length > 200) return disabled(track, 'This shot has more than 200 timeline blocks. Edit a shorter section in Script.');
  if (track.beats.length === 1) track.beats.push(gapBeat('gap-end', segment.end, segment.end));
  return track;
}

export function parseTimeline(source, rawOptions = {}) {
  if (typeof source !== 'string' || source.length > MAX_SOURCE_LENGTH || source.includes('\0')) throw new Error('Use script text of at most 80,000 characters for the timeline.');
  const options = checkedOptions(rawOptions);
  const mask = protectedMask(source).text;
  const headings = [...mask.matchAll(/^\[chunk ([1-8])\][ \t]*\r?$/gm)];
  const fields = [...mask.matchAll(FIELDS)];
  const tracks = [], warnings = [];
  const storyboard = options.outputFormat === 'storyboard';
  const chunkMismatch = storyboard && (headings.length !== options.storyboard.chunkCount || headings.some((match, i) => Number(match[1]) !== i + 1));
  if (chunkMismatch) warnings.push('The script chunk headings do not match the selected storyboard plan.');
  if (!storyboard && headings.length) warnings.push('Choose storyboard output to edit a script with chunk headings.');
  for (let f = 0; f < fields.length; f++) {
    const field = fields[f];
    if (!['integrated_multimodal_description', 'detailed_description'].includes(field[1])) continue;
    const fieldStart = field.index + field[0].length;
    const heading = headings.findLast(h => h.index < field.index);
    const nextHeading = headings.find(h => h.index > field.index);
    const fieldEnd = Math.min(fields[f + 1]?.index ?? source.length, nextHeading?.index ?? source.length);
    const chunk = storyboard && heading ? Number(heading[1]) : null;
    const window = chunkWindow(options, chunk ?? 1);
    const shots = [...mask.slice(fieldStart, fieldEnd).matchAll(/\[Shot (\d+)\]/g)];
    if (!shots.length) {
      tracks.push(disabled({ id: `track-${tracks.length + 1}`, label: chunk ? `Chunk ${chunk}` : 'Scene', start: window.start, end: window.end,
        sourceStart: fieldStart, sourceEnd: fieldEnd, prefix: '', suffix: '', mode: 'sequence', note: '', sourceText: source.slice(fieldStart, fieldEnd) }, 'No canonical [Shot 1] heading was found. Edit the script format first.'));
      continue;
    }
    const shotInfo = shots.map((shot, i) => {
      const sourceStart = fieldStart + shot.index, afterLabel = sourceStart + shot[0].length;
      const cut = mask.slice(afterLabel, fieldEnd).match(/^\s*At (\d{2}):([0-5]\d)\.(\d{3}),[ \t]*/);
      return { number: Number(shot[1]), sourceStart, contentStart: afterLabel + (i ? cut?.[0].length ?? 0 : 0),
        start: i ? cut ? Number(cut[1]) * 60 + Number(cut[2]) + Number(cut[3]) / 1000 : NaN : window.start,
        invalidCut: i ? !cut : Boolean(cut) };
    });
    for (let i = 0; i < shotInfo.length; i++) {
      const info = shotInfo[i], end = shotInfo[i + 1]?.start ?? window.end;
      let reason = '';
      if (chunkMismatch || (storyboard && !chunk) || (!storyboard && headings.length)) reason = 'The script and selected output format or chunk plan do not match.';
      else if (info.number !== i + 1 || info.invalidCut || !Number.isFinite(info.start) || !Number.isFinite(end) || info.start < window.start || end > window.end || end <= info.start) reason = 'Shot numbers or cut timestamps do not define a valid ordered window. Edit the cuts in Script first.';
      tracks.push(parseTrack(source, mask, { ...info, chunk, start: Number.isFinite(info.start) ? info.start : window.start, end: Number.isFinite(end) ? end : window.end, sourceEnd: shotInfo[i + 1]?.sourceStart ?? fieldEnd, reason }, tracks.length, options.independent ?? []));
    }
  }
  if (!tracks.length) {
    const reason = 'No H3 narrative fields were found. Keep the generated field headings to use the timeline.';
    if (source.trim()) tracks.push(disabled({ id: 'track-1', label: 'Script preview', start: 0, end: options.duration,
      sourceStart: 0, sourceEnd: source.length, prefix: '', suffix: '', mode: 'sequence', note: '', sourceText: source }, reason));
    else warnings.push(reason);
  }
  for (const track of tracks) {
    if (!track.editable) warnings.push(`${track.label}: ${track.reason}`);
    const misplaced = track.beats.filter(beat => beat.valid === false).length;
    if (misplaced) warnings.push(`${track.label}: ${misplaced === 1 ? 'one timed action falls' : `${misplaced} timed actions fall`} outside this shot or end${misplaced === 1 ? 's' : ''} before starting. Select ${misplaced === 1 ? 'it' : 'each one'} and set new times to correct it.`);
  }
  if (tracks.some(track => track.estimated)) warnings.push('Estimated blocks are editable scheduling suggestions. Original text changes only when you edit a block and apply the timeline.');
  return { source, options, tracks, warnings, dirty: false };
}

// An independent action must lie in its shot and end after it starts. An edge
// left exactly where the script has it keeps the rounding allowance it was read with.
function insideShot(track, beat, prior) {
  const low = track.start - (sameNumber(beat.start, prior.start) ? ROUNDING : EPSILON);
  const high = track.end + (sameNumber(beat.end, prior.end) ? ROUNDING : EPSILON);
  if (beat.start < low || beat.end > high) return false;
  return beat.cueKind === 'point' ? sameNumber(beat.end, beat.start) : beat.end - beat.start >= 0.001 - EPSILON;
}

function validated(model) {
  if (!model || typeof model !== 'object' || !Array.isArray(model.tracks)) throw new Error('The timeline draft is invalid. Open the script timeline again.');
  const original = parseTimeline(model.source, model.options);
  if (original.tracks.length !== model.tracks.length) throw new Error('Timeline tracks were added or removed. Open the script timeline again.');
  const changed = [];
  for (let i = 0; i < original.tracks.length; i++) {
    const base = original.tracks[i], track = model.tracks[i];
    for (const key of ['id', 'label', 'sourceStart', 'sourceEnd', 'prefix', 'suffix', 'editable', 'mode', 'switchable', 'reason', 'note', 'estimated', 'sourceText']) if (track?.[key] !== base[key]) throw new Error('Timeline track structure changed. Open the script timeline again.');
    if (JSON.stringify(track.previewBlocks) !== JSON.stringify(base.previewBlocks)) throw new Error('Timeline preview text changed. Edit wording in Script instead.');
    if (!sameNumber(track.start, base.start) || !sameNumber(track.end, base.end) || !Array.isArray(track.beats) || track.beats.length !== base.beats.length) throw new Error('Timeline bounds or blocks changed unexpectedly.');
    const seen = new Set();
    let cursor = track.start, differs = false;
    for (let b = 0; b < track.beats.length; b++) {
      const beat = track.beats[b], prior = base.beats.find(item => item.id === beat?.id);
      if (!prior || seen.has(beat.id)) throw new Error('Timeline blocks must each appear exactly once in their original track.');
      seen.add(beat.id);
      for (const key of ['text', 'label', 'kind', 'cueKind', 'estimated', 'minDuration', 'valid']) if (beat[key] !== prior[key]) throw new Error('Timeline action text changed. Edit wording in Script instead.');
      if (base.mode === 'free') {
        // Independent blocks keep their written order and place; only their numbers move.
        if (beat.id !== base.beats[b].id || JSON.stringify(beat.spans) !== JSON.stringify(prior.spans)) throw new Error('Timeline blocks must stay in their written order.');
        if (!Number.isFinite(beat.start) || !Number.isFinite(beat.end) || !sameNumber(beat.duration, beat.end - beat.start)) throw new Error('Timeline blocks must have valid start and end times.');
        // A cue nobody touched may stay as written, even where it is wrong.
        if (sameNumber(beat.start, prior.start) && sameNumber(beat.end, prior.end)) continue;
        if (!insideShot(track, beat, prior)) throw new Error('Timeline edits must keep each action inside its shot, ending after it starts.');
        differs = true;
        continue;
      }
      if (typeof beat.duration !== 'number' || !Number.isFinite(beat.duration) || beat.duration < prior.minDuration - EPSILON || !sameNumber(beat.start, cursor) || !sameNumber(beat.end, beat.start + beat.duration)) throw new Error('Timeline blocks must have valid consecutive durations.');
      cursor = beat.end;
      if (beat.id !== base.beats[b].id || !sameNumber(beat.start, prior.start) || !sameNumber(beat.end, prior.end)) differs = true;
    }
    if (base.editable && base.mode !== 'free' && !sameNumber(cursor, track.end)) throw new Error('Timeline edits must preserve the shot duration.');
    if (differs) changed.push(track.id);
  }
  return { original, changed };
}

/** The ids of the shots whose timing differs from the script the timeline was opened on. */
export function changedTimelineTracks(model) { return validated(model).changed; }

function editModel(model, trackId, operation) {
  validated(model);
  const index = model.tracks.findIndex(track => track.id === trackId);
  const track = model.tracks[index];
  if (!track?.editable) throw new Error(track?.reason || 'Choose an editable timeline track.');
  const nextTrack = { ...track, beats: track.beats.map(beat => ({ ...beat })) };
  operation(nextTrack);
  if (nextTrack.mode === 'free') for (const beat of nextTrack.beats) beat.duration = beat.end - beat.start;
  else {
    let cursor = nextTrack.start;
    for (const beat of nextTrack.beats) { beat.start = cursor; cursor += beat.duration; beat.end = cursor; }
    nextTrack.beats.at(-1).end = nextTrack.end;
    nextTrack.beats.at(-1).duration = nextTrack.end - nextTrack.beats.at(-1).start;
  }
  const next = { ...model, tracks: model.tracks.map((row, at) => at === index ? nextTrack : row) };
  next.dirty = validated(next).changed.length > 0;
  return next;
}

const windowText = track => `${Number(track.start.toFixed(3))} to ${Number(track.end.toFixed(3))} seconds`;

// Give an independent action new times, refusing any that leave its shot.
function retime(track, beat, start, end) {
  const next = { cueKind: beat.cueKind, start, end: beat.cueKind === 'point' ? start : end };
  if (!insideShot(track, next, beat)) {
    if (next.cueKind === 'range' && next.end - next.start < 0.001 - EPSILON && next.start >= track.start - ROUNDING && next.end <= track.end + ROUNDING) throw new Error('The end must come after the start.');
    throw new Error(`Keep this action inside its shot, from ${windowText(track)}.`);
  }
  beat.start = next.start; beat.end = next.end;
}

export function resizeTimelineBeat(model, trackId, beatId, duration) {
  return editModel(model, trackId, track => {
    const index = track.beats.findIndex(beat => beat.id === beatId), beat = track.beats[index];
    if (!beat) throw new Error('Choose an action in this timeline track.');
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < beat.minDuration - EPSILON) throw new Error(`Use a duration of at least ${beat.minDuration.toFixed(3)} seconds.`);
    if (track.mode === 'free') {
      if (beat.cueKind === 'point') throw new Error('A single-moment cue has no duration. Change its time instead.');
      retime(track, beat, beat.start, beat.start + duration);
      return;
    }
    const neighbor = track.beats[index + 1] ?? track.beats[index - 1];
    if (!neighbor) throw new Error('A neighboring block is needed to keep the shot duration unchanged.');
    const change = duration - beat.duration;
    if (neighbor.duration - change < neighbor.minDuration - EPSILON) throw new Error('That duration leaves too little time for the neighboring block.');
    beat.duration = duration; neighbor.duration -= change;
  });
}

/**
 * Set when a block starts and ends. An independent block simply takes the new
 * times. A block in a sequence shares its edges with its neighbours, so moving
 * its start shortens or lengthens the block before it, and moving its end does
 * the same to the block after it. Pass undefined to leave an edge where it is.
 */
export function setTimelineBeatTimes(model, trackId, beatId, start, end) {
  return editModel(model, trackId, track => {
    const index = track.beats.findIndex(beat => beat.id === beatId), beat = track.beats[index];
    if (!beat) throw new Error('Choose an action in this timeline track.');
    // A typed time that names a shot boundary to the millisecond means that boundary.
    const snap = value => value === undefined || typeof value !== 'number' ? value : Math.abs(value - track.start) <= ROUNDING ? track.start : Math.abs(value - track.end) <= ROUNDING ? track.end : value;
    const from = snap(start) ?? beat.start, to = snap(end) ?? beat.end;
    if (typeof from !== 'number' || typeof to !== 'number' || !Number.isFinite(from) || !Number.isFinite(to)) throw new Error('Enter start and end times in seconds.');
    if (track.mode === 'free') { retime(track, beat, from, to); return; }
    if (!sameNumber(from, beat.start)) {
      const previous = track.beats[index - 1];
      if (!previous) throw new Error('The first block starts where its shot starts.');
      const change = from - beat.start;
      if (previous.duration + change < previous.minDuration - EPSILON || beat.duration - change < beat.minDuration - EPSILON) throw new Error('That start leaves too little time for this block or the one before it.');
      previous.duration += change; beat.duration -= change;
    }
    if (!sameNumber(to, from + beat.duration)) {
      const next = track.beats[index + 1];
      if (!next) throw new Error('The last block ends where its shot ends.');
      const change = to - (from + beat.duration);
      if (beat.duration + change < beat.minDuration - EPSILON || next.duration - change < next.minDuration - EPSILON) throw new Error('That end leaves too little time for this block or the one after it.');
      beat.duration += change; next.duration -= change;
    }
  });
}

/**
 * Choose how a shot is timed: 'sequence' (blocks that share their edges and can
 * be reordered) or 'free' (each action with its own start and end). Only shots
 * that read as a sequence offer the choice. That shot's unapplied changes are
 * dropped, because the two views cannot always express each other's edits;
 * changes to other shots are kept.
 */
export function setTimelineTrackMode(model, trackId, mode) {
  const { changed } = validated(model);
  const index = model.tracks.findIndex(track => track.id === trackId), track = model.tracks[index];
  if (!track?.switchable) throw new Error('This shot’s timing can be edited in one way only.');
  if (mode !== 'sequence' && mode !== 'free') throw new Error('Choose blocks that share time, or separate actions.');
  if (track.mode === mode) return model;
  const independent = (model.options.independent ?? []).filter(id => id !== trackId);
  if (mode === 'free') independent.push(trackId);
  const fresh = parseTimeline(model.source, { ...model.options, independent });
  const next = { ...fresh, tracks: fresh.tracks.map((row, at) => at !== index && changed.includes(row.id) ? model.tracks[at] : row) };
  next.dirty = validated(next).changed.length > 0;
  return next;
}

export function moveTimelineBeat(model, trackId, beatId, newIndex) {
  return editModel(model, trackId, track => {
    if (track.mode === 'free') throw new Error('This shot keeps its written order. Change the start and end times instead.');
    const index = track.beats.findIndex(beat => beat.id === beatId);
    if (index < 0 || !Number.isInteger(newIndex) || newIndex < 0 || newIndex >= track.beats.length) throw new Error('Choose a valid position within this timeline track.');
    const [beat] = track.beats.splice(index, 1); track.beats.splice(newIndex, 0, beat);
  });
}

function formattedTime(time, track) {
  const minimum = Math.ceil((track.start - EPSILON) * 1000) / 1000;
  const maximum = Math.floor((track.end + EPSILON) * 1000) / 1000;
  return Math.min(maximum, Math.max(minimum, Math.round(time * 1000) / 1000)).toFixed(3);
}

export function applyTimeline(model) {
  const { original, changed } = validated(model);
  if (!changed.length) return { text: model.source, changedTrackIds: [] };
  let text = model.source;
  // Later tracks first, so earlier offsets stay valid.
  for (const track of model.tracks.filter(row => changed.includes(row.id)).reverse()) {
    if (track.mode === 'free') {
      const base = original.tracks.find(row => row.id === track.id);
      const edits = [];
      for (const beat of track.beats) {
        const prior = base.beats.find(item => item.id === beat.id);
        const startText = sameNumber(beat.start, prior.start) ? prior.spans[0].text : formattedTime(beat.start, track);
        const endText = beat.cueKind === 'point' ? startText : sameNumber(beat.end, prior.end) ? prior.spans[1].text : formattedTime(beat.end, track);
        if (startText === prior.spans[0].text && (beat.cueKind === 'point' || endText === prior.spans[1].text)) continue;
        if (beat.cueKind === 'range' && Number(endText) <= Number(startText)) throw new Error('An action is too short to write safely at millisecond precision.');
        edits.push({ ...prior.spans[0], value: startText });
        if (beat.cueKind === 'range') edits.push({ ...prior.spans[1], value: endText });
      }
      for (const edit of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, edit.start) + edit.value + text.slice(edit.end);
      continue;
    }
    const actions = track.beats.filter(beat => beat.kind === 'action').map(beat => {
      const start = formattedTime(beat.start, track), end = formattedTime(beat.end, track);
      if (beat.cueKind === 'range' && Number(end) <= Number(start)) throw new Error('An action is too short to write safely at millisecond precision.');
      return `${beat.cueKind === 'point' ? `At ${start}` : `From ${start} to ${end}`} seconds, ${beat.text}`;
    }).reduce((text, cue) => text ? text + (/[.!?:;>"”’']$/.test(text) ? ' ' : '\n') + cue : cue, '');
    const replacement = track.prefix + (/\s$/.test(track.prefix) ? '' : ' ') + actions + track.suffix;
    text = text.slice(0, track.sourceStart) + replacement + text.slice(track.sourceEnd);
  }
  if (text.length > MAX_SOURCE_LENGTH) throw new Error('The timed script would exceed 80,000 characters. Shorten it in Script first.');
  return { text, changedTrackIds: changed };
}
