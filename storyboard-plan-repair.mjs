import { numberAssets } from './assets.mjs';

const SUBJECT_FIELDS = ['key', 'name', 'description', 'pictures', 'retention', 'reason'];
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const tidyKey = value => value.replace(/\s+/gu, ' ').trim();
const simpleKey = value => /^[A-Za-z][A-Za-z0-9_-]{0,79}$/.test(value);

/** Structured cards own their slot numbers; prose mentioning another slot does not create it. */
export function storyboardPictureSlots(input) {
  // Storyboard frames come first and are placed by the application, so they are not sources for a subject.
  if (input.assets !== undefined) return new Set(numberAssets(input.assets).slice(input.frameAssets ?? 0).filter(asset => asset.type === 'picture').map(asset => asset.number));
  return new Set([...(input.referenceNotes || '').matchAll(/\b(?:Picture|Image)\s*([1-9]\d*)\b/gi)].map(match => Number(match[1])));
}

// Only identical definitions under the SAME raw key can be merged. Two keys
// with identical appearance metadata may still denote two distinct objects.
function subjectSignature(subject) {
  if (!plainObject(subject) || Object.keys(subject).length !== SUBJECT_FIELDS.length
    || SUBJECT_FIELDS.some(field => !Object.hasOwn(subject, field))
    || ['name', 'description', 'retention', 'reason'].some(field => typeof subject[field] !== 'string')
    || !Array.isArray(subject.pictures) || subject.pictures.some(slot => !Number.isSafeInteger(slot))) return null;
  return JSON.stringify([subject.name, subject.description, [...subject.pictures].sort((a, b) => a - b), subject.retention, subject.reason]);
}

/**
 * Repair unambiguous identifier/reference syntax in a parsed JSON plan.
 * Scene prose, identities, dialogue, timing, and unknown fields remain intact.
 * Unresolved ambiguity is retained for strict validation or a targeted repair.
 */
export function normalizeStoryboardPlanSubjects(data, availablePictures = new Set()) {
  const plan = structuredClone(data);
  const fixes = [], issues = [];
  if (!plainObject(plan) || !Array.isArray(plan.subjects)) return { plan, fixes, issues };
  const available = new Set(availablePictures);
  const referenceSites = [];
  for (const collection of ['chunks', 'events', 'cuts']) {
    if (!Array.isArray(plan[collection])) continue;
    plan[collection].forEach((entry, index) => {
      if (!plainObject(entry)) return;
      if (Array.isArray(entry.subjects)) referenceSites.push({ owner: entry, field: 'subjects', path: `${collection}[${index}].subjects`, list: true });
      if (collection === 'events' && plainObject(entry.dialogue) && Object.hasOwn(entry.dialogue, 'speaker')) {
        referenceSites.push({ owner: entry.dialogue, field: 'speaker', path: `${collection}[${index}].dialogue.speaker`, list: false });
      }
    });
  }
  // Reserve unknown references as well: a fresh ID must never accidentally
  // turn an existing dangling reference into a valid assignment.
  const reserved = new Set(plan.subjects.filter(plainObject).map(subject => subject.key).filter(key => typeof key === 'string'));
  for (const site of referenceSites) for (const key of site.list ? site.owner[site.field] : [site.owner[site.field]]) {
    if (typeof key === 'string') reserved.add(key);
  }
  let nextId = 1;
  const freshKey = () => {
    let key;
    do { key = `subject_${nextId++}`; } while (reserved.has(key));
    reserved.add(key);
    return key;
  };

  const groups = new Map();
  plan.subjects.forEach((subject, index) => {
    if (!plainObject(subject)) return;
    if (Array.isArray(subject.pictures)) {
      const before = subject.pictures;
      let converted = false;
      const numbers = before.map(slot => {
        if (typeof slot === 'string' && /^[1-9]\d*$/.test(slot) && Number.isSafeInteger(Number(slot))) {
          converted = true;
          return Number(slot);
        }
        return slot;
      });
      const seen = new Set();
      subject.pictures = numbers.filter(slot => {
        if (!Number.isSafeInteger(slot)) return true;
        if (seen.has(slot)) return false;
        seen.add(slot);
        return true;
      });
      if (converted) fixes.push(`Converted numeric Picture labels for subject ${index + 1}.`);
      if (subject.pictures.length !== before.length) fixes.push(`Removed repeated Picture slots for subject ${index + 1}.`);
      if (subject.pictures.some(slot => !Number.isInteger(slot) || slot < 1 || slot > 9 || !available.has(slot))) {
        issues.push({ kind: 'invalid_picture_slot', path: `subjects[${index}].pictures`, message: 'A Picture slot is invalid or unavailable; no slot was removed or reassigned.' });
      }
    }
    if (typeof subject.key !== 'string') return;
    const entries = groups.get(subject.key) || [];
    entries.push({ subject, index });
    groups.set(subject.key, entries);
  });

  const replacements = new Map(), normalizedCandidates = new Map(), removed = new Set(), ambiguous = new Set();
  for (const [rawKey, entries] of groups) {
    const signature = subjectSignature(entries[0].subject);
    if (entries.length > 1 && (signature === null || entries.some(entry => subjectSignature(entry.subject) !== signature))) {
      ambiguous.add(rawKey);
      issues.push({ kind: 'ambiguous_subject_key', path: `subjects[${entries[0].index}].key`, message: 'Different subject definitions share an identifier; their references cannot be assigned mechanically.' });
      // Preserve duplicate keys, so a later compiler cannot mistake this for
      // a resolved one-to-one subject table.
      continue;
    }
    const target = simpleKey(rawKey) ? rawKey : freshKey();
    entries[0].subject.key = target;
    replacements.set(rawKey, target);
    if (target !== rawKey) fixes.push(`Normalized the identifier for subject ${entries[0].index + 1}.`);
    if (entries.length > 1) {
      entries.slice(1).forEach(entry => removed.add(entry.index));
      fixes.push(`Merged repeated identical definitions for subject ${entries[0].index + 1}.`);
    }
    const candidates = normalizedCandidates.get(tidyKey(rawKey)) || new Set();
    candidates.add(target);
    normalizedCandidates.set(tidyKey(rawKey), candidates);
  }
  // Ambiguous exact keys also block whitespace-alias resolution.
  for (const rawKey of ambiguous) normalizedCandidates.set(tidyKey(rawKey), null);
  plan.subjects = plan.subjects.filter((_subject, index) => !removed.has(index));

  const resolve = (key, path) => {
    if (typeof key !== 'string') return key;
    if (ambiguous.has(key)) return key;
    if (replacements.has(key)) return replacements.get(key);
    const candidates = normalizedCandidates.get(tidyKey(key));
    if (candidates?.size === 1) return candidates.values().next().value;
    issues.push({ kind: 'unknown_subject_reference', path, message: 'A subject reference has no unambiguous definition.' });
    return key;
  };
  for (const site of referenceSites) {
    const before = site.owner[site.field];
    if (site.list) {
      const mapped = before.map(key => resolve(key, site.path));
      const seen = new Set();
      site.owner[site.field] = mapped.filter(key => {
        if (typeof key !== 'string' || ambiguous.has(key)) return true;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      if (before.length !== site.owner[site.field].length || before.some((key, index) => key !== site.owner[site.field][index])) {
        fixes.push(`Updated subject references in ${site.path}.`);
      }
    } else {
      site.owner[site.field] = resolve(before, site.path);
      if (before !== site.owner[site.field]) fixes.push(`Updated the speaker reference in ${site.path}.`);
    }
  }
  return { plan, fixes, issues };
}
