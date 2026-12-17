import { numberAssets, serializeAssets, MAX_ASSETS, MAX_ASSET_DESCRIPTION_LENGTH, MAX_REFERENCE_NOTES_LENGTH } from '/assets.mjs';
import { VOICE_PRESETS, VOICE_GROUPS, MAX_CHARACTER_VOICES, MAX_VOICE_DESCRIPTION_LENGTH, MAX_CHARACTER_NAME_LENGTH } from '/voices.mjs';
import { PROJECT_FILE_TYPE, PROJECT_SCHEMA_VERSION, MAX_PROJECT_BYTES, parseProject, validateProject } from '/projects.mjs';
import { listSavedProjects, saveSavedProject, readSavedProject, duplicateSavedProject, deleteSavedProject, saveDraft, readDraft, listDrafts, deleteDraft } from '/project-store.mjs';
import { createTimelineEditor } from '/timeline-editor.js';
import { createModelOutput } from '/model-output.js';
import { createResultHistory } from '/result-history.js';
import { createFrameList } from '/frame-list.js';
import { videoModel } from '/model-formats.mjs';
import { jobPlan, scheduleFrames, framesApart, MAX_DIRECTOR_FRAMES } from '/storyboard-plan.mjs';
import { createCompletionSounds } from '/completion-sounds.js';

'use strict';

const $ = (id) => document.getElementById(id);
const soundEvents = ['completion', 'error', 'repair'];
const els = Object.fromEntries([
  'rewrite-form', 'input-fields', 'prompt', 'mode', 'duration', 'reference-field',
  'reference-notes', 'reference-label', 'reference-help', 'creativity', 'creativity-help', 'audio',
  'music', 'exact-text', 'rewrite-instructions', 'rewrite-instructions-help', 'drop-area', 'file-input', 'import-button', 'example-button',
  'input-count', 'output', 'output-count', 'generate-button', 'generate-label',
  'generate-arrow', 'generate-spinner', 'copy-button', 'copy-label', 'download-button',
  'generation-progress', 'generation-progress-title', 'generation-progress-elapsed', 'generation-progress-model',
  'generation-progress-steps', 'generation-progress-detail', 'generation-progress-wait',
  'validate-button', 'validation-box', 'validation-title', 'validation-icon',
  'validation-description', 'validation-details', 'validation-repair-summary', 'connection', 'connection-message',
  'connection-retry', 'connection-banner', 'connection-banner-text', 'version', 'mode-help', 'feedback', 'error-message',
  'hosting-label', 'connection-settings', 'connection-summary', 'connection-form',
  'connection-fields', 'connection-kind', 'connection-url-field', 'connection-url', 'connection-url-label',
  'connection-key-field', 'connection-key', 'connection-key-label', 'connection-key-help',
  'connection-model', 'connection-model-select', 'connection-model-manual', 'connection-model-label', 'connection-model-manual-label', 'connection-host-help', 'connection-provider-help',
  'connection-model-help', 'connection-test', 'connection-save', 'connection-result',
  'example-label', 'example-confirmation', 'example-cancel',
  'asset-count', 'asset-mode-help', 'asset-new-type', 'asset-add', 'asset-list',
  'asset-empty', 'asset-review', 'asset-review-message', 'asset-review-confirm', 'asset-notice',
  'asset-files-add', 'assets-describe', 'asset-files-input', 'asset-suggest', 'asset-media-help', 'asset-suggestions',
  'asset-suggestions-help', 'asset-suggestions-list', 'asset-suggestions-apply', 'asset-suggestions-dismiss', 'asset-suggestions-status',
  'output-format', 'timing', 'timing-field', 'timing-help', 'storyboard-settings', 'seconds-per-chunk', 'chunk-count', 'duration-field',
  'output-heading', 'storyboard-paste-help', 'paste-seconds-per-chunk', 'paste-chunk-count', 'storyboard-settings-note',
  'storyboard-report-section', 'storyboard-report', 'storyboard-report-status',
  'shared-continuity-section', 'shared-continuity-output', 'shared-continuity-count',
  'copy-shared-button', 'copy-shared-label', 'download-shared-button', 'script-output-label',
  'voice-count', 'voice-list', 'voice-add', 'voice-notice',
  'project-name', 'project-save', 'project-open', 'project-file-input', 'project-status',
  'project-confirmation', 'project-confirm-message', 'project-replace', 'project-cancel',
  'project-saved', 'project-save-copy', 'project-export', 'project-import',
  'project-count', 'project-list-status', 'project-refresh', 'project-duplicate', 'project-delete',
  'project-delete-confirmation', 'project-delete-message', 'project-delete-confirm', 'project-delete-cancel',
  'output-script-view', 'output-timeline-view', 'script-view-button', 'timeline-view-button',
  'timeline-tracks', 'timeline-dock', 'timeline-inspector', 'timeline-warnings', 'timeline-status', 'timeline-behaviour', 'timeline-length', 'timeline-length-field', 'timeline-stretch',
  'target-model', 'target-hint', 'direction-note', 'options-note',
  'frames-field', 'frames-note', 'frame-list', 'frames-add', 'frames-describe', 'frames-from-references', 'frames-even', 'frames-input', 'frames-status', 'frame-use', 'frame-use-help',
  'pictures-to-frames', 'storyboard-frames-note', 'prompt-label', 'project-chip-name', 'project-chip-state', 'project-new',
  'model-formats', 'h3-output', 'model-output-view', 'model-output', 'model-output-rules', 'model-output-guide', 'model-output-clips', 'model-output-notes',
  'model-output-edited', 'model-output-edited-text', 'model-output-rebuild',
  'result-empty', 'result-content', 'result-paste', 'result-examples', 'result-drafts', 'result-undo', 'result-redo', 'result-versions', 'result-versions-button',
  ...soundEvents.flatMap(event => [`${event}-sound`, `${event}-sound-preview`]),
  'notification-volume', 'notification-volume-value', 'notification-sound-status',
  'repair-panel', 'repair-guidance', 'repair-guidance-label', 'repair-help', 'repair-edit-toggle', 'repair-button', 'repair-status', 'repair-undo', 'literal-result-help',
  'video-summary-add', 'video-summary-input', 'video-summary-status', 'video-summary-preview',
  'video-summary-text', 'video-summary-use', 'video-summary-dismiss',
  'voice-suggestions', 'voice-suggestions-list', 'voice-suggestions-add', 'voice-suggestions-dismiss', 'voice-suggestions-status',
].map((id) => [id, $(id)]));

const notificationSounds = createCompletionSounds();
// Match the local script budget in server.mjs and the local provider adapters.
// Media analysis and explicit repairs retain their separate request limits.
const LOCAL_GENERATION_TIMEOUT_MS = 30 * 60 * 1000;

const modes = {
  t2v: {
    help: 'Say what should stay out as well, such as “no music” or “no subtitles”.',
    example: 'A handmade clay robot sits on a workbench beside a tiny potted fern. It gently waters the plant with a miniature watering can, then tilts its head to admire a new leaf. Warm afternoon window light, tactile stop-motion look. One continuous shot with a very slow, small push in. Soft water drops and quiet room tone. No dialogue or music.',
    references: '',
  },
  i2v: {
    help: 'The video starts exactly on your picture. Say what happens from there.',
    example: 'Continue from the opening frame. The paper boat drifts slowly from left to right as raindrops create small ripples. The camera tracks sideways just enough to keep the boat near the center. Preserve the paper texture and soft gray morning light. Gentle rain and water sounds; no music.',
    references: 'Picture 1 — first frame: a small yellow paper boat floats left of center in a shallow puddle. Low water-level viewpoint, soft gray morning light, wet pavement in the background. No people or writing.',
  },
  fl2v: {
    help: 'The video starts on the first picture and ends on the second. Say how it gets there.',
    example: 'A single continuous shot connects the two frames. The mechanical flower unfolds its brass petals one at a time, revealing a warm light in its center. Keep the camera locked and the tabletop, background, and lighting consistent. Quiet, delicate mechanical clicks. No dialogue or music.',
    references: 'Picture 1 — first frame: a closed brass mechanical flower stands in a small black base on a walnut table. Medium close-up, centered, warm side lighting, dark neutral background.\nPicture 2 — last frame: the same flower is fully open, its brass petals spread evenly around a softly glowing amber center. Same composition, camera, table, and lighting.',
  },
  l2v: {
    help: 'The video ends exactly on your picture. Say what leads up to it.',
    example: 'A ceramic fox takes two small steps onto the mossy stone, then settles into the seated pose shown in the ending frame. One continuous shot. The camera makes a slow, slight push in to reach the reference composition. Overcast forest light, subtle leaf rustle, no dialogue or music.',
    references: 'Picture 1 — last frame: a small orange glazed ceramic fox sits centered on a mossy stone, looking toward the right. Its tail wraps around its front paws. Close-up with a soft green forest background and diffuse overcast light.',
  },
  reference: {
    help: 'Say which reference plays which part, such as “the robot from Picture 1”.',
    example: 'Place the courier character from Picture 1 in the station environment from Picture 2. The courier walks toward the platform edge, pauses, and looks up at the glowing departure board. Keep the character design and station architecture faithful to the references. One medium-wide shot with a slow lateral tracking move. Quiet ventilation and footsteps. No dialogue, added text, or music.',
    references: 'Picture 1 — character identity: a compact stylized courier robot with a cream ceramic shell, two round blue eyes, a red canvas shoulder bag, and short articulated legs. Preserve these features.\nPicture 2 — environment: a spacious Art Deco railway platform with pale green tiled walls, brass arches, a glowing departure board with abstract unlettered bars, and warm overhead lamps. Use this architecture and lighting.',
  },
  frames: {
    help: 'This is the story for the whole video: who is in it, the look, the sound, anything true throughout. Each picture below gets a text for its own moment.',
    example: 'Rook, a small round robot with a red shell and one blue eye, lives alone in a closed seaside fairground. One morning it finds a paper kite and learns to fly it. Stop-motion look with visible fingerprints in the clay, low golden light and long shadows. Wind, distant waves and soft motor sounds. No dialogue, no music.',
    references: '',
    frames: [
      { description: 'Rook lies folded up beside a rusty carousel. Its eye flickers on and it slowly sits up.' },
      { description: 'Close-up of a red kite caught in a fence. Rook’s claw reaches in and gently pulls it free.', cut: true },
      { description: 'Rook runs along the pier holding the string. The kite jumps, drops, then lifts.', cut: true },
      { description: 'The kite is high above the sea. Rook stands still at the end of the pier and watches it.' },
    ],
  },
};

let providerAvailable = false;
let generating = false;
let repairing = false;
let validating = false;
let lastValidation = null;
let validationRevision = -1;
let repairUndo = null;
let repairEditRequested = false;
let revision = 0;
let copyTimer;
let sharedCopyTimer;
let dragDepth = 0;
let pendingExample = null;
let assets = [];
let characterVoices = [];
let voiceSequence = 0;
let voiceControls = [];
const voiceNameInputs = new Map();
let assetSequence = 0;
let assetReviewRequired = false;
let assetBusy = '';
let pendingVideoSummary = null;
let suggestedVideoCharacters = [];
let suggestedAssets = [];
let suggestionMode = '';
let suggestionBase = '';
let previousH3Mode = 't2v';
let activeOutputFormat = els['output-format'].value;
let resultOutputFormat = null;
let resultMode = null;
let resultDuration = null;
let resultTiming = null;
let resultCreativity = null;
let resultStoryboardSettings = null;
// The storyboard pictures a result was made with, at the times they had then.
let resultFrames = null;
let resultFrameUse = 'exact';
let resultNeedsCheck = false;
let resultPasting = false;
let draftRevision = -1;
let pendingChoice = null;
let checkTimer;
let checkDue = false;
let draftTimer;
let mediaControls = [];
const assetMedia = new Map();
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const MAX_AUDIO_BYTES = 24 * 1024 * 1024;
const mediaHelp = 'Media analysis uses your selected Ollama computer. Save project keeps your reference files in this browser; add the originals to H3 separately. PNG/JPEG/WebP: up to 10 MiB each. Audio: up to 24 MiB and 2 minutes. Video: up to 2 minutes, with no fixed source-file size cap; decoding depends on your browser and device. Video uses three sampled frames without audio. Attached files count toward the 128 MiB saved-project limit. Audio descriptions use speech transcription; music and sound qualities need your notes.';
const assetReviewChanges = new Set();
let connectionBusy = '';
let projectBusy = '';
let projectDirty = false;
let pendingProject = null;
let activeProjectId = null;
let savedProjectSummaries = [];
let projectListRevision = 0;
let projectListLoading = false;
let pendingProjectDeletion = null;
let savedConnection = null;
let savedConnectionFingerprint = null;
let connectionKind = 'ollama';
let connectionAddress = '';
let installedModels = [];
let modelListLoaded = false;
// Whether the saved model can look at pictures: null when Ollama does not say.
let aiSees = null;
let modelsThatSee = new Set();
let manualModelEntry = false;
let hostingLabel = 'this computer';
const providerNames = { ollama: 'Ollama', lmstudio: 'LM Studio', openrouter: 'OpenRouter', openai: 'OpenAI', anthropic: 'Anthropic' };
const credentialInfo = {};
const connectionDrafts = {
  ollama: { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen3.5:latest' },
  lmstudio: { kind: 'lmstudio', baseUrl: 'http://127.0.0.1:1234', model: '' },
  openrouter: { kind: 'openrouter', baseUrl: '', model: 'google/gemini-2.5-flash' },
  openai: { kind: 'openai', baseUrl: '', model: '' },
  anthropic: { kind: 'anthropic', baseUrl: '', model: '' },
};

const projectFields = {
  prompt: 'prompt', rewriteInstructions: 'rewrite-instructions', mode: 'mode', duration: 'duration', outputFormat: 'output-format', targetModel: 'target-model', frameUse: 'frame-use',
  timing: 'timing', secondsPerChunk: 'seconds-per-chunk', chunkCount: 'chunk-count',
  creativity: 'creativity', audio: 'audio', music: 'music', exactText: 'exact-text', assetNewType: 'asset-new-type',
};

// How to read the script's times: its own settings, or the brief's when it has none.
function resultTimingOptions() {
  return {
    outputFormat: hasStoryboardOutput() ? 'storyboard' : 'h3',
    duration: resultDuration ?? Number(els.duration.value),
    storyboard: resultStoryboardSettings || getStoryboardSettings(),
    durationEstimated: !hasStoryboardOutput() && resultDuration === null,
  };
}

const resultHistory = createResultHistory({
  capture: () => els.output.value.trim() ? resultSnapshot() : null,
  same: (a, b) => a.text === b.text && a.shared === b.shared && a.duration === b.duration,
});

const modelOutput = createModelOutput({
  document, elements: els,
  getScript: () => els.output.value,
  getOptions: () => ({ ...resultTimingOptions(), ...(hasStoryboardOutput() ? { shared: els['shared-continuity-output'].value } : {}),
    assets: (resultMode || els.mode.value) === 't2v' ? [] : inOrder(assets).map(({ type, description }) => ({ type, description })),
    ...(resultFrames && framesApart({ outputFormat: hasStoryboardOutput() ? 'storyboard' : 'h3', frameUse: resultFrameUse }) ? { frames: resultFrames } : {}) }),
  onSelect() { timelineEditor.close(); markProjectChanged(); updateCounts(); },
  onEdit() { revision += 1; markProjectChanged(); updateCounts(); },
});

const timelineEditor = createTimelineEditor({
  document, elements: els,
  getSource: () => els.output.value,
  getOptions: resultTimingOptions,
  // Every timing change goes straight into the script, as its own step to undo.
  onEdit(text, { label, key, options, duration }) {
    resultHistory.settle();
    els.output.value = text;
    resultOutputFormat ??= options.outputFormat;
    resultMode ??= options.outputFormat === 'storyboard' ? 'reference' : serverMode();
    // Stretching the clip moves its pictures along with the actions.
    if (duration && resultFrames && els['timeline-stretch'].checked) resultFrames = resultFrames.map(frame => ({ ...frame, start: frame.start * duration / options.duration }));
    if (options.outputFormat === 'h3') resultDuration = duration ?? options.duration;
    else resultStoryboardSettings ??= { ...options.storyboard };
    resultTiming = 'cued';
    resultCreativity ??= els.creativity.value;
    resultHistory.record(label, key);
    markChanged();
  },
  getFrames: timelineFrames,
  onUndo: undoResult,
  onRedo: redoResult,
  onOpenChange: () => updateActions(),
  onShowText(start, end) {
    timelineEditor.close(); modelOutput.select('h3');
    focusSection(els.output);
    els.output.setSelectionRange(start, end);
    scrollToSelection(els.output, start);
  },
});

// Browsers do not scroll a text box to a selection made by a script, so measure
// how tall the text before it is with a hidden copy of the box.
function scrollToSelection(box, start) {
  const probe = box.cloneNode(false);
  probe.removeAttribute('id'); probe.setAttribute('aria-hidden', 'true'); probe.tabIndex = -1;
  probe.value = box.value.slice(0, start);
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', height: '0', minHeight: '0', width: `${box.offsetWidth}px` });
  box.parentNode.append(probe);
  const top = probe.scrollHeight;
  probe.remove();
  box.scrollTop = Math.max(0, top - box.clientHeight / 2);
}

function projectStatus(message, error = false) {
  els['project-status'].textContent = message;
  els['project-status'].dataset.state = error ? 'error' : '';
}

function cancelProjectReplacement() {
  pendingProject = null;
  els['project-confirmation'].hidden = true;
  cancelProjectDeletion();
}

function cancelProjectDeletion() {
  pendingProjectDeletion = null;
  els['project-delete-confirmation'].hidden = true;
}

function markProjectChanged() {
  projectDirty = true;
  cancelProjectReplacement();
  projectStatus('Unsaved changes. Save this project to keep it in your list.');
  scheduleDraft();
}

// Capture drafts directly: getInput() deliberately excludes inactive settings/cards.
function snapshotProject() {
  return {
    type: PROJECT_FILE_TYPE, schemaVersion: PROJECT_SCHEMA_VERSION, appVersion: '2.1.0',
    name: els['project-name'].value.trim() || 'Untitled project',
    fields: Object.fromEntries(Object.entries(projectFields).map(([key, id]) => [key, els[id].value])),
    previousH3Mode,
    assets: assets.map(({ id, type, description, frame }) => ({ id, type, description, ...(frame ? { frame: { ...frame } } : {}) })),
    characterVoices: characterVoices.map(({ id, name, presetId, description }) => ({ id, name, presetId, description })),
    review: { required: assetReviewRequired, changes: [...assetReviewChanges] },
    result: {
      output: els.output.value, sharedContinuity: els['shared-continuity-output'].value,
      outputFormat: resultOutputFormat, mode: resultMode, duration: resultDuration, timing: resultTiming, creativity: resultCreativity,
      storyboardSettings: resultStoryboardSettings ? { ...resultStoryboardSettings } : null,
      report: els['storyboard-report'].textContent, formats: modelOutput.snapshot(), frames: resultFrames, frameUse: resultFrameUse,
    },
    media: [],
    suggestions: { assets: suggestedAssets.map(({ type, description }) => ({ type, description })), mode: suggestionMode, base: suggestionBase },
  };
}

// Work in progress stops when the page closes, so it is not part of what is kept.
const DESCRIBING = /^(?:Waiting to describe this file|Reading media and drafting a description)…$/;
// Up to 2.0.0 every picture was marked as failed when the AI model could not see.
const withoutBlindError = media => /does not advertise image support/.test(media.status) ? { ...media, error: false, status: '' } : media;
const mediaDetails = () => [...assetMedia.entries()].map(([assetId, media]) => ({
  assetId, file: media.file, name: media.file.name, mimeType: media.mimeType,
  lastModified: media.file.lastModified || 0, proposal: media.proposal || '', warnings: media.warnings || '',
  error: Boolean(media.error), status: DESCRIBING.test(media.status) ? '' : media.status || '', edited: Boolean(media.edited),
}));

async function captureProject() {
  const project = snapshotProject();
  const mediaEntries = mediaDetails();
  const estimatedBytes = new Blob([JSON.stringify(project)]).size + mediaEntries.reduce((size, media) => size + 4 * Math.ceil(media.file.size / 3) + 20000, 0);
  if (estimatedBytes > MAX_PROJECT_BYTES) throw new Error('This project exceeds 128 MiB with its media. Use smaller reference files before saving.');
  for (const { file, ...metadata } of mediaEntries) {
    project.media.push({ ...metadata, data: bytesToBase64(await file.arrayBuffer()) });
  }
  return validateProject(project);
}

// ---- Drafts: the open work is kept by itself, so a reload or a closed tab loses nothing.

function tabId(renew = false) {
  try {
    const key = 'prompt-studio:tab', known = window.sessionStorage.getItem(key);
    if (!renew && /^tab-[a-z0-9-]{6,60}$/.test(known ?? '')) return known;
    const id = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(key, id);
    return id;
  } catch { return ''; /* Without it, leaving with unsaved work still asks first. */ }
}
let draftId = tabId();

// Other open tabs have drafts of their own, so they answer with theirs. A tab
// that was duplicated starts out with the id of the first one and needs its own.
const openTabs = new Set();
const tabs = draftId && typeof BroadcastChannel === 'function' ? new BroadcastChannel('prompt-studio:tabs') : null;
tabs?.addEventListener('message', ({ data }) => { if (data === 'who') tabs.postMessage({ tab: draftId }); else if (typeof data?.tab === 'string') openTabs.add(data.tab); });
tabs?.postMessage('who');

function workIsEmpty() {
  return ![els.prompt, els['rewrite-instructions'], els['exact-text'], els.output, els['shared-continuity-output']].some(field => field.value.trim()) && !assets.length && !characterVoices.length;
}

function scheduleDraft() {
  if (!draftId) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(keepDraft, 1000);
}

async function keepDraft() {
  if (!draftId) return;
  clearTimeout(draftTimer);
  const kept = revision;
  try {
    if (workIsEmpty()) await deleteDraft(draftId);
    else await saveDraft(draftId, { project: snapshotProject(), files: mediaDetails(), projectId: activeProjectId, dirty: projectDirty });
    draftRevision = kept;
  } catch { draftRevision = -1; }
}

function openDraft(draft, message) {
  restoreProject(draft.project, draft.projectId, draft.files);
  if (draft.dirty) { projectDirty = true; projectStatus('Unsaved changes. Save this project to keep it in your list.'); }
  updateActions();
  announce(message);
}

// The same tab carries on where it was. Work left behind in a closed tab is offered.
async function resumeDraft() {
  if (!draftId) return;
  try {
    if (tabs) await new Promise(resolve => setTimeout(resolve, 150));
    const draft = await readDraft(draftId);
    if (openTabs.has(draftId)) draftId = tabId(true);
    if (draft && workIsEmpty() && !generating) { openDraft(draft, 'Picked up where you left off.'); return; }
    renderDrafts(await listDrafts());
  } catch { /* The page still works without kept drafts. */ }
}

function renderDrafts(drafts) {
  const others = drafts.filter(draft => draft.id !== draftId && !openTabs.has(draft.id)).slice(0, 3);
  els['result-drafts'].hidden = !others.length;
  els['result-drafts'].replaceChildren();
  for (const draft of others) {
    const row = document.createElement('div'), name = document.createElement('span'), open = document.createElement('button'), discard = document.createElement('button');
    row.className = 'draft';
    name.textContent = `Unsaved work from ${new Date(draft.savedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}: “${draft.title}”`;
    open.type = discard.type = 'button'; open.className = 'small-button'; discard.className = 'text-button';
    open.textContent = 'Pick it up'; discard.textContent = 'Discard';
    open.addEventListener('click', async () => {
      try {
        const kept = await readDraft(draft.id);
        if (!kept || projectIsBusy() || !workIsEmpty()) { showError(kept ? 'Save or clear what you are working on first.' : 'That draft is gone.'); return; }
        openDraft(kept, `Picked up “${draft.title}”.`);
        await keepDraft(); await deleteDraft(draft.id); renderDrafts([]);
      } catch (error) { showError(error.message); }
    });
    discard.addEventListener('click', async () => { try { await deleteDraft(draft.id); renderDrafts(await listDrafts()); } catch (error) { showError(error.message); } });
    row.append(name, open, discard); els['result-drafts'].append(row);
  }
}

// A clean sheet that keeps the settings you work with.
function newProject() {
  if (projectIsBusy()) return;
  cancelProjectReplacement();
  const blank = snapshotProject();
  Object.assign(blank, { name: '', assets: [], characterVoices: [], review: { required: false, changes: [] }, suggestions: { assets: [], mode: '', base: '' },
    result: { output: '', sharedContinuity: '', outputFormat: null, mode: null, duration: null, timing: null, creativity: null, storyboardSettings: null, report: '', formats: { model: modelOutput.model, edits: [] }, frames: null, frameUse: 'exact' } });
  Object.assign(blank.fields, { prompt: '', rewriteInstructions: '', exactText: '' });
  offerProject(validateProject(blank), null, workIsEmpty() ? '' : 'Start a new project? Your unsaved work will be cleared. Your settings stay as they are.');
}

function projectIsBusy() { return generating || Boolean(assetBusy) || validating || Boolean(projectBusy); }

async function refreshSavedProjects(selectedId) {
  const request = ++projectListRevision;
  projectListLoading = true;
  els['project-list-status'].textContent = 'Loading saved projects…';
  updateActions();
  try {
    const saved = await listSavedProjects();
    if (request !== projectListRevision) return;
    const selection = selectedId ?? els['project-saved'].value;
    savedProjectSummaries = saved;
    els['project-saved'].replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = ''; placeholder.textContent = saved.length ? 'Choose a project' : 'No saved projects yet';
    els['project-saved'].append(placeholder);
    for (const project of saved) {
      const option = document.createElement('option');
      option.value = project.id;
      option.textContent = `${project.name} · ${new Date(project.updatedAt).toLocaleString()}`;
      option.title = option.textContent;
      els['project-saved'].append(option);
    }
    els['project-saved'].value = saved.some(project => project.id === selection) ? selection : '';
    els['project-count'].textContent = `${saved.length} saved ${saved.length === 1 ? 'project' : 'projects'}`;
    els['project-list-status'].textContent = saved.length ? 'Saved in this browser, at this address.' : 'Save a project to start your list.';
    if (pendingProjectDeletion && !saved.some(project => project.id === pendingProjectDeletion.id && project.updatedAt === pendingProjectDeletion.updatedAt)) cancelProjectDeletion();
  } catch (error) {
    if (request !== projectListRevision) return;
    els['project-list-status'].textContent = error.message || 'Could not refresh saved projects. Try Refresh again.';
    throw error;
  } finally {
    if (request === projectListRevision) { projectListLoading = false; updateActions(); }
  }
}

async function reloadSavedProjects() {
  if (projectIsBusy() || projectListLoading) return;
  cancelProjectDeletion();
  try { await refreshSavedProjects(); } catch { /* The list status explains the error; keep the workspace intact. */ }
}

async function duplicateSelectedProject() {
  if (projectIsBusy() || projectListLoading || !els['project-saved'].value) return;
  const id = els['project-saved'].value;
  cancelProjectReplacement();
  projectBusy = 'duplicate'; updateActions();
  try {
    const saved = await duplicateSavedProject(id);
    try { await refreshSavedProjects(saved.id); } catch { /* Duplication already committed. */ }
    projectStatus(`Duplicated as “${saved.name}”. Select Open project to edit the copy. Your current workspace is unchanged.`);
    announce(`Saved project duplicated as ${saved.name}.`);
  } catch (error) { projectStatus(error.message || 'Could not duplicate that saved project. Your workspace was kept.', true); }
  finally { projectBusy = ''; updateActions(); }
}

function offerProjectDeletion() {
  if (projectIsBusy() || projectListLoading) return;
  const selected = savedProjectSummaries.find(project => project.id === els['project-saved'].value);
  if (!selected) return;
  cancelProjectReplacement();
  pendingProjectDeletion = { ...selected };
  els['project-delete-message'].textContent = `Delete “${selected.name}” from saved projects? This removes the saved scene and its reference files from this browser. Your open workspace and exported files will stay intact. This cannot be undone.`;
  els['project-delete-confirmation'].hidden = false;
  focusSection(els['project-delete-cancel']);
}

async function confirmProjectDeletion() {
  if (projectIsBusy() || projectListLoading || !pendingProjectDeletion) return;
  const selected = pendingProjectDeletion;
  cancelProjectDeletion();
  projectBusy = 'delete'; updateActions();
  try {
    await deleteSavedProject(selected.id, selected.updatedAt);
    const wasOpen = activeProjectId === selected.id;
    if (wasOpen) { activeProjectId = null; projectDirty = true; }
    try { await refreshSavedProjects(); } catch { /* Deletion already committed. */ }
    projectStatus(`Deleted “${selected.name}” from saved projects. ${wasOpen ? 'Your open workspace is still here; Save project will create a new saved entry.' : 'Your current workspace is unchanged.'}`);
    announce(`Saved project ${selected.name} deleted.`);
  } catch (error) { projectStatus(error.message || 'Could not delete that project. Your workspace was kept.', true); }
  finally { projectBusy = ''; updateActions(); }
}

async function localSaveProject(copy = false) {
  if (projectIsBusy()) return;
  cancelProjectReplacement();
  const savedRevision = revision;
  projectBusy = 'save'; updateActions();
  try {
    const project = await captureProject();
    if (copy && activeProjectId) project.name = `${project.name.slice(0, 113)} (copy)`;
    const saved = await saveSavedProject(project, copy ? null : activeProjectId);
    activeProjectId = saved.id;
    els['project-name'].value = project.name;
    if (revision === savedRevision) projectDirty = false;
    void keepDraft();
    // A list refresh failure must not misreport a completed atomic save as failed.
    try { await refreshSavedProjects(saved.id); } catch { /* Keep the saved record available on the next page load. */ }
    projectStatus(`Saved “${project.name}” in this browser. ${projectDirty ? 'Newer edits still need saving.' : ''}`.trim());
    announce(`Saved “${project.name}”.`);
  } catch (error) { projectStatus(error.message || 'Could not save the project. Use Export file to keep a copy.', true); }
  finally { projectBusy = ''; updateActions(); }
}

async function exportProject() {
  if (projectIsBusy()) return;
  projectBusy = 'export'; updateActions();
  try {
    const project = await captureProject();
    const blob = new Blob([JSON.stringify(project)], { type: 'application/json' });
    if (blob.size > MAX_PROJECT_BYTES) throw new Error('This project file exceeds 128 MiB. Use smaller reference files.');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const filename = project.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/g, '').slice(0, 100) || 'project';
    link.download = `${filename}.promptstudio.json`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    projectStatus(`Exported to your downloads as ${link.download}.`);
    announce('Project file exported with your scene, references, voices, and output.');
  } catch (error) { projectStatus(error.message || 'Could not export this project.', true); }
  finally { projectBusy = ''; updateActions(); }
}

