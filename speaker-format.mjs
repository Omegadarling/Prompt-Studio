// Mechanical speaker-label placement. This never creates dialogue or guesses
// which of several possible characters owns an unattributed line.
const FIELD = /^(subject_definitions|summary|retention_analysis|detailed_description|integrated_multimodal_description|overall_soundscape|non_diegetic_music):[ \t]*/gm;
const NARRATIVE = new Set(['detailed_description', 'integrated_multimodal_description']);
const WORD = "[\\p{L}][\\p{L}\\p{M}'’\\-]*";
const VERB = '(?:says|said|speaks|asks|answers|replies|whispers|shouts|yells|exclaims|narrates|sings|announces|tells|calls)';
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const key = value => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const mask = value => value.replace(/<d>[\s\S]*?<\/d>|"(?:\\.|[^"\\\n])*"|“[^”]*”/g, match => match.replace(/[^\r\n]/g, ' '));

function fieldsIn(text) {
  const headings = [...text.matchAll(FIELD)];
  return headings.map((heading, index) => {
    const start = heading.index + heading[0].length;
    const rest = text.slice(start, headings[index + 1]?.index ?? text.length);
    const boundary = rest.search(/^\[(?:shared|chunk [1-8])\][ \t]*\r?$/m);
    return { name: heading[1], start, text: boundary < 0 ? rest : rest.slice(0, boundary) };
  });
}

function completeDialogue(body) {
  const tokens = [...body.matchAll(/<\/?d\b[^>]*>/gi)];
  if ((body.match(/<\/?d\b/gi) ?? []).length !== tokens.length) return false;
  let open = false;
  for (const token of tokens) {
    if (token[0] === '<d>' && !open) open = true;
    else if (token[0] === '</d>' && open) open = false;
    else return false;
  }
  return !open;
}

function addBinding(map, identity, value) {
  if (!map.has(identity)) map.set(identity, new Set());
  map.get(identity).add(value);
}

/** Add stable speaker IDs only at explicitly identified dialogue sources.
 * Apply before voice-direction insertion so selected voice prose can use the ID.
 * The input and all dialogue/timing/reference bytes remain unchanged. */
