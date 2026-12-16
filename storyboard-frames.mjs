import { parseTimeline } from './timeline.mjs';
import { framesApart, MAX_DIRECTOR_FRAMES } from './storyboard-plan.mjs';

// How a storyboard made of pictures is written into a script. The frames keep
// the times they were given. The writing model only fills the stretches between
// them, and the app itself names the pictures, places them and makes the cuts.

const seconds = value => value.toFixed(3);
const short = value => String(Number(value.toFixed(2)));

/** A frame as one of the numbered reference pictures. */
export function frameAsset(frame, use) {
  const role = use === 'layout' ? 'storyboard sketch, for framing and placement only' : 'exact storyboard frame';
  return { id: `frame-${frame.number}`, type: 'picture',
    description: `${role}, from ${seconds(frame.start)} to ${seconds(frame.end)} seconds. ${frame.description}`.trim() };
}

/** Instructions for the model that plans the actions. */
export function framePlanRules(input) {
  if (!input.frames?.length) return '';
  return `

STORYBOARD FRAMES
frames lists the user's storyboard pictures in order. You cannot see them. Each is what the viewer sees at its start second, and its stretch lasts until its end second. description is the user's own account of that picture and of what happens from it until the next frame; it can be empty.
- prompt is the global script: story, characters, style, sound and whatever holds for the whole video. Give each of its actions to the stretch where it belongs, in order.
- A description governs its own stretch. Where it disagrees with the global script, the description wins there.
- Turn every action, reaction, camera move and spoken line of a description into events that start and end inside its stretch, in the written order. Leave no described stretch without an event.
- Where a description is empty, continue the global script through that stretch with only what it supports. Never invent what a picture shows.
- For every frame whose cut is true, add one cut at exactly its start, describing the new composition. Add no other cuts unless the user asks for them. A frame whose cut is false is reached within the same shot: lead the action or camera towards it before its start.
- End actions and spoken lines before a cut. Opening descriptions and cuts describe the composition of the frame that starts there, as far as it is described.
- Never mention pictures, frames, sketches or a storyboard in any text. The application adds those references itself, and frames are not picture slots for subjects.`;
}

/** Rules for a model that edits a finished script instead of planning one. */
export function frameEditRules(input) {
  if (!input.frames?.length) return '';
  const last = input.frames.length, pictures = last > 1 ? `<Picture 1> to <Picture ${last}> are` : '<Picture 1> is';
  return `\n\nSTORYBOARD FRAMES\nframes lists the user's storyboard pictures with their fixed times on the whole video's clock. Each description says what happens from that picture until the next one, and it wins over the global script for its own stretch. ${framesApart(input)
    ? 'The pictures are connected separately in ComfyUI, so never name them in the script. Keep the cuts and actions at the times of the frames.'
    : `In the script ${pictures} these frames. Keep their definitions, their retention records and the sentences that place them, such as “The shot begins from <Picture 1>.”, exactly as they are, at the same times.`}`;
}

export const FRAME_CUT = 'The view changes to the next composition.';

const OPENS = { exact: 'The shot begins from', layout: 'The shot follows the framing and subject placement planned in' };
const PASSES = { exact: 'the shot\'s keyframe corresponds to', layout: 'the shot reaches the framing and subject placement planned in' };
/** The sentence that puts a frame on screen. where: 'opens', 'cut', 'passes' or 'ends'. */
export function placeFrame(frame, use, where) {
  const picture = `<Picture ${frame.number}>.`;
  if (where === 'opens') return `${OPENS[use]} ${picture}`;
  if (where === 'cut') return `${use === 'layout' ? 'the camera cuts to the framing and subject placement planned in' : 'the camera cuts to a shot that begins from'} ${picture}`;
  return `${where === 'ends' && use === 'exact' ? 'the shot ends on' : PASSES[use]} ${picture}`;
}
export function defineFrame(frame, use, where, shot, time) {
  const picture = `<Picture ${frame.number}>`;
  if (use === 'layout') return `${picture} is a storyboard reference for [Shot ${shot}], defining its framing, subject placement and shot order, not its drawing style.`;
  if (where === 'opens' || where === 'cut') return `${picture} is the first frame of [Shot ${shot}].`;
  return where === 'ends' ? `${picture} is the last frame of [Shot ${shot}].` : `${picture} is a keyframe of [Shot ${shot}], reached at ${time} seconds.`;
}
export function keepFrame(frame, use, shot) {
  return `<Picture ${frame.number}> (appears in [Shot ${shot}]): ${use === 'layout'
    ? 'attribute_transfer - only its framing and subject placement are carried over.'
    : 'fully_preserved - its composition, subjects and setting are matched where it appears.'}`;
}