function offerProject(project, id = null, message = `Open “${project.name}” and replace your unsaved workspace? Save or export first if you want to keep these changes.`) {
  if (projectDirty && message) {
    pendingProject = { project, id, revision };
    els['project-confirm-message'].textContent = message;
    els['project-confirmation'].hidden = false;
    focusSection(els['project-replace']);
  } else restoreProject(project, id);
}

async function openProjectFile(file) {
  if (!file || projectIsBusy()) return;
  cancelProjectReplacement();
  const openedRevision = revision;
  projectBusy = 'open'; updateActions();
  try {
    if (file.size > MAX_PROJECT_BYTES) throw new Error('Choose a Prompt Studio project file smaller than 128 MiB.');
    const project = parseProject(await file.text());
    if (openedRevision !== revision) throw new Error('The workspace changed while reading. Import the project again when you are ready.');
    offerProject(project);
  } catch (error) { projectStatus(error.message || 'Could not open that project. Your workspace was kept.', true); }
  finally { projectBusy = ''; updateActions(); }
}

async function openSavedProject() {
  if (projectIsBusy() || projectListLoading || !els['project-saved'].value) return;
  cancelProjectReplacement();
  const openedRevision = revision;
  const id = els['project-saved'].value;
  projectBusy = 'open'; updateActions();
  try {
    const project = await readSavedProject(id);
    if (openedRevision !== revision) throw new Error('The workspace changed while reading. Open the saved project again when you are ready.');
    offerProject(project, id);
  } catch (error) { projectStatus(error.message || 'Could not open that project. Your workspace was kept.', true); }
  finally { projectBusy = ''; updateActions(); }
}

function restoreProject(raw, id = null, files = []) {
  const project = validateProject(raw);
  // Build every media preview first. A bad file never partially replaces the workspace.
  const restoredMedia = new Map();
  try {
    for (const entry of project.media) {
      const bytes = Uint8Array.from(atob(entry.data), char => char.charCodeAt(0));
      const file = new File([bytes], entry.name, { type: entry.mimeType, lastModified: entry.lastModified });
      const info = mediaType(file);
      restoredMedia.set(entry.assetId, { ...withoutBlindError(entry), data: undefined, file, ...info, url: URL.createObjectURL(file) });
    }
    // A kept draft holds its files as they are, without the portable encoding.
    for (const { assetId, file, ...details } of files) if (project.assets.some(asset => asset.id === assetId)) restoredMedia.set(assetId, { ...withoutBlindError(details), file, ...mediaType(file), url: URL.createObjectURL(file) });
  } catch (error) {
    for (const media of restoredMedia.values()) URL.revokeObjectURL(media.url);
    throw error;
  }
  for (const assetId of assetMedia.keys()) discardAssetMedia(assetId);
  for (const [assetId, media] of restoredMedia) assetMedia.set(assetId, media);
  clearTimeout(generationProgressTimer);
  generationProgress = null;
  els['generation-progress'].hidden = true;
  for (const [key, elementId] of Object.entries(projectFields)) els[elementId].value = project.fields[key];
  clearVideoSummary();
  clearVideoCharacters();
  els['video-summary-status'].textContent = '';
  els['project-name'].value = project.name;
  assets = project.assets;
  characterVoices = project.characterVoices;
  assetSequence = 0; voiceSequence = 0;
  previousH3Mode = project.previousH3Mode;
  activeOutputFormat = project.fields.outputFormat;
  assetReviewRequired = project.review.required;
  assetReviewChanges.clear();
  for (const change of project.review.changes) assetReviewChanges.add(change);
  els['asset-review'].hidden = !assetReviewRequired;
  els['asset-review-message'].textContent = `Asset numbers changed: ${[...assetReviewChanges].join('; ')}. Review mentions in your brief, rewrite instructions, and descriptions before formatting.`;
  suggestedAssets = project.suggestions.assets;
  suggestionMode = project.suggestions.mode;
  suggestionBase = project.suggestions.base;
  els['asset-suggestions-help'].textContent = 'Saved guesses from the earlier brief. Review their descriptions and numbering before adding them.';
  resultOutputFormat = project.result.outputFormat;
  resultMode = project.result.mode;
  resultDuration = project.result.duration ?? null;
  resultTiming = project.result.timing ?? null;
  resultCreativity = project.result.creativity ?? null;
  els['repair-guidance'].value = '';
  resultStoryboardSettings = project.result.storyboardSettings;
  resultFrames = project.result.frames; resultFrameUse = project.result.frameUse;
  els.output.value = project.result.output;
  els['shared-continuity-output'].value = project.result.sharedContinuity;
  els['storyboard-report'].textContent = project.result.report;
  els['storyboard-report-section'].hidden = !project.result.report.trim();
  els['asset-notice'].textContent = ''; els['voice-notice'].textContent = '';
  resultHistory.clear();
  modelOutput.restore(project.result.formats);
  clearError(); syncAssetNotes(); renderCharacterVoices(); updateMode(); markChanged();
  resultHistory.record('Opened project');
  timelineEditor.refresh();
  activeProjectId = id;
  projectDirty = false;
  els['project-saved'].value = id || '';
  projectStatus(!project.name ? 'New project.' : `Opened “${project.name}”. ${id ? 'Save updates it; Save a copy starts a variation.' : 'Save adds it to your list.'}`);
  announce(project.name ? `Opened “${project.name}”.` : 'New project. Your settings were kept.');
  focusSection(els.prompt);
  updateActions();
}

function nextAssetId() {
  let id;
  do { id = `asset-${++assetSequence}`; } while (assets.some(asset => asset.id === id));
  return id;
}

function announce(message) { els.feedback.textContent = message; }
function showError(message) {
  els['error-message'].textContent = message;
  els['error-message'].hidden = false;
}
function clearError() { els['error-message'].hidden = true; els['error-message'].textContent = ''; }

function renderCharacterVoices() {
  voiceControls = [];
  voiceNameInputs.clear();
  els['voice-list'].replaceChildren();
  els['voice-count'].textContent = `${characterVoices.length} ${characterVoices.length === 1 ? 'character' : 'characters'}`;
  for (const [index, voice] of characterVoices.entries()) {
    const label = `Character ${index + 1}`;
    const card = document.createElement('article');
    card.className = 'voice-card';
    card.dataset.voiceId = voice.id;
    card.setAttribute('role', 'listitem');
    card.setAttribute('aria-label', label);
    const heading = document.createElement('div');
    heading.className = 'voice-card-heading';
    const title = document.createElement('strong');
    title.textContent = voice.name.trim() || label;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'text-button voice-remove';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', `Remove ${voice.name.trim() || label} voice`);
    remove.addEventListener('click', () => {
      if (generating) return;
      characterVoices = characterVoices.filter(item => item.id !== voice.id);
      renderCharacterVoices();
      markChanged();
      els['voice-notice'].textContent = `${voice.name.trim() || label} voice removed.`;
      const next = characterVoices[Math.min(index, characterVoices.length - 1)];
      focusSection(voiceNameInputs.get(next?.id) || els['voice-add']);
    });
    heading.append(title, remove);
    const fields = document.createElement('div');
    fields.className = 'voice-fields';
    const field = (text, control, suffix) => {
      const wrap = document.createElement('div');
      wrap.className = 'field';
      control.id = `${voice.id}-${suffix}`;
      const caption = document.createElement('label');
      caption.htmlFor = control.id;
      caption.textContent = text;
      wrap.append(caption, control);
      return wrap;
    };
    const name = document.createElement('input');
    name.type = 'text';
    name.value = voice.name;
    name.placeholder = 'e.g. Captain Mira';
    name.maxLength = MAX_CHARACTER_NAME_LENGTH;
    name.required = true;
    name.setAttribute('aria-describedby', 'voice-help');
    name.addEventListener('input', () => {
      if (generating) return;
      voice.name = name.value;
      title.textContent = name.value.trim() || label;
      remove.setAttribute('aria-label', `Remove ${name.value.trim() || label} voice`);
      markChanged();
    });
    voiceNameInputs.set(voice.id, name);
    const preset = document.createElement('select');
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = 'Choose a voice';
    preset.append(empty);
    for (const groupName of VOICE_GROUPS) {
      const group = document.createElement('optgroup');
      group.label = groupName;
      for (const item of VOICE_PRESETS.filter(item => item.group === groupName)) {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = `${item.name} — ${item.style}`;
        group.append(option);
      }
      preset.append(group);
    }
    preset.value = voice.presetId;
    const description = document.createElement('textarea');
    description.rows = 4;
    description.maxLength = MAX_VOICE_DESCRIPTION_LENGTH;
    description.required = true;
    description.value = voice.description;
    description.placeholder = 'Choose a preset above, then edit its speaking-voice description.';
    description.setAttribute('aria-describedby', 'voice-help');
    description.addEventListener('input', () => {
      if (generating) return;
      voice.description = description.value;
      markChanged();
    });
    preset.addEventListener('change', () => {
      if (generating) return;
      voice.presetId = preset.value;
      const selected = VOICE_PRESETS.find(item => item.id === preset.value);
      if (selected) {
        voice.description = selected.description;
        description.value = selected.description;
        els['voice-notice'].textContent = `${selected.name}'s speaking description filled in for ${voice.name.trim() || label}. You can edit it below.`;
      }
      markChanged();
    });
    fields.append(field(`${label} name`, name, 'name'), field(`${label} voice preset`, preset, 'preset'));
    card.append(heading, fields, field(`${label} speaking description`, description, 'description'));
    els['voice-list'].append(card);
    voiceControls.push(name, preset, description, remove);
  }
  updateActions();
}

function addCharacterVoice() {
  if (generating || projectBusy || characterVoices.length >= MAX_CHARACTER_VOICES) return;
  let id;
  do { id = `character-${++voiceSequence}`; } while (characterVoices.some(voice => voice.id === id));
  const voice = { id, name: '', presetId: '', description: '' };
  characterVoices.push(voice);
  renderCharacterVoices();
  markChanged();
  els['voice-notice'].textContent = 'Character added. Match its name to your brief, choose a voice preset, then edit its description as needed.';
  focusSection(voiceNameInputs.get(voice.id));
}

function isStoryboard() { return els['output-format'].value === 'storyboard'; }
function getStoryboardSettings() { return { secondsPerChunk: Number(els['seconds-per-chunk'].value), chunkCount: Number(els['chunk-count'].value) }; }

function getInput() {
  const storyboard = isStoryboard();
  const mode = storyboard ? 'reference' : serverMode(), frames = frameAssets();
  return {
    prompt: els.prompt.value,
    rewriteInstructions: els.creativity.value === 'literal' ? '' : els['rewrite-instructions'].value,
    outputFormat: storyboard ? 'storyboard' : 'h3',
    timing: storyboard || frames.length || els.creativity.value === 'literal' ? 'cued' : els.timing.value || 'cued',
    ...(storyboard ? { storyboard: getStoryboardSettings() } : {}),
    mode,
    duration: Number(els.duration.value),
    referenceNotes: mode === 't2v' ? '' : els['reference-notes'].value,
    assets: mode === 't2v' ? [] : referenceAssets().map(({ id, type, description }) => ({ id, type, description })),
    ...(frames.length ? { frames: frames.map(({ description, frame }) => ({ start: draftStart(frame), cut: frame.cut, description })), frameUse: els['frame-use'].value || 'exact' } : {}),
    characterVoices: characterVoices.map(({ id, name, presetId, description }) => ({ id, name, presetId, description })),
    creativity: els.creativity.value,
    audio: els.audio.value,
    music: els.music.value,
    exactText: els['exact-text'].value,
    ...(targetModel() === 'h3' ? {} : { target: targetModel() }),
  };
}

// The video model the script is written for. ComfyUI's storyboard is an H3 workflow.
function targetModel() { return videoModel(els['target-model'].value) ? els['target-model'].value : 'h3'; }

