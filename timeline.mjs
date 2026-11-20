// Browser-safe, deterministic editing of generated narrative timing. No inference.
export const MIN_BEAT_DURATION = 0.1;
const EPSILON = 1e-7;
const MAX_SOURCE_LENGTH = 80000;
const FIELDS = /^(integrated_multimodal_description|subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music):[ \t]*/gm;
const CUES = /\b(?:From\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)|At\s+(-?\d+(?:\.\d+)?))\s+seconds?\b[ \t]*,?[ \t]*/gi;
const OTHER_TIMES = /\b(?:at|from|between|during|after|before|until|by|over)\s+(?:-?\d|one|two|three|four|five|six|seven|eight|nine|ten)\b|\b-?\d+(?:\.\d+)?\s*(?:[-–—]\s*\d+(?:\.\d+)?)?\s*(?:s|secs?|seconds?)\b|\b\d{1,2}:\d{2}(?:\.\d+)?\b/i;
const sameNumber = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < EPSILON;

function checkedOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('Timeline settings must be an object.');
  const outputFormat = options.outputFormat ?? 'h3';
  if (!['h3', 'storyboard'].includes(outputFormat)) throw new Error('Choose H3 or storyboard for the timeline.');
  const duration = options.duration ?? 5;
  if (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || duration > 600) throw new Error('Timeline duration must be greater than zero and at most 600 seconds.');
  if (outputFormat === 'h3') return { outputFormat, duration };
  const secondsPerChunk = options.storyboard?.secondsPerChunk ?? 10;
  const chunkCount = options.storyboard?.chunkCount ?? 4;
  if (typeof secondsPerChunk !== 'number' || !Number.isFinite(secondsPerChunk) || secondsPerChunk <= 0 || secondsPerChunk > 15 || !Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > 8) throw new Error('Choose valid storyboard chunk timing before editing the timeline.');
  return { outputFormat, duration, storyboard: { secondsPerChunk, chunkCount } };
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
  return { ...track, editable: false, reason, estimated: false, beats: [], previewBlocks: previewBlocks(track.sourceText ?? '') };
}

