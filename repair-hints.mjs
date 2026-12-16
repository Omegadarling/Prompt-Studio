// Built-in guidance for the AI fixer. A format check says what is wrong; these
// say what to do about it, in the concrete terms a user would otherwise have
// to type into the guidance box. They are instructions for the listed issues
// only and never widen what a repair may change.

const VISUAL_MARKERS = 'fully_preserved, partially_preserved, attribute_transfer, weak_reference';
const AUDIO_MARKERS = 'fully_copy, partially_copy, reference, weak_reference';

// [pattern on the issue text without its "Chunk N: " prefix, instruction or (input, match) => instruction]
const HINTS = [
  [/^summary must begin with a task label/, input => input.outputFormat === 'storyboard'
    ? 'Start the summary field with exactly [reference generation] followed by a space, then the existing summary sentence. Remove any other bracketed label at the start of the summary. Change nothing else in it.'
    : 'Start the summary field with one bracketed task label that matches how the references are really used, for example [reference generation] for identity, environment, style or motion references, or [reference generation + audio reference] for two uses. Keep the rest of the summary.'],
  [/^Storyboard frame (\d+) has a description, but nothing is timed in its stretch from ([\d.]+) to ([\d.]+) s/, (input, match) => `Add the actions that the description of frame ${match[1]} asks for, each with its own time cue, inside ${match[2]} to ${match[3]} seconds of the whole video${input.outputFormat === 'storyboard' ? '. Convert those times to the local clock of the chunk they fall in' : ''}. Keep every other action and time.`],
  [/^Storyboard frame (\d+) is not used/, (input, match) => `Put <Picture ${match[1]}> back where that frame starts: define it in subject_definitions, give it one retention_analysis record, and place it in the narrative with a sentence such as “The shot begins from <Picture ${match[1]}>.” or “At 4.000 seconds, the shot's keyframe corresponds to <Picture ${match[1]}>.”, using the frame's own start time.`],
  [/^For video editing, begin the summary/, 'Right after the bracketed task label, write: The target video is an edited version of <Video N>. Use the actual video label.'],

  [/^The main description must contain \[Shot 1\]/, 'Insert the literal marker [Shot 1] where the opening composition begins: at the very start of integrated_multimodal_description, or in detailed_description directly after its one or two style sentences. Put no timestamp right after [Shot 1] and leave the surrounding wording as it is.'],
  [/refers to \[Shot \d+\], which does not exist in detailed_description/, 'Make the shot markers agree. Normally the marker is simply missing from detailed_description: add it there where that shot begins. Only change the reference in this field if that shot truly does not exist.'],
  [/needs one or two style sentences before \[Shot 1\]/, 'Begin detailed_description with one or two sentences about the visual style, ending in a period, and only then write [Shot 1] and the opening composition.'],
  [/must begin directly with \[Shot 1\]/, 'Move [Shot 1] to the very beginning of integrated_multimodal_description and put the style description right after it.'],
  [/^Shot 1 must not begin with a timestamp/, 'After [Shot 1], describe the opening composition first. Put the first "At X seconds" or "From X to Y seconds" cue after that opening sentence.'],
  [/must begin with At MM:SS\.mmm/, 'Directly after each later shot marker write its cut time as At MM:SS.mmm followed by a comma, for example: [Shot 2] At 00:04.000, the camera cuts to the doorway.'],
  [/^Shot labels must use consecutive canonical numbers/, 'Number the shot markers [Shot 1], [Shot 2], [Shot 3] in order, with exactly that spelling and no gaps.'],
  [/^\[Shot \d+\] needs a description/, 'Describe what is visible after that shot marker, or remove the marker if no cut was requested.'],
  [/cut time must increase and fall strictly inside/, 'Use cut times that increase from shot to shot and stay greater than 0 and below the duration.'],

  [/^Event time cue .+ must fall within/, 'Move that cue inside the allowed window, from 0 to the stated duration, and shift the neighbouring cues as needed. Keep the order of events and add or remove none.'],
  [/^Event range .+ must end after it starts/, 'Give that range an end time later than its start time.'],
  [/^Event time cue .+ falls outside \[Shot/, 'Keep each cue between the cut times of its own shot. Split an action that spans a cut into one cue per shot.'],
  [/a new action starts in the discarded overlap; use local times at or after ([\d.]+) seconds/, (_input, match) => `This is a continuation chunk: its first ${match[1]} seconds are trimmed away. Change every "At" or "From" start time below ${match[1]} to ${match[1]} or later, keep the order of events, and keep each end time after its start.`],
  [/^No action time cues were found/, 'After the opening composition, give each distinct action its own cue such as "From 1.000 to 3.000 seconds, ..." or "At 4.000 seconds, ...", estimated sensibly inside the duration. Add no new action.'],

  [/^A dialogue block has no preceding speaker ID/, 'Before each <d> block, in the same shot, name who speaks and give them a stable speaker ID in parentheses, for example: <Subject 1> (S1) says, <d>[English] Ready.</d> Reuse the same ID for the same character everywhere. Leave the spoken words untouched.'],
  [/^Each dialogue block needs a language tag/, 'Inside every <d> block put the language in square brackets before the words, for example <d>[English] Ready.</d> Keep the spoken words exactly as they are.'],
  [/dialogue tag is incomplete|Dialogue tags must use exactly|missing <\/d>|no matching opening tag|cannot be nested/, 'Wrap each spoken line in exactly one pair of tags, <d>[Language] words</d>: no attributes, no nesting, every <d> closed.'],
  [/^Dialogue and lyrics belong in the main description/, 'Move the <d> block out of that sound field into the main description at the moment it is spoken. Sound fields describe non-verbal sound only.'],
  [/voiceover dialogue block, state that/, 'Directly after that voiceover <d> block, add a clause saying the on-screen character\'s lips remain completely closed.'],
  [/needs <scenetrans> at both connecting points/, 'For speech that continues across a cut, end the block before the cut with <scenetrans> and begin the block after the cut with <scenetrans>, both inside their <d> tags.'],
  [/^Describe audio continuity explicitly/, 'Add a short clause saying the speech continues seamlessly across the cut.'],
  [/^Place <scenetrans> and <cutoff> inside/, 'Move <scenetrans> and <cutoff> inside the <d>...</d> block they belong to.'],
  [/^Use <cutoff> only for speech truncated/, 'Remove <cutoff> unless the speech is cut off by the very end of the final shot.'],

  [/^Required exact text is missing or changed|^Dialogue supplied in the original prompt was changed or omitted/, 'Restore that text character for character, at the moment where it belongs and in one chunk only: spoken words inside <d>[Language] ...</d>, visible text inside double quotation marks.'],
  [/^Include .+'s exact selected voice description/, 'At that character\'s first spoken line here, put their selected voice description from characterVoices in the brief directly after their name and speaker ID, word for word and outside the <d> block.'],
  [/voice description belongs outside dialogue/, 'Move the voice description out of the <d> block and out of any quotation marks; place it beside the speaker\'s name and ID.'],
  [/has multiple speaker IDs|is assigned to more than one selected character/, 'Give each speaking character exactly one speaker ID, use it at every line they speak, and never share an ID between characters.'],
  [/^Voice preset for .+: no matching named speaker ID/, 'If that character speaks here, write their name with a speaker ID and their selected voice description at their first line. If they do not speak, change nothing for them.'],

  [/^Full-reference mode needs at least one reference definition/, 'Add a subject_definitions line for each tracked item, for example: <Subject 1> is the small red robot from <Picture 1>.'],
  [/^Each reference label must be defined only once/, 'Merge the duplicate definition lines so that each label has exactly one line.'],
  [/was not supplied in your reference notes/, 'That source does not exist. Replace the label with a supplied one or remove it; only the reference assets listed in the brief may be cited.'],
  [/is used in the definitions but has no definition of its own/, 'Add a definition line for that Subject, or stop referring to it.'],
  [/is used in .+ without its own tracked definition/, 'Either use a label that subject_definitions already defines, or add one definition line and one matching retention_analysis line for it. Never invent a Picture, Video or Audio source.'],
  [/needs exactly one retention_analysis record/, 'Write exactly one retention_analysis line for each defined label, in this form: <Subject 1> (appears in [Shot 1]): fully_preserved - short reason.'],
  [/needs an official (visual|audio) retention marker/, (_input, match) => `After the colon use one official ${match[1]} marker, then " - " and a short reason. Allowed: ${match[1] === 'audio' ? AUDIO_MARKERS : VISUAL_MARKERS}.`],
  [/^Retention record .+ has no matching definition/, 'Remove that retention line, or define its label in subject_definitions if it is a supplied reference that is really used.'],
  [/is defined but never applied in the description or sound fields/, 'Use that label where it appears in detailed_description, for example "<Subject 1> walks in". If it does not appear in this part, remove its definition and retention line instead.'],
  [/^Speaker IDs do not belong in retention_analysis/, 'Remove (S1)-style speaker IDs from retention_analysis.'],
  [/must use the official <Subject N>|compact provider tokens such as Image1/, 'Write reference labels exactly like <Subject 1>, <Picture 1>, <Video 1> or <Audio 1>: angle brackets, a capital first letter and one space before the number.'],
  [/^Full-reference Subject, Video, and Audio labels require full-reference mode/, 'Remove <Subject N>, <Video N> and <Audio N> labels; this mode describes the scene in plain prose.'],
  [/is not an available keyframe in this mode/, 'Remove that <Picture N> label from the description; only the supplied keyframe may be cited.'],
  [/has different definition wording across chunks/, 'Copy that Subject\'s definition line word for word from the earliest chunk that defines it. If this is that chunk, leave its definition unchanged.'],

  [/require non_diegetic_music: N\/A/, 'Set non_diegetic_music to exactly N/A.'],
  [/^Complete silence requires overall_soundscape: N\/A/, 'Set overall_soundscape to exactly N/A.'],
  [/^Use overall_soundscape: N\/A only when complete silence/, 'Replace N/A in overall_soundscape with one to four sentences of ambience and physical sound that follow from the described action.'],
  [/^Complete silence conflicts with spoken dialogue/, 'This cannot be settled by rewording: the brief asks for silence and for speech. Leave the dialogue as it is.'],

  [/^Use exactly these headers once each|must not be empty\.|^Unexpected field /, 'Return every required field exactly once, in the required order, each written as "field_name: value", and nothing else at the top level.'],
  [/^Remove code fences/, 'Return plain text without ``` fences.'],
  [/^Remove explanatory commentary/, 'Delete notes, explanations and lead-ins; keep only the fields.'],
  [/^Use the official lowercase field headers/, 'Use the plain lowercase field names followed by a colon. No Markdown headings and no bracketed production headings.'],
  [/^Use the exact official alignment instruction|must start with its first official field/, 'Return only the fields. The application writes or removes the alignment sentence itself.'],

  [/^Move dialogue and timed events out of \[shared\]/, 'Keep only persistent identity, setting and style facts in the shared continuity. Remove dialogue and timed actions from it; they belong in their own chunk.'],
  [/^Shared continuity must contain persistent prose only/, 'Remove field headers from the shared continuity; it is plain prose.'],
  [/^Use \[shared\] once|^Use only \[shared\] and \[chunk N\]/, 'Use exactly one [shared] heading followed by [chunk 1] through the last chunk in order, each on its own line, and no other bracketed heading at the start of a line.'],
];

/** Concrete instructions for the given validator messages, in their order, without repeats. */
export function fixHints(issues, input = {}) {
  const hints = [];
  for (const issue of issues) {
    if (typeof issue !== 'string') continue;
    const text = issue.replace(/^Chunk \d+: /, '');
    for (const [pattern, hint] of HINTS) {
      const match = text.match(pattern);
      if (!match) continue;
      const value = typeof hint === 'function' ? hint(input, match) : hint;
      if (!hints.includes(value)) hints.push(value);
      break;
    }
  }
  return hints.slice(0, 12);
}