function updateActions() {
  const hasOutput = Boolean(els.output.value.trim());
  const hasShared = Boolean(els['shared-continuity-output'].value.trim());
  const draftBusy = generating || Boolean(projectBusy);
  const literalDraft = els.creativity.value === 'literal';
  const literalResult = (resultCreativity ?? els.creativity.value) === 'literal';
  const aiBusy = draftBusy || Boolean(assetBusy) || Boolean(connectionBusy);
  const assetAIReady = providerAvailable && savedConnection?.kind === 'ollama', summarizes = canLook('video');
  els['generate-button'].disabled = aiBusy || connectionIsDirty() || !providerAvailable || (assetReviewRequired && els.mode.value !== 't2v');
  els['input-fields'].disabled = draftBusy;
  els['rewrite-instructions'].disabled = draftBusy || literalDraft;
  els['rewrite-instructions-help'].textContent = literalDraft
    ? 'Script changes are inactive in Verbatim mode. Your instructions stay here for other modes.'
    : 'Changes the generated version only. Your brief stays as you wrote it, and exact wording still applies.';
  // Closed sections say what is in them.
  els['direction-note'].textContent = els['rewrite-instructions'].value.trim() ? literalDraft ? 'Not used in Verbatim' : 'Changes requested' : 'Optional';
  const exactLines = els['exact-text'].value.split('\n').filter(line => line.trim()).length;
  els['options-note'].textContent = [els.audio.value === 'silent' ? 'Silent' : els.music.value === 'none' ? 'No music' : '', els.timing.value === 'natural' && !isStoryboard() && !literalDraft ? 'Untimed' : '',
    exactLines ? `${exactLines} exact ${exactLines === 1 ? 'line' : 'lines'}` : ''].filter(Boolean).join(' · ') || 'Follow my brief';
  els['creativity-help'].textContent = {
    literal: 'Verbatim keeps your scene wording unchanged and only splits and times it. Missing times are estimates. Script changes below are inactive.',
    faithful: 'Uses only what you wrote, with the small connecting details a video needs.',
    enrich: 'Adds compatible lighting, texture and camera detail. No new events, people or lines.',
    fluff: 'Fluff up expands your idea first, then writes it, in two AI passes. Lots of visual detail and atmosphere, but no new plot, characters or dialogue.',
  }[els.creativity.value] ?? '';
  els.mode.disabled = draftBusy;
  els.timing.disabled = draftBusy || isStoryboard() || literalDraft;
  els.duration.disabled = draftBusy || isStoryboard();
  els['seconds-per-chunk'].disabled = draftBusy || !isStoryboard();
  els['chunk-count'].disabled = draftBusy || !isStoryboard();
  els['example-button'].disabled = draftBusy || Boolean(assetBusy);
  els['example-cancel'].disabled = draftBusy || Boolean(assetBusy);
  els['asset-add'].disabled = draftBusy || assets.length >= MAX_ASSETS;
  els['voice-add'].disabled = draftBusy || characterVoices.length >= MAX_CHARACTER_VOICES;
  for (const control of voiceControls) control.disabled = draftBusy;
  els['asset-files-add'].disabled = aiBusy || assets.length >= MAX_ASSETS;
  els['frames-add'].disabled = draftBusy || Boolean(connectionBusy) || Boolean(assetBusy) && assetBusy !== 'describe' || assets.length >= MAX_ASSETS;
  for (const id of ['frames-from-references', 'frames-even', 'pictures-to-frames']) els[id].disabled = aiBusy;
  for (const [id, list] of [['frames-describe', frameAssets()], ['assets-describe', referenceAssets()]]) {
    els[id].hidden = !undescribed(list).length;
    els[id].disabled = draftBusy || Boolean(connectionBusy) || Boolean(assetBusy) && assetBusy !== 'describe';
  }
  els['asset-suggest'].disabled = aiBusy || connectionIsDirty() || !assetAIReady || !els.prompt.value.trim() || assets.length >= MAX_ASSETS;
  els['asset-suggest'].textContent = assetBusy === 'suggest' ? 'Suggesting assets…' : 'Suggest from brief';
  els['asset-files-add'].textContent = assetBusy === 'describe' ? 'Describing files…' : 'Add files';
  els['video-summary-add'].disabled = aiBusy || validating || !summarizes;
  els['video-summary-add'].textContent = assetBusy === 'summarize' ? 'Summarizing video…' : 'Summarize a video';
  els['video-summary-add'].title = summarizes ? 'Turn a video of up to 2 minutes into a brief' : aiSees === false ? 'Your AI model can’t see pictures or video. Choose one that can in Settings.' : 'Needs an Ollama model that can see pictures. Choose one in Settings.';
  els['video-summary-use'].disabled = aiBusy || validating || !pendingVideoSummary;
  els['video-summary-dismiss'].disabled = aiBusy;
  els['voice-suggestions-add'].disabled = aiBusy || validating || !suggestedVideoCharacters.length;
  els['voice-suggestions-dismiss'].disabled = aiBusy;
  for (const control of mediaControls) control.disabled = aiBusy || (!control.dataset.localAction && (connectionIsDirty() || !assetAIReady));
  els['asset-suggestions-apply'].disabled = draftBusy || Boolean(assetBusy) || suggestionMode !== els.mode.value || suggestionBase !== assetSlotSnapshot();
  els['asset-suggestions-dismiss'].disabled = draftBusy;
  els['asset-suggestions-status'].textContent = !suggestedAssets.length ? '' : suggestionBase !== assetSlotSnapshot()
    ? 'Your asset order or types changed. Suggest from brief again to preserve the new numbering.'
    : suggestionMode !== els.mode.value ? 'Return to the mode used for these suggestions before adding them.' : '';
  const shownText = modelOutput.model === 'h3' ? hasOutput : Boolean(modelOutput.text.trim());
  els['copy-button'].disabled = generating || !shownText;
  els['download-button'].disabled = generating || !shownText;
  els['copy-shared-button'].disabled = generating || !hasShared;
  els['download-shared-button'].disabled = generating || !hasShared;
  els['validate-button'].disabled = draftBusy || Boolean(assetBusy) || validating || !hasOutput;
  els.output.readOnly = draftBusy;
  els['shared-continuity-output'].readOnly = draftBusy;
  const projectBlocked = draftBusy || Boolean(assetBusy) || validating;
  els['project-save'].disabled = projectBlocked;
  els['project-save-copy'].disabled = projectBlocked;
  els['project-new'].disabled = projectBlocked;
  els['project-export'].disabled = projectBlocked;
  els['project-import'].disabled = projectBlocked;
  els['project-open'].disabled = projectBlocked || projectListLoading || !els['project-saved'].value;
  els['project-duplicate'].disabled = projectBlocked || projectListLoading || !els['project-saved'].value;
  els['project-delete'].disabled = projectBlocked || projectListLoading || !els['project-saved'].value;
  els['project-delete-confirm'].disabled = projectBlocked || projectListLoading;
  els['project-refresh'].disabled = projectBlocked || projectListLoading;
  els['project-refresh'].textContent = projectListLoading ? 'Refreshing…' : 'Refresh';
  els['project-duplicate'].textContent = projectBusy === 'duplicate' ? 'Duplicating…' : 'Duplicate';
  els['project-delete'].textContent = projectBusy === 'delete' ? 'Deleting…' : 'Delete';
  els['project-saved'].disabled = projectBlocked;
  els['project-replace'].disabled = projectBlocked;
  els['project-name'].disabled = draftBusy;
  els['project-save'].textContent = projectBusy === 'save' ? 'Saving…' : 'Save';
  els['project-chip-name'].textContent = els['project-name'].value.trim() || 'Untitled project';
  els['project-chip-state'].textContent = projectBusy === 'save' ? 'Saving…' : projectDirty ? 'Edited' : activeProjectId ? 'Saved' : '';
  els['project-export'].textContent = projectBusy === 'export' ? 'Exporting…' : 'Export to a file';
  els['project-open'].textContent = projectBusy === 'open' ? 'Opening…' : 'Open';
  els['connection-retry'].disabled = aiBusy;
  els['connection-fields'].disabled = aiBusy;
  els['connection-test'].textContent = els['connection-kind'].value !== 'openrouter'
    ? connectionBusy === 'test' ? 'Loading models…' : 'Refresh models'
    : connectionBusy === 'test' ? 'Testing…' : 'Test connection';
  els['connection-save'].textContent = connectionBusy === 'save' ? 'Saving…' : 'Save connection';
  els['connection-form'].setAttribute('aria-busy', String(Boolean(connectionBusy)));
  els['generate-label'].textContent = generating && !repairing ? (literalDraft ? 'Splitting and timing…' : 'Writing your prompt…') : isStoryboard() ? 'Generate storyboard' : 'Generate prompt';
  els['generate-arrow'].toggleAttribute('hidden', generating && !repairing);
  els['generate-spinner'].hidden = !generating || repairing;
  els['validate-button'].textContent = validating ? 'Checking…' : 'Check format';
  els['rewrite-form'].setAttribute('aria-busy', String(generating));
  timelineEditor.setBusy(draftBusy, hasOutput && !literalResult);
  modelOutput.setBusy(draftBusy);
  els['timeline-view-button'].title = literalResult ? 'Verbatim results keep your own wording and order, so their times are fixed.' : 'See and change when each action happens';
  const resultLocked = aiBusy || validating;
  els['result-undo'].disabled = resultLocked || !resultHistory.canUndo;
  els['result-redo'].disabled = resultLocked || !resultHistory.canRedo;
  els['result-versions-button'].disabled = resultLocked || !hasOutput;
  if (resultLocked && !els['result-versions'].hidden) showVersions(false);
  if (checkDue && !resultIsBusy()) { checkDue = false; if (validationRevision !== revision) scheduleCheck(); }
  els['result-empty'].hidden = hasOutput || resultPasting;
  els['result-content'].hidden = !hasOutput && !resultPasting;
  const hasIssues = Boolean(lastValidation?.errors.length || lastValidation?.warnings.length);
  const currentCheck = validationRevision === revision && !resultNeedsCheck;
  const hasEditRequest = repairEditRequested && Boolean(els['repair-guidance'].value.trim());
  els['literal-result-help'].hidden = !hasOutput || !literalResult;
  els['repair-panel'].hidden = literalResult || !hasOutput || (!hasIssues && !repairEditRequested && !repairUndo && !els['repair-status'].textContent);
  els['repair-edit-toggle'].hidden = literalResult || !hasOutput || !currentCheck || hasIssues || repairEditRequested;
  els['repair-edit-toggle'].disabled = aiBusy || validating;
  els['repair-edit-toggle'].setAttribute('aria-expanded', String(repairEditRequested));
  els['repair-button'].disabled = literalResult || !(hasIssues || hasEditRequest) || !currentCheck || aiBusy || validating || connectionIsDirty() || !providerAvailable || (assetReviewRequired && (resultMode || els.mode.value) !== 't2v');
  els['repair-button'].textContent = repairing ? (hasIssues ? 'Fixing issues…' : 'Applying edit…') : hasIssues ? 'Fix issues with AI' : 'Apply requested edit';
  els['repair-guidance-label'].textContent = hasIssues ? 'Guidance for the fix (optional)' : 'What would you like to adjust?';
  els['repair-help'].textContent = hasIssues
    ? 'AI revises the script using the issues above and your guidance. Your brief stays as it is, and you can undo the fix.'
    : 'Say what to change in the script. Your brief stays as it is, and you can undo the edit.';
  els['repair-guidance'].disabled = draftBusy || literalResult;
  els['repair-undo'].hidden = !repairUndo;
  els['repair-undo'].disabled = aiBusy || validating;
  els['repair-panel'].setAttribute('aria-busy', String(repairing));
}

function updateCounts() {
  els['input-count'].textContent = `${els.prompt.value.length.toLocaleString()} characters`;
  const shown = modelOutput.model === 'h3' ? els.output.value : modelOutput.text, text = shown.trim();
  const words = text ? text.split(/\s+/u).length : 0;
  els['output-count'].textContent = text ? `${words.toLocaleString()} words · ${shown.length.toLocaleString()} characters` : '';
  els['copy-label'].textContent = copyLabel();
  els['shared-continuity-count'].textContent = `${els['shared-continuity-output'].value.length.toLocaleString()} characters`;
  updateActions();
}

function copyLabel() {
  if (modelOutput.model !== 'h3') return `Copy ${modelOutput.clip ? `clip ${modelOutput.clip} ` : ''}for ${modelOutput.name}`;
  return hasStoryboardOutput() ? 'Copy script' : 'Copy prompt';
}

function markChanged() {
  markProjectChanged();
  cancelExampleReplacement();
  revision += 1;
  lastValidation = null;
  validationRevision = -1;
  repairUndo = null;
  repairEditRequested = false;
  els['repair-status'].textContent = '';
  clearRepairSummary();
  clearTimeout(copyTimer);
  clearTimeout(sharedCopyTimer);
  els['copy-shared-label'].textContent = 'Copy';
  modelOutput.refresh();
  scheduleCheck();
  if (els.output.value.trim()) {
    resultNeedsCheck = true;
    els['validation-box'].dataset.state = 'warning';
    els['validation-title'].textContent = 'Changes need a check';
    els['validation-icon'].textContent = '○';
    els['validation-description'].textContent = 'Something changed since the last check. This updates by itself in a moment.';
    els['validation-details'].replaceChildren();
  } else {
    els['validation-box'].dataset.state = 'empty';
    els['validation-title'].textContent = 'Nothing to check yet';
    els['validation-icon'].textContent = '○';
    els['validation-description'].textContent = 'The script is checked as soon as there is one.';
    els['validation-details'].replaceChildren();
  }
  updateCounts();
  updateStoryboardPresentation();
}

function updateMode() {
  els['frame-use'].value ||= 'exact';
  if (isStoryboard() && !isFrames()) els.mode.value = 'reference';
  // ComfyUI's storyboard starts from pictures, whichever way they are used.
  for (const option of els.mode.options ?? []) option.disabled = isStoryboard() && !['reference', 'frames'].includes(option.value);
  const mode = modes[els.mode.value];
  els['prompt-label'].textContent = isFrames() ? 'The whole story' : 'What happens in your video?';
  const needsReference = els.mode.value !== 't2v';
  els['reference-field'].hidden = !needsReference;
  els['reference-notes'].required = false;
  els['reference-label'].textContent = 'References';
  els['mode-help'].textContent = isStoryboard() && !isFrames() ? `${mode.help} Every chunk gets the same pictures.` : mode.help;
  els['reference-help'].textContent = isFrames() ? 'Optional. Pictures that show a character, place or style to keep the same in every frame.' : 'Say what each file shows and what to take from it. Their order here is the order to upload them in.';
  updateTarget();
  renderAssets();
  renderSuggestions();
  updateStoryboardPresentation();
}

function hasStoryboardOutput() {
  return resultOutputFormat ? resultOutputFormat === 'storyboard' : isStoryboard();
}

function updateStoryboardPresentation() {
  const storyboard = isStoryboard();
  const displayedStoryboard = hasStoryboardOutput();
  els['storyboard-settings'].hidden = !storyboard;
  els['duration-field'].hidden = storyboard;
  els['timing-field'].hidden = storyboard;
  els['output-heading'].textContent = displayedStoryboard ? 'Storyboard' : 'Result';
  els.output.setAttribute('aria-label', displayedStoryboard ? 'Editable Storyboard Director script' : 'Editable H3 prompt');
  els['shared-continuity-section'].hidden = !displayedStoryboard;
  els['script-output-label'].hidden = !displayedStoryboard;
  if (els['copy-label'].textContent !== 'Copied') els['copy-label'].textContent = copyLabel();
  els['download-button'].setAttribute('aria-label', 'Save what is shown as a text file');
  els['timing-help'].textContent = els.creativity.value === 'literal'
    ? 'Verbatim always adds timing ranges. Missing times are estimates; times you wrote stay as they are.'
    : storyboard
    ? 'Write times on the whole video’s clock. They are placed into the right chunk for you, and anything untimed gets an estimate you can change in the timeline.'
    : els.timing.value === 'natural'
      ? 'No times are added. Any you wrote in the brief are kept.'
      : 'Every action gets a time. Yours are kept, the rest are estimates you can change in the timeline.';
  const generatedStoryboard = resultOutputFormat === 'storyboard' && resultStoryboardSettings;
  els['storyboard-paste-help'].hidden = !displayedStoryboard;
  const settings = generatedStoryboard ? resultStoryboardSettings : getStoryboardSettings();
  els['paste-seconds-per-chunk'].textContent = String(settings.secondsPerChunk);
  els['paste-chunk-count'].textContent = String(settings.chunkCount);
  els['storyboard-settings-note'].textContent = generatedStoryboard
    ? 'These values belong to the script shown here.' : 'These are the settings in your brief. Generate a storyboard before pasting it.';
  const wired = resultFrames && framesApart({ outputFormat: resultOutputFormat, frameUse: resultFrameUse }) ? resultFrames : [];
  els['storyboard-frames-note'].hidden = !wired.length;
  els['storyboard-frames-note'].textContent = `Give each storyboard picture its own H3 Storyboard Image node. Switch the node on, set placement to “global time” and enter these seconds: ${wired.slice(0, MAX_DIRECTOR_FRAMES).map((frame, i) => `frame ${i + 1} at ${frame.start.toFixed(2)}`).join(', ')}.`;
  els['storyboard-report-status'].textContent = resultNeedsCheck ? 'Frame counts and chunk times as generated. Something has changed since.' : 'Frame counts and chunk times of this script.';
}

function changeOutputFormat() {
  if (generating || projectBusy) return;
  const next = isStoryboard() ? 'storyboard' : 'h3';
  if (next === 'storyboard' && activeOutputFormat !== 'storyboard') previousH3Mode = els.mode.value;
  if (next === 'h3' && activeOutputFormat === 'storyboard' && !isFrames()) els.mode.value = previousH3Mode;
  activeOutputFormat = next;
  updateMode();
  markChanged();
}

// The one visible choice of video model also decides between a single prompt and a storyboard.
function changeTarget() {
  if (generating || projectBusy) return;
  const format = els['target-model'].value === 'storyboard' ? 'storyboard' : 'h3';
  if (els['output-format'].value !== format) { els['output-format'].value = format; changeOutputFormat(); }
  else { updateTarget(); markChanged(); }
  modelOutput.select(targetModel());
}

function updateTarget() {
  if (isStoryboard()) els['target-model'].value = 'storyboard';
  else if (els['target-model'].value === 'storyboard' || !els['target-model'].value) els['target-model'].value = 'h3';
  const model = videoModel(targetModel()), seconds = Number(els.duration.value), plan = isStoryboard() ? storyboardLength(getStoryboardSettings()) : null;
  const outside = model.max && (seconds < model.min || seconds > model.max);
  els['target-hint'].textContent = plan ? `${plan} seconds in all, with chunks that overlap slightly.`
    : model.max ? seconds > model.max ? `${model.name} makes clips of ${model.min}–${model.max} seconds, so this will be split into several.` : `${model.name} makes clips of ${model.min}–${model.max} whole seconds.` : '';
  els['target-hint'].dataset.state = outside && !plan ? 'warning' : '';
}

// How long the installed Storyboard Director makes the video with these settings.
function storyboardLength(storyboard) {
  try { return Number(jobPlan({ outputFormat: 'storyboard', storyboard }).duration.toFixed(1)); } catch { return null; /* Still being typed. */ }
}

// ---- Storyboard pictures ------------------------------------------------------

function isFrames() { return els.mode.value === 'frames'; }
// The server knows a storyboard as full-reference mode with frames.
function serverMode() { return isFrames() ? 'reference' : els.mode.value; }
function frameAssets(list = assets) { return isFrames() ? list.filter(asset => asset.frame) : []; }
function referenceAssets(list = assets) { return isFrames() ? list.filter(asset => !asset.frame) : list; }
function inOrder(list) { return isFrames() ? [...frameAssets(list), ...referenceAssets(list)] : list; }
function framesAreApart() { return framesApart({ outputFormat: isStoryboard() ? 'storyboard' : 'h3', frameUse: els['frame-use'].value }); }
function draftStart(frame) { return String(frame.start).trim() === '' ? null : Number(frame.start); }

// Frames are the first pictures a model gets. In ComfyUI exact frames have
// nodes of their own, so the references start again at Picture 1 there.
function numberedAssets(list = assets) {
  const frames = frameAssets(list), references = referenceAssets(list);
  return [...frames.map((asset, i) => ({ ...asset, number: i + 1, label: `Frame ${i + 1}` })),
    ...(framesAreApart() ? numberAssets(references) : numberAssets([...frames, ...references]).slice(frames.length))];
}

// When each frame is on screen, or what is wrong with the times that were typed.
function frameTimes() {
  try {
    const plan = jobPlan({ outputFormat: isStoryboard() ? 'storyboard' : 'h3', storyboard: getStoryboardSettings(), duration: Number(els.duration.value) });
    return { duration: plan.duration, times: scheduleFrames(frameAssets().map(({ frame }) => ({ start: draftStart(frame) })), plan.duration, plan.chunks.slice(1).map(chunk => chunk.globalStart)) };
  } catch (error) { return { problem: error.message, times: [] }; }
}

const frameList = createFrameList({
  document, elements: els, maxText: MAX_ASSET_DESCRIPTION_LENGTH,
  onStart: (id, value) => changeFrame(id, { start: value }),
  onCut: (id, cut) => changeFrame(id, { cut }),
  onText(id, value) {
    if (assetMedia.has(id)) assetMedia.get(id).edited = true;
    assets = assets.map(asset => asset.id === id ? { ...asset, description: value } : asset);
    markChanged();
  },
  onMove: moveFrame,
  onRemove: removeAsset,
  onFiles: (files, id) => importAssetFiles(files, id, { frames: true }),
  onReference: id => applyAssetChange(inOrder(assets.map(({ frame, ...asset }) => asset.id === id || !frame ? asset : { ...asset, frame })), 'Moved to your references. Say what to take from it.', id),
  onSuggestion: (id, accept) => settleProposal(id, accept),
});

function changeFrame(id, change) {
  if (generating) return;
  assets = assets.map(asset => asset.id === id ? { ...asset, frame: { ...asset.frame, ...change } } : asset);
  renderFrames('', 'text', true); markChanged();
}

// Times belong to the place in line, so only the pictures and their texts move.
function moveFrame(id, to) {
  const frames = frameAssets(), from = frames.findIndex(asset => asset.id === id);
  if (generating || from < 0 || to < 0 || to >= frames.length || to === from) return;
  const order = frames.slice();
  order.splice(to, 0, ...order.splice(from, 1));
  applyAssetChange([...order.map((asset, i) => ({ ...asset, frame: { ...asset.frame, start: frames[i].frame.start } })), ...referenceAssets()], `Frame ${from + 1} is now frame ${to + 1}.`, id, to < from ? 'up' : 'down');
}

function usePicturesAsFrames() {
  if (generating || projectBusy || assetBusy) return;
  els.mode.value = 'frames';
  assets = inOrder(assets.map(asset => asset.type === 'picture' ? { ...asset, frame: asset.frame ?? { start: '', cut: false } } : asset));
  updateMode(); markChanged();
  els['frames-status'].textContent = 'Your pictures are now a storyboard. Put them in order and say what happens in each.';
  revealSection(els['frame-list']);
}

function renderFrames(focusId, control, timesOnly = false) {
  const frames = frameAssets(), { times, problem, duration } = frameTimes(), count = frames.length;
  els['frames-field'].hidden = !isFrames();
  const loose = referenceAssets().filter(asset => asset.type === 'picture').length;
  els['pictures-to-frames'].hidden = els.mode.value !== 'reference' || loose < 2;
  if (!isFrames()) return;
  els['frames-from-references'].hidden = Boolean(count) || !loose;
  els['frames-even'].hidden = !frames.some(({ frame }) => draftStart(frame) !== null);
  els['frames-note'].textContent = !count ? 'No pictures yet' : problem ? 'Check the times' : `${count} ${count === 1 ? 'picture' : 'pictures'} · ${Number(duration.toFixed(1))} s`;
  const warning = problem || (framesAreApart() && count > MAX_DIRECTOR_FRAMES ? `The ComfyUI workflow has ${MAX_DIRECTOR_FRAMES} storyboard image nodes. Frames ${MAX_DIRECTOR_FRAMES + 1} and later only guide the text.` : '');
  if (warning || els['frames-status'].dataset.state) { els['frames-status'].textContent = warning; els['frames-status'].dataset.state = warning ? 'error' : ''; }
  els['frame-use-help'].textContent = els['frame-use'].value === 'layout' ? 'The video copies where things are and how each picture is framed, not how it is drawn.'
    : isStoryboard() ? 'Each picture goes into its own H3 Storyboard Image node in ComfyUI. The times to enter there come with the result.' : 'The video shows each picture at its time, exactly as it is.';
  if (timesOnly) { frameList.retime(times); return; }
  frameList.render(frames.map((asset, i) => {
    const media = assetMedia.get(asset.id);
    return { id: asset.id, number: i + 1, start: asset.frame.start, cut: asset.frame.cut, time: times[i], description: asset.description,
      url: media?.url ?? '', file: media?.file.name ?? '', status: media?.status ?? '', error: Boolean(media?.error), proposal: media?.proposal ?? '' };
  }), { busy: generating || Boolean(projectBusy), focusId, control });
}

// What a generated script keeps of its storyboard.
function frameSnapshot() {
  const { times } = frameTimes();
  return frameAssets().map((asset, i) => ({ id: asset.id, start: times[i].start, cut: i > 0 && asset.frame.cut, description: asset.description }));
}