function parseTrack(source, mask, segment, index) {
  const track = { id: `track-${index + 1}`, label: `${segment.chunk ? `Chunk ${segment.chunk} · ` : ''}Shot ${segment.number}`,
    start: segment.start, end: segment.end, sourceStart: segment.sourceStart, sourceEnd: segment.sourceEnd,
    prefix: '', suffix: '', editable: true, reason: '', estimated: false, beats: [], previewBlocks: [],
    sourceText: source.slice(segment.contentStart, segment.sourceEnd) };
  if (segment.reason) return disabled(track, segment.reason);
  if (segment.end - segment.start < 0.001) return disabled(track, 'This shot has no editable time window.');
  const contentStart = segment.contentStart;
  const content = source.slice(contentStart, segment.sourceEnd);
  const protectedContent = protectedMask(content);
  if (protectedContent.incomplete) return disabled(track, 'Unclosed dialogue or quoted text must be fixed in Script before timeline editing.');
  const contentMask = mask.slice(contentStart, segment.sourceEnd);
  const cues = [...contentMask.matchAll(CUES)];
  const erased = contentMask.split('');
  for (const cue of cues) erased.fill(' ', cue.index, cue.index + cue[0].length);
  if (OTHER_TIMES.test(erased.join(''))) return disabled(track, 'This shot uses timing that the simple timeline cannot safely edit. Use canonical At/From … seconds cues in Script.');
  const trailing = content.match(/\s*$/)[0];
  track.suffix = trailing;
  const action = (id, text, start, end, cueKind, estimated) => ({ id, kind: 'action', label: text.replace(/\s+/g, ' ').slice(0, 100), text, start, end, duration: end - start, cueKind, estimated, minDuration: cueKind === 'point' && start === end ? 0 : Math.min(MIN_BEAT_DURATION, end - start) });
  const gap = (id, start, end) => ({ id, kind: 'gap', label: 'Unspecified interval', text: '', start, end, duration: end - start, cueKind: 'gap', estimated: false, minDuration: 0 });
  if (cues.length) {
    track.prefix = source.slice(segment.sourceStart, contentStart + cues[0].index);
    if (!content.slice(0, cues[0].index).trim()) return disabled(track, 'Keep an opening composition before the first action cue.');
    let cursor = segment.start;
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i], point = cue[3] !== undefined;
      const clampBoundary = value => value >= segment.start - 0.0005 && value <= segment.end + 0.0005 && value >= 0 ? Math.min(segment.end, Math.max(segment.start, value)) : value;
      const start = clampBoundary(Number(point ? cue[3] : cue[1]));
      const nextStart = i + 1 < cues.length ? clampBoundary(Number(cues[i + 1][3] ?? cues[i + 1][1])) : segment.end;
      const end = point ? nextStart : clampBoundary(Number(cue[2]));
      const before = content.slice(0, cue.index).trimEnd();
      if (before && !/[.!?:;>"”’']$/.test(before) && !/\n[ \t]*$/.test(content.slice(0, cue.index))) return disabled(track, 'An action cue appears inside a sentence. Move the cue to the start of its own sentence in Script.');
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < segment.start - EPSILON || end > segment.end + EPSILON || start < cursor - EPSILON || end < start || (!point && end === start) || nextStart < end - EPSILON || (point && nextStart === start && i + 1 < cues.length)) return disabled(track, 'Overlapping, out-of-order or out-of-bounds cues cannot be rearranged safely. Adjust their timing in Script first.');
      const text = content.slice(cue.index + cue[0].length, cues[i + 1]?.index ?? content.length).trim();
      if (!text) return disabled(track, 'Each action cue needs its own action text.');
      if (end > start && end - start < 0.001) return disabled(track, 'An action is shorter than one millisecond. Edit its timing in Script first.');
      if (start - cursor > EPSILON) track.beats.push(gap(`gap-${i + 1}`, cursor, start));
      track.beats.push(action(`beat-${i + 1}`, text, start, end, point ? 'point' : 'range', point));
      cursor = end;
    }
    if (segment.end - cursor > EPSILON) track.beats.push(gap('gap-end', cursor, segment.end));
    track.estimated = track.beats.some(beat => beat.estimated);
  } else {
    const spans = sentenceSpans(content, contentMask, protectedContent.sentenceEnds);
    if (spans.length < 2) return disabled(track, 'This shot has only an opening sentence. Add separate action sentences or time cues in Script to edit them here.');
    track.prefix = source.slice(segment.sourceStart, contentStart + spans[0].end);
    const actions = spans.slice(1), duration = (segment.end - segment.start) / actions.length;
    if (duration < 0.001) return disabled(track, 'There are too many action sentences for this shot’s time window.');
    track.beats = actions.map((span, i) => action(`beat-${i + 1}`, content.slice(span.start, span.end).trim(), segment.start + i * duration, i === actions.length - 1 ? segment.end : segment.start + (i + 1) * duration, 'range', true));
    track.estimated = true;
  }
  if (track.beats.length > 200) return disabled(track, 'This shot has more than 200 timeline blocks. Edit a shorter section in Script.');
  // An empty trailing interval lets a lone range action become shorter without
  // changing the clip length or inventing hold prose. A lone At cue has no end
  // to serialize, so keep that case unavailable until another cue is supplied.
  if (track.beats.length === 1 && track.beats[0].cueKind === 'range') track.beats.push(gap('gap-end', segment.end, segment.end));
  if (track.beats.length < 2) return disabled(track, 'This shot has one action filling its window. Add another action or an explicit timing gap to resize or reorder it.');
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
        sourceStart: fieldStart, sourceEnd: fieldEnd, prefix: '', suffix: '', sourceText: source.slice(fieldStart, fieldEnd) }, 'No canonical [Shot 1] heading was found. Edit the script format first.'));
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
      tracks.push(parseTrack(source, mask, { ...info, chunk, start: Number.isFinite(info.start) ? info.start : window.start, end: Number.isFinite(end) ? end : window.end, sourceEnd: shotInfo[i + 1]?.sourceStart ?? fieldEnd, reason }, tracks.length));
    }
  }
  if (!tracks.length) {
    const reason = 'No H3 narrative fields were found. Keep the generated field headings to use the timeline.';
    if (source.trim()) tracks.push(disabled({ id: 'track-1', label: 'Script preview', start: 0, end: options.duration,
      sourceStart: 0, sourceEnd: source.length, prefix: '', suffix: '', sourceText: source }, reason));
    else warnings.push(reason);
  }
  for (const track of tracks) if (!track.editable) warnings.push(`${track.label}: ${track.reason}`);
  if (tracks.some(track => track.estimated)) warnings.push('Estimated blocks are editable scheduling suggestions. Original text changes only when you edit a block and apply the timeline.');
  return { source, options, tracks, warnings, dirty: false };
}

