const MAX_RESPONSE = 160000;
const FIELDS = {
  plan: ['shared_continuity', 'subjects', 'chunks', 'events', 'cuts'],
  subject: ['key', 'name', 'description', 'pictures', 'retention', 'reason'],
  chunk: ['style', 'opening', 'subjects', 'summary', 'soundscape', 'music'],
  event: ['start', 'end', 'subjects', 'action', 'continuation', 'dialogue'],
  dialogue: ['speaker', 'language', 'words', 'delivery', 'voiceover'],
  cut: ['time', 'subjects', 'description'],
};
const RETENTION = new Set(['fully_preserved', 'partially_preserved', 'attribute_transfer', 'weak_reference']);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function invalid(message) {
  throw Object.assign(new Error(`Storyboard plan: ${message} Your existing result is unchanged.`), { code: 'STORYBOARD_PLAN_PARSE' });
}

// Only commas immediately before a closing JSON container are removable. The
// scanner preserves every byte inside a quoted value, including escaped quotes.
function withoutTrailingCommas(source) {
  let result = '', quoted = false, escaped = false, changed = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    if (char === ',') {
      let next = i + 1;
      while (/\s/.test(source[next] || '') && next < source.length) next++;
      let previous = i - 1;
      while (previous >= 0 && /\s/.test(source[previous])) previous--;
      if ((source[next] === '}' || source[next] === ']') && previous >= 0 && !'[{,:'.includes(source[previous])) { changed = true; continue; }
    }
    result += char;
  }
  return { source: result, changed };
}

/** Parse complete model JSON with a few lossless transport-format repairs. */
export function parseStoryboardPlanResponse(source) {
  if (typeof source !== 'string' || source.length > MAX_RESPONSE) invalid('The response is missing or too long; use fewer chunks or a shorter brief.');
  const fixes = [];
  let value = source;
  if (value.charCodeAt(0) === 0xfeff) { value = value.slice(1); fixes.push('Removed a JSON byte-order mark.'); }
  const fenced = /^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(value);
  if (fenced) { value = fenced[1]; fixes.push('Removed the surrounding JSON code fence.'); }
  let plan;
  try { plan = JSON.parse(value); }
  catch {
    const trimmed = withoutTrailingCommas(value);
    if (!trimmed.changed) invalid('The response is incomplete or invalid JSON.');
    try { plan = JSON.parse(trimmed.source); }
    catch { invalid('The response is incomplete or invalid JSON.'); }
    fixes.push('Removed trailing commas from JSON containers.');
  }
  if (isObject(plan) && Object.keys(plan).length === 1) {
    const wrapper = ['plan', 'storyboard'].find(key => Object.hasOwn(plan, key) && isObject(plan[key]));
    if (wrapper) { plan = plan[wrapper]; fixes.push(`Unwrapped the ${wrapper} response container.`); }
  }
  return { plan, fixes };
}

const emptyValue = value => value === null || value === '' || Array.isArray(value) && value.length === 0
  || isObject(value) && Object.keys(value).length === 0;
const numericText = value => typeof value === 'string' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
  && Number.isFinite(Number(value));