const isSpeech = event => event?.dialogue !== null && typeof event?.dialogue === 'object';
/**
 * Hold a plan to the frames: their cuts are where the user put them, and
 * nothing the model timed runs across one. Times the user wrote are never moved.
 */
export function fitPlanToFrames(plan, input, fixedTimes = []) {
  const frames = input.frames ?? [], duration = frames.at(-1)?.end;
  if (!frames.length || !Array.isArray(plan?.cuts) || !Array.isArray(plan.events)) return plan;
  const inside = frames.filter(frame => frame.start > 0 && frame.start < duration), near = (a, b) => Math.abs(a - b) <= 0.25;
  // A cut where the user asked for none would break the shot they planned.
  const spare = plan.cuts.filter(cut => !inside.some(frame => !frame.cut && near(cut?.time, frame.start)));
  const cuts = inside.filter(frame => frame.cut).map(frame => {
    const match = spare.filter(cut => near(cut?.time, frame.start)).sort((a, b) => Math.abs(a.time - frame.start) - Math.abs(b.time - frame.start))[0];
    for (const cut of spare.filter(item => near(item?.time, frame.start))) spare.splice(spare.indexOf(cut), 1);
    return { time: frame.start, subjects: match?.subjects ?? [], description: typeof match?.description === 'string' && match.description.trim() ? match.description : FRAME_CUT };
  });
  const isFixed = time => fixedTimes.some(value => Math.abs(value - time) < 0.001);
  const events = plan.events.map(event => {
    if (typeof event?.start !== 'number' || typeof event.end !== 'number') return event;
    const cut = cuts.find(item => item.time > event.start && item.time < event.end);
    if (!cut || isFixed(event.start) || isFixed(event.end) || !isSpeech(event) && event.continuation) return event;
    // Speech stays whole, on the side of the cut where most of it was.
    return isSpeech(event) && event.end - cut.time > cut.time - event.start ? { ...event, start: cut.time } : { ...event, end: cut.time };
  });
  return { ...plan, cuts: [...spare, ...cuts].sort((a, b) => a?.time - b?.time), events: events.map((event, order) => ({ event, order })).sort((a, b) => a.event?.start - b.event?.start || a.order - b.order).map(item => item.event) };
}

/** What a finished script does with the frames, in words for the person reading it. */
export function frameWarnings(script, input) {
  const frames = input.frames ?? [], warnings = [];
  if (!frames.length) return warnings;
  let actions = [];
  try {
    const { tracks } = parseTimeline(script, { outputFormat: input.outputFormat, duration: input.duration, storyboard: input.storyboard });
    actions = tracks.flatMap(track => track.beats.filter(beat => beat.valid && !/^(?:the shot(?:['’]s keyframe corresponds to|\s+(?:ends on|reaches the framing)))[^.]*<Picture \d+>\.?$/i.test(beat.text.trim()))
      .map(beat => [beat.start + track.offset, beat.end + track.offset]));
  } catch { return warnings; /* A script that cannot be read has errors of its own. */ }
  for (const frame of frames) {
    if (!framesApart(input) && !script.includes(`<Picture ${frame.number}>`)) warnings.push(`Storyboard frame ${frame.number} is not used: <Picture ${frame.number}> does not appear in the script.`);
    if (frame.description && frame.end - frame.start > 0.3 && !actions.some(([start, end]) => start < frame.end - 0.05 && Math.max(end, start + 0.01) > frame.start - 0.05)) {
      warnings.push(`Storyboard frame ${frame.number} has a description, but nothing is timed in its stretch from ${short(frame.start)} to ${short(frame.end)} s.`);
    }
  }
  return warnings;
}

/** Where each frame goes in the ComfyUI workflow. */
export function frameReport(input, plan) {
  const frames = input.frames ?? [];
  if (!frames.length) return [];
  if (!framesApart(input)) return [`Storyboard sketches: connect frames 1 to ${frames.length} as global reference pictures 1 to ${frames.length}, in that order. Your other references follow. Leave the H3 Storyboard Image nodes off, or the sketches themselves would appear in the video.`];
  const place = frame => frame.start >= plan.duration - 1 / 24 ? `chunk ${plan.chunkCount}, placement “chunk end”` : `placement “global time”, seconds ${frame.start.toFixed(2)}`;
  return ['Storyboard pictures: give each frame its own H3 Storyboard Image node and switch it on.',
    ...frames.slice(0, MAX_DIRECTOR_FRAMES).map(frame => `Frame ${frame.number}: ${place(frame)}.`),
    ...(frames.length > MAX_DIRECTOR_FRAMES ? [`The workflow has ${MAX_DIRECTOR_FRAMES} of these nodes. Frames ${MAX_DIRECTOR_FRAMES + 1} and later guide only the text.`] : [])];
}
