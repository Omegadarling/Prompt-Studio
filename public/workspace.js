// The frame around the work: dialogs, the action finder, shortcuts, notices and
// the one-pane view on narrow screens. It presses the page's own buttons, so an
// action can never do more from here than it can from where it lives.

const $ = id => document.getElementById(id);

// Everything the finder offers. `press` names a button, `go` something to focus,
// `choose` a setting and the value to give it.
const ACTIONS = [
  { title: 'Generate', words: 'write format build create run', press: 'generate-button', keys: 'Ctrl+Enter' },
  { title: 'Copy the result', words: 'clipboard prompt script', press: 'copy-button', keys: 'Alt+C' },
  { title: 'Show the script', words: 'text view', press: 'script-view-button', then: '#output-panel textarea:not([hidden] *)', keys: 'Alt+1' },
  { title: 'Show the timeline', words: 'timing time edit seconds retime', press: 'timeline-view-button', then: '.timeline-row[data-selected=true] .timeline-action', keys: 'Alt+2' },
  { title: 'Go to the brief', words: 'idea write describe', go: 'prompt', keys: 'Alt+B' },
  { title: 'Write it for MiniMax H3', words: 'format model original', press: 'format-h3' },
  { title: 'Write it for HappyWan', words: 'format model alibaba wan', press: 'format-happywan' },
  { title: 'Write it for PixVerse V7', words: 'format model', press: 'format-pixverse' },
  { title: 'Write it for Seedance 2.5', words: 'format model bytedance', press: 'format-seedance' },
  { title: 'Write it for Magi-2', words: 'format model sand ai magi2', press: 'format-magi' },
  { title: 'Undo the last change to the result', words: 'back revert', press: 'result-undo' },
  { title: 'Redo', words: 'forward', press: 'result-redo' },
  { title: 'See earlier versions of the result', words: 'history compare previous', press: 'result-versions-button' },
  { title: 'Fix issues with AI', words: 'repair correct', press: 'repair-button' },
  { title: 'Ask AI to change something', words: 'edit request adjust', press: 'repair-edit-toggle' },
  { title: 'Check the format now', words: 'validate', press: 'validate-button' },
  { title: 'Save the result as a text file', words: 'download txt', press: 'download-button' },
  { title: 'Save the project', words: 'store keep', press: 'project-save', keys: 'Ctrl+S' },
  { title: 'Open a project', words: 'saved load library list', dialog: 'projects-dialog', go: 'project-saved', keys: 'Ctrl+O' },
  { title: 'New project', words: 'clear start over blank', press: 'project-new', keys: 'Alt+N' },
  { title: 'Save a copy of the project', words: 'duplicate variation', press: 'project-save-copy' },
  { title: 'Export the project to a file', words: 'download backup share', press: 'project-export' },
  { title: 'Import a project file', words: 'load upload', press: 'project-import' },
  { title: 'Add reference files', words: 'picture image video audio upload', press: 'asset-files-add' },
  { title: 'Add storyboard pictures', words: 'frames images sequence panels', press: 'frames-add' },
  { title: 'Add a character voice', words: 'speaker dialogue', press: 'voice-add' },
  { title: 'Open a text file as the brief', words: 'import txt md', press: 'import-button' },
  { title: 'Summarize a video into a brief', words: 'describe ollama', press: 'video-summary-add' },
  { title: 'Load an example', words: 'sample demo learn', press: 'example-button' },
  { title: 'Change the AI that writes', words: 'connection provider ollama openrouter openai anthropic key settings', dialog: 'settings-dialog', go: 'connection-kind' },
  { title: 'Change the sounds', words: 'notification volume settings', dialog: 'settings-dialog', go: 'completion-sound' },
  { title: 'Help and shortcuts', words: 'keyboard guide', dialog: 'help-dialog', keys: '?' },
];
const MORE_KEYS = [['Ctrl+K', 'Find any action'], ['← →', 'Move the selected bar or edge by 0.1 s (Shift: 1 s, Ctrl: 0.01 s)'], ['↑ ↓', 'Next or previous action in the timeline'], ['Ctrl+Z', 'Undo a timeline change'], ['Ctrl+Shift+Z', 'Redo it']];

// ---- Dialogs ---------------------------------------------------------------

