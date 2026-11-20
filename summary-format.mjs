import { numberAssets } from './assets.mjs';

const FIELDS = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'];
const TYPES = new Set(['keyframe completion', 'reference generation', 'video editing', 'video continuation', 'audio reuse', 'audio reference']);
const ALIASES = new Map([['reference to video', 'reference generation'], ['image reference', 'reference generation']]);
// Words that mark a bracket as an attempted task label rather than part of the sentence.
const LABEL_ATTEMPT = /(?<![a-z])(?:ref|reference|referenced|generation|keyframe|completion|editing|continuation|reuse|storyboard|chunk|task|summary|image|picture|video|audio|i2v|t2v|r2v)(?![a-z])/i;
const MEDIA_TYPES = {
  picture: new Set(['reference generation', 'keyframe completion']),
  audio: new Set(['reference generation', 'audio reuse', 'audio reference']),
  video: new Set(['reference generation', 'video editing', 'video continuation', 'audio reuse', 'audio reference']),
};

function taskTypes(value) {
  const names = value.split(/\s*(?:\+|,|;|\/|\||&|\band\b)\s*/i).map(name => name.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' '));
  const types = names.map(name => ALIASES.get(name) ?? name);
  return types.length && types.every(type => TYPES.has(type)) ? [...new Set(types)] : null;
}

function sources(input) {
  if (Array.isArray(input.assets)) return numberAssets(input.assets);
  const notes = input.referenceNotes ?? '';
  const matches = [...notes.matchAll(/^(?:<)?(Picture|Image|Video|Audio)\s*([1-9]\d*)(?:>)?\s*(?::|—|–|-)\s*/gmi)];
  return matches.map((match, index) => {
    const type = /picture|image/i.test(match[1]) ? 'picture' : match[1].toLowerCase();
    return { type, label: `${type[0].toUpperCase()}${type.slice(1)} ${Number(match[2])}`,
      description: notes.slice(match.index + match[0].length, matches[index + 1]?.index).trim() };
  });
}