function validated(model) {
  if (!model || typeof model !== 'object' || !Array.isArray(model.tracks)) throw new Error('The timeline draft is invalid. Open the script timeline again.');
  const original = parseTimeline(model.source, model.options);
  if (original.tracks.length !== model.tracks.length) throw new Error('Timeline tracks were added or removed. Open the script timeline again.');
  const changed = [];
  for (let i = 0; i < original.tracks.length; i++) {
    const base = original.tracks[i], track = model.tracks[i];
    for (const key of ['id', 'label', 'sourceStart', 'sourceEnd', 'prefix', 'suffix', 'editable', 'reason', 'estimated', 'sourceText']) if (track?.[key] !== base[key]) throw new Error('Timeline track structure changed. Open the script timeline again.');
    if (JSON.stringify(track.previewBlocks) !== JSON.stringify(base.previewBlocks)) throw new Error('Timeline preview text changed. Edit wording in Script instead.');
    if (!sameNumber(track.start, base.start) || !sameNumber(track.end, base.end) || !Array.isArray(track.beats) || track.beats.length !== base.beats.length) throw new Error('Timeline bounds or blocks changed unexpectedly.');
    const seen = new Set();
    let cursor = track.start, differs = false;
    for (let b = 0; b < track.beats.length; b++) {
      const beat = track.beats[b], prior = base.beats.find(item => item.id === beat?.id);
      if (!prior || seen.has(beat.id)) throw new Error('Timeline blocks must each appear exactly once in their original track.');
      seen.add(beat.id);
      for (const key of ['text', 'label', 'kind', 'cueKind', 'estimated', 'minDuration']) if (beat[key] !== prior[key]) throw new Error('Timeline action text changed. Edit wording in Script instead.');
      if (typeof beat.duration !== 'number' || !Number.isFinite(beat.duration) || beat.duration < prior.minDuration - EPSILON || !sameNumber(beat.start, cursor) || !sameNumber(beat.end, beat.start + beat.duration)) throw new Error('Timeline blocks must have valid consecutive durations.');
      cursor = beat.end;
      if (beat.id !== base.beats[b].id || !sameNumber(beat.start, prior.start) || !sameNumber(beat.end, prior.end)) differs = true;
    }
    if (base.editable && !sameNumber(cursor, track.end)) throw new Error('Timeline edits must preserve the shot duration.');
    if (differs) changed.push(track.id);
  }
  return { original, changed };
}

function editModel(model, trackId, operation) {
  validated(model);
  const index = model.tracks.findIndex(track => track.id === trackId);
  const track = model.tracks[index];
  if (!track?.editable) throw new Error(track?.reason || 'Choose an editable timeline track.');
  const nextTrack = { ...track, beats: track.beats.map(beat => ({ ...beat })) };
  operation(nextTrack);
  let cursor = nextTrack.start;
  for (const beat of nextTrack.beats) { beat.start = cursor; cursor += beat.duration; beat.end = cursor; }
  nextTrack.beats.at(-1).end = nextTrack.end;
  nextTrack.beats.at(-1).duration = nextTrack.end - nextTrack.beats.at(-1).start;
  const next = { ...model, tracks: model.tracks.map((row, at) => at === index ? nextTrack : row) };
  next.dirty = validated(next).changed.length > 0;
  return next;
}

export function resizeTimelineBeat(model, trackId, beatId, duration) {
  return editModel(model, trackId, track => {
    const index = track.beats.findIndex(beat => beat.id === beatId), beat = track.beats[index];
    if (!beat) throw new Error('Choose an action in this timeline track.');
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < beat.minDuration - EPSILON) throw new Error(`Use a duration of at least ${beat.minDuration.toFixed(3)} seconds.`);
    const neighbor = track.beats[index + 1] ?? track.beats[index - 1];
    if (!neighbor) throw new Error('A neighboring block is needed to keep the shot duration unchanged.');
    const change = duration - beat.duration;
    if (neighbor.duration - change < neighbor.minDuration - EPSILON) throw new Error('That duration leaves too little time for the neighboring block.');
    beat.duration = duration; neighbor.duration -= change;
  });
}

export function moveTimelineBeat(model, trackId, beatId, newIndex) {
  return editModel(model, trackId, track => {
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
  const { changed } = validated(model);
  if (!changed.length) return { text: model.source, changedTrackIds: [] };
  let text = model.source;
  for (const track of model.tracks.filter(row => changed.includes(row.id)).reverse()) {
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