// The pictures shown above the timeline, wherever the script puts them now.
function timelineFrames(model) {
  const own = !resultFrames && isFrames() && !els.output.value.trim() ? frameSnapshot() : resultFrames ?? [];
  return own.map((frame, i) => {
    const label = `<Picture ${i + 1}>`, track = model.tracks.find(item => item.text.includes(label)), beat = track?.beats.find(item => item.text.includes(label));
    const named = !framesApart({ outputFormat: hasStoryboardOutput() ? 'storyboard' : 'h3', frameUse: resultFrameUse });
    return { label: `Frame ${i + 1}`, time: named && track ? (beat ? beat.start : track.start) + track.offset : frame.start, url: assetMedia.get(frame.id)?.url };
  });
}

function syncAssetNotes() {
  const references = referenceAssets();
  els['reference-notes'].value = serializeAssets(references);
  els['asset-count'].textContent = references.length ? `${references.length} ${references.length === 1 ? 'file' : 'files'}` : isFrames() ? 'Optional' : 'None yet';
}

function assetModeMessage() {
  if (els.mode.value === 'i2v') return 'Add one picture: the first frame. To use more, or audio and video, start from References.';
  if (els.mode.value === 'l2v') return 'Add one picture: the last frame. To use more, or audio and video, start from References.';
  if (els.mode.value === 'fl2v') return 'Add two pictures: the first one opens the video, the second one ends it. To use more, start from References or a storyboard.';
  return '';
}

function assetRole(asset) {
  if (isFrames() && asset.type !== 'picture') return 'A storyboard takes pictures only';
  if (serverMode() === 'reference') return 'Describe its role below';
  if (asset.type !== 'picture') return 'Only used when you start from References';
  if (els.mode.value === 'i2v' && asset.number === 1) return 'Opening frame';
  if (els.mode.value === 'l2v' && asset.number === 1) return 'Final frame';
  if (els.mode.value === 'fl2v' && asset.number <= 2) return asset.number === 1 ? 'Opening frame' : 'Final frame';
  return 'Not used in this keyframe mode';
}

function assetProblems() {
  if (els.mode.value === 't2v') return [];
  const problems = [], references = referenceAssets();
  if (isFrames()) {
    if (!frameAssets().length) problems.push('Add your storyboard pictures first.');
    const { problem } = frameTimes();
    if (problem) problems.push(problem);
    if (els.creativity.value === 'literal') problems.push('Verbatim cannot be combined with a storyboard. Choose another writing style.');
    if (references.some(asset => asset.type !== 'picture')) problems.push('A storyboard takes pictures as references. Remove the audio or video reference.');
    if (isStoryboard() && assets.length > 9 && !framesAreApart()) problems.push('The ComfyUI workflow takes 9 pictures in all. Use fewer sketches or references.');
  } else if (!assets.length) problems.push('Add at least one reference asset and describe what H3 should use from it.');
  if (serverMode() !== 'reference') {
    const count = els.mode.value === 'fl2v' ? 2 : 1;
    if (assets.length !== count || assets.some((asset) => asset.type !== 'picture')) problems.push(`This mode needs exactly ${count === 1 ? 'one Picture' : 'two Pictures'}. Start from References to use more, or audio and video.`);
  }
  if (references.some((asset) => !asset.description.trim())) problems.push(isFrames() ? 'Describe every reference, or remove it.' : 'Describe every asset before formatting.');
  if (serializeAssets(framesAreApart() ? references : inOrder(assets)).length > MAX_REFERENCE_NOTES_LENGTH) problems.push(`Shorten your asset descriptions to a combined total of ${MAX_REFERENCE_NOTES_LENGTH.toLocaleString()} characters.`);
  if (assetReviewRequired) problems.push('Review the changed asset numbers below, then choose “I reviewed the references”.');
  return problems;
}

function assetTextMentions(text, label) {
  const [kind, number] = label.split(' ');
  const names = kind === 'Picture' ? '(?:Picture|Image)' : kind;
  return new RegExp(`\\b${names}\\s*${number}(?!\\d)`, 'i').test(text);
}

function flagAssetRenumbering(before, after) {
  const next = new Map(numberedAssets(after).map((asset) => [asset.id, asset.label]));
  const text = [els.prompt.value, els['rewrite-instructions'].value, els['exact-text'].value, ...after.map((asset) => asset.description)].join('\n');
  const changes = numberedAssets(before).filter((asset) => next.get(asset.id) !== asset.label);
  if (!changes.some((asset) => assetTextMentions(text, asset.label))) return;
  for (const asset of changes) assetReviewChanges.add(`${asset.label} → ${next.get(asset.id) || 'removed'}`);
  assetReviewRequired = true;
  els['asset-review'].hidden = false;
  els['asset-review-message'].textContent = `Asset numbers changed: ${[...assetReviewChanges].join('; ')}. Review mentions in your brief, rewrite instructions, and asset descriptions before formatting. Your wording, protected text, and previous result have not been changed.`;
}

function applyAssetChange(next, notice, focusId, control) {
  if (generating) return;
  flagAssetRenumbering(assets, next);
  assets = next;
  syncAssetNotes();
  renderAssets(focusId, control);
  markChanged();
  const place = frameAssets().some(asset => asset.id === focusId) ? 'frames-status' : 'asset-notice';
  if (!els[place].dataset.state) els[place].textContent = notice;
}

function moveAsset(id, direction) {
  const index = assets.findIndex((asset) => asset.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= assets.length || generating || isFrames() && assets[target].frame) return;
  const next = assets.slice();
  [next[index], next[target]] = [next[target], next[index]];
  const label = numberedAssets(next).find((asset) => asset.id === id).label;
  applyAssetChange(next, `Moved to position ${target + 1 - frameAssets().length}. This asset is now ${label}.`, id, direction < 0 ? 'up' : 'down');
}

function removeAsset(id) {
  if (generating) return;
  const index = assets.findIndex((asset) => asset.id === id);
  if (index < 0) return;
  const label = numberedAssets().find((asset) => asset.id === id).label, wasFrame = frameAssets().some((asset) => asset.id === id);
  discardAssetMedia(id);
  const next = assets.filter((asset) => asset.id !== id), kin = wasFrame ? frameAssets(next) : referenceAssets(next), place = index - (wasFrame ? 0 : frameAssets().length);
  applyAssetChange(next, wasFrame ? `${label} removed.` : `${label} removed. Remaining assets have been renumbered.`, kin[Math.min(place, kin.length - 1)]?.id);
  if (!kin.length) focusSection(els[wasFrame ? 'frames-add' : 'asset-add']);
}

function renderAssets(focusId, focusControl) {
  const onFrame = frameAssets().some(asset => asset.id === focusId);
  renderFrames(onFrame ? focusId : '', focusControl ?? 'text');
  if (onFrame) focusId = '';
  focusControl ??= 'description';
  const focusedId = document.activeElement?.id;
  const selection = document.activeElement?.selectionStart == null ? null : [document.activeElement.selectionStart, document.activeElement.selectionEnd];
  mediaControls = [];
  els['asset-list'].replaceChildren();
  els['asset-empty'].hidden = referenceAssets().length > 0;
  els['asset-empty'].textContent = isFrames() ? 'None yet. The storyboard works without any.' : 'Drop files on your brief, or add them here.';
  els['asset-mode-help'].textContent = assetModeMessage();
  els['asset-mode-help'].dataset.state = serverMode() !== 'reference' && assets.length && assetProblems().some((problem) => problem.startsWith('This mode')) ? 'error' : '';
  const items = numberedAssets().slice(frameAssets().length);
  let focusTarget;
  for (const [index, asset] of items.entries()) {
    const card = document.createElement('article');
    card.className = 'asset-card';
    card.dataset.assetId = asset.id;
    card.setAttribute('role', 'listitem');
    card.setAttribute('aria-label', `${asset.label}, position ${index + 1}`);
    const heading = document.createElement('div');
    heading.className = 'asset-card-heading';
    const identity = document.createElement('div');
    identity.className = 'asset-identity';
    const number = document.createElement('span');
    number.className = 'asset-position';
    number.textContent = String(index + 1).padStart(2, '0');
    const label = document.createElement('strong');
    label.textContent = `<${asset.label}>`;
    identity.append(number, label);
    const actions = document.createElement('div');
    actions.className = 'asset-card-actions';
    const controls = {};
    for (const [key, text, title, action, disabled] of [
      ['up', '↑', `Move ${asset.label} up`, () => moveAsset(asset.id, -1), index === 0],
      ['down', '↓', `Move ${asset.label} down`, () => moveAsset(asset.id, 1), index === items.length - 1],
      ['remove', 'Remove', `Remove ${asset.label}`, () => removeAsset(asset.id), false],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = key === 'remove' ? 'text-button asset-remove' : 'asset-move';
      button.textContent = text;
      button.title = title;
      button.setAttribute('aria-label', title);
      button.disabled = disabled || generating;
      button.addEventListener('click', action);
      controls[key] = button;
      actions.append(button);
    }
    heading.append(identity, actions);
    const typeRow = document.createElement('div');
    typeRow.className = 'asset-type-row';
    const type = document.createElement('select');
    type.setAttribute('aria-label', `Asset type for ${asset.label}`);
    for (const [value, text] of [['picture', 'Picture'], ['audio', 'Audio'], ['video', 'Video']]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      type.append(option);
    }
    type.value = asset.type;
    type.addEventListener('change', () => {
      if (generating) return;
      discardAssetMedia(asset.id);
      applyAssetChange(assets.map((item) => item.id === asset.id ? { ...item, type: type.value } : item), 'Asset type changed. Review its new number and role; choose a matching file if needed.', asset.id, 'type');
    });
    controls.type = type;
    const role = document.createElement('span');
    role.className = 'asset-role';
    role.textContent = assetRole(asset);
    role.dataset.state = els.mode.value !== 'reference' && asset.type !== 'picture' ? 'error' : '';
    if (isFrames() && asset.type === 'picture') {
      const promote = document.createElement('button');
      promote.type = 'button'; promote.className = 'text-button'; promote.textContent = 'Make it a frame'; promote.disabled = generating;
      promote.setAttribute('aria-label', `Make ${asset.label} a storyboard frame`);
      promote.addEventListener('click', () => applyAssetChange(inOrder(assets.map(item => item.id === asset.id ? { ...item, frame: { start: '', cut: false } } : item)), 'Added to the end of your storyboard.', asset.id));
      controls.promote = promote;
    }
    typeRow.append(type, role, ...(controls.promote ? [controls.promote] : []));
    const descriptionLabel = document.createElement('label');
    const description = document.createElement('textarea');
    description.id = `asset-description-${asset.id}`;
    descriptionLabel.htmlFor = description.id;
    descriptionLabel.textContent = `${asset.label} description & role`;
    description.rows = 3;
    description.maxLength = MAX_ASSET_DESCRIPTION_LENGTH;
    description.required = els.mode.value !== 't2v';
    description.value = asset.description;
    description.placeholder = asset.type === 'audio'
      ? 'Describe the voice, sound, or music. Say whether H3 should reuse it or imitate a quality.'
      : asset.type === 'video'
        ? 'Describe the video and what to use: character, motion, camera work, editing, or continuation.'
        : 'Describe what the picture shows and what to preserve: subject, appearance, scene, lighting, or frame composition.';
    description.addEventListener('input', () => {
      if (assetMedia.has(asset.id)) assetMedia.get(asset.id).edited = true;
      assets = assets.map((item) => item.id === asset.id ? { ...item, description: description.value } : item);
      syncAssetNotes();
      markChanged();
    });
    controls.description = description;
    card.append(heading, typeRow, renderAssetMedia(asset), descriptionLabel, description);
    els['asset-list'].append(card);
    if (asset.id === focusId) focusTarget = controls[focusControl]?.disabled ? description : controls[focusControl];
    else if (!focusId && focusedId === description.id) focusTarget = description;
  }
  if (focusTarget) {
    if (focusId) focusSection(focusTarget);
    else focusTarget.focus({ preventScroll: true });
    if (!focusId && selection && focusTarget.setSelectionRange) focusTarget.setSelectionRange(...selection);
  }
  updateActions();
}

function loadExampleAssets(referenceText, frames = []) {
  for (const id of assetMedia.keys()) discardAssetMedia(id);
  suggestedAssets = [];
  renderSuggestions();
  assets = referenceText ? referenceText.split('\n').map((line) => ({
    id: `asset-${++assetSequence}`,
    type: /^Audio/i.test(line) ? 'audio' : /^Video/i.test(line) ? 'video' : 'picture',
    description: line.replace(/^(?:Picture|Audio|Video)\s+\d+\s*[—:\-]\s*/i, ''),
  })) : [];
  assets = [...frames.map(({ description, cut = false }) => ({ id: `asset-${++assetSequence}`, type: 'picture', description, frame: { start: '', cut } })), ...assets];
  assetReviewRequired = false;
  assetReviewChanges.clear();
  els['asset-review'].hidden = true;
  els['asset-notice'].textContent = '';
  syncAssetNotes();
  renderAssets();
}

function warningText(warnings) {
  return Array.isArray(warnings) ? warnings.filter((item) => typeof item === 'string').join(' ') : '';
}

function discardAssetMedia(id) {
  const media = assetMedia.get(id);
  if (media?.url) URL.revokeObjectURL(media.url);
  assetMedia.delete(id);
}

function mediaType(file) {
  const mime = file.type?.toLowerCase() || '';
  const extension = file.name.split('.').pop().toLowerCase();
  const known = { jpg: ['picture', 'image/jpeg'], jpeg: ['picture', 'image/jpeg'], png: ['picture', 'image/png'], webp: ['picture', 'image/webp'], mp3: ['audio', 'audio/mpeg'], wav: ['audio', 'audio/wav'], m4a: ['audio', 'audio/mp4'], flac: ['audio', 'audio/flac'], ogg: ['audio', 'audio/ogg'], aac: ['audio', 'audio/aac'], mp4: ['video', 'video/mp4'], mov: ['video', 'video/quicktime'], webm: ['video', 'video/webm'], mkv: ['video', 'video/x-matroska'] };
  const kind = mime.startsWith('image/') ? 'picture' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : known[extension]?.[0];
  if (!kind) throw new Error(`${file.name}: choose a picture, audio, or video file.`);
  if (kind === 'picture' && !['image/png', 'image/jpeg', 'image/webp'].includes(mime || known[extension]?.[1])) throw new Error(`${file.name}: use a PNG, JPEG, or WebP picture.`);
  // Videos stay in a browser blob URL; only bounded sampled JPEG frames go to
  // the model. Source bytes do not determine the inference payload size.
  const limit = kind === 'picture' ? MAX_PICTURE_BYTES : kind === 'audio' ? MAX_AUDIO_BYTES : Infinity;
  if (!file.size) throw new Error(`${file.name}: this file is empty.`);
  if (file.size > limit) throw new Error(`${file.name}: keep ${kind === 'picture' ? 'pictures under 10 MiB' : 'audio under 24 MiB'} per file.`);
  return { type: kind, mimeType: mime || known[extension]?.[1] };
}

function sampleImage(source, width, height) {
  if (!width || !height) throw new Error('The browser could not decode this picture or video frame.');
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Your browser could not prepare the media preview. You can describe the asset manually.');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return { data: canvas.toDataURL('image/jpeg', 0.86).split(',')[1], mimeType: 'image/jpeg' };
}

function mediaEvent(element, name, begin, message = 'This browser could not read the video codec. Try a short MP4/H.264 or WebM file, or describe it manually.') {
  return new Promise((resolve, reject) => {
    const clean = () => { clearTimeout(timer); element.removeEventListener(name, done); element.removeEventListener('error', fail); };
    const done = () => { clean(); resolve(); };
    const fail = () => { clean(); reject(new Error(message)); };
    const timer = setTimeout(fail, 30000);
    element.addEventListener(name, done, { once: true });
    element.addEventListener('error', fail, { once: true });
    try { begin(); } catch { fail(); }
  });
}

function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunks = [];
  for (let index = 0; index < bytes.length; index += 32768) chunks.push(String.fromCharCode(...bytes.subarray(index, index + 32768)));
  return btoa(chunks.join(''));
}

async function prepareAudio(media) {
  const audio = document.createElement('audio');
  audio.preload = 'metadata';
  let context;
  try {
    await mediaEvent(audio, 'loadedmetadata', () => { audio.src = media.url; audio.load(); }, 'This browser could not read the audio. Try a short WAV, MP3, or M4A file, or describe it manually.');
    if (!Number.isFinite(audio.duration) || audio.duration <= 0 || audio.duration > 120) throw new Error('Use audio of two minutes or less. You can describe longer recordings manually.');
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    const OfflineContextClass = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!AudioContextClass || !OfflineContextClass) throw new Error('This browser cannot prepare audio for transcription. You can describe the reference manually.');
    context = new AudioContextClass();
    const decoded = await context.decodeAudioData(await media.file.arrayBuffer());
    if (!Number.isFinite(decoded.duration) || decoded.duration <= 0 || decoded.duration > 120) throw new Error('Use audio of two minutes or less. You can describe longer recordings manually.');
    const mono = context.createBuffer(1, decoded.length, decoded.sampleRate);
    const mixed = mono.getChannelData(0);
    for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
      const samples = decoded.getChannelData(channel);
      for (let index = 0; index < samples.length; index += 1) mixed[index] += samples[index] / decoded.numberOfChannels;
    }
    const offline = new OfflineContextClass(1, Math.ceil(decoded.duration * 16000), 16000);
    const source = offline.createBufferSource(); source.buffer = mono; source.connect(offline.destination); source.start();
    const rendered = await offline.startRendering();
    const samples = rendered.getChannelData(0);
    const wav = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(wav);
    const write = (offset, text) => { for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index)); };
    write(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); write(8, 'WAVE'); write(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 16000, true);
    view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, samples.length * 2, true);
    for (let index = 0; index < samples.length; index += 1) { const sample = Math.max(-1, Math.min(1, samples[index])); view.setInt16(44 + index * 2, sample < 0 ? sample * 32768 : sample * 32767, true); }
    return { type: 'audio', name: media.file.name, mimeType: 'audio/wav', data: bytesToBase64(wav) };
  } catch (error) { throw new Error(`Could not prepare ${media.file.name}: ${error.message}`); }
  finally { if (context) await context.close().catch(() => {}); audio.removeAttribute('src'); audio.load(); }
}

async function prepareMedia(media, videoFrameCount = 3) {
  if (media.type === 'audio') return prepareAudio(media);
  if (media.type === 'picture') {
    let picture;
    try {
      picture = await createImageBitmap(media.file);
      return { type: 'picture', name: media.file.name, ...sampleImage(picture, picture.width, picture.height) };
    } catch (error) {
      throw new Error(`Could not read ${media.file.name} as a picture. Try PNG, JPEG, or WebP, or describe it manually. ${error.message || ''}`);
    } finally { picture?.close(); }
  }
  const video = document.createElement('video');
  video.muted = true; video.preload = 'auto'; video.playsInline = true;
  try {
    await mediaEvent(video, 'loadeddata', () => { video.src = media.url; video.load(); });
    const durationSeconds = video.duration;
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error('The video duration could not be read. Try another file or describe it manually.');
    if (durationSeconds > 120) throw new Error('Use a video of two minutes or less, or describe this reference manually.');
    const frames = [];
    const lastTime = durationSeconds - Math.min(0.1, durationSeconds * 0.05);
    const times = videoFrameCount === 3 ? [0, durationSeconds / 2, lastTime]
      : Array.from({ length: videoFrameCount }, (_, index) => lastTime * index / (videoFrameCount - 1));
    for (const time of times) {
      if (Math.abs(video.currentTime - time) > 0.001) await mediaEvent(video, 'seeked', () => { video.currentTime = time; });
      frames.push({ ...sampleImage(video, video.videoWidth, video.videoHeight), timestampSeconds: Number(time.toFixed(3)) });
    }
    return { type: 'video', name: media.file.name, mimeType: media.mimeType, frames, durationSeconds };
  } finally { video.removeAttribute('src'); video.load(); }
}

function clearVideoSummary() {
  pendingVideoSummary = null;
  els['video-summary-preview'].hidden = true;
  els['video-summary-text'].textContent = '';
}

function clearVideoCharacters() {
  suggestedVideoCharacters = [];
  els['voice-suggestions'].hidden = true;
  els['voice-suggestions-list'].textContent = '';
  els['voice-suggestions-status'].textContent = '';
}

function showVideoCharacters(characters) {
  suggestedVideoCharacters = characters;
  els['voice-suggestions'].hidden = !characters.length;
  els['voice-suggestions-list'].textContent = characters.map(character => character.name).join(' · ');
  els['voice-suggestions-status'].textContent = '';
  if (characters.length) revealSection(els['voice-suggestions']);
}

function addSuggestedVideoCharacters() {
  if (generating || projectBusy || assetBusy || connectionBusy || validating) return;
  const existing = new Set(characterVoices.map(voice => voice.name.trim().toLowerCase()));
  const additions = suggestedVideoCharacters.filter(character => {
    const key = character.name.trim().toLowerCase();
    if (existing.has(key)) return false;
    existing.add(key); return true;
  });
  if (!additions.length) {
    els['voice-suggestions-status'].textContent = 'These character names are already in your list.';
    return;
  }
  if (characterVoices.length + additions.length > MAX_CHARACTER_VOICES) {
    els['voice-suggestions-status'].textContent = `There is room for ${MAX_CHARACTER_VOICES - characterVoices.length} more characters. Remove unused rows or add the names you want manually.`;
    return;
  }
  for (const character of additions) {
    let id;
    do { id = `character-${++voiceSequence}`; } while (characterVoices.some(voice => voice.id === id));
    characterVoices.push({ id, name: character.name, presetId: '', description: '' });
  }
  clearVideoCharacters(); renderCharacterVoices(); markChanged();
  els['voice-notice'].textContent = `${additions.length} suggested ${additions.length === 1 ? 'character added' : 'characters added'}. Choose a voice for each, or remove any that should not speak. Audio was not analyzed.`;
  announce(els['voice-notice'].textContent);
}

function useVideoSummary() {
  if (!pendingVideoSummary || generating || projectBusy || assetBusy || connectionBusy || validating) return;
  const { summary, coverage } = pendingVideoSummary;
  els.prompt.value = summary;
  clearVideoSummary();
  markChanged();
  els['video-summary-status'].textContent = `Summary added to your brief. Review and edit it before formatting. ${coverage}`;
  announce('Video summary added to What happens in your video.');
  focusSection(els.prompt);
}

