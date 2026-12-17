// Rewrites a finished script in another video model's own layout. Browser-safe,
// deterministic and free: it reads the same shots and times as the timeline,
// keeps the wording of the action and every spoken word, and changes only how
// they are labelled, timed and ordered.
//
// The rules come from each maker's own guide (read 2026-12-16):
//   HappyWan      https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-prompt-guide
//   Seedance 2.5  https://docs.byteplus.com/en/docs/modelark/seedance-2-5-prompt-guide
//   PixVerse V7   https://pixverse.ai/en/blog/pixverse-v7-prompt-guide
//   Magi-2        https://runware.ai/docs/models/sandai-magi-2/guides/prompting
//                 (Sand AI has no prompt guide of its own; this is its hosted API's.)
import { parseTimeline, spokenSeconds, splitSentences, holdsThroughout } from './timeline.mjs';

export const VIDEO_MODELS = Object.freeze([
  { id: 'h3', name: 'MiniMax H3', maker: 'MiniMax', rules: 'The script as written, with H3’s own fields and labels.' },
  { id: 'happywan', name: 'HappyWan', maker: 'Alibaba Cloud', min: 2, max: 45, characters: 25000, step: 0.1, references: { picture: 50, video: 10, audio: 10 },
    rules: 'Overview, overall setup, then timed shots. Sounds in { }, speech in quotes, references as @Image1. 2–45 seconds.',
    guide: 'https://www.alibabacloud.com/help/en/model-studio/happywan-video-generation-prompt-guide' },
  { id: 'pixverse', name: 'PixVerse V7', maker: 'PixVerse', min: 3, max: 60, characters: 20000, step: 0.1, references: { picture: 30, video: 5, audio: 5 },
    rules: 'Concept, references, subjects, timed beats, sound, then what to leave out. References as @image1. 3–60 seconds.',
    guide: 'https://pixverse.ai/en/blog/pixverse-v7-prompt-guide' },
  { id: 'seedance', name: 'Seedance 2.5', maker: 'ByteDance', min: 4, max: 30, step: 1, references: { picture: 30, video: 10, audio: 10 },
    rules: 'Who each image is, a short summary, whole-second beats, then what holds throughout. 4–30 seconds.',
    guide: 'https://docs.byteplus.com/en/docs/modelark/seedance-2-5-prompt-guide' },
  { id: 'magi', name: 'Magi-2', maker: 'Sand AI', min: 4, max: 30, characters: 15000, step: 0.1, references: { picture: 10, video: 5, audio: 5 },
    rules: 'Plain prose: the shots and cuts first, then timed beats and one Audio line. References as Image 1. 4–30 seconds.',
    guide: 'https://runware.ai/docs/models/sandai-magi-2/guides/prompting' },
]);
export const videoModel = id => VIDEO_MODELS.find(model => model.id === id);