function openDialog(id, focusId) {
  for (const dialog of document.querySelectorAll('dialog[open]')) if (dialog.id !== id) dialog.close();
  const dialog = $(id);
  if (!dialog.open) dialog.showModal();
  if (id === 'command-dialog') prepareFinder();
  else if (focusId) $(focusId)?.focus();
}
for (const button of document.querySelectorAll('[data-dialog]')) button.addEventListener('click', () => openDialog(button.dataset.dialog));
for (const dialog of document.querySelectorAll('dialog')) {
  // The dialog box itself is only hit outside its content.
  dialog.addEventListener('pointerdown', event => { if (event.target === dialog) dialog.close(); });
  for (const close of dialog.querySelectorAll('[data-close]')) close.addEventListener('click', () => dialog.close());
}
// Opening a project from the list is the natural end of looking for one.
$('project-saved').addEventListener('dblclick', () => $('project-open').click());
$('project-saved').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); $('project-open').click(); } });

// ---- The action finder ------------------------------------------------------

const search = $('command-search'), list = $('command-list');
let shown = [];
let active = 0;

const settingActions = () => [['target-model', 'Video model'], ['mode', 'Start from'], ['creativity', 'Writing style']].flatMap(([id, name]) => {
  const select = $(id);
  return [...select.options].map(option => ({ title: `${name}: ${option.textContent}`, words: 'set change setting', choose: select, value: option.value, unavailable: select.disabled || select.value === option.value }));
});
function isAvailable(action) {
  if (action.choose) return !action.unavailable;
  const button = action.press && $(action.press);
  return !action.press || Boolean(button) && !button.disabled && !button.hidden && !button.closest('[hidden]');
}
// Buttons inside a closed dialog or section still work; ones the page has hidden do not.
function matching(query) {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  return [...ACTIONS, ...settingActions()].map((action, order) => ({ action, order, title: action.title.toLowerCase() }))
    .filter(({ action, title }) => wanted.every(word => title.includes(word) || action.words.includes(word)))
    .filter(({ action }) => wanted.length || !action.choose)
    .map(item => ({ ...item, available: isAvailable(item.action), rank: wanted.length && item.title.startsWith(wanted[0]) ? 0 : wanted.every(word => item.title.includes(word)) ? 1 : 2 }))
    .sort((a, b) => b.available - a.available || a.rank - b.rank || a.order - b.order).slice(0, 12);
}
function highlight(index) {
  active = Math.max(0, Math.min(index, shown.length - 1));
  [...list.children].forEach((item, i) => item.setAttribute('aria-selected', String(i === active)));
  list.children[active]?.scrollIntoView({ block: 'nearest' });
  if (shown[active]) search.setAttribute('aria-activedescendant', `command-${active}`); else search.removeAttribute('aria-activedescendant');
}
function renderFinder() {
  shown = matching(search.value);
  list.replaceChildren(...shown.map(({ action, available }, i) => {
    const item = document.createElement('div'), title = document.createElement('span');
    item.id = `command-${i}`; item.className = 'command'; item.setAttribute('role', 'option'); item.setAttribute('aria-disabled', String(!available));
    title.textContent = action.title; item.append(title);
    const hint = document.createElement(action.keys && available ? 'kbd' : 'span');
    hint.textContent = available ? action.keys ?? '' : action.unavailable ? 'current' : 'not available now'; item.append(hint);
    item.addEventListener('pointermove', () => { if (active !== i) highlight(i); });
    item.addEventListener('click', () => run(i));
    return item;
  }));
  if (!shown.length) { const none = document.createElement('p'); none.className = 'command-none'; none.textContent = 'Nothing matches. Try another word.'; list.append(none); }
  highlight(0);
}
function prepareFinder() { search.value = ''; renderFinder(); search.focus(); }
function run(index) {
  const item = shown[index];
  if (!item?.available) return;
  $('command-dialog').close();
  perform(item.action);
}
function perform(action) {
  if (action.dialog) { openDialog(action.dialog, action.go); return; }
  if (action.choose) { action.choose.value = action.value; for (const type of ['input', 'change']) action.choose.dispatchEvent(new Event(type, { bubbles: true })); action.choose.focus(); return; }
  if (action.press) {
    if (!isAvailable(action)) return;
    if ($(action.press).closest('#output-panel')) showPane('result');
    $(action.press).click();
    if (action.then) document.querySelector(action.then)?.focus();
    return;
  }
  showPane('brief'); $(action.go).focus();
}
search.addEventListener('input', renderFinder);
search.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); highlight(active + (event.key === 'ArrowDown' ? 1 : -1)); }
  else if (event.key === 'Enter') { event.preventDefault(); run(active); }
});