async function summarizeVideoFile(file) {
  if (!file || generating || projectBusy || assetBusy || connectionBusy || validating || !canLook('video')) return;
  clearError();
  let media;
  try {
    const info = mediaType(file);
    if (info.type !== 'video') throw new Error('Choose a video file such as MP4, MOV, or WebM.');
    media = { file, ...info, url: URL.createObjectURL(file) };
  } catch (error) { els['video-summary-status'].textContent = error.message; showError(error.message); return; }
  const startedRevision = revision;
  const startedPrompt = els.prompt.value;
  const fingerprint = savedConnectionFingerprint;
  clearVideoSummary();
  clearVideoCharacters();
  cancelExampleReplacement();
  assetBusy = 'summarize'; updateActions();
  els['video-summary-status'].textContent = `Reading ${file.name} and sampling frames…`;
  let refreshConnection = false;
  try {
    const { frames, durationSeconds } = await prepareMedia(media, 6);
    els['video-summary-status'].textContent = 'Writing a short summary from six frames across the video. This can take up to five minutes.';
    const result = await requestJson('/api/video/summarize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ video: { type: 'video', frames, durationSeconds }, connectionFingerprint: fingerprint }),
    });
    if (typeof result.summary !== 'string' || !result.summary.trim() || result.summary.length > 3000 || result.summary.includes('\u0000')) throw new Error('No usable video summary was returned. Try again or describe the video yourself.');
    const characters = result.characters ?? [];
    if (!Array.isArray(characters) || characters.length > MAX_CHARACTER_VOICES || characters.some(character => !character || typeof character.name !== 'string' || !character.name.trim() || character.name.length > MAX_CHARACTER_NAME_LENGTH || /[\u0000-\u001f]/.test(character.name))) throw new Error('The video returned invalid character suggestions. Try again.');
    showVideoCharacters(characters.map(({ name }) => ({ name: name.trim() })));
    const coverage = `Based on six sampled frames; brief actions between samples may be missed. Audio and dialogue were not analyzed. ${warningText(result.warnings)}`.trim();
    pendingVideoSummary = { summary: result.summary.trim(), coverage };
    if (!startedPrompt.trim() && !els.prompt.value.trim() && revision === startedRevision) {
      // Release the request lock only after the full reply has been validated.
      assetBusy = '';
      useVideoSummary();
    } else {
      els['video-summary-text'].textContent = pendingVideoSummary.summary;
      els['video-summary-preview'].hidden = false;
      revealSection(els['video-summary-preview']);
      els['video-summary-status'].textContent = `Summary ready. Your current brief was kept. Review the summary below before replacing it. ${coverage}`;
      announce('Video summary ready to review. Your current brief was kept.');
    }
  } catch (error) {
    els['video-summary-status'].textContent = `${error.message} Your brief and result were kept.`;
    showError(error.message);
    refreshConnection = error.code === 'connection_changed';
  } finally {
    URL.revokeObjectURL(media.url);
    assetBusy = ''; updateActions();
    if (refreshConnection) await loadStatus();
  }
}

function renderAssetMedia(asset) {
  const section = document.createElement('div');
  section.className = 'asset-media';
  const media = assetMedia.get(asset.id);
  const chooser = document.createElement('input');
  chooser.type = 'file';
  chooser.hidden = true;
  chooser.tabIndex = -1;
  chooser.accept = asset.type === 'picture' ? 'image/png,image/jpeg,image/webp' : `${asset.type}/*`;
  chooser.addEventListener('change', () => {
    const file = chooser.files?.[0];
    chooser.value = '';
    if (file) return importAssetFiles([file], asset.id);
  });
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'text-button';
  add.textContent = media ? 'Replace file' : 'Attach the file';
  add.dataset.localAction = 'true';
  add.setAttribute('aria-label', `${media ? 'Replace file for' : 'Attach a file for'} ${asset.label}`);
  add.addEventListener('click', () => { if (!add.disabled) chooser.click(); });
  mediaControls.push(add);
  section.append(chooser, add);
  if (!media) return section;
  const name = document.createElement('p');
  name.className = 'asset-file-name';
  name.textContent = `${media.file.name} · ${(media.file.size / 1024 / 1024).toFixed(1)} MiB`;
  section.append(name);
  const preview = document.createElement(asset.type === 'picture' ? 'img' : asset.type);
  preview.className = 'asset-preview';
  preview.src = media.url;
  if (asset.type === 'picture') preview.alt = `Preview of ${asset.label}: ${media.file.name}`;
  else { preview.controls = true; preview.preload = 'metadata'; }
  section.append(preview);
  const status = document.createElement('p');
  status.className = 'asset-media-status';
  status.dataset.state = media.error ? 'error' : '';
  status.setAttribute('role', 'status');
  status.textContent = media.status || '';
  section.append(status);
  if (media.proposal) {
    const proposal = document.createElement('div');
    proposal.className = 'asset-description-proposal';
    const text = document.createElement('p');
    text.textContent = media.proposal;
    const apply = document.createElement('button');
    apply.type = 'button'; apply.className = 'text-button'; apply.textContent = 'Use this description';
    apply.dataset.localAction = 'true';
    apply.setAttribute('aria-label', `Use suggested description for ${asset.label}`);
    apply.addEventListener('click', () => {
      if (assetMedia.get(asset.id) === media) settleProposal(asset.id, true);
    });
    const keep = document.createElement('button');
    keep.type = 'button'; keep.className = 'text-button'; keep.textContent = 'Keep my description';
    keep.dataset.localAction = 'true';
    keep.addEventListener('click', () => {
      if (assetMedia.get(asset.id) === media) settleProposal(asset.id, false);
    });
    mediaControls.push(apply, keep);
    proposal.append(text, apply, keep); section.append(proposal);
  } else if (media.error) {
    const retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'text-button'; retry.textContent = 'Try describing again';
    retry.addEventListener('click', () => importAssetFiles([media.file], asset.id));
    mediaControls.push(retry); section.append(retry);
  }
  return section;
}

// Take a description that was drafted from the file, or keep the one that is there.
function settleProposal(id, accept) {
  const media = assetMedia.get(id);
  if (generating || assetBusy || !media?.proposal) return;
  if (accept) assets = assets.map(asset => asset.id === id ? { ...asset, description: media.proposal } : asset);
  media.status = accept ? `Description applied. Review it against your file. ${media.warnings || ''}`.trim() : 'Your description was kept.';
  media.proposal = '';
  if (accept) syncAssetNotes();
  renderAssets(id);
  if (accept) markChanged(); else markProjectChanged();
}

// Only Ollama looks at files, and for anything but sound its model must be able to
// see. When Ollama does not say whether it can, asking is the way to find out.
function canLook(type) {
  return providerAvailable && savedConnection?.kind === 'ollama' && !connectionIsDirty() && (type === 'audio' || aiSees !== false);
}
// Attached files that have no text yet and that the AI could write one for.
function undescribed(list) {
  return list.filter(({ id, type, description }) => {
    const media = assetMedia.get(id);
    return media && !media.proposal && !description.trim() && !DESCRIBING.test(media.status) && canLook(type);
  });
}
function blindNote() {
  return `Your AI model can’t see pictures, so these texts are yours to write.${modelsThatSee.size ? ' Models marked “sees pictures” in Settings can draft them.' : ''}`;
}

// Files are attached either way. The ones the AI can look at get a drafted text.
async function importAssetFiles(files, targetId, { frames = false } = {}) {
  if (generating || projectBusy || assetBusy && assetBusy !== 'describe' || connectionBusy) return;
  clearError();
  cancelExampleReplacement();
  // Storyboard files are mostly numbered: frame 2 comes before frame 10.
  const ordered = Array.from(files);
  if (frames && !targetId) ordered.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const added = [];
  const errors = [];
  let next = assets.slice();
  for (const file of ordered) {
    try {
      const info = mediaType(file);
      let asset = targetId ? next.find((item) => item.id === targetId) : null;
      if (targetId && (!asset || asset.type !== info.type)) throw new Error(`${file.name}: choose a file matching this card’s type, or change the card type first.`);
      if (!targetId && next.length >= MAX_ASSETS) throw new Error(`You can add up to ${MAX_ASSETS} assets. ${file.name} was not added.`);
      if (!asset) { asset = { id: nextAssetId(), type: info.type, description: '', ...(frames && info.type === 'picture' ? { frame: { start: '', cut: false } } : {}) }; next.push(asset); }
      discardAssetMedia(asset.id);
      assetMedia.set(asset.id, { file, ...info, url: URL.createObjectURL(file), status: '', proposal: '', error: false, edited: false });
      added.push(asset);
    } catch (error) { errors.push(error.message); }
  }
  if (!added.length) { if (errors.length) showError(errors.join(' ')); return; }
  next = inOrder(next);
  const one = added.length === 1, looks = added.filter(asset => canLook(asset.type)), blind = looks.length < added.length && aiSees === false;
  const what = frames ? targetId ? 'Picture replaced.' : one ? 'Picture added.' : `${added.length} pictures added.` : one ? 'File added.' : `${added.length} files added.`;
  if (looks.length) {
    if (blind) describeNote = blindNote();
    return describeWithAI(looks, notice => { applyAssetChange(next, `${what} ${notice}`, added[0].id); if (errors.length) showError(errors.join(' ')); });
  }
  applyAssetChange(next, `${what} ${frames ? `Say what happens ${one ? 'in it' : 'in each one'}.` : `Describe what ${one ? 'it shows' : 'each one shows'} and what to take from it.`}${blind ? ` ${blindNote()}` : ''}`, added[0].id);
  if (errors.length) showError(errors.join(' '));
}

// Files wait here for their turn to be looked at, so more can be added meanwhile.
const describeQueue = [];
const DRAFTING = 'Drafting the texts one by one; you can already write.';
let describeNote = '';
async function describeWithAI(list, show) {
  const mode = els.mode.value, context = { prompt: els.prompt.value, mode: serverMode(), connectionFingerprint: savedConnectionFingerprint };
  for (const { id, description } of list) {
    const media = assetMedia.get(id);
    Object.assign(media, { status: 'Waiting to describe this file…', error: false, edited: false });
    describeQueue.push({ id, media, initialDescription: description, context, mode });
  }
  const working = assetBusy === 'describe';
  assetBusy = 'describe';
  show(DRAFTING);
  if (working) return;
  let refreshConnection = false, described = 0, failed = 0;
  try {
    while (describeQueue.length) {
      const { id, media, initialDescription, context, mode } = describeQueue.shift();
      if (!assets.some((item) => item.id === id) || assetMedia.get(id) !== media) continue;
      media.status = 'Reading media and drafting a description…'; renderAssets();
      try {
        const prepared = await prepareMedia(media);
        if (!assets.some((item) => item.id === id) || assetMedia.get(id) !== media) continue;
        const result = await requestJson('/api/assets/describe', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...context, asset: prepared }),
        });
        const current = assets.find((item) => item.id === id);
        if (!current || assetMedia.get(id) !== media) continue;
        if (typeof result.description !== 'string' || !result.description.trim() || result.description.length > MAX_ASSET_DESCRIPTION_LENGTH) throw new Error('No usable description was returned. You can describe this file yourself.');
        media.warnings = warningText(result.warnings);
        if (media.type === 'audio') media.warnings = `Based on speech transcription; nonverbal sounds, music, and voice timbre were not analyzed. ${media.warnings}`.trim();
        if (media.type === 'video') media.warnings = `Based on three sampled frames, without video audio; check motion and continuity yourself. ${media.warnings}`.trim();
        const unchanged = !media.edited && current.description === initialDescription && els.prompt.value === context.prompt && els.mode.value === mode;
        if (unchanged && !initialDescription.trim()) {
          assets = assets.map((item) => item.id === id ? { ...item, description: result.description.trim() } : item);
          syncAssetNotes(); markChanged();
          media.status = `Drafted from media. Review the description and intended role. ${media.warnings}`.trim();
        } else {
          media.proposal = result.description.trim();
          media.status = `Your wording was kept. Review this proposed description before using it. ${media.warnings}`.trim();
        }
        described += 1;
      } catch (error) {
        if (assetMedia.get(id) !== media) continue;
        if (error.code === 'cannot_see') {
          // It is the model, not these files, so the rest need not be tried.
          aiSees = false; describeNote = blindNote();
          for (const job of [{ media }, ...describeQueue]) if (!canLook(job.media.type)) job.media.status = '';
          describeQueue.splice(0, Infinity, ...describeQueue.filter(job => job.media.status));
          renderAssets();
          continue;
        }
        failed += 1;
        media.error = true;
        media.status = `${error.message}${assets.find((item) => item.id === id)?.description.trim() ? ' Your own text was kept.' : ''}`;
        refreshConnection ||= error.code === 'connection_changed';
      }
      renderAssets();
      if (refreshConnection) {
        for (const job of describeQueue.splice(0)) { failed += 1; job.media.error = true; job.media.status = 'Not described: the AI connection changed.'; }
        renderAssets();
        break;
      }
    }
  } finally {
    assetBusy = ''; renderAssets(); updateActions();
    for (const id of ['frames-status', 'asset-notice']) if (els[id].textContent.endsWith(DRAFTING)) els[id].textContent = '';
    const place = els[isFrames() ? 'frames-status' : 'asset-notice'];
    if (describeNote && !place.dataset.state) place.textContent = describeNote;
    describeNote = '';
    const all = described + failed;
    if (all) announce(!failed ? 'Your AI has described the files. Check what it wrote.' : described ? `Your AI described ${described} of ${all} files. The others say why not.` : `Your AI could not describe ${all === 1 ? 'the file' : 'the files'}. You can write ${all === 1 ? 'the text' : 'the texts'} yourself.`);
    if (refreshConnection) await loadStatus();
  }
}

function renderSuggestions() {
  els['asset-suggestions'].hidden = !suggestedAssets.length;
  els['asset-suggestions-list'].replaceChildren();
  for (const asset of suggestedAssets) {
    const item = document.createElement('div');
    item.className = 'asset-suggestion';
    const type = document.createElement('strong'); type.textContent = asset.type === 'picture' ? 'Picture' : asset.type === 'audio' ? 'Audio' : 'Video';
    const description = document.createElement('p'); description.textContent = asset.description || 'Numbered placeholder — add its description after adding this card.';
    item.append(type, description); els['asset-suggestions-list'].append(item);
  }
}

function assetSlotSnapshot() { return JSON.stringify(assets.map(({ id, type }) => [id, type])); }

function applySuggestions() {
  if (generating || projectBusy || assetBusy || suggestionMode !== els.mode.value) return;
  if (suggestionBase !== assetSlotSnapshot()) { showError('Your asset order or types changed. Suggest from brief again to keep the new numbering correct.'); return; }
  if (assets.length + suggestedAssets.length > MAX_ASSETS) { showError(`These suggestions exceed the ${MAX_ASSETS}-asset limit. Narrow the brief and suggest again.`); return; }
  const added = suggestedAssets.map((asset) => ({ ...asset, id: nextAssetId() }));
  if (serializeAssets([...assets, ...added]).length > MAX_REFERENCE_NOTES_LENGTH) { showError('These suggestions exceed the combined description limit. Shorten existing descriptions or narrow the brief and suggest again.'); return; }
  suggestedAssets = [];
  applyAssetChange([...assets, ...added], 'Added guesses from your brief. Review them against the references you plan to use.', added[0]?.id);
  renderSuggestions();
}

