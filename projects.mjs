import { MAX_ASSETS, MAX_ASSET_DESCRIPTION_LENGTH } from './assets.mjs';
import { VOICE_PRESETS, MAX_CHARACTER_VOICES, MAX_CHARACTER_NAME_LENGTH, MAX_VOICE_DESCRIPTION_LENGTH } from './voices.mjs';

export const PROJECT_FILE_TYPE = 'prompt-studio-project';
export const PROJECT_SCHEMA_VERSION = 1;
export const MAX_PROJECT_BYTES = 128 * 1024 * 1024;
// Frames is full-reference mode with a storyboard of pictures.
const MODES = ['t2v', 'i2v', 'fl2v', 'l2v', 'reference', 'frames'];
const FRAME_USES = ['exact', 'layout'];
const FORMATS = ['h3', 'storyboard'];
// What a brief is written for. Storyboard is H3 through ComfyUI's Storyboard Director.
const TARGETS = ['h3', 'storyboard', 'happywan', 'pixverse', 'seedance', 'magi'];
const OUTPUT_MODELS = TARGETS.filter(target => target !== 'storyboard');
const ASSET_TYPES = ['picture', 'audio', 'video'];
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const sizeError = () => new Error('This project is too large. Keep project files under 128 MiB, including attached media.');