export function normalizeDialogueSpeakers(text, input = {}) {
  if (typeof text !== 'string' || !text.includes('<d>') || /```|~~~/.test(text) || input.audio === 'silent') return text;
  const fields = fieldsIn(text);
  const narratives = fields.filter(field => NARRATIVE.has(field.name));
  if (!narratives.length || narratives.some(field => !completeDialogue(field.text))) return text;
  const definitions = fields.filter(field => field.name === 'subject_definitions').map(field => mask(field.text)).join('\n');
  const subjects = new Set([...definitions.matchAll(/^\s*(<Subject [1-9]\d*>)/gm)].map(match => match[1]));
  const aliases = new Map();
  const named = new Set((input.characterVoices ?? []).map(voice => voice.name).filter(name => typeof name === 'string' && name.trim()));
  const namePattern = `(?!A\\b|An\\b|The\\b|He\\b|She\\b|They\\b|It\\b|We\\b|You\\b|I\\b|Someone\\b|Somebody\\b|At\\b|From\\b|Then\\b|Meanwhile\\b|After\\b|Before\\b)[\\p{Lu}][\\p{L}\\p{M}'’\\-]*(?:[ \t]+[\\p{Lu}][\\p{L}\\p{M}'’\\-]*){0,2}`;
  const disallowed = /^(?:A|An|The|He|She|They|It|We|You|I|Someone|Somebody|At|From|Then|Meanwhile|After|Before)$/i;
  for (const line of definitions.split('\n')) {
    const subject = line.match(/^\s*(<Subject [1-9]\d*>)/)?.[1];
    if (!subject) continue;
    const leading = `^\\s*<Subject [1-9]\\d*>\\s*(?:\\(S[1-9]\\d*\\)\\s*)?`;
    const namedDescription = `(?:is|represents)\\s+(?:the|a|an)\\s+(?:(?!where\\b|with\\b|and\\b|or\\b|from\\b|beside\\b|holding\\b|near\\b)${WORD}\\s+){1,5}(?:named|called)\\s+`;
    const inferred = line.match(new RegExp(`${leading}(?:(?:is|represents)\\s+|,\\s*|${namedDescription})(${namePattern})(?=[,. ]|$)`, 'u'))?.[1];
    if (inferred && !disallowed.test(inferred) && !/['’]s$/.test(inferred)) {
      named.add(inferred); addBinding(aliases, key(inferred), subject);
    }
    // A selected name mentioned as an owner, listener or environmental detail
    // does not make that name the Subject. Require a direct identity claim.
    for (const voice of input.characterVoices ?? []) {
      if (typeof voice.name !== 'string' || !voice.name.trim()) continue;
      if (new RegExp(`${leading}(?:(?:is|represents)\\s+|,\\s*|${namedDescription})${escape(voice.name)}(?=\\s*(?:[,.(]|from\\b|$))`, 'iu').test(line)) addBinding(aliases, key(voice.name), subject);
    }
    // Descriptive names are usable only when explicitly defined, e.g. "the
    // small red robot from <Picture 1>". Never select a nearby object as owner.
    const description = line.match(/^\s*<Subject [1-9]\d*>\s*(?:\(S[1-9]\d*\)\s*)?is\s+((?:the|a|an) [^,.<>\n]{1,60}?)(?=\s+from\s+<Picture |[,\.])/i)?.[1];
    if (description) {
      named.add(description);
      addBinding(aliases, key(description), subject);
      const definite = description.replace(/^(?:a|an) /i, 'the ');
      named.add(definite); addBinding(aliases, key(definite), subject);
    }
  }
  const canonical = identity => {
    if (/^<Subject [1-9]\d*>$/.test(identity)) return identity;
    const matches = aliases.get(key(identity));
    return matches?.size > 1 ? null : matches?.size === 1 ? [...matches][0] : `name:${key(identity).replace(/^(?:a|an) /, 'the ')}`;
  };
  const selectedNames = [...new Set([...named].flatMap(name => [name, name.toLowerCase(), name.toUpperCase()]))].sort((a, b) => b.length - a.length).map(escape);
  // Generic descriptive sources are safe as exact labels in ordinary H3. In
  // reference prompts, use Subject labels or explicit named definition aliases.
  const descriptiveWord = `(?!${WORD}ly\\b|then\\b|also\\b|now\\b)${WORD}`;
  const generic = subjects.size ? [] : [`(?:[Tt]he|[Aa]n?) (?:${descriptiveWord}[ \t]+){0,3}${descriptiveWord}`];
  const identityPattern = ['<Subject [1-9]\\d*>', ...selectedNames, namePattern, ...generic].join('|');
  const anchorPattern = new RegExp(`(?<![\\p{L}\\p{N}_])(${identityPattern})(?![\\p{L}\\p{N}_])([ \\t]*(?:\\((S[1-9]\\d*)\\))?)(?:[ \\t]+\\(speaking voice:[^()\\n]{1,1000}\\))?[ \\t]+(?:(?:${WORD}ly|then|also|now)[ \\t]+){0,3}${VERB}\\b`, 'gu');
  const labelPattern = new RegExp(`(?<![\\p{L}\\p{N}_])(<Subject [1-9]\\d*>${selectedNames.length ? '|' + selectedNames.join('|') : ''})(?![\\p{L}\\p{N}_])([ \\t]*(?:\\((S[1-9]\\d*)\\))?)[ \\t]*:[ \\t]*$`, 'gu');
  const records = [];
  const bindings = new Map();
  const reserved = new Set([...mask(text).matchAll(/\bS([1-9]\d*)\b/g)].map(match => Number(match[1])));
  const identities = new Set([...subjects, ...named]);
  for (const field of narratives) {
    const clean = mask(field.text);
    let previousEnd = 0;
    for (const block of field.text.matchAll(/<d>[\s\S]*?<\/d>/g)) {
      const shot = [...clean.slice(0, block.index).matchAll(/\[Shot [1-9]\d*\]/g)].at(-1);
      const start = Math.max(previousEnd, shot ? shot.index + shot[0].length : 0);
      const prefix = clean.slice(start, block.index);
      previousEnd = block.index + block[0].length;
      const anchors = [...prefix.matchAll(anchorPattern), ...prefix.matchAll(labelPattern)].filter(match => {
        if (disallowed.test(match[1])) return false;
        const before = prefix.slice(0, match.index);
        const boundary = [...before.matchAll(/[!?;]|(?<!\d)\.|\.(?!\d)/g)].at(-1);
        if (new RegExp(`\\b${VERB}\\b`, 'i').test(before.slice(boundary ? boundary.index + 1 : 0))) return false;
        const after = start + match.index + match[0].length;
        const tail = clean.slice(after, block.index);
        const rawTail = field.text.slice(after, block.index);
        // The anchor must introduce this exact block. Do not borrow an earlier
        // completed sentence, previous quoted speech, or explicitly silent line.
        return !/[!?;]|(?<!\d)\.|\.(?!\d)/.test(tail) && !/["“”]/.test(rawTail)
          && !/^\s*(?:nothing|no words|not a word|silently)\b/i.test(tail)
          && !/\b(?:to\s+(?:say|speak|whisper|shout|sing|tell)|says|said|speaks|asks|answers|replies|whispers|shouts|tells)\b/i.test(tail);
      }).sort((a, b) => a.index - b.index);
      const owners = new Set(anchors.map(match => canonical(match[1])));
      if (owners.size !== 1 || owners.has(null)) continue;
      const anchor = anchors.at(-1);
      if (!anchor || /\b(?:and|or)\s*$/i.test(prefix.slice(0, anchor.index))) continue;
      const identity = canonical(anchor[1]);
      identities.add(anchor[1]);
      records.push({ identity, explicit: anchor[3], at: field.start + start + anchor.index + anchor[1].length,
        sourceAfter: prefix.slice(anchor.index + anchor[1].length) });
    }
  }
  // Discover all pre-existing assignments before creating any IDs. A later
  // chunk can establish the ID used by an earlier missing occurrence.
  const bindingText = definitions + '\n' + narratives.map(field => mask(field.text)).join('\n');
  for (const match of bindingText.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_])(${identityPattern})(?![\\p{L}\\p{N}_])[ \\t]*\\(S[1-9]\\d*\\)`, 'gu'))) identities.add(match[1]);
  for (const identity of identities) {
    const owner = canonical(identity);
    if (!owner) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])${escape(identity)}(?![\\p{L}\\p{N}_])[ \\t]*\\((S[1-9]\\d*)\\)`, 'gu');
    for (const match of bindingText.matchAll(pattern)) addBinding(bindings, owner, match[1]);
  }
  for (const record of records) if (record.explicit) addBinding(bindings, record.identity, record.explicit);
  const idOwners = new Map();
  for (const [owner, ids] of bindings) for (const id of ids) addBinding(idOwners, id, owner);
  const additions = [];
  for (const record of records) {
    // A listener's ID after "tells <Subject 2> (S2)" belongs to the listener,
    // not to the speaking source. Only an ID attached to this anchor counts.
    if (record.explicit || /<Audio [1-9]\d*>/.test(record.sourceAfter)) continue;
    const ids = bindings.get(record.identity);
    if (ids?.size > 1) continue;
    let id = ids?.size === 1 ? [...ids][0] : null;
    if (id && idOwners.get(id)?.size > 1) continue;
    if (!id) {
      let number = 1;
      while (reserved.has(number)) number++;
      reserved.add(number); id = `S${number}`;
      addBinding(bindings, record.identity, id); addBinding(idOwners, id, record.identity);
    }
    additions.push({ at: record.at, value: ` (${id})` });
  }
  for (const addition of additions.sort((a, b) => b.at - a.at)) text = text.slice(0, addition.at) + addition.value + text.slice(addition.at);
  return text;
}