async function suggestAssets() {
  if (generating || projectBusy || assetBusy || connectionBusy || connectionIsDirty() || !providerAvailable || savedConnection?.kind !== 'ollama') return;
  if (!els.prompt.value.trim()) { showError('Add a video brief before suggesting assets.'); focusSection(els.prompt); return; }
  const snapshot = JSON.stringify([els.prompt.value, els.mode.value, assets]);
  const slots = assetSlotSnapshot();
  const initiallyEmpty = !assets.length, mode = els.mode.value;
  const input = { prompt: els.prompt.value, mode: serverMode(), assets: assets.map(({ id, type, description }) => ({ id, type, description })), connectionFingerprint: savedConnectionFingerprint };
  assetBusy = 'suggest'; cancelExampleReplacement(); clearError(); updateActions(); renderSuggestions();
  let refreshConnection = false;
  try {
    const result = await requestJson('/api/assets/suggest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    if (!Array.isArray(result.assets) || result.assets.length > MAX_ASSETS || result.assets.some((asset) => !['picture', 'audio', 'video'].includes(asset.type) || typeof asset.description !== 'string' || asset.description.length > MAX_ASSET_DESCRIPTION_LENGTH)) throw new Error('No usable asset suggestions were returned. Your existing cards were kept.');
    suggestedAssets = result.assets.map(({ type, description }) => ({ type, description: description.trim() }));
    markProjectChanged();
    suggestionMode = mode;
    suggestionBase = slots;
    const unchanged = snapshot === JSON.stringify([els.prompt.value, els.mode.value, assets]);
    els['asset-suggestions-help'].textContent = `${unchanged ? 'Review these guesses before adding them. Existing cards stay unchanged.' : 'Your draft changed during the request. These guesses used the earlier brief; review them before adding. Return to the original mode to apply them.'} ${slots !== assetSlotSnapshot() ? 'Your asset order or types also changed; suggest again to preserve their numbering.' : ''} ${warningText(result.warnings)}`.trim();
    assetBusy = '';
    if (initiallyEmpty && unchanged && suggestedAssets.length) applySuggestions();
    else renderSuggestions();
    if (result.assets.length) revealSection(els['asset-notice']);
    const message = result.assets.length ? 'Asset guesses are ready. Review descriptions, numbering, and intended roles.' : 'No additional reference assets were suggested. You can add cards or files yourself.';
    els['asset-notice'].textContent = `${message} ${warningText(result.warnings)}`.trim();
  } catch (error) {
    refreshConnection = error.code === 'connection_changed'; showError(error.message);
  } finally {
    assetBusy = ''; updateActions(); renderSuggestions();
    if (refreshConnection) await loadStatus();
  }
}

// NDJSON is opt-in on the existing rewrite request. A JSON response from an
// older server is still accepted; never resend an inference request to fall back.
async function readGenerationStream(response, onProgress) {
  if (!response.body?.getReader) throw new Error('Live generation updates are unavailable. Your previous result is unchanged.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let received = 0;
  const consume = line => {
    let event;
    try { event = JSON.parse(line); }
    catch { throw new Error('The app returned an unreadable generation update. Your previous result is unchanged.'); }
    if (event?.type === 'error') throw Object.assign(new Error(event.error || 'Generation failed. Your previous result is unchanged.'), { code: event.code });
    if (event?.type === 'result' && event.result && typeof event.result === 'object') return event;
    if (event?.type !== 'progress' || typeof event.stage !== 'string' || typeof event.label !== 'string' || typeof event.detail !== 'string') {
      throw new Error('The app returned an invalid generation update. Your previous result is unchanged.');
    }
    onProgress(event);
    return null;
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      received += value?.byteLength || 0;
      if (received > 2 * 1024 * 1024) throw new Error('The generation response was too large. Your previous result is unchanged.');
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const event = consume(line);
        if (event) return event.result;
      }
      if (done) {
        if (buffer.trim()) {
          const event = consume(buffer.trim());
          if (event) return event.result;
        }
        throw new Error('The connection ended before a complete prompt arrived. Your brief and previous result are unchanged.');
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function requestJson(path, options = {}, timeout = 310000, onProgress = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal });
    if (response.ok && onProgress && response.headers?.get('content-type')?.includes('application/x-ndjson')) {
      return await readGenerationStream(response, onProgress);
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(data?.error || `The request failed (${response.status}). Please try again.`), { code: data?.code });
    if (!data) throw new Error('The app returned an unreadable response. Please try again.');
    return data;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('The request timed out. Your brief and previous result are still here. Try again when you are ready.');
    if (error instanceof TypeError) throw new Error(`The app server could not be reached. Check the Prompt Studio service on ${hostingLabel}, then try again.`);
    throw error;
  } finally { clearTimeout(timer); }
}

let generationProgress = null;
let generationProgressTimer;

function progressDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function updateGenerationClock() {
  clearTimeout(generationProgressTimer);
  if (!generationProgress) return;
  const now = generationProgress.finishedAt ?? Date.now();
  const total = progressDuration(now - generationProgress.startedAt);
  const active = generationProgress.steps.at(-1);
  els['generation-progress-elapsed'].textContent = `${total} elapsed`;
  if (active && !generationProgress.finishedAt) active.time.textContent = progressDuration(now - active.startedAt);
  els['generation-progress-wait'].hidden = Boolean(generationProgress.finishedAt) || !active
    || !['expanding', 'generating', 'correcting', 'correcting_subjects', 'correcting_format'].includes(active.stage) || now - active.startedAt < 15000;
  if (!generationProgress.finishedAt) generationProgressTimer = setTimeout(updateGenerationClock, 1000);
}

function updateGenerationProgress(event) {
  if (!generationProgress || generationProgress.finishedAt) return;
  const now = Date.now();
  const previous = generationProgress.steps.at(-1);
  if (previous?.stage !== event.stage) {
    if (previous) {
      previous.row.dataset.state = 'done';
      previous.marker.textContent = '✓';
      previous.row.setAttribute('aria-current', 'false');
      previous.time.textContent = progressDuration(now - previous.startedAt);
    }
    const row = document.createElement('li');
    row.dataset.state = 'active';
    row.setAttribute('aria-current', 'step');
    const marker = document.createElement('span');
    marker.className = 'generation-step-marker';
    marker.setAttribute('aria-hidden', 'true');
    marker.textContent = '•';
    const label = document.createElement('span');
    label.className = 'generation-step-label';
    label.textContent = event.label;
    const time = document.createElement('span');
    time.className = 'generation-step-time';
    row.append(marker, label, time);
    els['generation-progress-steps'].append(row);
    generationProgress.steps.push({ stage: event.stage, startedAt: now, row, marker, time });
  }
  els['generation-progress-detail'].textContent = `${event.label}. ${event.detail}`;
  if (!generationProgress.revealed && ['expanding', 'generating'].includes(event.stage)) {
    generationProgress.revealed = true;
    els['generation-progress'].scrollIntoView?.({ block: 'nearest' });
  }
  updateGenerationClock();
}

function startGenerationProgress(submitted) {
  clearTimeout(generationProgressTimer);
  generationProgress = { startedAt: Date.now(), finishedAt: null, steps: [] };
  els['generation-progress-steps'].replaceChildren();
  els['generation-progress'].hidden = false;
  els['generation-progress'].dataset.state = 'running';
  els['generation-progress-title'].textContent = submitted.outputFormat === 'storyboard' ? 'Building your storyboard' : 'Generating your prompt';
  els['generation-progress-model'].textContent = [providerNames[savedConnection?.kind], savedConnection?.model].filter(Boolean).join(' · ');
  updateGenerationProgress({ stage: 'sending', label: 'Sending your request', detail: 'Waiting for the app to begin.' });
}

function finishGenerationProgress(error = null, result = null) {
  if (!generationProgress || generationProgress.finishedAt) return;
  const active = generationProgress.steps.at(-1);
  if (active) {
    active.row.dataset.state = error ? 'error' : 'done';
    active.marker.textContent = error ? '!' : '✓';
    active.row.setAttribute('aria-current', 'false');
    active.time.textContent = progressDuration(Date.now() - active.startedAt);
  }
  generationProgress.finishedAt = Date.now();
  els['generation-progress'].dataset.state = error ? 'error' : 'done';
  els['generation-progress-title'].textContent = error ? 'Generation stopped' : 'Ready for review';
  els['generation-progress-detail'].textContent = error
    ? error.message : result?.repair && !result.repair.applied
      ? result.repair.reason === 'time_budget'
        ? 'Your first draft is ready. There was no time left for a format correction, so some issues remain.'
        : result.repair.reason === 'correction_failed'
          ? 'Your first draft was kept because the format correction could not finish. Some issues remain.'
          : 'Your first draft was kept because the format correction did not improve it. Some issues remain.'
      : 'Read it through, adjust the timing if you like, then copy it.';
  if (!error && result?.formatRepair?.applied) els['generation-progress-detail'].textContent = `Storyboard formatting was fixed automatically. ${els['generation-progress-detail'].textContent}`;
  else if (!error && result?.subjectRepair?.applied) els['generation-progress-detail'].textContent = `Subject IDs and reference lists were fixed automatically. ${els['generation-progress-detail'].textContent}`;
  if (!error && result?.repair?.reason === 'correction_failed' && active?.stage === 'correcting') {
    active.row.dataset.state = 'warning';
    active.marker.textContent = '!';
  }
  updateGenerationClock();
}

function getConnectionInput() {
  const kind = els['connection-kind'].value;
  return {
    kind,
    baseUrl: ['ollama', 'lmstudio'].includes(kind) ? els['connection-url'].value.trim() : '',
    model: els['connection-model'].value.trim(),
    ...(['openai', 'anthropic', 'openrouter', 'lmstudio'].includes(kind) && els['connection-key'].value.trim()
      ? { apiKey: els['connection-key'].value.trim() } : {}),
  };
}

function normalizedConnectionAddress(kind, value = '') {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (kind !== 'lmstudio') return trimmed;
  try {
    const url = new URL(trimmed);
    if (['', '/', '/v1', '/v1/'].includes(url.pathname) && !url.search && !url.hash) return url.origin;
  } catch { /* Incomplete address edits stay dirty until valid. */ }
  return trimmed;
}

function credentialInfoKey(settings) {
  return settings.kind === 'lmstudio' ? `lmstudio:${normalizedConnectionAddress(settings.kind, settings.baseUrl)}` : settings.kind;
}

function connectionIsDirty() {
  if (!savedConnection) return true;
  const draft = getConnectionInput();
  return Boolean(draft.apiKey) || draft.kind !== savedConnection.kind || draft.model !== savedConnection.model ||
    (['ollama', 'lmstudio'].includes(draft.kind) && normalizedConnectionAddress(draft.kind, draft.baseUrl) !== normalizedConnectionAddress(savedConnection.kind, savedConnection.baseUrl));
}

function updateConnectionHints() {
  const kind = els['connection-kind'].value;
  const label = providerNames[kind];
  const isOllama = kind === 'ollama';
  const isLMStudio = kind === 'lmstudio';
  const isLocal = isOllama || isLMStudio;
  const hasKeyField = ['openai', 'anthropic', 'openrouter', 'lmstudio'].includes(kind);
  const credentials = credentialInfo[credentialInfoKey(getConnectionInput())];
  els['connection-form'].dataset.provider = kind;
  els['connection-url-field'].hidden = !isLocal;
  els['connection-url'].required = isLocal;
  els['connection-url-label'].textContent = `${label} address`;
  els['connection-url'].placeholder = isLMStudio ? 'http://127.0.0.1:1234' : 'http://127.0.0.1:11434';
  // Disabled/hidden fields must not block the selected provider's form validation.
  els['connection-url'].disabled = !isLocal;
  els['connection-key-field'].hidden = !hasKeyField;
  els['connection-key'].disabled = !hasKeyField;
  els['connection-key'].required = false;
  els['connection-key-label'].textContent = isLMStudio ? 'Server API token · optional' : `${label} API key`;
  els['connection-key'].placeholder = credentials?.hasApiKey ? 'Key configured · leave blank to keep it' : isLMStudio ? 'Only if server authentication is enabled' : 'Paste your API key';
  els['connection-key-help'].textContent = isLMStudio
    ? `${credentials?.hasApiKey ? 'A token is configured for this node. Leave blank to keep it. ' : ''}Only needed when LM Studio server authentication is enabled. Saved tokens are specific to the node address and stay out of saved projects.`
    : credentials?.hasApiKey
    ? `A key is configured on the app server${credentials.credentialSource === 'environment' ? ' through its environment' : ''}. Leave blank to keep it, or paste a replacement. Save connection stores a new key on the server; keys stay out of saved projects.`
    : 'Paste your API key, or leave blank to use a key already configured on the app server. Save connection stores a new key on the server; keys stay out of saved projects.';
  els['connection-host-help'].hidden = !isLocal;
  els['connection-host-help'].textContent = `“localhost” means the computer hosting Prompt Studio (${hostingLabel}), not the device with this browser. Use the other computer’s LAN address for a shared ${label} server.${isLMStudio ? ' Start the LM Studio server and enable LAN access on that computer. Enter its address with or without /v1.' : ''}`;
  els['connection-provider-help'].textContent = isOllama
    ? 'Ollama runs on the computer you choose. No cloud AI service or per-request API charge.'
    : isLMStudio
      ? 'LM Studio runs downloaded models on the computer you choose. Your brief and asset descriptions go to that local or LAN node, with no cloud AI service or per-request API charge.'
    : kind === 'openrouter'
      ? 'OpenRouter sends your brief to a cloud model and uses paid API credits. Your key is saved on the app server and stays out of saved projects.'
      : `${label} receives your brief and asset descriptions. Generation uses your API account and may incur charges. Refresh models only reads the models available to your key.`;
  els['connection-model-help'].textContent = isOllama
    ? 'Choose an installed model from this Ollama node. One that sees pictures can also describe your files. Refresh models reads the current list without generating anything. Save connection activates your choice.'
    : isLMStudio
      ? 'Refresh models reads the available model IDs from this LM Studio node without generating anything. Choose a model, then Save connection. Manual model IDs are also supported.'
    : kind === 'openrouter'
      ? 'Enter an OpenRouter model ID. Test checks the entered or saved key without generating anything. Settings are saved on the app server.'
      : `Refresh models to load ${label}’s available ${kind === 'openai' ? 'text ' : ''}models, then choose one. You can also enter a model ID manually. Save connection activates your choice.`;
  els['connection-model'].placeholder = { ollama: 'qwen3.5:latest', lmstudio: 'LM Studio model ID', openrouter: 'google/gemini-2.5-flash', openai: 'OpenAI model ID', anthropic: 'Claude model ID' }[kind];
  updateModelPicker();
}

function setConnectionFields(settings) {
  const kind = Object.hasOwn(providerNames, settings?.kind) ? settings.kind : 'ollama';
  connectionKind = kind;
  els['connection-kind'].value = kind;
  els['connection-url'].value = settings?.baseUrl || '';
  connectionAddress = normalizedConnectionAddress(kind, settings?.baseUrl);
  els['connection-model'].value = settings?.model || '';
  els['connection-key'].value = settings?.apiKey || '';
  if (typeof settings?.hasApiKey === 'boolean') credentialInfo[credentialInfoKey(settings)] = { hasApiKey: settings.hasApiKey, credentialSource: settings.credentialSource };
  manualModelEntry = false;
  connectionDrafts[kind] = getConnectionInput();
  updateConnectionHints();
}

function canonicalModelName(name) {
  return name.slice(name.lastIndexOf('/') + 1).includes(':') ? name : `${name}:latest`;
}

function updateModelPicker() {
  const kind = els['connection-kind'].value;
  const usesPicker = kind !== 'openrouter';
  const current = els['connection-model'].value.trim();
  const manual = manualModelEntry || !current;
  const select = els['connection-model-select'];
  select.replaceChildren();
  const append = (value, label) => {
    const option = document.createElement('option');
    option.value = value; option.textContent = label;
    select.append(option);
  };
  append('', 'Choose a model or enter a name…');
  if (current && !installedModels.includes(current)) {
    const isAlias = kind === 'ollama' && installedModels.some(name => canonicalModelName(name) === canonicalModelName(current));
    append(current, `${current} (${isAlias || !modelListLoaded ? 'current selection' : ['ollama', 'lmstudio'].includes(kind) ? 'not in this node’s list' : 'not in the available list'})`);
  }
  for (const name of installedModels) append(name, modelsThatSee.has(name) ? `${name} · sees pictures` : name);
  // Assign only after all native options exist; never implicitly choose the first model.
  select.value = manual ? '' : current;
  select.hidden = !usesPicker;
  select.disabled = !usesPicker;
  select.required = false;
  els['connection-model-manual'].hidden = usesPicker && !manual;
  els['connection-model'].hidden = usesPicker && !manual;
  els['connection-model'].disabled = usesPicker && !manual;
  els['connection-model'].required = !usesPicker || manual;
  els['connection-model-manual-label'].hidden = !usesPicker;
  els['connection-model-label'].setAttribute('for', usesPicker ? 'connection-model-select' : 'connection-model');
}

function setModelChoices(provider) {
  installedModels = [...new Set((Array.isArray(provider?.models) ? provider.models : [])
    .map(item => typeof item === 'string' ? item : item?.name || item?.model || item?.id)
    .filter(name => typeof name === 'string' && name.trim() && name.length <= 200))].sort((a, b) => a.localeCompare(b));
  modelListLoaded = Boolean(provider?.modelsLoaded || installedModels.length);
  modelsThatSee = new Set(Object.entries(provider?.seesPictures ?? {}).filter(([, sees]) => sees === true).map(([name]) => name));
  updateModelPicker();
}

function setConnectionResult(message, error = false) {
  els['connection-result'].textContent = message;
  els['connection-result'].dataset.state = error ? 'error' : 'info';
}

function displayProvider(provider) {
  providerAvailable = Boolean(provider?.available);
  const kind = savedConnection?.kind || provider?.kind || 'ollama';
  const label = providerNames[kind] || provider?.label || 'AI provider';
  const model = provider?.model || savedConnection?.model || 'the configured model';
  const listed = kind === 'ollama' && Object.keys(provider?.seesPictures ?? {}).find(name => canonicalModelName(name) === canonicalModelName(model));
  aiSees = listed ? provider.seesPictures[listed] === true : null;
  els.connection.dataset.state = providerAvailable ? 'ready' : 'error';
  els['connection-message'].textContent = providerAvailable
    ? kind === 'ollama'
      ? `Ollama · ${model}. Your brief and selected media are analyzed on your chosen computers; no cloud AI or per-request API charge.`
      : kind === 'lmstudio'
        ? `LM Studio · ${model}. Your brief and asset descriptions are sent to your chosen local or LAN node; no cloud AI or per-request API charge.`
      : `${label} · ${model}. Your brief and asset descriptions are sent to this cloud model. Each rewrite uses your ${label} API account.`
    : (provider?.error || 'Your AI connection is unavailable. Check the address and model below.');
  els['connection-summary'].textContent = `${label} · ${model}`;
  els['connection-banner'].hidden = providerAvailable;
  els['connection-banner-text'].textContent = provider?.error || 'Choose the AI that writes your prompts.';
  els['asset-media-help'].textContent = kind === 'ollama' ? `${aiSees === false ? `${model} can’t see pictures or video, so describe those yourself. ` : ''}${mediaHelp}` : `Automatic asset drafting requires Ollama. You can still add and edit cards manually with ${label}. No media files are sent to ${label}.`;
  els['connection-retry'].hidden = providerAvailable;
}

async function loadStatus() {
  if (generating || assetBusy || connectionBusy) return;
  const preserveDraft = savedConnection && connectionIsDirty();
  const initialDraft = JSON.stringify(getConnectionInput());
  connectionBusy = 'status';
  updateActions();
  els['connection-message'].textContent = 'Checking your AI connection…';
  els.connection.dataset.state = 'loading';
  try {
    const status = await requestJson('/api/status?refresh=1', {}, 45000);
    els.version.textContent = `v${status.version || '1.3.0'}`;
    hostingLabel = status.hosting?.label || 'this computer';
    els['hosting-label'].textContent = `Hosted on ${hostingLabel}`;
    els['hosting-label'].title = status.hosting?.host || '';
    savedConnection = status.settings || {
      kind: status.provider?.kind || 'openrouter',
      baseUrl: status.provider?.baseUrl || '',
      model: status.provider?.model || '',
    };
    savedConnectionFingerprint = status.connectionFingerprint || null;
    if (!preserveDraft && initialDraft === JSON.stringify(getConnectionInput())) { setConnectionFields(savedConnection); setModelChoices(status.provider); }
    else connectionChanged();
    updateConnectionHints();
    displayProvider(status.provider);
  } catch (error) {
    providerAvailable = false;
    els.connection.dataset.state = 'error';
    els['connection-message'].textContent = error.message;
    els['connection-retry'].hidden = false;
    els['connection-banner'].hidden = false;
    els['connection-banner-text'].textContent = error.message;
  } finally { connectionBusy = ''; updateActions(); }
}

function connectionChanged() {
  setConnectionResult(connectionIsDirty()
    ? 'Unsaved connection changes. Save connection before formatting your next prompt.'
    : 'Using your saved connection.');
  updateActions();
}

async function changeConnection(action, event) {
  event?.preventDefault();
  if (generating || assetBusy || connectionBusy) return;
  const draft = getConnectionInput();
  const discovering = action === 'test' && draft.kind !== 'openrouter';
  const isOllama = draft.kind === 'ollama';
  const isLocal = ['ollama', 'lmstudio'].includes(draft.kind);
  const label = providerNames[draft.kind];
  if (discovering) {
    if (isLocal && (!draft.baseUrl || !els['connection-url'].reportValidity())) { setConnectionResult(`Enter the ${label} address to load its models.`, true); focusSection(els['connection-url']); return; }
  } else {
    if (!els['connection-form'].reportValidity()) return;
    if (!draft.model) { setConnectionResult('Choose a model or enter its name.', true); focusSection(els['connection-model']); return; }
  }
  connectionBusy = action;
  updateActions();
  setConnectionResult(discovering ? isOllama ? 'Loading installed models from this Ollama node…' : `Loading available models from ${label}…` : action === 'test' ? 'Checking the connection without generating a prompt…' : 'Saving the connection on the app server…');
  try {
    const result = await requestJson(action === 'test' ? '/api/connection/test' : '/api/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(discovering ? { ...draft, model: '' } : draft),
    }, 45000);
    const sameDraft = JSON.stringify(draft) === JSON.stringify(getConnectionInput());
    if (action === 'test' && !sameDraft) return;
    if (action === 'save') {
      // Keep credentials out of persistent identities, including compatibility fallbacks.
      const { apiKey: submittedKey, ...publicDraft } = draft;
      savedConnection = result.settings || publicDraft;
      savedConnectionFingerprint = result.connectionFingerprint || null;
      if (submittedKey && connectionDrafts[draft.kind]?.apiKey === submittedKey
        && credentialInfoKey(connectionDrafts[draft.kind]) === credentialInfoKey(draft)) delete connectionDrafts[draft.kind].apiKey;
      if (typeof savedConnection.hasApiKey === 'boolean') credentialInfo[credentialInfoKey(savedConnection)] = { hasApiKey: savedConnection.hasApiKey, credentialSource: savedConnection.credentialSource };
      if (sameDraft) { setConnectionFields(savedConnection); setModelChoices(result.provider); }
      displayProvider(result.provider);
      if (!sameDraft) { setConnectionResult('Connection saved. Your newer connection edits are still unsaved.'); return; }
      setConnectionResult(result.provider?.available
        ? 'Connection saved and ready. Your brief and result are unchanged.'
        : `Connection saved, but not ready: ${result.provider?.error || 'Check the address and model.'}`, !result.provider?.available);
    } else {
      setModelChoices(result.provider);
      const count = Array.isArray(result.provider?.models) ? result.provider.models.length : 0;
      const modelListed = installedModels.some(name => isOllama ? canonicalModelName(name) === canonicalModelName(draft.model) : name === draft.model);
      setConnectionResult(discovering && count
        ? `${count}${isOllama ? ' installed' : ''} ${count === 1 ? 'model is' : 'models are'} available in the Model dropdown. ${!draft.model ? 'Choose a model, then Save connection to use it.' : modelListed ? connectionIsDirty() ? 'Save connection to use your choice.' : 'Your saved connection is unchanged.' : `Your current model is not in ${isLocal ? 'this node’s' : 'the available'} list. Choose a listed model, then Save connection.`}`
        : discovering ? `${isOllama ? 'No installed local models were returned.' : `No available models were returned by ${label}.`} ${result.provider?.error || (isOllama ? 'Install a model on this Ollama node, then refresh.' : isLocal ? 'Check the LM Studio server, available models, and optional token, then refresh.' : 'Check the API key and account access, then refresh.')} Your saved connection is unchanged.`
        : result.provider?.available
        ? `Connection works.${count ? ` ${count} installed ${count === 1 ? 'model is' : 'models are'} available in the Model field.` : ''} ${connectionIsDirty() ? 'Save connection to use these settings.' : 'Your saved connection is unchanged.'}`
        : `Connection test failed: ${result.provider?.error || 'Check the address and model.'} Your saved connection is unchanged.`, discovering ? !count : !result.provider?.available);
    }
  } catch (error) {
    if (JSON.stringify(draft) === JSON.stringify(getConnectionInput())) {
      if (discovering) setModelChoices(null);
      setConnectionResult(`${error.message} Your brief and result are unchanged.`, true);
    }
  }
  finally { connectionBusy = ''; updateActions(); }
}

function addValidationList(items, className, label, newItems = []) {
  if (!items.length) return;
  const heading = document.createElement('p');
  heading.className = 'validation-list-heading';
  heading.textContent = label;
  const list = document.createElement('ul');
  list.className = className;
  list.setAttribute('aria-label', label);
  for (const item of items) {
    const li = document.createElement('li');
    const message = typeof item === 'string' ? item : (item.message || JSON.stringify(item));
    li.textContent = newItems.includes(item) ? `New: ${message}` : message;
    list.append(li);
  }
  els['validation-details'].append(heading, list);
}

function addReviewReminders(notes) {
  if (!notes.length) return;
  const details = document.createElement('details');
  details.className = 'validation-review';
  details.open = false;
  const summary = document.createElement('summary');
  summary.textContent = `Review reminders (${notes.length})`;
  summary.setAttribute('aria-describedby', 'validation-review-help');
  const explanation = document.createElement('p');
  explanation.id = 'validation-review-help';
  explanation.textContent = 'These are limits of text checks, not detected errors; no manual fix is required just to clear them.';
  const list = document.createElement('ul');
  list.className = 'validation-review-notes';
  list.setAttribute('aria-label', 'Review reminders');
  for (const note of notes) {
    const item = document.createElement('li');
    item.textContent = note;
    list.append(item);
  }
  details.append(summary, explanation, list);
  els['validation-details'].append(details);
}

function clearRepairSummary() {
  els['validation-repair-summary'].textContent = '';
  els['validation-repair-summary'].hidden = true;
}

function displayValidation(validation, repairUpdate = null) {
  clearRepairSummary();
  const errors = Array.isArray(validation?.errors) ? validation.errors : [];
  const warnings = Array.isArray(validation?.warnings) ? validation.warnings : [];
  const reviewNotes = Array.isArray(validation?.reviewNotes) ? [...new Set(validation.reviewNotes.filter(note => typeof note === 'string' && note.trim()))] : [];
  const validResponse = validation && Array.isArray(validation.errors) && Array.isArray(validation.warnings);
  lastValidation = validResponse ? validation : null;
  validationRevision = validResponse ? revision : -1;
  if (validResponse) { clearTimeout(checkTimer); checkDue = false; }
  resultNeedsCheck = !validResponse;
  els['validation-details'].replaceChildren();
  if (!validResponse) {
    els['validation-box'].dataset.state = 'warning';
    els['validation-title'].textContent = 'Format check unavailable';
    els['validation-icon'].textContent = '○';
    els['validation-description'].textContent = 'Your prompt is available. Use Check format to try the structural check again.';
    return;
  }
  els['validation-box'].dataset.state = errors.length ? 'error' : warnings.length ? 'warning' : 'valid';
  els['validation-title'].textContent = errors.length ? 'Review the format' : warnings.length ? 'Format checked · warnings found' : 'Structural checks passed';
  els['validation-icon'].textContent = errors.length ? '!' : warnings.length ? '○' : '✓';
  els['validation-description'].textContent = errors.length
    ? `${errors.length} ${errors.length === 1 ? 'issue needs' : 'issues need'} attention. ${(resultCreativity ?? els.creativity.value) === 'literal' ? 'Check these against your source. AI repair is disabled for Verbatim output.' : 'Edit the result or ask AI to fix it below.'}`
    : warnings.length ? `${warnings.length} ${warnings.length === 1 ? 'warning needs' : 'warnings need'} review. See the detected warnings below.`
      : `No format errors or warnings were found. ${reviewNotes.length ? 'Review reminders below explain what text checks cannot verify.' : 'Review the result before sending it to H3.'}`;
  const previousErrors = Array.isArray(repairUpdate?.previousValidation?.errors) ? repairUpdate.previousValidation.errors : [];
  const introduced = repairUpdate?.outcome === 'accepted' ? errors.filter(error => !previousErrors.includes(error)) : [];
  addValidationList(errors, 'validation-errors', 'Format errors', introduced);
  addValidationList(warnings, 'validation-warnings', 'Detected warnings');
  addReviewReminders(reviewNotes);
  if (repairUpdate) {
    const remaining = errors.length;
    const remainingText = remaining ? `${remaining} format ${remaining === 1 ? 'issue remains' : 'issues remain'}` : 'No format issues remain';
    const fixed = previousErrors.filter(error => !errors.includes(error)).length;
    const summary = repairUpdate.outcome === 'accepted'
      ? `${repairUpdate.automatic ? 'Format fixes applied automatically.' : repairUpdate.partial ? 'AI fixes applied where they improved the script.' : 'AI fix applied.'} ${fixed ? `${fixed} format ${fixed === 1 ? 'issue fixed' : 'issues fixed'}. ` : ''}${introduced.length ? `${introduced.length} new format ${introduced.length === 1 ? 'issue' : 'issues'}. ` : ''}${remainingText}. Issue list updated.`
      : repairUpdate.outcome === 'regression'
        ? `AI fix not applied. The current script was kept. ${remainingText}. Issue list updated.`
        : repairUpdate.outcome === 'undo'
          ? `AI fix undone. Original issue list restored. ${remainingText}.`
          : `AI returned the same script. ${remainingText}. Issue list updated.`;
    els['validation-repair-summary'].textContent = summary;
    els['validation-repair-summary'].dataset.outcome = repairUpdate.outcome;
    els['validation-repair-summary'].hidden = false;
  }
}

