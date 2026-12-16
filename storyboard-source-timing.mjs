import { jobPlan } from './storyboard-plan.mjs';

// This is deliberately a narrow source-cue scanner, not a natural-language clock.
// Numeric facts, relative durations and dialogue cannot establish a global onset.
const NUMBER = '[+-]?(?:Infinity|NaN|(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[+-]?\\d+)?)';
const UNIT = '(?:seconds?|secs?|s)\\b';
const EPSILON = 1e-9;
const sameTime = (left, right) => Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= EPSILON;

function maskQuotedText(source) {
  const chars = source.split(''), lower = source.toLowerCase();
  for (let index = 0; index < source.length;) {
    let end = -1;
    if (lower.startsWith('<d>', index)) {
      const close = lower.indexOf('</d>', index + 3);
      end = close < 0 ? source.length : close + 4;
    } else {
      const quote = source[index], previous = source[index - 1] ?? '', next = source[index + 1] ?? '';
      const opening = previous !== '\\' && (quote === '"' || quote === '“' || quote === '‘' || (quote === "'" && !/[\p{L}\p{N}]/u.test(previous) && /\S/.test(next)));
      if (opening) {
        const closing = quote === '“' ? '”' : quote === '‘' ? '’' : quote;
        let close = index + 1;
        for (; close < source.length; close++) {
          if (source[close] !== closing || source[close - 1] === '\\') continue;
          if ((closing === "'" || closing === '’') && /[\p{L}\p{N}]/u.test(source[close - 1] ?? '') && /[\p{L}\p{N}]/u.test(source[close + 1] ?? '')) continue;
          break;
        }
        end = Math.min(source.length, close + 1);
      }
    }
    if (end < 0) { index++; continue; }
    for (let at = index; at < end; at++) if (chars[at] !== '\n' && chars[at] !== '\r') chars[at] = ' ';
    index = end;
  }
  return chars.join('');
}

function atCueBoundary(mask, index) {
  const before = mask.slice(0, index);
  // A bare range needs its own sentence/list/caption boundary. Requiring that
  // boundary avoids interpreting measurements such as a 20-30s exposure as cues.
  if (!/(?:^|[.!?;:\n])[ \t]*(?:(?:[-*•]|\d+[.)])[ \t]+)?$/.test(before)) return false;
  return !/\d:[ \t]*$/.test(before); // A partial clock such as 00:20-30s is ambiguous.
}

/** Extract only explicit global second cues, keeping source offsets and wording. */
export function scanStoryboardSourceTimes(source) {
  if (typeof source !== 'string') throw new Error('Storyboard timing source must be text.');
  const mask = maskQuotedText(source), cues = [];
  const canonical = new RegExp(`\\b(?:From\\s+(${NUMBER})\\s+to\\s+(${NUMBER})|At\\s+(${NUMBER}))\\s*${UNIT}`, 'gi');
  const append = (match, point) => cues.push({
    kind: point ? 'point' : 'range',
    start: Number(point ? match[3] : match[1]),
    end: Number(point ? match[3] : match[2]),
    raw: source.slice(match.index, match.index + match[0].length),
    index: match.index, endIndex: match.index + match[0].length,
  });
  for (const match of mask.matchAll(canonical)) append(match, match[3] !== undefined);
  const ranges = new RegExp(`(?<![\\p{L}\\p{N}_.])(${NUMBER})[ \\t]*(?:[-–—]|to)[ \\t]*(${NUMBER})[ \\t]*${UNIT}`, 'giu');
  for (const match of mask.matchAll(ranges)) {
    if (!atCueBoundary(mask, match.index) || cues.some(cue => match.index < cue.endIndex && match.index + match[0].length > cue.index)) continue;
    append(match, false);
  }
  return cues.sort((left, right) => left.index - right.index);
}

const seconds = value => String(Number(value.toFixed(6)));
const editGuidance = input => input.rewriteInstructions?.trim()
  ? ' For an intentional timing change, name both the old and new times in the editing instructions, or replace the exact quoted timing cue.' : '';