function sourceRole(asset, summary, storyboard) {
  const description = asset.description ?? '';
  if (storyboard && asset.type !== 'picture') return null;
  // Explicit task names are unambiguous metadata; mere media presence is not.
  const declared = description.match(/^\s*(?:\[([^\]]+)\]|((?:keyframe completion|reference generation|video editing|video continuation|audio reuse|audio reference)))\s*(?::|—|-|\.|$)/i);
  if (declared) {
    const types = taskTypes(declared[1] ?? declared[2]);
    if (!types || types.some(type => !MEDIA_TYPES[asset.type]?.has(type) || storyboard && type !== 'reference generation')) return null;
    return types;
  }
  if (asset.type === 'picture') {
    if (storyboard) return ['reference generation']; // Director's global Pictures are guidance, not frame anchors.
    if (/\b(?:first|last|key|start|end)[ -]?frame\b|\bframe anchor\b/i.test(description)) {
      if (/\b(?:not|never|without|no)\b/i.test(description)) return null;
      if (/\b(?:serves? as|use(?:d)? as|is the) (?:the )?(?:target video's? )?(?:first|last|key|start|end)[ -]?frame\b|\b(?:first|last|key|start|end)[ -]?frame anchor\b|^\s*(?:first|last|key)[ -]?frame\s*:/i.test(description)) return ['keyframe completion'];
      return null;
    }
    return ['reference generation'];
  }
  if (asset.type === 'video' && summary.startsWith(`The target video is an edited version of <${asset.label}>.`)) return ['video editing'];
  if (asset.type === 'audio' && /\b(?:voice[ -]timbre|timbre|music style|sound[ -]effect texture) reference\b/i.test(description) && !/\b(?:not|never|without|no)\b/i.test(description)) return ['audio reference'];
  return null;
}

function inferTypes(body, summary, input) {
  const available = sources(input);
  const evidence = body.replace(/<d>[\s\S]*?<\/d>|"[^"\n]*"/g, '');
  const used = [...new Set(evidence.match(/<(?:Picture|Video|Audio) [1-9]\d*>/g) ?? [])].map(tag => tag.slice(1, -1));
  if (used.some(label => !available.some(asset => asset.label === label))) return null;
  const relevant = used.length ? available.filter(asset => used.includes(asset.label)) : available;
  if (!relevant.length) return input.outputFormat === 'storyboard' && !/<(?:Video|Audio)\b/.test(evidence) ? ['reference generation'] : null;
  // A first/last frame mentioned elsewhere can change a Picture's role. Do not
  // default ordinary full-reference output to identity guidance in that case.
  if (input.outputFormat !== 'storyboard' && relevant.some(asset => asset.type === 'picture')
    && /\b(?:first|last|key)[ -]?frame\b|\bframe anchor\b/i.test(`${input.prompt ?? ''}\n${evidence}`)
    && relevant.filter(asset => asset.type === 'picture').some(asset => sourceRole(asset, summary, false)?.includes('reference generation'))) return null;
  const types = relevant.map(asset => sourceRole(asset, summary, input.outputFormat === 'storyboard'));
  return types.every(Boolean) ? [...new Set(types.flat())] : null;
}

function normalizeValue(value, body, input) {
  const leading = value.match(/^\s*/)[0];
  const content = value.slice(leading.length);
  if (!content) return value;
  if (content.startsWith('[')) {
    const existing = content.match(/^\[([^\]]+)\]/)?.[1].split(' + ');
    if (existing?.every(type => TYPES.has(type)) && new Set(existing).size === existing.length) return value;
    // A storyboard's task type is fixed by its workflow (global Picture
    // references), so an unrecognized label there is a slip to correct rather
    // than a choice to preserve. Elsewhere the label stays for review.
    const storyboard = input.outputFormat === 'storyboard';
    let end = 0;
    const types = [];
    // Adjacent known task brackets are a presentation variant, not prose.
    while (true) {
      const match = content.slice(end).match(/^(\s*)\[([^\]\r\n]+)\]/);
      if (!match) break;
      const parsed = taskTypes(match[2]);
      if (!parsed) {
        if (!storyboard) return value; // Leave unknown task labels visible to validation.
        if (types.length) break; // A later bracket such as [Shot 1] is prose.
        const inferred = inferTypes(body, content, input);
        if (!inferred) return value;
        // "[storyboard]" or "[reference]" was meant as the label and is replaced;
        // "[Shot 1] ..." or "[Mira] ..." is the sentence itself and is kept.
        const attempt = match[2].length <= 60 && LABEL_ATTEMPT.test(match[2]) && !/^\s*shot\s*\d+\s*$/i.test(match[2]);
        const rest = attempt ? content.slice(match[0].length).replace(/^[ \t]*[:—–-]?[ \t]*/, '') : content;
        return leading + `[${inferred.join(' + ')}] ` + rest;
      }
      types.push(...parsed);
      end += match[0].length;
    }
    if (!types.length || !storyboard && /^\s*\[/.test(content.slice(end))) return value;
    const prefix = `[${[...new Set(types)].join(' + ')}]`;
    return leading + prefix + content.slice(end);
  }
  const plain = content.match(/^([^:\r\n]{1,160})\s*(?::|—|–)\s*/);
  const declared = plain && taskTypes(plain[1]);
  if (declared) return leading + `[${declared.join(' + ')}] ` + content.slice(plain[0].length);
  const inferred = inferTypes(body, content, input);
  return inferred ? leading + `[${inferred.join(' + ')}] ` + content : value;
}

function normalizeSection(body, input) {
  const headers = [...body.matchAll(/^([a-z]+(?:_[a-z]+)*):[ \t]*/gm)];
  if (headers.map(match => match[1]).join('|') !== FIELDS.join('|')) return body;
  const summary = headers[1], next = headers[2];
  const start = summary.index + summary[0].length;
  const value = body.slice(start, next.index);
  const normalized = normalizeValue(value, body, input);
  return normalized === value ? body : body.slice(0, start) + normalized + body.slice(next.index);
}

/** Apply only mechanical, supported task-prefix fixes; preserve all prose. */
export function normalizeSummaryPrefixes(text, input = {}) {
  if (typeof text !== 'string' || !text || /```|~~~/.test(text) || input.mode !== 'reference' && input.outputFormat !== 'storyboard') return text;
  if (input.outputFormat !== 'storyboard') return normalizeSection(text, input);
  const headings = [...text.matchAll(/^\[(shared|chunk ([1-8]))\][ \t]*(?:\r?\n|$)/gm)];
  const count = input.storyboard?.chunkCount ?? headings.length - 1;
  if (headings.length !== count + 1 || headings[0]?.[1] !== 'shared' || text.slice(0, headings[0].index).trim()
    || headings.slice(1).some((heading, index) => Number(heading[2]) !== index + 1)) return text;
  if ([...text.matchAll(/^[ \t]*\[(?:chunk\b|shared\b|at\b|\d)[^\r\n]*$/gm)].some(match => !/^\[(?:shared|chunk [1-8])\]$/.test(match[0].trim()))) return text;
  let result = text;
  for (let index = headings.length - 1; index >= 1; index--) {
    const start = headings[index].index + headings[index][0].length;
    const end = headings[index + 1]?.index ?? text.length;
    result = result.slice(0, start) + normalizeSection(text.slice(start, end), input) + result.slice(end);
  }
  return result;
}