async function generate(event) {
  event?.preventDefault();
  if (generating || projectBusy || assetBusy || connectionBusy || connectionIsDirty() || !providerAvailable) return;
  if (!els['rewrite-form'].reportValidity()) return;
  if (!els.prompt.value.trim()) { showError('Describe your video first.'); focusSection(els.prompt); return; }
  const assetErrors = assetProblems();
  if (assetErrors.length) {
    showError(assetErrors.join(' '));
    focusSection(els['asset-add']);
    return;
  }
  clearError();
  cancelExampleReplacement();
  generating = true;
  repairUndo = null;
  repairEditRequested = false;
  els['repair-status'].textContent = '';
  clearRepairSummary();
  void notificationSounds.unlock();
  revision += 1;
  updateActions();
  const usesLocalProvider = ['ollama', 'lmstudio'].includes(savedConnection?.kind);
  const submitted = getInput();
  const usesExpansion = submitted.creativity === 'fluff';
  const submittedFrames = submitted.frames ? frameSnapshot() : null;
  const mayRepairStoryboard = (submitted.outputFormat === 'storyboard' || submittedFrames) && submitted.creativity !== 'literal';
  startGenerationProgress(submitted);
  let refreshConnection = false;
  announce(usesExpansion
    ? `Expanding your idea, then writing it. Both AI passes can take up to ${usesLocalProvider ? '30' : 'five'} minutes.`
    : submitted.creativity === 'literal'
      ? `Planning H3 fields and timing while keeping your source wording. This can take up to ${usesLocalProvider ? '30' : 'two'} minutes.`
      : usesLocalProvider ? `Shaping your prompt with ${providerNames[savedConnection.kind]}. Loading the model and rewriting can take up to 30 minutes.`
        : mayRepairStoryboard ? 'Planning your storyboard. Generation and any automatic formatting correction can take up to five minutes.' : 'Shaping your prompt. This can take up to two minutes.');
  try {
    const result = await requestJson('/api/rewrite', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify({ ...submitted, connectionFingerprint: savedConnectionFingerprint }),
    }, usesLocalProvider ? LOCAL_GENERATION_TIMEOUT_MS + 10000 : usesExpansion || mayRepairStoryboard ? 310000 : 130000, updateGenerationProgress);
    if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('No prompt was returned. Your previous result is unchanged.');
    const parts = result.storyboardInputs;
    if (submitted.outputFormat === 'storyboard' && (!parts || typeof parts.shared_continuity !== 'string' || typeof parts.script !== 'string' || !parts.script.trim())) {
      throw new Error('Separate storyboard inputs were not returned. Your previous result is unchanged.');
    }
    resultHistory.settle();
    els.output.value = submitted.outputFormat === 'storyboard' ? parts.script : result.text;
    els['shared-continuity-output'].value = submitted.outputFormat === 'storyboard' ? parts.shared_continuity : '';
    clearTimeout(copyTimer); clearTimeout(sharedCopyTimer);
    els['copy-shared-label'].textContent = 'Copy';
    resultOutputFormat = submitted.outputFormat;
    resultMode = submitted.mode;
    resultDuration = submitted.outputFormat === 'h3' ? submitted.duration : null;
    resultTiming = submitted.timing;
    resultCreativity = submitted.creativity;
    resultStoryboardSettings = submitted.storyboard || null;
    resultFrames = submittedFrames; resultFrameUse = submitted.frameUse ?? 'exact';
    resultNeedsCheck = false;
    markProjectChanged();
    els['storyboard-report'].textContent = typeof result.storyboardReport === 'string' ? result.storyboardReport : '';
    els['storyboard-report-section'].hidden = !els['storyboard-report'].textContent.trim();
    displayValidation(result.validation);
    resultHistory.record('Generated');
    modelOutput.forgetEdits();
    if (submitted.target) modelOutput.select(submitted.target); else modelOutput.refresh();
    timelineEditor.refresh();
    updateStoryboardPresentation();
    updateCounts();
    revealSection(els.output);
    const readyMessage = submitted.outputFormat === 'storyboard' ? 'Your storyboard is ready' : 'Your prompt is ready';
    announce(result.formatRepair?.applied ? `${readyMessage}. Storyboard formatting was fixed automatically; review the result.`
      : result.subjectRepair?.applied ? `${readyMessage}. Subject IDs and reference lists were fixed automatically; review the result.`
      : result.repair?.applied ? `${readyMessage}. One automatic format correction was applied; review, edit, and copy the result.` : `${readyMessage} to review, edit, and copy.`);
    finishGenerationProgress(null, result);
    notificationSounds.play('completion');
  } catch (error) {
    finishGenerationProgress(error);
    refreshConnection = error.code === 'connection_changed';
    showError(error.message);
    announce('Your brief and previous result have been kept.');
    notificationSounds.play('error');
  } finally {
    generating = false; updateActions();
    if (refreshConnection) await loadStatus();
  }
}

// The output can belong to a different format/plan than the next generation.
function getResultInput() {
  const input = getInput();
  delete input.target;
  input.outputFormat = hasStoryboardOutput() ? 'storyboard' : 'h3';
  input.mode = hasStoryboardOutput() ? 'reference' : resultMode || input.mode;
  input.timing = hasStoryboardOutput() ? 'cued' : resultTiming || els.timing.value || 'cued';
  input.creativity = resultCreativity ?? els.creativity.value;
  if (input.creativity === 'literal') input.timing = 'cued';
  input.rewriteInstructions = input.creativity === 'literal' ? '' : els['rewrite-instructions'].value;
  input.duration = resultDuration ?? input.duration;
  // A result keeps the storyboard it was made with, whatever the brief says by now.
  const references = assets.filter(asset => !asset.frame || !resultFrames && asset.description.trim());
  // A card that is still empty does not stand in the way of checking a script.
  input.assets = input.mode === 't2v' ? [] : references.map(({ id, type, description }) => ({ id, type, description: description.trim() ? description : 'Not described yet.' }));
  delete input.frames; delete input.frameUse;
  if (resultFrames) Object.assign(input, { mode: 'reference', frameUse: resultFrameUse,
    frames: resultFrames.filter(frame => hasStoryboardOutput() || frame.start <= input.duration).map(({ start, cut, description }) => ({ start, cut, description })) });
  input.referenceNotes = input.mode === 't2v' ? '' : els['reference-notes'].value;
  if (hasStoryboardOutput()) input.storyboard = resultStoryboardSettings || getStoryboardSettings();
  else delete input.storyboard;
  return input;
}

function resultSnapshot() {
  return {
    text: els.output.value, shared: els['shared-continuity-output'].value,
    report: els['storyboard-report'].textContent, validation: lastValidation,
    outputFormat: resultOutputFormat, mode: resultMode, duration: resultDuration,
    timing: resultTiming, creativity: resultCreativity, storyboard: resultStoryboardSettings ? { ...resultStoryboardSettings } : null,
    frames: resultFrames, frameUse: resultFrameUse,
  };
}

async function repairIssues() {
  if (els['repair-button'].disabled || generating || validating || projectBusy || assetBusy || connectionBusy || connectionIsDirty() || !providerAvailable || validationRevision !== revision || !lastValidation) return;
  if ((resultCreativity ?? els.creativity.value) === 'literal') return;
  const editingOnly = !lastValidation.errors.length && !lastValidation.warnings.length;
  if (editingOnly && (!repairEditRequested || !els['repair-guidance'].value.trim())) return;
  const previous = resultSnapshot();
  const submitted = getResultInput();
  const checkedRevision = revision;
  const connectionFingerprint = savedConnectionFingerprint;
  const repairGuidance = els['repair-guidance'].value;
  const stale = () => checkedRevision !== revision || els.output.value !== previous.text || els['shared-continuity-output'].value !== previous.shared || JSON.stringify(getResultInput()) !== JSON.stringify(submitted) || savedConnectionFingerprint !== connectionFingerprint;
  clearError();
  cancelExampleReplacement();
  cancelProjectReplacement();
  repairing = true;
  generating = true;
  clearRepairSummary();
  void notificationSounds.unlock();
  const usesLocalProvider = ['ollama', 'lmstudio'].includes(savedConnection?.kind);
  els['repair-status'].textContent = `${editingOnly
    ? 'AI is applying your requested adjustment. Your existing draft is kept until the edit is ready.'
    : 'AI is checking the current result and fixing issues. Your existing draft is kept until the fix is ready.'}${submitted.outputFormat === 'storyboard'
    ? ` A long storyboard is fixed one part at a time and can take up to ${usesLocalProvider ? '30' : 'ten'} minutes.` : ''}`;
  updateActions();
  let refreshConnection = false;
  try {
    // The server reports each part as it starts. Its time limit covers every
    // model request of this fix, so allow the same window before giving up.
    const result = await requestJson('/api/repair', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ ...submitted, connectionFingerprint, repairGuidance, ...(submitted.outputFormat === 'storyboard'
        ? { storyboardInputs: { shared_continuity: previous.shared, script: previous.text } }
        : { text: previous.text }) }),
    }, usesLocalProvider ? LOCAL_GENERATION_TIMEOUT_MS + 10000 : 610000,
    event => { if (!stale()) els['repair-status'].textContent = `${event.label}. ${event.detail}`; });
    if (stale()) {
      els['repair-status'].textContent = 'Your draft changed while AI was working. The returned fix was not applied. Check the current result again.';
      return;
    }
    const repair = result.repair;
    if (!repair || typeof repair.accepted !== 'boolean' || typeof repair.changed !== 'boolean' || !['accepted', 'unchanged', 'regression'].includes(repair.reason) || !Array.isArray(result.validation?.errors) || !Array.isArray(result.validation?.warnings)) {
      throw new Error('AI returned an incomplete fix. Your previous result is unchanged.');
    }
    const previousValidation = Array.isArray(result.previousValidation?.errors) ? result.previousValidation : previous.validation;
    // Parts the model could not fix are left as they were; say which and why.
    const leftAlone = (Array.isArray(repair.notes) ? repair.notes : []).filter(note => typeof note === 'string' && note.trim()).slice(0, 12).map(note => ` ${note.trim()}`).join('');
    if (!repair.accepted || !repair.changed) {
      displayValidation(result.validation, { outcome: repair.reason, previousValidation });
      updateStoryboardPresentation();
      els['repair-status'].textContent = `${repair.reason === 'unchanged'
        ? 'AI returned the same result. Your draft is unchanged; add guidance or edit it yourself.'
        : 'AI could not apply a useful fix. Your draft is unchanged; add guidance or edit the remaining issues yourself.'}${leftAlone}`;
      announce(els['validation-repair-summary'].textContent);
      notificationSounds.play('repair');
      return;
    }
    const parts = result.storyboardInputs;
    if (typeof result.text !== 'string' || !result.text.trim() || result.text.length > 80000 || (submitted.outputFormat === 'storyboard' && (!parts || typeof parts.shared_continuity !== 'string' || typeof parts.script !== 'string' || !parts.script.trim() || parts.script.length + parts.shared_continuity.length > 80000))) {
      throw new Error('AI returned an incomplete fix. Your previous result is unchanged.');
    }
    resultHistory.settle();
    els.output.value = submitted.outputFormat === 'storyboard' ? parts.script : result.text;
    els['shared-continuity-output'].value = submitted.outputFormat === 'storyboard' ? parts.shared_continuity : '';
    if (els.output.value === previous.text && els['shared-continuity-output'].value === previous.shared) {
      displayValidation(result.validation, { outcome: 'unchanged', previousValidation });
      updateStoryboardPresentation();
      els['repair-status'].textContent = 'AI returned the same result. Your draft is unchanged; add guidance or edit it yourself.';
      announce(els['validation-repair-summary'].textContent);
      notificationSounds.play('repair');
      return;
    }
    repairUndo = previous;
    clearTimeout(copyTimer); clearTimeout(sharedCopyTimer);
    els['copy-shared-label'].textContent = 'Copy';
    resultOutputFormat = submitted.outputFormat;
    resultMode = submitted.mode;
    resultDuration = submitted.outputFormat === 'h3' ? submitted.duration : null;
    resultTiming = submitted.timing;
    resultCreativity = submitted.creativity;
    resultStoryboardSettings = submitted.storyboard || null;
    els['storyboard-report'].textContent = typeof result.storyboardReport === 'string' ? result.storyboardReport : previous.report;
    els['storyboard-report-section'].hidden = !els['storyboard-report'].textContent.trim();
    revision += 1;
    markProjectChanged();
    displayValidation(result.validation, { outcome: 'accepted', previousValidation, partial: repair.partial === true, automatic: repair.automatic === true });
    resultHistory.record(editingOnly ? 'AI edit' : 'AI fix');
    modelOutput.refresh(); timelineEditor.refresh();
    revealSection(els.output);
    updateStoryboardPresentation();
    updateCounts();
    const remaining = result.validation.errors.length;
    els['repair-status'].textContent = `${els['validation-repair-summary'].textContent}${leftAlone} Review ${remaining ? 'the remaining issues and' : 'the creative intent and any'} notes. You can undo this fix.`;
    announce(els['repair-status'].textContent);
    notificationSounds.play('repair');
  } catch (error) {
    refreshConnection = error.code === 'connection_changed';
    if (!stale()) {
      els['repair-status'].textContent = 'The fix could not be applied. Your draft and guidance have been kept.';
      showError(error.message);
      notificationSounds.play('error');
    }
  } finally {
    repairing = false;
    generating = false;
    updateActions();
    if (refreshConnection) await loadStatus();
  }
}

function undoRepair() {
  if (!repairUndo || generating || validating || projectBusy || assetBusy || connectionBusy) return;
  const previous = repairUndo;
  resultHistory.settle();
  showResult(previous);
  resultHistory.record('AI fix undone');
  displayValidation(previous.validation, { outcome: 'undo' });
  updateStoryboardPresentation();
  els['repair-status'].textContent = 'AI fix undone. Your previous result has been restored.';
  clearError();
  updateCounts();
  announce(els['repair-status'].textContent);
}

// Put an earlier version of the result back, with the settings it was made with.
function showResult(previous, message) {
  repairUndo = null;
  clearTimeout(copyTimer); clearTimeout(sharedCopyTimer);
  els['copy-shared-label'].textContent = 'Copy';
  els.output.value = previous.text;
  els['shared-continuity-output'].value = previous.shared;
  els['storyboard-report'].textContent = previous.report;
  els['storyboard-report-section'].hidden = !previous.report.trim();
  resultOutputFormat = previous.outputFormat;
  resultMode = previous.mode;
  resultDuration = previous.duration;
  resultTiming = previous.timing;
  resultCreativity = previous.creativity ?? null;
  resultStoryboardSettings = previous.storyboard ? { ...previous.storyboard } : null;
  resultFrames = previous.frames ?? null; resultFrameUse = previous.frameUse ?? 'exact';
  revision += 1;
  markProjectChanged();
  modelOutput.refresh(); timelineEditor.refresh(message);
}

function resultIsBusy() { return generating || validating || Boolean(projectBusy) || Boolean(assetBusy) || Boolean(connectionBusy); }

// Undo, redo and the list of versions all end here.
function stepResult(entry, message) {
  if (!entry) return;
  repairEditRequested = false;
  els['repair-status'].textContent = '';
  showResult(entry.state, message);
  displayValidation(entry.state.validation);
  if (!entry.state.validation) scheduleCheck();
  updateStoryboardPresentation();
  clearError(); updateCounts(); showVersions(false);
  if (!timelineEditor.isOpen) announce(message);
}

function undoResult() {
  if (resultIsBusy()) return;
  resultHistory.settle();
  const undone = resultHistory.current;
  stepResult(resultHistory.undo(), `Undone: ${undone?.label}.`);
}

function redoResult() {
  if (resultIsBusy()) return;
  const entry = resultHistory.redo();
  stepResult(entry, `Redone: ${entry?.label}.`);
}

function openVersion(id) {
  if (resultIsBusy()) return;
  const entry = resultHistory.open(id);
  stepResult(entry, `Showing “${entry?.label}” from ${entry && clockTime(entry.at)}.`);
}

const clockTime = time => new Date(time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function showVersions(open = els['result-versions'].hidden) {
  const list = els['result-versions'];
  list.hidden = !open;
  els['result-versions-button'].setAttribute('aria-expanded', String(open));
  list.replaceChildren();
  if (!open) return;
  resultHistory.settle();
  for (const entry of resultHistory.list()) {
    const button = document.createElement('button'), label = document.createElement('span'), detail = document.createElement('span');
    button.type = 'button'; button.className = 'version'; button.setAttribute('aria-current', String(entry.current));
    label.textContent = entry.label;
    detail.className = 'version-detail';
    detail.textContent = `${clockTime(entry.at)} · ${entry.state.text.trim().split(/\s+/u).length.toLocaleString()} words`;
    button.append(label, detail);
    button.addEventListener('click', () => { if (entry.current) showVersions(false); else openVersion(entry.id); els['result-versions-button'].focus(); });
    list.append(button);
  }
  updateActions();
}

// Check again by itself once the typing or timing has settled for a moment.
// A check that comes due while something else is running waits for it to end.
function scheduleCheck() {
  clearTimeout(checkTimer);
  checkDue = false;
  if (els.output.value.trim()) checkTimer = setTimeout(() => {
    if (validationRevision === revision) return;
    if (resultIsBusy()) checkDue = true; else validate({ quiet: true });
  }, 900);
}

async function validate({ quiet = false } = {}) {
  if (generating || projectBusy || assetBusy || validating || !els.output.value.trim()) return;
  clearTimeout(checkTimer);
  const checkedRevision = revision;
  if (!quiet) {
    clearError();
    clearRepairSummary();
    validating = true;
    updateActions();
  }
  try {
    const input = getResultInput();
    const result = await requestJson('/api/validate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, ...(hasStoryboardOutput()
        ? { storyboardInputs: { shared_continuity: els['shared-continuity-output'].value, script: els.output.value } }
        : { text: els.output.value }) }),
    }, 15000);
    if (checkedRevision === revision) {
      displayValidation(result.validation || result);
      updateStoryboardPresentation();
      if (!quiet) announce(`${els['validation-title'].textContent}. ${els['validation-description'].textContent}`);
    }
  } catch (error) {
    if (checkedRevision === revision) {
      if (quiet) { els['validation-title'].textContent = 'Not checked'; els['validation-description'].textContent = `The check could not run. ${error.message}`; }
      else showError(error.message);
    }
  }
  finally { if (!quiet) validating = false; updateActions(); }
}

// Pictures, video and audio become references, wherever they are dropped or pasted.
function addMediaFiles(files) {
  if (els.mode.value === 't2v') { els.mode.value = 'reference'; updateMode(); }
  revealSection(els[isFrames() ? 'frame-list' : 'asset-list']);
  return importAssetFiles(files, null, { frames: isFrames() });
}

const isTextFile = file => /\.(txt|md)$/i.test(file.name);

async function importFile(file) {
  if (!file || generating || projectBusy) return;
  clearError();
  if (!isTextFile(file)) { showError('Choose a .txt or .md file. Pictures, video and audio go under References.'); return; }
  if (file.size > 65536) { showError('That file is too large. Use a text file smaller than 64 KB.'); return; }
  const importRevision = revision;
  try {
    const text = await file.text();
    if (generating || projectBusy || importRevision !== revision) { announce('The draft changed while the file was reading. Drop it again to replace the current brief.'); return; }
    if (!text.trim()) throw new Error('That file is empty. Choose a file containing a video prompt.');
    if (text.length > els.prompt.maxLength) throw new Error(`The prompt is too long. Keep it under ${els.prompt.maxLength.toLocaleString()} characters.`);
    if (text.includes('\u0000')) throw new Error('That file does not look like plain text. Save it as a UTF-8 .txt or .md file.');
    els.prompt.value = text.replace(/^\uFEFF/, '');
    markChanged();
    announce(`Loaded ${file.name}. Your result has not been changed.`);
    focusSection(els.prompt);
  } catch (error) { showError(error.message || 'Could not read that file. Try a UTF-8 text file.'); }
}

