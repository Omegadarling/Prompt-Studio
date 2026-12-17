// Timing shared by the browser and the server: what the installed Storyboard
// Director makes of its settings, and when each storyboard picture is on screen.
export const FPS = 24;
export const OVERLAP = 22;
export const MAX_FRAMES = 24;
/** The H3 Storyboard Image Collection node has this many inputs. */
export const MAX_DIRECTOR_FRAMES = 8;
export const MAX_FRAME_TEXT = 12000;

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

/** The clock a typed plan is compiled to: the Director's chunks, or one clip. */
export function jobPlan(input) {
  return input.outputFormat === 'storyboard' ? storyboardPlan(input.storyboard) : {
    duration: input.duration, chunkCount: 1, fps: FPS,
    chunks: [{ index: 1, sampleStartFrame: 0, globalStart: 0, globalEnd: input.duration, localStart: 0, localEnd: input.duration }],
  };
}

// ---- Storyboard pictures ----------------------------------------------------

/**
 * In ComfyUI an exact frame goes to a node of its own, so the script never
 * names it. Everywhere else the frames are the first pictures the model gets.
 */
export const framesApart = input => input.outputFormat === 'storyboard' && input.frameUse !== 'layout';

const tidy = value => String(Number(value.toFixed(2)));

/**
 * When each frame is on screen. Every frame holds until the next one. A frame
 * without a start of its own is spaced evenly between its neighbours, moved to
 * a chunk join when one is close by.
 */
export function scheduleFrames(frames, duration, joins = []) {
  if (!frames.length) return [];
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Set the length of the video first.');
  // "10" means the chunk join at 10.125.
  const fixed = frames.map((frame, i) => frame.start === null || frame.start === undefined ? i === 0 ? 0 : null : joins.find(join => Math.abs(join - frame.start) <= 0.15) ?? frame.start), starts = fixed.slice(), known = [];
  for (const [i, start] of fixed.entries()) {
    if (start === null) continue;
    if (!Number.isFinite(start) || start < 0) throw new Error(`Frame ${i + 1} needs a start time of 0 seconds or later.`);
    if (start > duration + 1e-6) throw new Error(`Frame ${i + 1} starts at ${tidy(start)} s, but the video is ${tidy(duration)} s long.`);
    const before = known.at(-1);
    if (before !== undefined && start <= fixed[before]) throw new Error(`Frame ${i + 1} starts at ${tidy(start)} s, so it must come after frame ${before + 1}, which starts at ${tidy(fixed[before])} s.`);
    known.push(i);
  }
  for (const [k, from] of known.entries()) {
    const to = known[k + 1] ?? frames.length, end = fixed[to] ?? duration, step = (end - fixed[from]) / (to - from);
    if (to - from > 1 && step < 0.2) throw new Error(`Frames ${from + 1} to ${to} have only ${tidy(end - fixed[from])} s between them. Make the video longer, or give them more room.`);
    for (let i = from + 1; i < to; i++) {
      const even = fixed[from] + step * (i - from);
      starts[i] = joins.find(join => Math.abs(join - even) < step * 0.2) ?? Math.round(even * 10) / 10;
    }
  }
  return starts.map((start, i) => ({ start: Math.min(start, duration), end: starts[i + 1] ?? duration, estimated: frames[i].start === null || frames[i].start === undefined }));
}

/** Check submitted frames and give each one its time. */
export function normalizeFrames(raw, duration, joins = []) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('Storyboard frames must be a list.');
  if (raw.length > MAX_FRAMES) throw new Error(`Use no more than ${MAX_FRAMES} storyboard frames.`);
  const frames = raw.map((frame, i) => {
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw new Error(`Storyboard frame ${i + 1} is not valid.`);
    const start = frame.start ?? null, description = frame.description ?? '';
    if (start !== null && typeof start !== 'number') throw new Error(`Frame ${i + 1} needs its start time as a number of seconds, or none.`);
    if (typeof description !== 'string' || description.length > 6000 || description.includes('\0')) throw new Error(`Keep the description of frame ${i + 1} under 6,000 characters.`);
    return { number: i + 1, start, cut: i > 0 && frame.cut === true, description: description.replace(/\r\n?/g, '\n').trim() };
  });
  if (frames.reduce((total, frame) => total + frame.description.length, 0) > MAX_FRAME_TEXT) throw new Error(`Keep all frame descriptions together under ${MAX_FRAME_TEXT.toLocaleString('en-US')} characters.`);
  const times = scheduleFrames(frames, duration, joins);
  return frames.map((frame, i) => ({ ...frame, start: times[i].start, end: times[i].end }));
}