function editedSourceCues(cues, instructions) {
  if (!instructions?.trim() || !cues.length) return cues;
  const replacements = new Map();
  const instructionMask = maskQuotedText(instructions);
  const negated = match => /\b(?:do\s+not|don't|don’t|never|avoid|without)\b[^.!?;\n]{0,40}$/i.test(instructionMask.slice(0, match.index));
  const replace = (matching, replacement) => {
    // A timing-only match cannot decide which of several simultaneous events
    // the user meant. Keep those anchors protected rather than moving all.
    if (matching.length !== 1) return;
    const cue = matching[0], previous = replacements.get(cue);
    if (previous && (previous.kind !== replacement.kind || !sameTime(previous.start, replacement.start) || !sameTime(previous.end, replacement.end))) {
      throw new Error(`The script editing instructions give conflicting replacement times for “${cue.raw}”. Keep one intended replacement time.`);
    }
    replacements.set(cue, replacement);
  };
  const canonical = `(?:At\\s+${NUMBER}|From\\s+${NUMBER}\\s+to\\s+${NUMBER})\\s*${UNIT}`;
  const quoted = `["“‘']\\s*(${canonical})\\s*["”’']`;
  const explicitReplacement = new RegExp(`\\b(?:replace|change|retime|move)\\s+${quoted}\\s+(?:with|to)\\s+${quoted}`, 'gi');
  for (const match of instructions.matchAll(explicitReplacement)) {
    if (/\s/.test(instructionMask[match.index]) || negated(match)) continue;
    const [before] = scanStoryboardSourceTimes(match[1]), [after] = scanStoryboardSourceTimes(match[2]);
    if (!before || !after) continue;
    replace(cues.filter(cue => cue.kind === before.kind && sameTime(cue.start, before.start) && sameTime(cue.end, before.end)), after);
  }
  const verb = '\\b(?:move|retime|shift|reschedule|change)\\b';
  const pointReplacement = new RegExp(`${verb}[^.!?\\n]{0,160}?\\bfrom\\s+(${NUMBER})\\s*(?:${UNIT}\\s*)?to\\s+(${NUMBER})\\s*${UNIT}`, 'gi');
  const point = value => ({ kind: 'point', start: Number(value), end: Number(value), raw: `At ${value} seconds` });
  for (const match of instructionMask.matchAll(pointReplacement)) {
    if (negated(match)) continue;
    replace(cues.filter(cue => cue.kind === 'point' && sameTime(cue.start, Number(match[1]))), point(match[2]));
  }
  return cues.map(cue => replacements.has(cue) ? { ...cue, ...replacements.get(cue), originalRaw: cue.raw } : cue);
}

/** Validate original user anchors against the actual delivered Director duration. */
export function assertStoryboardSourceTiming(input) {
  const storyboard = input.outputFormat === 'storyboard';
  if (!storyboard && !input.frames) return [];
  const plan = jobPlan(input);
  // Expansion-added estimates must never acquire the authority of source timing.
  const cues = editedSourceCues(scanStoryboardSourceTimes(input.originalBrief || input.prompt || ''), input.rewriteInstructions);
  for (const cue of cues) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end < 0) {
      throw new Error(`The story timing cue “${cue.raw}” must use finite, non-negative seconds.${editGuidance(input)}`);
    }
    if (cue.kind === 'range' && cue.end <= cue.start) {
      throw new Error(`The story timing cue “${cue.raw}” must end after it starts.${editGuidance(input)}`);
    }
    if (cue.start > plan.duration + EPSILON || cue.end > plan.duration + EPSILON) {
      if (!storyboard) throw new Error(`The time “${cue.raw}” in your brief is past the end of this ${seconds(plan.duration)}-second video. Make the video longer or change that time.${editGuidance(input)}`);
      throw new Error(`The story timing cue “${cue.raw}” requests ${seconds(Math.max(cue.start, cue.end))} seconds, but this storyboard delivers ${seconds(plan.duration)} seconds after chunk overlap. Add a chunk or revise the source timing; the application will not shorten or move this event.${editGuidance(input)}`);
    }
  }
  return cues;
}

function preservesRange(events, cue) {
  const parts = events.filter(event => Number.isFinite(event.start) && Number.isFinite(event.end)
    && event.end > event.start && event.start >= cue.start - EPSILON && event.end <= cue.end + EPSILON);
  // Follow exact adjacent boundaries, allowing a fixed range to be represented
  // by continuous parts across chunk joins without accepting gaps or overlaps.
  const reached = [cue.start];
  for (let cursor = 0; cursor < reached.length; cursor++) {
    for (const event of parts) {
      if (!sameTime(event.start, reached[cursor])) continue;
      if (sameTime(event.end, cue.end)) return true;
      if (!reached.some(time => sameTime(time, event.end))) reached.push(event.end);
    }
  }
  return false;
}

/** Check that model planning did not silently discard or retime fixed anchors. */
export function assertStoryboardPlanSourceTiming(events, input) {
  const cues = assertStoryboardSourceTiming(input);
  if (!Array.isArray(events)) throw new Error('The storyboard plan must contain an event list.');
  const safeEvents = events.filter(event => event && typeof event === 'object');
  for (const cue of cues) {
    const preserved = cue.kind === 'point'
      ? safeEvents.some(event => sameTime(event.start, cue.start))
      : preservesRange(safeEvents, cue);
    if (!preserved) throw new Error(`The generated storyboard plan did not preserve the original timing cue “${cue.raw}”. Retry generation or revise that cue in the story brief; the application will not silently retime or omit it.${editGuidance(input)}`);
  }
  return cues;
}