els['rewrite-form'].addEventListener('submit', generate);
els['connection-retry'].addEventListener('click', loadStatus);
els['connection-form'].addEventListener('submit', (event) => changeConnection('save', event));
els['connection-test'].addEventListener('click', () => changeConnection('test'));
els['connection-kind'].addEventListener('change', () => {
  connectionDrafts[connectionKind] = {
    kind: connectionKind,
    baseUrl: ['ollama', 'lmstudio'].includes(connectionKind) ? els['connection-url'].value.trim() : '',
    model: els['connection-model'].value.trim(),
    ...(['openai', 'anthropic', 'openrouter', 'lmstudio'].includes(connectionKind) && els['connection-key'].value.trim()
      ? { apiKey: els['connection-key'].value.trim() } : {}),
  };
  setConnectionFields(connectionDrafts[els['connection-kind'].value]);
  setModelChoices(null);
  connectionChanged();
});
els['connection-url'].addEventListener('input', () => {
  const kind = els['connection-kind'].value;
  const nextAddress = normalizedConnectionAddress(kind, els['connection-url'].value);
  // A manually entered node token must not follow edits to a different LAN address.
  if (kind === 'lmstudio' && nextAddress !== connectionAddress) els['connection-key'].value = '';
  connectionAddress = nextAddress;
  setModelChoices(null); updateConnectionHints(); connectionChanged();
});
els['connection-key'].addEventListener('input', () => { setModelChoices(null); connectionChanged(); });
els['connection-model'].addEventListener('input', () => { manualModelEntry = true; connectionChanged(); });
els['connection-model-select'].addEventListener('change', () => {
  if (generating || assetBusy || connectionBusy) return;
  const model = els['connection-model-select'].value;
  manualModelEntry = !model;
  if (model) els['connection-model'].value = model;
  updateModelPicker();
  connectionChanged();
  if (manualModelEntry) focusSection(els['connection-model']);
});
els['asset-files-add'].addEventListener('click', () => { if (!els['asset-files-add'].disabled) els['asset-files-input'].click(); });
els['video-summary-add'].addEventListener('click', () => { if (!els['video-summary-add'].disabled) els['video-summary-input'].click(); });
els['video-summary-input'].addEventListener('change', () => {
  const file = els['video-summary-input'].files?.[0];
  els['video-summary-input'].value = '';
  return summarizeVideoFile(file);
});
els['video-summary-use'].addEventListener('click', useVideoSummary);
els['video-summary-dismiss'].addEventListener('click', () => {
  if (generating || projectBusy || assetBusy || connectionBusy) return;
  clearVideoSummary(); clearVideoCharacters(); updateActions();
  els['video-summary-status'].textContent = 'Summary dismissed. Your brief was kept.';
});
els['voice-suggestions-add'].addEventListener('click', addSuggestedVideoCharacters);
els['voice-suggestions-dismiss'].addEventListener('click', () => {
  if (generating || projectBusy || assetBusy || connectionBusy) return;
  clearVideoCharacters(); updateActions();
});
els['asset-files-input'].addEventListener('change', () => {
  const files = Array.from(els['asset-files-input'].files || []);
  els['asset-files-input'].value = '';
  return importAssetFiles(files);
});
els['asset-suggest'].addEventListener('click', suggestAssets);
els['frames-add'].addEventListener('click', () => { if (!els['frames-add'].disabled) els['frames-input'].click(); });
els['frames-input'].addEventListener('change', () => {
  const files = Array.from(els['frames-input'].files || []);
  els['frames-input'].value = '';
  return importAssetFiles(files, null, { frames: true });
});
for (const [id, list] of [['frames-describe', frameAssets], ['assets-describe', referenceAssets]]) els[id].addEventListener('click', () => {
  if (els[id].disabled || !undescribed(list()).length) return;
  clearError();
  return describeWithAI(undescribed(list()), notice => { renderAssets(); updateActions(); const place = els[id === 'frames-describe' ? 'frames-status' : 'asset-notice']; if (!place.dataset.state) place.textContent = notice; });
});
els['frames-even'].addEventListener('click', () => {
  if (generating) return;
  assets = assets.map(asset => asset.frame ? { ...asset, frame: { ...asset.frame, start: '' } } : asset);
  renderFrames(); markChanged();
});
els['frame-use'].addEventListener('change', () => { renderAssets(); markChanged(); });
els['frames-from-references'].addEventListener('click', usePicturesAsFrames);
els['pictures-to-frames'].addEventListener('click', usePicturesAsFrames);
els['asset-suggestions-apply'].addEventListener('click', () => applySuggestions());
els['asset-suggestions-dismiss'].addEventListener('click', () => { if (projectBusy) return; suggestedAssets = []; renderSuggestions(); markProjectChanged(); });
els['asset-add'].addEventListener('click', () => {
  if (generating || projectBusy || assets.length >= MAX_ASSETS) return;
  const id = nextAssetId();
  const asset = { id, type: els['asset-new-type'].value, description: '' };
  applyAssetChange([...assets, asset], 'Asset added. Describe it and the role it should play.', id);
});
els['asset-review-confirm'].addEventListener('click', () => {
  if (generating) return;
  assetReviewRequired = false;
  assetReviewChanges.clear();
  els['asset-review'].hidden = true;
  els['asset-notice'].textContent = 'Reference numbers reviewed. Your wording has been kept.';
  markProjectChanged();
  updateActions();
});
els.mode.addEventListener('change', () => { updateMode(); markChanged(); });
els['output-format'].addEventListener('change', changeOutputFormat);
els.timing.addEventListener('change', markChanged);
for (const id of ['duration', 'seconds-per-chunk', 'chunk-count']) els[id].addEventListener('input', () => { updateTarget(); renderFrames(); markChanged(); });
for (const id of ['prompt', 'rewrite-instructions', 'reference-notes', 'creativity', 'audio', 'music', 'exact-text', 'output', 'shared-continuity-output']) {
  els[id].addEventListener('input', markChanged);
}
els['validate-button'].addEventListener('click', () => validate());
els['repair-edit-toggle'].addEventListener('click', () => {
  if (els['repair-edit-toggle'].hidden || els['repair-edit-toggle'].disabled) return;
  repairEditRequested = true;
  updateActions();
  focusSection(els['repair-guidance']);
});
els['repair-guidance'].addEventListener('input', updateActions);
els['repair-button'].addEventListener('click', repairIssues);
els['repair-undo'].addEventListener('click', undoRepair);
els['import-button'].addEventListener('click', () => els['file-input'].click());
els['file-input'].addEventListener('change', () => { const file = els['file-input'].files?.[0]; els['file-input'].value = ''; importFile(file); });
function exampleDraftSnapshot() {
  return JSON.stringify([els['output-format'].value, els.timing.value, els.mode.value, els.prompt.value, els['rewrite-instructions'].value, els['reference-notes'].value, els['exact-text'].value, assets]);
}

function cancelExampleReplacement() {
  pendingExample = null;
  pendingChoice = null;
  els['example-confirmation'].hidden = true;
  els['example-label'].textContent = 'Try an example';
  els['example-button'].setAttribute('aria-expanded', 'false');
}

els['example-cancel'].addEventListener('click', () => {
  cancelExampleReplacement();
  announce('Example replacement cancelled. Your brief and result are unchanged.');
  focusSection(els['example-button']);
});

els['example-button'].addEventListener('click', () => {
  loadExample(pendingChoice);
});

// Without a choice of its own, the example fits the selected starting point.
function loadExample(choice = null) {
  if (generating || assetBusy) return;
  const draft = exampleDraftSnapshot();
  if ((els.prompt.value.trim() || els['reference-notes'].value.trim() || els['exact-text'].value.trim() || assets.length) && pendingExample !== draft) {
    pendingExample = draft;
    pendingChoice = choice;
    revealSection(els['example-button']);
    els['example-confirmation'].hidden = false;
    els['example-label'].textContent = 'Replace with example';
    els['example-button'].setAttribute('aria-expanded', 'true');
    announce('Choose Replace with example to replace your brief, reference assets, and exact-text list, or Cancel to keep them. Your existing result will be kept.');
    return;
  }
  cancelExampleReplacement();
  if (choice) {
    if (isStoryboard()) { els['output-format'].value = 'h3'; els['target-model'].value = 'h3'; changeOutputFormat(); }
    els.mode.value = choice.mode; els.duration.value = choice.duration;
    updateMode();
  }
  const mode = modes[els.mode.value];
  els.prompt.value = choice?.prompt ?? mode.example;
  loadExampleAssets(mode.references, mode.frames);
  els['exact-text'].value = '';
  clearError();
  markChanged();
  announce('Example loaded. Change anything you like, then generate.');
  focusSection(els.prompt);
}

const examples = [
  { title: 'A robot waters a plant', detail: 'From words · 5 seconds', mode: 't2v', duration: '5' },
  { title: 'Two people talk at a lighthouse', detail: 'Dialogue and a cut · 10 seconds', mode: 't2v', duration: '10', prompt: 'Night, heavy rain. Mira, a small girl in a red raincoat, knocks on the door of a dark lighthouse and calls out: "Hello? Your light has gone out." The door opens and Captain Hale, an old keeper with a grey beard, lifts his lantern. Cut to a close-up of Hale, who says warmly: "Then we had better climb, little one." Cinematic, warm lantern light against cold blue rain. Rain and distant waves, no music.' },
  { title: 'A paper boat drifts', detail: 'From a first frame · 5 seconds', mode: 'i2v', duration: '5' },
  { title: 'A brass flower opens', detail: 'From a first and last frame · 5 seconds', mode: 'fl2v', duration: '5' },
  { title: 'A robot finds a kite', detail: 'From a storyboard · 16 seconds', mode: 'frames', duration: '16' },
  { title: 'A courier looks up', detail: 'From reference pictures · 8 seconds', mode: 'reference', duration: '8' },
];
els['result-examples'].replaceChildren(...examples.map(example => {
  const button = document.createElement('button'), title = document.createElement('strong'), detail = document.createElement('span');
  button.type = 'button'; button.className = 'example'; title.textContent = example.title; detail.textContent = example.detail;
  button.append(title, detail);
  button.addEventListener('click', () => loadExample(example));
  return button;
}));

els['drop-area'].addEventListener('dragenter', (event) => {
  event.preventDefault();
  if (generating) return;
  dragDepth += 1;
  els['drop-area'].classList.add('drag-active');
});
els['drop-area'].addEventListener('dragover', (event) => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = generating ? 'none' : 'copy'; });
els['drop-area'].addEventListener('dragleave', (event) => {
  event.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) els['drop-area'].classList.remove('drag-active');
});
els['drop-area'].addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  els['drop-area'].classList.remove('drag-active');
  if (generating) return;
  const files = Array.from(event.dataTransfer?.files || []);
  if (files.length && files.every(file => !isTextFile(file))) { addMediaFiles(files); return; }
  if (files.length > 1) { showError('Drop one text file, or any number of pictures, videos and sounds.'); return; }
  if (files.length) { importFile(files[0]); return; }
  const text = event.dataTransfer?.getData('text/plain');
  if (text) {
    if (text.length > els.prompt.maxLength) { showError(`Keep your prompt under ${els.prompt.maxLength.toLocaleString()} characters.`); return; }
    clearError(); els.prompt.value = text; markChanged(); announce('Dropped text loaded into your brief.');
  }
});
// Prevent dropped files outside the brief from navigating away and losing the draft.
document.addEventListener('dragover', (event) => {
  if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
});
document.addEventListener('drop', (event) => {
  if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault();
});

async function copyResult(shared = false) {
  const other = !shared && modelOutput.model !== 'h3';
  const output = shared ? els['shared-continuity-output'] : other ? els['model-output'] : els.output;
  const label = shared ? els['copy-shared-label'] : els['copy-label'];
  const name = shared ? 'Shared continuity' : other ? `Prompt for ${modelOutput.name}` : hasStoryboardOutput() ? 'Script' : 'Prompt';
  const defaultLabel = shared ? 'Copy' : copyLabel(), text = other ? modelOutput.text : output.value;
  if (generating || !text.trim()) return;
  clearError();
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch { /* LAN HTTP may not allow the modern clipboard API. Try selection-based copying below. */ }
  if (!copied) {
    // The text on screen may be hidden behind the timeline, so copy from a box of its own.
    const box = document.createElement('textarea');
    box.value = text; box.className = 'sr-only'; box.setAttribute('readonly', '');
    document.body.append(box); box.select();
    try { copied = document.execCommand('copy'); } catch { copied = false; }
    box.remove();
  }
  if (copied) {
    label.textContent = 'Copied';
    announce(`${name} copied to your clipboard.`);
    if (shared) {
      clearTimeout(sharedCopyTimer);
      sharedCopyTimer = setTimeout(() => { label.textContent = defaultLabel; }, 2200);
    } else {
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => { label.textContent = defaultLabel; }, 2200);
    }
  } else {
    timelineEditor.close(); focusSection(output); output.select();
    showError(`The browser blocked copying. Your ${name.charAt(0).toLowerCase()}${name.slice(1)} is selected, so press Ctrl+C or use your device’s Copy command.`);
  }
}
els['copy-button'].addEventListener('click', () => copyResult());
els['copy-shared-button'].addEventListener('click', () => copyResult(true));

function downloadResult(shared = false) {
  const other = !shared && modelOutput.model !== 'h3', text = shared ? els['shared-continuity-output'].value : other ? modelOutput.text : els.output.value;
  if (generating || !text.trim()) return;
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const date = new Date();
  const localDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  link.href = url;
  link.download = `prompt-studio-${shared ? 'shared-continuity' : other ? `${modelOutput.model}${modelOutput.clip ? `-clip-${modelOutput.clip}` : ''}` : hasStoryboardOutput() ? 'script' : resultMode || els.mode.value}-${localDate}.txt`;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce(`Saved ${link.download} to your downloads.`);
}
els['download-button'].addEventListener('click', () => downloadResult());
els['download-shared-button'].addEventListener('click', () => downloadResult(true));

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    if (!generating && !assetBusy && !connectionBusy && !connectionIsDirty() && providerAvailable) els['rewrite-form'].requestSubmit();
  }
});

els['voice-add'].addEventListener('click', addCharacterVoice);
els['target-model'].addEventListener('change', changeTarget);
els['project-new'].addEventListener('click', newProject);
els['result-undo'].addEventListener('click', undoResult);
els['result-redo'].addEventListener('click', redoResult);
els['result-versions-button'].addEventListener('click', () => showVersions());
els['result-paste'].addEventListener('click', () => { resultPasting = true; updateActions(); focusSection(els.output); });
els.prompt.addEventListener('paste', event => {
  const files = Array.from(event.clipboardData?.files || []);
  if (!files.length || event.clipboardData.getData('text/plain')) return;
  event.preventDefault(); addMediaFiles(files);
});
els['project-name'].addEventListener('input', () => { revision += 1; markProjectChanged(); updateActions(); });
els['asset-new-type'].addEventListener('change', () => { revision += 1; markProjectChanged(); updateActions(); });
els['project-saved'].addEventListener('change', () => { cancelProjectReplacement(); updateActions(); });
els['project-refresh'].addEventListener('click', reloadSavedProjects);
els['project-duplicate'].addEventListener('click', duplicateSelectedProject);
els['project-delete'].addEventListener('click', offerProjectDeletion);
els['project-delete-confirm'].addEventListener('click', confirmProjectDeletion);
els['project-delete-cancel'].addEventListener('click', () => { cancelProjectDeletion(); focusSection(els['project-delete']); });
window.addEventListener?.('focus', reloadSavedProjects);
els['project-save'].addEventListener('click', () => localSaveProject());
els['project-save-copy'].addEventListener('click', () => localSaveProject(true));
els['project-export'].addEventListener('click', exportProject);
els['project-open'].addEventListener('click', openSavedProject);
els['project-import'].addEventListener('click', () => { if (!projectIsBusy()) els['project-file-input'].click(); });
els['project-file-input'].addEventListener('change', () => {
  const file = els['project-file-input'].files?.[0];
  els['project-file-input'].value = '';
  return openProjectFile(file);
});
els['project-replace'].addEventListener('click', () => {
  if (!pendingProject || projectIsBusy()) return;
  const pending = pendingProject;
  cancelProjectReplacement();
  if (pending.revision !== revision) { projectStatus('Your workspace changed. Open the project again to replace it.', true); return; }
  try { restoreProject(pending.project, pending.id); }
  catch (error) { projectStatus(error.message || 'Could not open the project. Your workspace was kept.', true); }
});
els['project-cancel'].addEventListener('click', () => {
  cancelProjectReplacement();
  projectStatus('Kept your current workspace.');
  focusSection(els['project-open']);
});
window.addEventListener?.('beforeunload', event => {
  // A kept draft brings everything back, so there is nothing to lose.
  if (!projectDirty || draftRevision === revision) return;
  event.preventDefault(); event.returnValue = '';
});
function initializeWorkspaceSplit() {
  const workspace = $('workspace');
  const divider = $('workspace-divider');
  if (!workspace || !divider || !window.matchMedia) return;
  const desktop = window.matchMedia('(min-width: 901px)');
  const storageKey = 'prompt-studio:workspace-split:v1';
  let preferred = 0.5;
  let drag = null;
  try {
    const saved = Number(window.localStorage.getItem(storageKey));
    if (Number.isFinite(saved) && saved >= 0.25 && saved <= 0.75) preferred = saved;
  } catch { /* Resizing remains available when browser storage is blocked. */ }

  function geometry() {
    const rect = workspace.getBoundingClientRect();
    const handleWidth = divider.getBoundingClientRect().width;
    const available = Math.max(1, rect.width - handleWidth);
    const minimum = Math.min(0.5, Math.max(0.25, 320 / available));
    return { rect, handleWidth, available, minimum };
  }
  function render() {
    const { minimum } = geometry();
    const ratio = Math.min(1 - minimum, Math.max(minimum, preferred));
    workspace.style.setProperty('--brief-width', `${ratio}fr`);
    workspace.style.setProperty('--output-width', `${1 - ratio}fr`);
    divider.setAttribute('aria-valuemin', String(Math.round(minimum * 100)));
    divider.setAttribute('aria-valuemax', String(Math.round((1 - minimum) * 100)));
    divider.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
    divider.setAttribute('aria-valuetext', `Brief ${Math.round(ratio * 100)}%, output ${Math.round((1 - ratio) * 100)}%`);
    return ratio;
  }
  function persist() {
    try { window.localStorage.setItem(storageKey, String(preferred)); } catch { /* Keep the current layout. */ }
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { rect, handleWidth, available, minimum } = geometry();
    preferred = Math.min(1 - minimum, Math.max(minimum, (event.clientX - rect.left - drag.offset - handleWidth / 2) / available));
    render();
  }
  function finish(commit) {
    if (!drag) return;
    const previous = drag;
    drag = null;
    if (!commit) preferred = previous.preferred;
    document.body.classList.remove('workspace-resizing');
    if (divider.hasPointerCapture(previous.pointerId)) divider.releasePointerCapture(previous.pointerId);
    render();
    if (commit) persist();
  }
  divider.addEventListener('pointerdown', event => {
    if (!desktop.matches || event.button !== 0 || drag) return;
    event.preventDefault();
    divider.focus({ preventScroll: true });
    const { rect, handleWidth, available } = geometry();
    drag = { pointerId: event.pointerId, preferred, offset: event.clientX - rect.left - render() * available - handleWidth / 2 };
    divider.setPointerCapture(event.pointerId);
    document.body.classList.add('workspace-resizing');
  });
  divider.addEventListener('pointermove', move);
  divider.addEventListener('pointerup', event => {
    if (drag?.pointerId !== event.pointerId) return;
    move(event); finish(true);
  });
  divider.addEventListener('pointercancel', event => { if (drag?.pointerId === event.pointerId) finish(false); });
  divider.addEventListener('lostpointercapture', event => { if (drag?.pointerId === event.pointerId) finish(false); });
  divider.addEventListener('dblclick', () => {
    if (!desktop.matches) return;
    finish(false); preferred = 0.5; render(); persist();
  });
  divider.addEventListener('keydown', event => {
    if (!desktop.matches) return;
    if (event.key === 'Escape' && drag) { event.preventDefault(); finish(false); return; }
    if (drag || !['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    const { minimum } = geometry();
    const step = event.shiftKey ? 0.1 : 0.02;
    const current = render();
    preferred = event.key === 'Enter' ? 0.5 : event.key === 'Home' ? minimum : event.key === 'End' ? 1 - minimum :
      Math.min(1 - minimum, Math.max(minimum, current + (event.key === 'ArrowLeft' ? -step : step)));
    render(); persist();
  });
  function resized() { finish(false); render(); }
  window.addEventListener('resize', resized);
  desktop.addEventListener('change', resized);
  render();
}

function initializeNotificationSoundControls() {
  const volume = els['notification-volume'];
  const volumeValue = els['notification-volume-value'];
  const status = els['notification-sound-status'];
  let previewRequest = 0;

  function clearPreviewStatus() {
    previewRequest += 1;
    status.textContent = '';
  }

  function renderVolume() {
    volume.value = String(notificationSounds.volume);
    const percent = `${notificationSounds.volume}%`;
    volumeValue.textContent = percent;
    volume.setAttribute('aria-valuetext', percent);
    for (const event of soundEvents) {
      els[`${event}-sound-preview`].disabled = notificationSounds.volume === 0 || notificationSounds.getChoice(event) === 'none';
    }
  }

  for (const event of soundEvents) {
    const select = els[`${event}-sound`];
    const preview = els[`${event}-sound-preview`];
    select.replaceChildren(...notificationSounds.choices.map(({ value, label }) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      return option;
    }));
    select.value = notificationSounds.getChoice(event);
    select.addEventListener('change', () => {
      clearPreviewStatus();
      select.value = notificationSounds.select(event, select.value);
      preview.disabled = notificationSounds.volume === 0 || select.value === 'none';
      void notificationSounds.unlock();
    });
    preview.addEventListener('click', async () => {
      if (preview.disabled) return;
      clearPreviewStatus();
      const request = previewRequest;
      const played = await notificationSounds.preview(event);
      if (played === false && request === previewRequest) status.textContent = 'Sound could not play. Check that this browser allows audio, then try Preview again.';
    });
  }

  renderVolume();
  volume.addEventListener('input', () => {
    clearPreviewStatus();
    notificationSounds.setVolume(Number(volume.value));
    renderVolume();
  });
  // Unlock during a gesture so a long-running action can sound when it finishes.
  document.addEventListener('pointerdown', () => { void notificationSounds.unlock(); }, { capture: true, passive: true });
  document.addEventListener('keydown', () => { void notificationSounds.unlock(); }, { capture: true });
}

// Collapsible sections: view preferences only, separate from project contents.
let collapsibleSectionsInitialized = false;

function revealSection(target) {
  const element = typeof target === 'string' ? document.getElementById(target.replace(/^#/, '')) : target;
  const ancestors = [];
  for (let node = element; node; node = node.parentElement) {
    if (['details', 'dialog'].includes(node.tagName?.toLowerCase())) ancestors.push(node);
    // Narrow screens show one side at a time.
    if (['brief-panel', 'output-panel'].includes(node.id) && document.body?.dataset) document.body.dataset.pane = node.id === 'brief-panel' ? 'brief' : 'result';
  }
  // An open dialog would cover anything outside it.
  if (element) for (const dialog of document.querySelectorAll?.('dialog[open]') ?? []) if (!dialog.contains(element)) dialog.close();
  // Open outer containers first; functional hidden/disabled state stays intact.
  for (const section of ancestors.reverse()) {
    if (section.tagName.toLowerCase() === 'details') section.open = true;
    else if (!section.open) section.showModal?.();
  }
  return element || null;
}

function focusSection(target, options) {
  const element = revealSection(target);
  element?.focus?.(options);
  return element;
}

function initializeCollapsibleSections() {
  if (collapsibleSectionsInitialized || typeof document.querySelectorAll !== 'function') return;
  collapsibleSectionsInitialized = true;
  const storageKey = 'prompt-studio:sections:v2';
  const sections = new Map();
  for (const section of document.querySelectorAll('details[data-collapse-key]')) {
    const key = section.dataset.collapseKey;
    if (sections.size >= 64 || typeof key !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/i.test(key) || sections.has(key)) continue;
    sections.set(key, section);
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    const saved = raw && raw.length <= 8192 ? JSON.parse(raw) : null;
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const [key, section] of sections) {
        if (Object.hasOwn(saved, key) && typeof saved[key] === 'boolean') section.open = saved[key];
      }
    }
  } catch { /* Unavailable or damaged storage leaves the HTML defaults usable. */ }
  const persist = () => {
    const state = Object.fromEntries([...sections].map(([key, section]) => [key, Boolean(section.open)]));
    try { window.localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* Keep this page's current layout. */ }
  };
  for (const section of sections.values()) {
    section.addEventListener('toggle', () => {
      if (!section.open && section.contains?.(document.activeElement)) {
        const summary = [...section.children].find(child => child.tagName?.toLowerCase() === 'summary');
        if (summary && !summary.contains?.(document.activeElement)) summary.focus({ preventScroll: true });
      }
      persist();
    });
  }
  // Native constraint validation may focus controls inside a closed section.
  document.addEventListener('invalid', event => revealSection(event.target), { capture: true });
  for (const link of document.querySelectorAll('a[href="#prompt"]')) {
    link.addEventListener('click', event => {
      if (event.defaultPrevented || event.button > 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const prompt = document.getElementById('prompt');
      if (!prompt) return;
      event.preventDefault();
      focusSection(prompt);
    });
  }
}

initializeCollapsibleSections();
// End collapsible section controller.

initializeNotificationSoundControls();
initializeWorkspaceSplit();
renderCharacterVoices();
updateMode();
updateConnectionHints();
updateCounts();
loadStatus();
void resumeDraft();
refreshSavedProjects().catch(error => projectStatus(error.message || 'Browser storage is unavailable. Use Export file to keep your project.', true));