/** Repair representation only; unresolved content and timing conflicts survive. */
export function normalizeStoryboardPlanFormat(data) {
  const plan = structuredClone(data), fixes = [];
  if (!isObject(plan)) return { plan, fixes };
  const cleanFields = (row, kind, path) => {
    for (const key of Object.keys(row)) {
      if (!FIELDS[kind].includes(key) && emptyValue(row[key])) {
        delete row[key];
        fixes.push(`Removed empty extra field ${path}.${key}.`);
      }
    }
  };
  const missing = (row, key, value, path) => {
    if (!Object.hasOwn(row, key)) {
      row[key] = value;
      fixes.push(`Filled optional field ${path}.${key}.`);
    }
  };
  const time = (row, key, path) => {
    if (numericText(row[key])) {
      row[key] = Number(row[key]);
      fixes.push(`Converted ${path}.${key} to a numeric time without changing its value.`);
    }
  };
  const refs = (row, path) => {
    if (typeof row.subjects === 'string' && row.subjects.trim()) {
      row.subjects = [row.subjects];
      fixes.push(`Wrapped the single subject reference at ${path}.subjects in a list.`);
    }
  };
  const prefix = (row, key, labels, path, shot = false) => {
    if (typeof row[key] !== 'string') return;
    const before = row[key];
    const label = new RegExp(`^\\s*(?:${labels.join('|')})\\s*:\\s*`, 'i');
    let after = before.replace(label, '');
    if (shot) after = after.replace(/^\s*\[Shot\s+\d+\]\s*/i, '');
    // An empty remainder is not a valid description, and may be literal text.
    if (after.trim() && after !== before) {
      row[key] = after;
      fixes.push(`Removed a redundant formatting prefix from ${path}.${key}.`);
    }
  };
  const ordered = (rows, key, path) => {
    if (!rows.every(row => isObject(row) && typeof row[key] === 'number' && Number.isFinite(row[key]) && row[key] >= 0)) return;
    if (!rows.some((row, index) => index && row[key] < rows[index - 1][key])) return;
    rows.sort((a, b) => a[key] - b[key]);
    fixes.push(`Ordered ${path} by their existing global times; no times were changed.`);
  };

  cleanFields(plan, 'plan', 'response');
  missing(plan, 'shared_continuity', '', 'response');
  missing(plan, 'cuts', [], 'response');
  prefix(plan, 'shared_continuity', ['shared_continuity'], 'response');
  if (Array.isArray(plan.subjects)) plan.subjects.forEach((row, i) => {
    if (!isObject(row)) return;
    const path = `subjects[${i}]`;
    cleanFields(row, 'subject', path);
    missing(row, 'pictures', [], path);
    if (typeof row.name === 'string') {
      const name = row.name.replace(/\s+/gu, ' ').trim();
      if (name && name !== row.name) { row.name = name; fixes.push(`Normalized whitespace in ${path}.name.`); }
    }
    if (typeof row.retention === 'string') {
      const marker = row.retention.trim().toLowerCase().replace(/[\s-]+/gu, '_');
      if (RETENTION.has(marker) && marker !== row.retention) { row.retention = marker; fixes.push(`Normalized the retention marker for ${path}.`); }
    }
    prefix(row, 'description', ['description'], path);
    prefix(row, 'reason', ['reason', 'retention_analysis'], path);
  });
  if (Array.isArray(plan.chunks)) plan.chunks.forEach((row, i) => {
    if (!isObject(row)) return;
    const path = `chunks[${i}]`;
    cleanFields(row, 'chunk', path);
    refs(row, path);
    for (const [key, labels] of Object.entries({ style: ['style'], opening: ['opening', 'detailed_description'], summary: ['summary'], soundscape: ['soundscape', 'overall_soundscape'], music: ['music', 'non_diegetic_music'] })) prefix(row, key, labels, path, key === 'opening');
  });
  if (Array.isArray(plan.events)) {
    plan.events.forEach((row, i) => {
      if (!isObject(row)) return;
      const path = `events[${i}]`;
      cleanFields(row, 'event', path);
      time(row, 'start', path); time(row, 'end', path);
      missing(row, 'end', null, path);
      missing(row, 'continuation', '', path);
      missing(row, 'dialogue', null, path);
      if (isObject(row.dialogue)) missing(row, 'action', '', path);
      refs(row, path);
      prefix(row, 'action', ['action'], path, true);
      prefix(row, 'continuation', ['continuation'], path);
      if (!isObject(row.dialogue)) return;
      const d = row.dialogue, dialoguePath = `${path}.dialogue`;
      cleanFields(d, 'dialogue', dialoguePath);
      missing(d, 'delivery', '', dialoguePath);
      missing(d, 'voiceover', false, dialoguePath);
      if (d.voiceover === 'true' || d.voiceover === 'false') {
        d.voiceover = d.voiceover === 'true';
        fixes.push(`Converted ${dialoguePath}.voiceover to a boolean.`);
      }
      if (typeof d.language === 'string') {
        const language = /^\s*\[([^\[\]<>\r\n]+)\]\s*$/.exec(d.language);
        if (language && language[1].trim()) { d.language = language[1].trim(); fixes.push(`Removed redundant brackets from ${dialoguePath}.language.`); }
      }
      // Never normalize spoken words, including whitespace, quotation or tags.
    });
    ordered(plan.events, 'start', 'events');
  }
  if (Array.isArray(plan.cuts)) {
    plan.cuts.forEach((row, i) => {
      if (!isObject(row)) return;
      const path = `cuts[${i}]`;
      cleanFields(row, 'cut', path);
      time(row, 'time', path);
      refs(row, path);
      prefix(row, 'description', ['description'], path);
    });
    ordered(plan.cuts, 'time', 'cuts');
  }
  return { plan, fixes };
}