function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('The project has invalid ' + label + '.');
  return value;
}
function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error('The project has invalid ' + label + ' (maximum ' + max.toLocaleString('en-US') + ' characters).');
  return value;
}
function choice(value, options, label) {
  if (!options.includes(value)) throw new Error('The project has an unsupported ' + label + '.');
  return value;
}
function boolean(value, label) {
  if (typeof value !== 'boolean') throw new Error('The project has invalid ' + label + '.');
  return value;
}
function list(value, max, label) {
  if (!Array.isArray(value) || value.length > max) throw new Error('The project has invalid ' + label + ' (maximum ' + max + ' entries).');
  return value;
}
function identifier(value, seen, label) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value) || seen.has(value)) throw new Error('The project has invalid or duplicate ' + label + '.');
  seen.add(value);
  return value;
}
function numericDraft(value, label) {
  text(value, 32, label);
  if (!/^[\d.eE+\-]*$/.test(value)) throw new Error('The project has invalid ' + label + '.');
  return value;
}
function savedDuration(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 600) throw new Error('The project has invalid saved output duration.');
  return value;
}
function assetDescription(raw, label) {
  record(raw, label);
  return { type: choice(raw.type, ASSET_TYPES, label + ' type'), description: text(raw.description, MAX_ASSET_DESCRIPTION_LENGTH, label + ' description') };
}
// A picture's place in the storyboard. Its start is a draft, empty while it is spaced evenly.
function storyboardFrame(raw, type) {
  record(raw, 'storyboard frame');
  if (type !== 'picture') throw new Error('The project has a storyboard frame that is not a picture.');
  return { start: numericDraft(raw.start, 'storyboard frame time'), cut: boolean(raw.cut, 'storyboard frame cut') };
}
// The frames a saved result was made with, at the times they had then.
function resultFrames(raw) {
  if (raw === undefined || raw === null) return null;
  let last = -1;
  return list(raw, MAX_ASSETS, 'saved storyboard frames').map(item => {
    record(item, 'saved storyboard frame');
    if (typeof item.start !== 'number' || !Number.isFinite(item.start) || item.start <= last || item.start > 600) throw new Error('The project has invalid saved storyboard times.');
    last = item.start;
    if (typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(item.id)) throw new Error('The project has an invalid saved storyboard picture.');
    return { id: item.id, start: item.start, cut: boolean(item.cut, 'saved storyboard cut'), description: text(item.description, MAX_ASSET_DESCRIPTION_LENGTH, 'saved storyboard description') };
  });
}
function storyboardSettings(raw) {
  if (raw === null) return null;
  record(raw, 'saved storyboard settings');
  if (typeof raw.secondsPerChunk !== 'number' || !Number.isFinite(raw.secondsPerChunk) || raw.secondsPerChunk <= 0 || raw.secondsPerChunk > 15 || !Number.isInteger(raw.chunkCount) || raw.chunkCount < 1 || raw.chunkCount > 8) throw new Error('The project has invalid saved storyboard settings.');
  return { secondsPerChunk: raw.secondsPerChunk, chunkCount: raw.chunkCount };
}
// Which model's version was on screen, and any wording edited there by hand.
function outputFormats(raw) {
  if (raw === undefined || raw === null) return { model: 'h3', edits: [] };
  record(raw, 'model versions');
  const seen = new Set();
  return { model: choice(raw.model, OUTPUT_MODELS, 'video model'), edits: list(raw.edits, OUTPUT_MODELS.length, 'edited model versions').map(item => {
    record(item, 'edited model version');
    const model = choice(item.model, OUTPUT_MODELS, 'video model');
    if (seen.has(model)) throw new Error('The project has two edited versions for one video model.');
    seen.add(model);
    return { model, texts: list(item.texts, 40, 'edited clips').map(value => text(value, 100000, 'edited clip')) };
  }) };
}
function mediaEntry(raw, assets, seen) {
  record(raw, 'attached media');
  const assetId = identifier(raw.assetId, seen, 'media asset identifiers');
  const asset = assets.find(item => item.id === assetId);
  if (!asset) throw new Error('The project contains media without a matching reference card.');
  const mimeType = text(raw.mimeType, 100, 'media type');
  const matching = asset.type === 'picture'
    ? ['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)
    : new RegExp('^' + asset.type + '/[a-z0-9][a-z0-9.+-]*$').test(mimeType);
  if (!matching) throw new Error('The project contains unsupported media or a file that does not match its reference card.');
  // Video source size does not determine the sampled-frame analysis payload.
  // Saved attachments still have to fit the complete portable project budget.
  const limit = asset.type === 'video' ? 3 * Math.floor(MAX_PROJECT_BYTES / 4) : (asset.type === 'picture' ? 10 : 24) * 1024 * 1024;
  const data = raw.data;
  if (typeof data !== 'string' || !data.length || data.length > Math.ceil(limit / 3) * 4) throw new Error('The project contains empty or oversized media. Keep pictures under 10 MiB, audio under 24 MiB, and attached videos within the 128 MiB total project limit.');
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('The project contains damaged media data.');
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const bytes = data.length / 4 * 3 - padding;
  const tail = BASE64_ALPHABET.indexOf(data[data.length - padding - 1]);
  if (bytes < 1 || bytes > limit || (padding === 2 && (tail & 15) !== 0) || (padding === 1 && (tail & 3) !== 0)) throw new Error('The project contains damaged or oversized media data.');
  if (!Number.isSafeInteger(raw.lastModified) || raw.lastModified < 0) throw new Error('The project has invalid media file dates.');
  return {
    assetId, name: text(raw.name, 1024, 'media filename'), mimeType, lastModified: raw.lastModified, data,
    proposal: text(raw.proposal, MAX_ASSET_DESCRIPTION_LENGTH, 'proposed media description'),
    warnings: text(raw.warnings, 12000, 'media warnings'), error: boolean(raw.error, 'media error flag'),
    status: text(raw.status, 12000, 'media status'), edited: boolean(raw.edited, 'media edit flag'),
  };
}

// Portable drafts retain partial text and whitespace; generation validation is separate.
export function validateProject(raw) {
  record(raw, 'project document');
  if (raw.type !== PROJECT_FILE_TYPE) throw new Error('Choose a Prompt Studio project file exported with Export file.');
  if (raw.schemaVersion !== PROJECT_SCHEMA_VERSION) throw new Error('This project uses an unsupported file version. Open it with a compatible version of Prompt Studio.');
  const fields = record(raw.fields, 'scene fields');
  const review = record(raw.review, 'reference review');
  const result = record(raw.result, 'saved result');
  const suggestions = record(raw.suggestions, 'asset suggestions');
  const assetIds = new Set();
  const assets = list(raw.assets, MAX_ASSETS, 'reference cards').map(item => ({
    ...assetDescription(item, 'reference card'), id: identifier(item.id, assetIds, 'reference card identifiers'),
    ...(item.frame === undefined ? {} : { frame: storyboardFrame(item.frame, item.type) }),
  }));
  const voiceIds = new Set();
  const mediaIds = new Set();
  const project = {
    type: PROJECT_FILE_TYPE, schemaVersion: PROJECT_SCHEMA_VERSION,
    appVersion: text(raw.appVersion, 60, 'app version'), name: text(raw.name, 120, 'project name'),
    fields: {
      rewriteInstructions: fields.rewriteInstructions === undefined ? '' : text(fields.rewriteInstructions, 6000, 'rewrite instructions'),
      prompt: text(fields.prompt, 16000, 'brief'), mode: choice(fields.mode, MODES, 'generation mode'),
      duration: numericDraft(fields.duration, 'duration'), outputFormat: choice(fields.outputFormat, FORMATS, 'output format'),
      frameUse: fields.frameUse === undefined ? 'exact' : choice(fields.frameUse, FRAME_USES, 'storyboard picture use'),
      targetModel: fields.targetModel === undefined ? fields.outputFormat : choice(fields.targetModel, TARGETS, 'video model'),
      timing: choice(fields.timing, ['cued', 'natural'], 'event timing'),
      secondsPerChunk: numericDraft(fields.secondsPerChunk, 'chunk duration'), chunkCount: numericDraft(fields.chunkCount, 'chunk count'),
      creativity: choice(fields.creativity, ['literal', 'faithful', 'enrich', 'fluff'], 'creative freedom'),
      audio: choice(fields.audio, ['natural', 'silent'], 'scene sound'), music: choice(fields.music, ['auto', 'none'], 'background music'),
      exactText: text(fields.exactText, 6000, 'protected text'), assetNewType: choice(fields.assetNewType, ASSET_TYPES, 'new asset type'),
    },
    previousH3Mode: choice(raw.previousH3Mode, MODES, 'previous H3 mode'), assets,
    characterVoices: list(raw.characterVoices, MAX_CHARACTER_VOICES, 'character voices').map(item => {
      record(item, 'character voice');
      return {
        id: identifier(item.id, voiceIds, 'character identifiers'), name: text(item.name, MAX_CHARACTER_NAME_LENGTH, 'character name'),
        presetId: choice(item.presetId, ['', ...VOICE_PRESETS.map(preset => preset.id)], 'voice preset'),
        description: text(item.description, MAX_VOICE_DESCRIPTION_LENGTH, 'voice description'),
      };
    }),
    review: {
      required: boolean(review.required, 'reference review flag'),
      changes: list(review.changes, 10000, 'reference numbering changes').map(value => text(value, 200, 'reference numbering change')),
    },
    result: {
      duration: savedDuration(result.duration),
      timing: choice(result.timing === undefined ? null : result.timing, [null, 'cued', 'natural'], 'saved output timing'),
      output: text(result.output, 100000, 'output draft'), sharedContinuity: text(result.sharedContinuity, 100000, 'shared continuity draft'),
      outputFormat: choice(result.outputFormat, [null, ...FORMATS], 'saved output format'), mode: choice(result.mode, [null, ...MODES], 'saved output mode'),
      creativity: choice(result.creativity ?? null, [null, 'literal', 'faithful', 'enrich', 'fluff'], 'saved creative freedom'),
      storyboardSettings: storyboardSettings(result.storyboardSettings), report: text(result.report, 100000, 'storyboard report'),
      formats: outputFormats(result.formats),
      frames: resultFrames(result.frames), frameUse: choice(result.frameUse ?? 'exact', FRAME_USES, 'saved storyboard picture use'),
    },
    media: list(raw.media, MAX_ASSETS, 'attached media').map(item => mediaEntry(item, assets, mediaIds)),
    suggestions: {
      assets: list(suggestions.assets, MAX_ASSETS, 'asset suggestions').map(item => assetDescription(item, 'suggested asset')),
      mode: choice(suggestions.mode, ['', ...MODES], 'asset suggestion mode'), base: text(suggestions.base, 10000, 'asset suggestion reference order'),
    },
  };
  if (new TextEncoder().encode(JSON.stringify(project)).byteLength > MAX_PROJECT_BYTES) throw sizeError();
  return project;
}

// Parse and validate everything before replacing the live page.
export function parseProject(source) {
  if (typeof source !== 'string') throw new Error('Could not read this project as text.');
  if (source.length > MAX_PROJECT_BYTES || new TextEncoder().encode(source).byteLength > MAX_PROJECT_BYTES) throw sizeError();
  let raw;
  try { raw = JSON.parse(source.replace(/^\uFEFF/, '')); }
  catch { throw new Error('This is not a readable Prompt Studio project file. Choose the .promptstudio.json file exported with Export file.'); }
  return validateProject(raw);
}