// ---- Shortcuts --------------------------------------------------------------

const byKey = keys => ACTIONS.find(action => action.keys === keys);
const typing = target => target?.closest?.('input, textarea, select, [contenteditable]');
document.addEventListener('keydown', event => {
  if (event.isComposing || event.defaultPrevented) return;
  const command = event.ctrlKey || event.metaKey, plain = !event.shiftKey && !event.altKey, key = event.key.toLowerCase(), dialogOpen = document.querySelector('dialog[open]');
  let action;
  if (command && plain && key === 'k') { event.preventDefault(); if ($('command-dialog').open) $('command-dialog').close(); else openDialog('command-dialog'); return; }
  if (command && plain && key === 's') action = byKey('Ctrl+S');
  else if (command && plain && key === 'o') action = byKey('Ctrl+O');
  else if (event.altKey && !command && !event.shiftKey) action = byKey({ Digit1: 'Alt+1', Digit2: 'Alt+2', KeyB: 'Alt+B', KeyC: 'Alt+C', KeyN: 'Alt+N' }[event.code]);
  else if (event.key === '?' && !command && !typing(event.target)) action = byKey('?');
  else if (event.key === 'Escape' && !dialogOpen) { if (!$('error-message').hidden) $('error-message').hidden = true; else if (!$('result-versions').hidden) $('result-versions-button').click(); return; }
  if (!action) return;
  event.preventDefault();
  if (dialogOpen && action.press !== 'project-save') return;
  perform(action);
});
$('shortcut-list').replaceChildren(...[...ACTIONS.filter(action => action.keys).map(action => [action.keys, action.title]), ...MORE_KEYS].flatMap(([keys, title]) => {
  const term = document.createElement('dt'), meaning = document.createElement('dd'), box = document.createElement('kbd');
  box.textContent = keys; term.append(box); meaning.textContent = title;
  return [term, meaning];
}));

// ---- Notices ----------------------------------------------------------------

const feedback = $('feedback');
let noticeTimer;
new MutationObserver(() => {
  clearTimeout(noticeTimer);
  feedback.classList.toggle('shown', Boolean(feedback.textContent.trim()));
  noticeTimer = setTimeout(() => feedback.classList.remove('shown'), 5000);
}).observe(feedback, { childList: true, characterData: true, subtree: true });
$('error-message').title = 'Click to dismiss';
$('error-message').addEventListener('click', () => { $('error-message').hidden = true; });

// Pressing anywhere else puts the list of versions away.
document.addEventListener('pointerdown', event => {
  if (!$('result-versions').hidden && !event.target.closest('#result-versions, #result-versions-button')) $('result-versions-button').click();
});

// ---- One side at a time on narrow screens -------------------------------------

const paneButtons = [...document.querySelectorAll('[data-show-pane]')];
function showPane(name) { document.body.dataset.pane = name; }
for (const button of paneButtons) button.addEventListener('click', () => showPane(button.dataset.showPane));
const syncPanes = () => paneButtons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.showPane === document.body.dataset.pane)));
new MutationObserver(syncPanes).observe(document.body, { attributes: true, attributeFilter: ['data-pane'] });
syncPanes();

// ---- The state of the checks, always in view ----------------------------------

const checks = $('validation-box'), chip = $('check-chip');
function syncChip() {
  const errors = checks.querySelectorAll('.validation-errors li').length, warnings = checks.querySelectorAll('.validation-warnings li').length, state = checks.dataset.state;
  const pending = !errors && !warnings && state === 'warning';
  chip.hidden = state === 'empty'; chip.dataset.state = pending ? '' : state;
  chip.textContent = errors ? `! ${errors} ${errors === 1 ? 'issue' : 'issues'}` : warnings ? `${warnings} ${warnings === 1 ? 'warning' : 'warnings'}` : pending ? $('validation-title').textContent === 'Not checked' ? 'Not checked' : 'Checking soon' : '✓ Checked';
}
new MutationObserver(syncChip).observe(checks, { attributes: true, attributeFilter: ['data-state'], childList: true, subtree: true });
chip.addEventListener('click', () => { checks.scrollIntoView({ block: 'center' }); $('validate-button').focus({ preventScroll: true }); });
syncChip();