// ---- Wording helpers ------------------------------------------------------

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const none = value => !flat(value) || /^(?:n\/?a|none)\.?$/i.test(flat(value));
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const capital = text => text.replace(/^(["“‘']?)(\p{Ll})/u, (_, quote, letter) => quote + letter.toUpperCase());
// Only words that are plainly not names give up their capital mid-sentence.
const uncapital = text => text.replace(/^(?:The|An?|It|Its|He|She|They|His|Her|Their|As|While|When|Both|This|That|These|Those|There|In|On|With|After|Before)\b/, word => word.toLowerCase());
const closed = text => /[.!?…]["”’'}]?$/.test(text) ? text : `${text.replace(/[,;:\s]+$/, '')}.`;
const sentence = text => flat(text) ? closed(capital(flat(text))) : '';
const list = names => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
const possessive = name => /s$/i.test(name) ? `${name}’` : `${name}’s`;
const unique = values => [...new Set(values.filter(Boolean))];
const NEGATIVE = /^(?:no|nobody|nothing|none|do not|don['’]t|never|avoid|without|there (?:is|are) no)\b/i;
const SPEAKS = /\b(?:says?|said|asks?|calls?|shouts?|whispers?|repl(?:y|ies)|answers?|speaks?|sings?|mutters?|exclaims?|murmurs?|adds?|continues?|announces?|cr(?:y|ies)|yells?|tells?|responds?|explains?|narrates?|reads?|repeats?|states?|declares?|delivers?|utters?|greets?|voice)\b/i;

// ---- Reading the script ---------------------------------------------------

const FIELD = 'integrated_multimodal_description|subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music';
function fieldsOf(text) {
  const heads = [...text.matchAll(new RegExp(`^(${FIELD}):[ \\t]*`, 'gm'))];
  return Object.fromEntries(heads.map((head, i) => [head[1], text.slice(head.index + head[0].length, heads[i + 1]?.index ?? text.length).trim()]));
}

// A storyboard frame, as the script defines it. The narrative says when it is on screen.
const FRAME = /^<Picture \d+> is (?:the (?:first|last) frame of \[Shot \d+\]\.$|a keyframe of \[Shot \d+\], reached at|a (storyboard reference) for \[Shot \d+\])/;
const LEAVE_OUT = String.raw`(?:please\s+)?(?:exclude|ignore|omit|do not (?:use|include|copy)|without using)\s+`;
// "<Subject 1> is Rook. A small red robot…", "<Subject 1> Mira: A small…" and
// "<Subject 1> is the courier robot identity from <Picture 1>; exclude…" all
// name someone. The rest describes them or says how to use the reference.
function readSubject(line, number) {
  let rest = flat(line.replace(/^<Subject \d+>/, ''));
  const voice = rest.match(/\s*Speaking voice:\s*(.+)$/i)?.[1] ?? '';
  rest = rest.replace(/\s*Speaking voice:\s*.+$/i, '');
  const sources = unique([...rest.matchAll(/<(Picture|Video|Audio) (\d+)>/g)].map(match => `${match[1]} ${match[2]}`));
  rest = rest.replace(/\s*(?:Reference )?sources?:\s*(?:<\w+ \d+>[,\s]*(?:and\s+)?)+\.?/gi, '').trim();
  const ignore = (rest.match(new RegExp(`[;,.]\\s*${LEAVE_OUT}([^.;]+)`, 'i'))?.[1] ?? '').replace(/\b(?:from|in|of) (?:that|this|the) (?:image|picture|photo|reference)\b/gi, '').replace(/\b(?:that|this) (?:image|picture|photo)['’]s\b/gi, 'its').trim();
  rest = rest.replace(new RegExp(`[;,.]\\s*${LEAVE_OUT}[^.;]+`, 'gi'), '');
  let name = '', description = rest;
  const titled = rest.match(/^(?:is\s+)?([^.:;,<]{1,60}?)(?:\.\s+|:\s+)(.*)$/s), bare = rest.match(/^is\s+([^.:;,<]{1,60})\.?$/);
  if (titled && titled[1].split(/\s+/).length <= 6 && !/\b(?:is|are|has|wears|from)\b/i.test(titled[1])) { name = titled[1]; description = titled[2]; }
  else if (bare && bare[1].split(/\s+/).length <= 8) { name = bare[1]; description = ''; }
  else {
    const said = rest.replace(/^is\s+/i, ''), phrase = said.match(/^(.+?)(?=\s+(?:from|in|shown in|seen in|as shown in)\s+<|\s+(?:with|who|whose|that|which|wearing|featuring|shown)\b|[,;.:(]|$)/i)?.[1]?.trim() ?? '';
    if (phrase && phrase.split(/\s+/).length <= 9) { name = phrase; description = said.slice(phrase.length).replace(/^\s*(?:from|in|shown in|seen in|as shown in)\s+<\w+ \d+>/i, '').replace(/^[\s,;:.]+/, ''); }
  }
  name = name.replace(/^(?:the\s+)?(?:identity|appearance|likeness|design)\s+of\s+/i, '').replace(/(?:['’]s)?\s+(?:identity|appearance|likeness|character design|design)$/i, '').trim();
  const about = splitSentences(description.replace(/<(?:Picture|Video|Audio) \d+>/g, 'the reference').replace(/^(?:is|are)\s+/i, ''));
  const directs = text => /^(?:use|keep|preserve|match|retain|maintain|do not|don['’]t)\b/i.test(text);
  return { label: `Subject ${number}`, name: name || `Subject ${number}`, description: about.filter(text => !directs(text)).join(' '), direction: about.filter(directs).map(sentence).join(' '), voice, sources, ignore };
}

function readChunk(text) {
  const fields = fieldsOf(text), narrative = fields.detailed_description ?? fields.integrated_multimodal_description ?? '', definitions = fields.subject_definitions ?? '';
  // A definition starts a line, or follows another one on the same line.
  const starts = [...definitions.matchAll(/(?:^|(?<=[.;]\s+))<(Subject|Picture|Video|Audio) (\d+)>(?=\s+(?:is\b|are\b|[\p{Lu}][^\n:.]{0,60}:))/gmu)];
  const entries = starts.map((start, i) => ({ type: start[1], number: Number(start[2]), text: definitions.slice(start.index, starts[i + 1]?.index ?? definitions.length) }));
  const shot = narrative.search(/\[Shot \d+\]/);
  return {
    subjects: entries.filter(entry => entry.type === 'Subject').map(entry => readSubject(entry.text, entry.number)),
    sources: entries.filter(entry => entry.type !== 'Subject' && !FRAME.test(entry.text.trim())).map(entry => ({ label: `${entry.type} ${entry.number}`, text: flat(entry.text.replace(/^<\w+ \d+>\s*(?:is|are)?\s*/, '').replace(/\[Shot (\d+)\]/g, 'shot $1')) })),
    frames: entries.filter(entry => FRAME.test(entry.text.trim())).map(entry => ({ label: `${entry.type} ${entry.number}`, sketch: Boolean(entry.text.trim().match(FRAME)[1]) })),
    keep: Object.fromEntries([...(fields.retention_analysis ?? '').matchAll(/<Subject (\d+)>[^\n]*?:\s*(fully_preserved|partially_preserved|attribute_transfer|weak_reference)/g)].map(match => [`Subject ${match[1]}`, match[2]])),
    style: splitSentences(shot > 0 ? narrative.slice(0, shot) : '').map(flat).filter(text => !/^The visual style follows the supplied description\.?$/i.test(text)),
    summary: flat((fields.summary ?? '').replace(/^\[[^\]]*\]\s*/, '')).replace(/\bthe target video\b/gi, value => value[0] === 'T' ? 'The video' : 'the video'),
    sound: flat(fields.overall_soundscape), music: flat(fields.non_diegetic_music),
  };
}

// Loose ends that the script's own labelling leaves around an action.
const trimLabels = text => text.replace(/[“"]\s*(?=<d>)/g, '').replace(/(<\/d>)\s*[”"]/g, '$1').replace(/(<Subject (\d+)>)(?:\s*<Subject \2>)+/g, '$1')
  .replace(/(^|[\s.!?])(?:<Subject \d+>(?:\s*\(S\d+\))?\s*[,:]?\s*)+$/, '$1').trim();

// Everything a writer needs, in one shape for single clips and storyboards.
function readScene(script, options) {
  const model = parseTimeline(script, options), storyboard = model.options.outputFormat === 'storyboard';
  const heads = [...script.matchAll(/^\[chunk ([1-9]\d*)\][ \t]*\r?$/gm)];
  const chunks = (heads.length ? heads.map((head, i) => script.slice(head.index + head[0].length, heads[i + 1]?.index ?? script.length)) : [script]).map(readChunk);
  const subjects = new Map(), sources = new Map(), names = new Set();
  for (const chunk of chunks) {
    for (const subject of chunk.subjects) if (!subjects.has(subject.label)) {
      // Two subjects must never share a name.
      if (names.has(subject.name.toLowerCase())) subject.name = subject.label;
      names.add(subject.name.toLowerCase()); subjects.set(subject.label, { ...subject, keep: chunk.keep[subject.label] ?? '' });
    }
    for (const source of chunk.sources) if (!sources.has(source.label)) sources.set(source.label, source);
  }
  const shots = [];
  for (const track of model.tracks) {
    const start = track.start + track.offset, end = track.end + track.offset, continues = storyboard && !track.cut && shots.length > 0;
    const held = [], beats = [], openingRest = [];
    // What holds for the whole shot is said once, not timed as an action.
    const timedText = text => { const parts = splitSentences(trimLabels(text)); held.push(...parts.filter(holdsThroughout)); return parts.filter(part => !holdsThroughout(part)).join(' '); };
    for (const beat of track.beats) {
      const entry = { start: beat.start + track.offset, end: beat.end + track.offset, point: beat.kind === 'point', estimated: beat.estimated, rest: [] };
      // A time in the middle of a sentence stays there, so the sentence stays whole.
      if (!beat.sentence) { (beats.at(-1)?.rest ?? openingRest).push({ ...entry, text: beat.text }); continue; }
      entry.text = timedText(beat.text);
      if (entry.text) beats.push(entry);
    }
    let opening = { text: timedText(track.beats.length ? track.opening : track.text), rest: openingRest };
    if (!opening.text && !openingRest.length) opening = null;
    if (continues) {
      // A storyboard chunk is not a cut: its opening says where the same shot has got to.
      const shot = shots.at(-1);
      shot.end = end; shot.joins.push(start); shot.held.push(...held);
      if (opening && beats.length && beats[0].start - start < 1) beats[0] = { ...beats[0], lead: opening, leadStart: start };
      else if (opening) beats.unshift({ start, end: beats[0]?.start ?? end, point: false, estimated: false, text: opening.text, rest: opening.rest });
      shot.beats.push(...beats);
    } else shots.push({ start, end, opening, beats, held, joins: [] });
  }
  const field = script.search(new RegExp(`^(?:${FIELD}):`, 'm')), preamble = field > 0 ? script.slice(0, field) : '';
  const first = preamble.match(/0\.00 seconds[^<]*<Picture (\d+)>|Picture (\d+)>? \(from[^)]*\) aligns with the 0\.00-second mark/);
  const last = [...preamble.matchAll(/Picture (\d+)>? \(from[^)]*\) aligns with the ([\d.]+)-second mark/g)].find(match => Number(match[2]) > 0);
  const layer = key => chunks.every(chunk => chunk[key] === chunks[0][key]) ? [{ text: chunks[0][key] }] : chunks.map((chunk, i) => ({ text: chunk[key], chunk: i }));
  return {
    duration: model.duration, storyboard, shots, frames: chunks.flatMap(chunk => chunk.frames), subjects: [...subjects.values()], sources: [...sources.values()], style: unique(chunks.flatMap(chunk => chunk.style)).join(' '),
    summaries: chunks.map((chunk, i) => ({ text: chunk.summary, chunk: i })).filter(item => item.text), sound: layer('sound'), music: layer('music'),
    shared: flat(options.shared ?? script.match(/^\[shared\][ \t]*\r?\n([\s\S]*?)(?=^\[chunk \d+\])/m)?.[1]),
    firstFrame: first ? `Picture ${first[1] ?? first[2]}` : '', lastFrame: last ? `Picture ${last[1]}` : '',
    starts: storyboard ? model.tracks.filter(track => !track.cut).map(track => track.start + track.offset) : [0],
    misplaced: model.tracks.some(track => track.beats.some(beat => !beat.valid)), estimated: model.tracks.some(track => track.estimated),
  };
}

// ComfyUI wires exact frames up on their own, so that script does not name them.
// Every other model gets them as its first pictures, each at its own time.
function nameFrames(scene, frames) {
  for (const [i, frame] of frames.entries()) {
    const label = `Picture ${i + 1}`, shot = scene.shots.findLast(item => frame.start >= item.start - 0.05) ?? scene.shots[0], closing = frame.start >= scene.duration - 0.05;
    scene.frames.push({ label, sketch: false });
    if (!closing && frame.start <= shot.start + 0.05) shot.opening = { text: `The shot begins from <${label}>. ${shot.opening?.text ?? ''}`.trim(), rest: shot.opening?.rest ?? [] };
    else shot.beats.push({ start: Math.min(frame.start, scene.duration), end: Math.min(frame.start, scene.duration), point: true, estimated: false, rest: [], frame: true, text: `The shot ${closing ? 'ends on' : 'passes through'} <${label}>.` });
  }
  for (const shot of scene.shots) shot.beats.sort((a, b) => a.start - b.start || Boolean(b.frame) - Boolean(a.frame));
}

// ---- Plain wording for a model ---------------------------------------------

const tag = (id, reference) => { const [type, number] = reference.split(' '), word = type === 'Picture' ? 'Image' : type; return id === 'magi' ? `${word} ${number}` : `@${id === 'pixverse' ? word.toLowerCase() : word}${number}`; };

// Names instead of <Subject N>, the model's own reference tags, no speaker IDs,
// and speech written the way that model expects it.
function plainWriter(id, scene) {
  const named = new Map(scene.subjects.map(subject => [subject.label, subject])), name = number => named.get(`Subject ${number}`)?.name ?? `Subject ${number}`;
  const voiced = scene.subjects.some(subject => subject.voice), alone = new Set(scene.subjects.map(subject => subject.name.toLowerCase()));
  return text => {
    let value = trimLabels(String(text ?? '')).replace(/\b(the shot)['’]s keyframe corresponds to\b/gi, '$1 passes through');
    // "<Subject 1>, <Subject 2>: They climb" names the people; say who they are.
    value = value.replace(/(^\s*|[.!?]\s+)((?:<Subject \d+>\s*(?:\(S\d+\)\s*)?(?:,\s*|and\s+)?)+):\s*((?:They|She|He|It)\b)?/g, (_, before, tags, pronoun) => before + (pronoun ? list(unique([...tags.matchAll(/<Subject (\d+)>/g)].map(match => name(match[1])))) : ''));
    value = value.replace(/\b(the|an?)\s+<Subject (\d+)>/gi, (whole, article, number) => /^(?:the|an?)\s/i.test(name(number)) ? `<Subject ${number}>` : whole);
    for (const [key, subject] of named) value = value.replace(new RegExp(`<${key}>(\\s*\\((?:S\\d+(?:,\\s*)?)+\\))?,?\\s+${escaped(subject.name)}(?![\\p{L}\\p{N}])`, 'gu'), (_, speaker) => subject.name + (speaker ?? ''));
    value = value.replace(/<Subject (\d+)>/g, (_, number) => name(number)).replace(/<(Picture|Video|Audio) (\d+)>/g, (_, type, number) => scene.frameWords?.[`${type} ${number}`] ?? tag(id, `${type} ${number}`));
    if (voiced) value = value.replace(/\s*\(speaking voice:[^)]*\)/gi, '');
    value = value.replace(/([^.!?]*?)\s*<d>\s*(?:\[([^\]\n]{1,50})\])?\s*([\s\S]*?)\s*<\/d>/g, (_, lead, language, words) => speech(id, lead, language?.trim() ?? '', flat(words.replace(/<scenetrans>|<cutoff>/g, '')), scene.languages));
    value = flat(value.replace(/\s*\((?:S\d+(?:,\s*)?)+\)/g, '').replace(/<\/?d>|<scenetrans>|<cutoff>/g, '').replace(/\[Shot \d+\]\s*/g, '').replace(/\s+([,.;:!?])/g, '$1').replace(/([.!?…]["”’'])\s*\./g, '$1'));
    return splitSentences(value).filter(part => !alone.has(part.replace(/[.\s]+$/, '').toLowerCase())).join(' ');
  };
}

function speech(id, lead, language, words, languages) {
  const quoted = `"${words.replace(/"/g, '\'')}"`, space = /^\s/.test(lead) ? ' ' : '', SPEAKER = /^(.*?\S)\s*\((?:S\d+(?:,\s*)?)+\)[\s,]*(.*)$/s;
  let said = lead.replace(/\s*(?:with|in)\s+(?:synchronized|synced|matching|natural)\s+(?:mouth|lip)[ -]?(?:movements?|sync)/gi, '').replace(/[\s,:;]+$/, '').trim();
  const speaker = said.match(SPEAKER);
  if (id === 'seedance') {
    // "Granny’s line (in disbelief): …" keeps the words off the screen as captions.
    const [, who, how] = speaker ?? said.match(/^(\S+(?:\s+\S+){0,5}?)\s+((?:says?|asks?|whispers?|shouts?|calls?|repl(?:y|ies)|answers?)\b.*)$/s) ?? [];
    if (!who) return `${space}${said ? `${said}: ` : ''}${quoted}`;
    const manner = how.replace(/^(?:says?|speaks?)\b[\s,]*/i, '').replace(/(?:\s*\band\b)?\s*\b(?:says?|speaks?)$/i, '').trim();
    const delivery = [languages.length > 1 && language ? `in ${language}` : '', manner].filter(Boolean).join(', ');
    return `${space}${possessive(who)} line${delivery ? ` (${delivery})` : ''}: ${quoted}`;
  }
  // "Mira (S1) calm and clear," names a speaker without saying that she speaks.
  if (speaker && !SPEAKS.test(speaker[2])) said = `${speaker[1]} says${speaker[2] ? `, ${speaker[2]}` : ''}`;
  const tongue = !language || id === 'happywan' && languages.length < 2 ? '' : `in ${id === 'pixverse' ? 'natural ' : ''}${language}`;
  if (!said) return `${space}${tongue ? `Spoken ${tongue}: ` : ''}${quoted}`;
  return `${space}${said}${tongue ? `${/,|\b(?:in|with)\b/.test(said.split(/\s+/).slice(-6).join(' ')) ? ',' : ''} ${tongue}` : ''}${id === 'pixverse' || id === 'magi' ? ':' : ','} ${quoted}`;
}

// "Mira, a small red robot" reads better than "Mira: A small red robot".
function introduce(subject, plain, link = ',') {
  const [head = '', ...more] = splitSentences(plain(subject.description)).map(part => part.replace(/[.\s]+$/, '')), rest = more.map(part => `. ${capital(part)}`).join('');
  if (!head) return `${subject.name}${link === ',' ? '' : ' appears as described below'}`;
  if (/^(?:an?|the|one|two)\b/i.test(head)) return `${subject.name}${link} ${head[0].toLowerCase()}${head.slice(1)}${rest}`;
  if (/^(?:featuring|with|wearing|who|whose|in|dressed|carrying|holding)\b/i.test(head)) return `${subject.name} ${head[0].toLowerCase()}${head.slice(1)}${rest}`;
  return `${subject.name}: ${head}${rest}`;
}
function useReference(id, subject) {
  const reference = list(subject.sources.map(source => tag(id, source)));
  if (!reference) return subject.direction;
  const how = { partially_preserved: `Use ${reference} for the main features of ${subject.name}`, attribute_transfer: `Take only the described qualities of ${subject.name} from ${reference}`, weak_reference: `Use ${reference} as loose inspiration for ${subject.name}` }[subject.keep] ?? `Use ${reference} for ${subject.name}, exactly as shown`;
  return `${how}${subject.ignore ? `; ignore ${subject.ignore}` : ''}.${subject.direction ? ` ${subject.direction}` : ''}`;
}

// ---- Times ----------------------------------------------------------------

const roundTo = (time, step) => Math.round(Math.round(time / step) * step * 1000) / 1000;
const digits = time => String(Number(time.toFixed(1)));
// "An 8-second video", "an 11-second video".
const lengthOf = time => `${/^(?:8|11|18)(?:\.|$)|^8\d/.test(digits(time)) ? 'An' : 'A'} ${digits(time)}-second`;
const clockText = time => { const tenths = Math.round(time * 10); return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}${tenths % 10 ? `.${tenths % 10}` : ''}`; };
const TIMES = {
  happywan: { range: (a, b) => `${digits(a)}–${digits(b)}s:`, inside: (a, b) => b > a ? `From ${digits(a)} to ${digits(b)}s,` : `At ${digits(a)}s,`, inline: (a, b) => b > a ? `from ${digits(a)} to ${digits(b)}s` : `at ${digits(a)}s` },
  pixverse: { range: (a, b) => `${digits(a)}–${digits(b)} s:`, inside: (a, b) => b > a ? `[${digits(a)}–${digits(b)}s]` : `[${digits(a)}s]`, inline: (a, b) => b > a ? `from ${digits(a)} to ${digits(b)} s` : `at ${digits(a)} s` },
  magi: { range: (a, b) => `${digits(a)}–${digits(b)} s:`, inside: (a, b) => b > a ? `From ${digits(a)} to ${digits(b)} s,` : `At ${digits(a)} s,`, inline: (a, b) => b > a ? `from ${digits(a)} to ${digits(b)} s` : `at ${digits(a)} s` },
  seedance: { range: (a, b) => `${digits(a)}s-${digits(b)}s:`, inside: a => `At the ${digits(a)}-second mark,`, inline: (a, b) => b > a ? `from ${digits(a)} to ${digits(b)} seconds` : `at the ${digits(a)}-second mark` },
};

// A frame is held until something happens, rather than followed by a pause.
const isFrame = beat => /^the shot\b[^.]*<Picture \d+>\.?$/i.test(beat.text?.trim() ?? '');

// These models read a clip as back-to-back ranges. Actions that follow one
// another each get a range; one that happens during another is told inside that
// range with its own time; a real pause becomes a range where the shot holds.
function laidOut(shot, step) {
  const start = roundTo(shot.start, step), end = roundTo(shot.end, step), least = Math.max(step, 0.5), pause = Math.max(step, 0.8), segments = [];
  // Rounding never leaves an action on the very last instant, where there is no time to see it.
  const inShot = time => Math.min(Math.max(roundTo(time, step), start), end), begins = time => Math.min(inShot(time), Math.max(start, roundTo(end - least, step)));
  let beats = shot.beats.map((beat, order) => ({ ...beat, order, exact: beat.start, start: begins(beat.start), end: inShot(beat.end), leadStart: begins(beat.leadStart ?? beat.start) })).sort((a, b) => a.start - b.start || a.order - b.order);
  // Estimates too short to act on are told as one stretch, in order.
  if (beats.length > 1 && beats.every(beat => beat.estimated && !beat.lead) && (end - start) / beats.length < 1) beats = [{ ...beats[0], start, end, texts: beats.map(beat => ({ text: beat.text, rest: beat.rest })) }];
  // Something that runs under several other actions describes the whole shot.
  const under = beats.filter(beat => !beat.point && !beat.lead && beat.end - beat.start >= (end - start) * 0.6 && beats.filter(other => other !== beat && other.start >= beat.start && other.end <= beat.end && other.end - other.start < (beat.end - beat.start) * 0.75).length > 1);
  // A single moment has no end of its own, so it gets a second, or as long as its words take.
  const lasts = beat => beat.point ? Math.min(end, beat.start + Math.max(least, 1, Math.ceil(spokenSeconds(beat.text)))) : Math.max(beat.end, beat.start + least);
  for (const beat of beats.filter(item => !under.includes(item))) {
    const current = segments.at(-1), busy = beat.point ? beat.start : beat.end;
    if (current && (beat.start < current.busy - step / 2 || end - beat.start < least || beat.start - current.start < least)) { current.items.push(beat); current.busy = Math.max(current.busy, busy); current.end = Math.max(current.end, lasts(beat)); continue; }
    const at = beat.lead ? beat.leadStart : beat.start, from = current ? current.items.length && current.items.every(isFrame) ? at : Math.min(current.end, at) : start;
    if (at - from >= pause) { if (current) current.end = from; segments.push({ start: from, end: at, items: [] }); }
    else if (current) current.end = at;
    segments.push({ start: segments.length ? at : start, end: lasts(beat), busy, items: [beat] });
  }
  for (const [i, segment] of [...segments].entries()) {
    if (segments[i + 1]) segment.end = segments[i + 1].start;
    else if (end - segment.end >= pause && segment.items.length && !segment.items.every(isFrame)) segments.push({ start: segment.end, end, items: [] });
    else segment.end = end;
  }
  return { ...shot, start, end, under, segments: segments.filter(segment => segment.end > segment.start || segment.items.length) };
}

// ---- Writing --------------------------------------------------------------

const HOLD = 'The shot holds on this moment.';
function beatText(id, beat, plain, own = '') {
  const whole = part => plain(part.text + (part.rest ?? []).map(item => ` ${TIMES[id].inline(item.start, item.end)} ${item.text}`).join(''));
  const lead = beat.lead ? `${sentence(whole(beat.lead))} ` : '', text = beat.texts ? beat.texts.map(part => sentence(whole(part))).join(' ') : whole(beat);
  if (!own || own === 'Then' && /^then\b/i.test(text)) return `${lead}${sentence(text)}`;
  return `${lead}${own} ${closed(own.endsWith(']') ? capital(text) : uncapital(text))}`;
}
function segmentText(id, segment, plain, lead = '') {
  if (!segment.items.length) return lead || HOLD;
  const [first, ...others] = segment.items;
  // Within a range, anything that does not start with it says when it happens.
  const own = item => TIMES[id].inside(item.start, !item.point && item.end < segment.end ? item.end : item.start);
  return [lead, beatText(id, first, plain, first.lead && first.start - segment.start >= Math.max(0.5, videoModel(id).step) ? own(first) : ''),
    ...others.map((item, i) => beatText(id, item, plain, item.start > first.start ? own(item) : item.exact - segment.items[i].exact > 0.15 ? 'Then' : 'At the same time,'))].filter(Boolean).join(' ');
}

function writeClip(id, scene, window) {
  const model = videoModel(id), plain = plainWriter(id, scene), seconds = window.seconds, shift = time => time - window.start;
  const moved = item => ({ ...item, start: shift(Math.max(item.start, window.start)), end: shift(Math.min(item.end, window.end)), rest: item.rest?.map(moved), ...(item.lead ? { lead: { ...item.lead, rest: item.lead.rest.map(moved) }, leadStart: shift(Math.max(item.leadStart, window.start)) } : {}) });
  // A moment, or a line already begun, belongs to one clip only; any other action can run on into the next.
  const inWindow = beat => beat.point ? beat.start >= window.start && (beat.start < window.end || window.last)
    : beat.start < window.end - 0.05 && beat.end > window.start + 0.05 && !(beat.start < window.start - 0.05 && /<d>/.test(beat.text));
  const cut = scene.shots.filter(shot => shot.end > window.start + 0.05 && shot.start < window.end - 0.05).map(shot => ({ ...shot, start: shift(Math.max(shot.start, window.start)), end: shift(Math.min(shot.end, window.end)),
    opening: shot.start < window.start - 0.05 || !shot.opening ? null : { ...shot.opening, rest: shot.opening.rest.map(moved) }, beats: shot.beats.filter(inWindow).map(moved) }));
  // Clips have whole lengths, so the last shot runs to the one the model will make.
  cut.at(-1).end = seconds;
  const shots = cut.map(shot => laidOut({ ...shot, start: Math.min(shot.start, seconds), end: Math.min(shot.end, seconds) }, model.step)), many = shots.length > 1;

  // Sound that changes along the way keeps its own times.
  const layered = (layers, wrap = text => text) => layers.filter(item => !none(item.text)).map(item => {
    const text = wrap(sentence(plain(item.text))), from = shift(scene.starts[item.chunk] ?? 0), next = scene.starts[item.chunk + 1], to = next === undefined ? seconds : Math.min(shift(next), seconds);
    return item.chunk === undefined ? text : to <= 0.05 || from >= seconds - 0.05 ? '' : `${TIMES[id].range(roundTo(Math.max(0, from), model.step), roundTo(to, model.step))} ${text}`;
  }).filter(Boolean).join(' ');
  const sound = layered(scene.sound, id === 'happywan' ? text => `{${text.replace(/[{}]/g, '').replace(/\.$/, '')}}.` : undefined), music = layered(scene.music);
  const noCaptions = scene.languages.length > 0 && !scene.captions;
  // What the script says holds throughout, without repeating what is said anyway.
  const held = shot => unique(shot.held.map(text => sentence(plain(text)))).filter(text => !(NEGATIVE.test(text) && (!music && /\b(?:music|score|bgm)\b/i.test(text) || noCaptions && /\b(?:subtitles?|captions?)\b/i.test(text))));
  const always = many ? [] : held(shots[0]), positives = always.filter(text => !NEGATIVE.test(text)).join(' '), negatives = always.filter(text => NEGATIVE.test(text)).join(' ');
  const lead = shot => [shot.opening ? beatText(id, shot.opening, plain) : '', ...(many ? held(shot) : []), ...shot.under.map(beat => beatText(id, beat, plain, beat.end - beat.start >= (shot.end - shot.start) * 0.9 ? 'Throughout,' : TIMES[id].inside(beat.start, beat.end)))].filter(Boolean).join(' ');
  const rows = (shot, opening = '') => shot.segments.map((segment, i) => `${TIMES[id].range(segment.start, segment.end)} ${segmentText(id, segment, plain, i ? '' : opening)}`);

  const chunkEnd = item => scene.starts[item.chunk + 1] ?? scene.duration, covered = item => scene.summaries.length < 2 || chunkEnd(item) > window.start + 0.5 && (scene.starts[item.chunk] ?? 0) < window.end - 0.5;
  const summary = unique(scene.summaries.filter(covered).map(item => sentence(plain(item.text)))).join(' '), style = splitSentences(plain(scene.style)).map(sentence).join(' ');
  const overview = `${lengthOf(seconds)} video${many ? ` in ${shots.length} connected shots` : scene.storyboard ? '' : ' in one continuous shot'}.`, carried = window.first ? '' : 'This clip continues directly from the one before it.';
  // Who everyone is has been said already; a pronoun left behind gets its name back.
  let who = '';
  const shared = splitSentences(plain(scene.shared)).map(line => {
    const told = scene.subjects.find(subject => subject.description && line.startsWith(`${subject.name} `));
    if (told) { who = told.name; return ''; }
    const named = who ? line.replace(/^(?:She|He|They|It)\b/, who) : line;
    who = '';
    return sentence(named);
  }).filter(Boolean).join(' ');
  // Magi-2 is given its first and last frames as frame images, not as references.
  const frames = (id === 'magi' ? [scene.firstFrame && window.first ? 'The video starts exactly on the supplied first frame.' : '', scene.lastFrame && window.last ? 'It ends exactly on the supplied last frame.' : '']
    : [scene.firstFrame && window.first ? `Open on ${tag(id, scene.firstFrame)} as the exact first frame.` : '', scene.lastFrame && window.last ? `End on ${tag(id, scene.lastFrame)} as the exact last frame.` : '']).filter(Boolean);
  const told = cut.flatMap(shot => [shot.opening, ...shot.beats, ...shot.beats.map(beat => beat.lead)]).map(part => part?.text ?? '').join(' '), shown = scene.frames.filter(frame => told.includes(`<${frame.label}>`));
  if (shown.length) frames.push(`${list(shown.map(frame => tag(id, frame.label)))} ${shown.length > 1 ? 'are storyboard frames, in order' : 'is a storyboard frame'}. ${shown[0].sketch ? `Follow ${shown.length > 1 ? 'their' : 'its'} framing and subject placement, not ${shown.length > 1 ? 'their' : 'its'} drawing style.` : `The video shows ${shown.length > 1 ? 'each one' : 'it'} exactly where it is named below.`}`);
  const sources = scene.sources.filter(source => ![scene.firstFrame, scene.lastFrame].includes(source.label)).map(source => `${tag(id, source.label)} is ${closed(plain(source.text))}`);
  const voice = subject => subject.voice ? `Voice: ${closed(subject.voice)}` : '';
  const join = parts => parts.filter(Boolean).join(' '), lines = [];
  if (id === 'happywan') {
    lines.push(join([overview, carried, summary]), '', 'Overall Setup');
    if (shared) lines.push(`Setting & Environment: ${shared}`);
    if (scene.subjects.length) lines.push('Subjects:', ...scene.subjects.map(subject => `- ${join([sentence(introduce(subject, plain)), useReference(id, subject), voice(subject)])}`));
    if (frames.length || sources.length) lines.push(`Reference assets: ${join([...frames, ...sources])}`);
    if (style) lines.push(`Aesthetics: ${style}`);
    lines.push(`Directives: ${join([sound ? `Ambience: ${sound}` : 'No ambient sound.', music ? `Music: ${music}` : 'No background music.', scene.languages.length === 1 && scene.languages[0] ? `All dialogue is in ${scene.languages[0]}.` : '', noCaptions ? 'No subtitles.' : '', scene.subjects.length ? 'Keep every subject’s look the same throughout.' : '', positives, negatives])}`);
    shots.forEach((shot, i) => lines.push('', `Shot ${i + 1} (${clockText(shot.start)}–${clockText(shot.end)}): ${lead(shot)}`, ...rows(shot)));
  } else if (id === 'seedance') {
    for (const subject of scene.subjects) {
      const [first, ...more] = subject.sources.map(source => tag(id, source)), manner = { partially_preserved: 'keep the main features', attribute_transfer: 'use only the described qualities', weak_reference: 'use it as loose inspiration' }[subject.keep] ?? 'keep this look exactly';
      lines.push(join([first ? `${first}${more.length ? ` (with ${list(more)})` : ''} is ${introduce(subject, plain)}; ${manner}${subject.ignore ? `, and ignore ${subject.ignore}` : ''}.` : sentence(introduce(subject, plain, ' is')), subject.direction]));
      if (subject.voice) lines.push(`${capital(possessive(subject.name))} voice: ${closed(subject.voice)}`);
    }
    lines.push(...sources, ...frames, '', join([carried, summary, many || !summary ? overview : '', style]), '');
    for (const [i, shot] of shots.entries()) {
      const opening = lead(shot);
      if (many) lines.push(`Shot ${i + 1} (${digits(shot.start)}s-${digits(shot.end)}s): ${opening}`, ...rows(shot));
      else lines.push(...(shot.segments.length ? rows(shot, opening) : [`${TIMES[id].range(shot.start, shot.end)} ${opening}`]));
    }
    const kept = join([shared, positives]);
    lines.push('', join([kept ? `Throughout: ${kept}` : '', sound ? `Ambient sound: ${sound}` : '', music ? `Music: ${music}` : sound ? 'No BGM; generate only environmental sounds and action sounds.' : 'No BGM and no sound effects.', negatives, noCaptions ? 'No subtitles.' : '']));
  } else if (id === 'magi') {
    // Plain prose with no headings: the shots and cuts come first, the sound last.
    const cuts = shots.slice(1).map(shot => digits(shot.start));
    const opening = many ? `${lengthOf(seconds)} video in ${shots.length} shots, with ${cuts.length > 1 ? `hard cuts at ${list(cuts)}` : `a hard cut at ${cuts[0]}`} seconds.` : `${lengthOf(seconds)} video in one continuous shot with no cuts.`;
    lines.push(join([opening, carried, summary]), '', ...frames);
    for (const subject of scene.subjects) lines.push(join([sentence(introduce(subject, plain)), useReference(id, subject), subject.voice ? `${capital(possessive(subject.name))} voice: ${closed(subject.voice)}` : '']));
    lines.push(...sources, '', join([shared, style, positives]), '');
    for (const [i, shot] of shots.entries()) {
      const begins = lead(shot);
      if (many) lines.push(`Shot ${i + 1}, ${digits(shot.start)}–${digits(shot.end)} s: ${begins}`, ...rows(shot));
      else lines.push(...(shot.segments.length ? [begins, ...rows(shot)].filter(Boolean) : [`${TIMES[id].range(shot.start, shot.end)} ${begins}`]));
    }
    // The soundtrack is made with the picture, so whatever is not wanted has to be said.
    const voices = scene.languages.length > 0 || /\b(?:voices?|chatter|crowds?|speech|talk\w*|murmur\w*|sing\w*|choir)\b/i.test(`${sound} ${music}`);
    const without = [music ? '' : 'no music', sound ? '' : 'no ambient sound', voices ? '' : 'no voices', noCaptions ? 'no subtitles' : ''].filter(Boolean);
    lines.push('', join([sound || music ? `Audio: ${join([sound, music ? `Music: ${music}` : ''])}` : '', scene.speakers > 1 ? 'Only one person speaks at a time.' : '', without.length ? sentence(without.join(', ')) : '', negatives]));
  } else {
    lines.push(join([overview, carried, summary]), '', ...frames, ...scene.subjects.map(subject => useReference(id, subject)).filter(Boolean), ...sources, '');
    const people = scene.subjects.filter(subject => subject.description || subject.voice).map(subject => join([sentence(introduce(subject, plain)), voice(subject)])), setting = join([shared, style, positives]);
    if (people.length) lines.push(`Subjects: ${people.join(' ')}`);
    if (setting) lines.push(`Setting and style: ${setting}`);
    lines.push('');
    for (const [i, shot] of shots.entries()) {
      const opening = lead(shot);
      if (many) lines.push(`Shot ${i + 1}, ${digits(shot.start)}–${digits(shot.end)} s: ${opening}`, ...rows(shot));
      else lines.push(...(shot.segments.length ? [opening, ...rows(shot)].filter(Boolean) : [`${TIMES[id].range(shot.start, shot.end)} ${opening}`]));
    }
    // V7 always makes sound, so what not to hear has to be said.
    const without = [music ? '' : 'music', sound ? '' : 'ambient sound', noCaptions ? 'subtitles or captions' : ''].filter(Boolean);
    lines.push('', sound || music ? `Sound: ${join([sound, music ? `Music: ${music}` : ''])}` : '', join([without.length ? `No ${without.length > 1 ? `${without.slice(0, -1).join(', ')} and no ${without.at(-1)}` : without[0]}.` : '', negatives]));
  }
  return lines.join('\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

// Cut a video that is too long for a model into clips at the best moments: a
// cut or storyboard join first, then a gap between actions.
function clipsOf(scene, model) {
  const total = scene.duration, whole = value => Math.min(model.max, Math.max(model.min, Math.round(value)));
  if (total <= model.max + 0.5) return [{ start: 0, end: total, seconds: whole(total), first: true, last: true }];
  const joins = unique([...scene.starts, ...scene.shots.flatMap(shot => [shot.start, ...shot.joins])]), count = Math.ceil(total / model.max), edges = [0];
  const gaps = unique(scene.shots.flatMap(shot => shot.beats.map(beat => beat.start))).filter(time => !scene.shots.some(shot => shot.beats.some(beat => beat.start < time - 0.05 && beat.end > time + 0.05)));
  for (let i = 1; i < count; i++) {
    const from = edges.at(-1), left = count - i, low = Math.max(from + model.min, total - left * model.max), high = Math.min(from + model.max, total - left * model.min), target = from + (total - from) / (left + 1);
    const best = times => times.filter(time => time >= low - 1e-6 && time <= high + 1e-6).sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
    const join = best(joins), gap = best(gaps);
    edges.push(join !== undefined && Math.abs(join - target) <= model.max / 3 ? join : gap ?? join ?? Math.min(Math.max(target, low), high));
  }
  return edges.map((start, i) => ({ start, end: edges[i + 1] ?? total, seconds: whole((edges[i + 1] ?? total) - start), first: i === 0, last: i === edges.length - 1 }));
}

/**
 * Write a script for another video model.
 * options: the timeline's { outputFormat, duration, storyboard }, plus the
 * storyboard's { shared } text, the scene's reference { assets }, and the
 * { frames } of a ComfyUI storyboard, whose script does not name them.
 * Returns { model, parts: [{ text, start, end, seconds }], notes, warnings }.
 */
export function formatForModel(id, script, options = {}) {
  const model = videoModel(id);
  if (!model) throw new Error('Choose one of the listed video models.');
  if (typeof script !== 'string' || !script.trim()) throw new Error('Generate or paste a script first.');
  if (id === 'h3') return { model, parts: [{ text: script, start: 0, end: options.duration ?? 0, seconds: options.duration ?? 0 }], notes: [], warnings: [] };
  const apart = options.frames ?? [];
  if (apart.length) script = script.replace(/<Picture (\d+)>/g, (_, number) => `<Picture ${Number(number) + apart.length}>`).replaceAll('The view changes to the next composition.', '');
  const scene = readScene(script, options);
  if (!scene.shots.length) throw new Error('The main description is missing from this script, so there is nothing to write for another model.');
  if (apart.length) nameFrames(scene, apart);
  const dialogue = [...script.matchAll(/<d>\s*(?:\[([^\]\n]{1,50})\])?/g)], narration = script.replace(/<d>[\s\S]*?<\/d>/g, '');
  scene.languages = [...new Set(dialogue.map(match => match[1]?.trim() ?? ''))];
  scene.speakers = new Set([...script.matchAll(/\(S(\d+)\)/g)].map(match => match[1])).size;
  // Magi-2 takes exact first and last frames as frame images of their own.
  const frameImages = id === 'magi' ? [scene.firstFrame, scene.lastFrame].filter(Boolean) : [];
  if (frameImages.length) scene.frameWords = Object.fromEntries([[scene.firstFrame, 'the first frame'], [scene.lastFrame, 'the last frame']].filter(([label]) => label));
  scene.captions = /\b(?:subtitles?|captions?)\b/i.test(narration.replace(/\b(?:no|without|avoid|omit)\s+(?:any\s+)?(?:\w+,?\s+(?:or\s+|and\s+)?){0,3}?(?:subtitles?|captions?)\b/gi, ''));
  const clips = clipsOf(scene, model), notes = [], warnings = [];
  const parts = clips.map(clip => ({ text: writeClip(id, scene, clip), start: clip.start, end: clip.end, seconds: clip.seconds }));
  if (parts.length > 1) notes.push(`${model.name} makes clips of up to ${model.max} s, so this ${digits(scene.duration)} s video is written as ${parts.length} clips. Give each later clip the last frame of the one before it as its first frame.`);
  else if (scene.duration < model.min - 0.05) warnings.push(`${model.name} makes clips of at least ${model.min} s. This script is ${digits(scene.duration)} s, so its ending is held to ${model.min} s.`);
  else if (Math.abs(scene.duration - parts[0].seconds) >= 0.05) notes.push(`Set the length to ${parts[0].seconds} s. ${model.name} makes whole seconds, and this script runs ${digits(scene.duration)}.`);
  else notes.push(`Set the length to ${parts[0].seconds} s.`);
  if (scene.estimated) notes.push('Some shots have no action times, so those here are estimates. Set them in the timeline.');
  else if (model.step === 1 && scene.shots.some(shot => [shot.start, ...shot.beats.flatMap(beat => [beat.start, beat.end])].some(time => Math.abs(time - Math.round(time)) > 0.05))) notes.push('Times are rounded to whole seconds, which is how Seedance reads them.');
  const counts = { picture: 0, video: 0, audio: 0 }, assets = (options.assets ?? []).map(asset => `${{ picture: 'Picture', video: 'Video', audio: 'Audio' }[asset.type]} ${++counts[asset.type]}`);
  const uploads = assets.filter(asset => !frameImages.includes(asset));
  if (frameImages.length) {
    notes.push(`Give ${list(frameImages)} to ${model.name} as ${scene.firstFrame && scene.lastFrame ? 'its first and last frames' : scene.firstFrame ? 'its first frame' : 'its last frame'}, not as ${frameImages.length > 1 ? 'references' : 'a reference'}.`);
    counts.picture -= frameImages.filter(label => assets.includes(label)).length;
    if (uploads.length) warnings.push(`${model.name} cannot take first or last frames and references in the same video. Leave out the frames or ${list(uploads)}.`);
  } else if (uploads.length) notes.push(`Upload your references in this order: ${uploads.map(asset => tag(id, asset)).join(', ')}.`);
  for (const [type, limit] of Object.entries(model.references)) if (counts[type] > limit) warnings.push(`${model.name} takes up to ${limit} ${{ picture: 'images', video: 'videos', audio: 'audio clips' }[type]}, and this scene has ${counts[type]}.`);
  const unused = assets.filter(asset => !scene.frames.some(frame => frame.label === asset) && !new RegExp(`\\b${asset}(?!\\d)`).test(script));
  if (unused.length) warnings.push(`The script never mentions ${list(unused)}, so this prompt does not use ${unused.length > 1 ? 'them' : 'it'}.`);
  for (const [i, part] of parts.entries()) if (model.characters && part.text.length > model.characters) warnings.push(`${parts.length > 1 ? `Clip ${i + 1}` : 'This prompt'} is ${part.text.length.toLocaleString('en-US')} characters, and ${model.name} reads only the first ${model.characters.toLocaleString('en-US')}.`);
  const rushed = scene.shots.flatMap(shot => shot.beats).filter(beat => !beat.point && !beat.estimated && spokenSeconds(beat.text) > (beat.end - beat.start) * 1.4).length;
  if (rushed) warnings.push(`${rushed === 1 ? 'One spoken line has' : `${rushed} spoken lines have`} too little time to be said naturally. Give ${rushed === 1 ? 'it' : 'them'} more in the timeline.`);
  if (scene.misplaced) warnings.push('Some actions are timed outside their shot. Correct them in the timeline first.');
  return { model, parts, notes, warnings };
}
