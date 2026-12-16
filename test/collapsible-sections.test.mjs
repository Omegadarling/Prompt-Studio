import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';

const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const start = app.indexOf('// Collapsible sections: view preferences only, separate from project contents.');
const end = app.indexOf('// End collapsible section controller.', start);
assert.ok(start >= 0 && end > start);
const controller = app.slice(start, end);
const storageKey = 'prompt-studio:sections:v2';

function createUI({ stored = null, unavailable = false, writeFailure = false, count = 3 } = {}) {
  const writes = [], reads = [], focusCalls = [];
  const ids = new Map(), listeners = new Map();
  const document = {
    activeElement: null,
    getElementById: id => ids.get(id),
    addEventListener(name, handler, options) {
      const entries = listeners.get(name) || [];
      entries.push({ handler, options }); listeners.set(name, entries);
    },
  };
  const element = (tagName, id = '') => {
    const node = {
      tagName: tagName.toUpperCase(), id, children: [], parentElement: null, dataset: {}, handlers: {},
      hidden: false, disabled: false, value: '', open: true,
      append(child) { this.children.push(child); child.parentElement = this; },
      contains(child) { return child === this || this.children.some(node => node.contains(child)); },
      addEventListener(name, handler) { (this.handlers[name] ||= []).push(handler); },
      dispatch(name, event = {}) { for (const handler of this.handlers[name] || []) handler({ target: this, ...event }); },
      focus(options) { document.activeElement = this; focusCalls.push({ id: this.id, options }); },
    };
    if (id) ids.set(id, node);
    return node;
  };
  const section = (key, open = true) => {
    const node = element('details', key); node.dataset.collapseKey = key; node.open = open;
    node.append(element('summary', `${key}-summary`)); return node;
  };
  const outer = section('brief');
  const inner = section('video'); outer.append(inner);
  const output = section('output', false);
  const prompt = element('textarea', 'prompt'); prompt.value = 'Keep my exact scene draft.'; inner.append(prompt);
  const settings = element('select', 'model'); settings.value = 'chosen-model'; outer.append(settings);
  const result = element('textarea', 'output-text'); result.value = 'Keep my current result.'; output.append(result);
  const conditional = element('input', 'conditional'); conditional.hidden = true; conditional.disabled = true; inner.append(conditional);
  const skip = element('a', 'skip');
  const dialog = element('dialog', 'settings'); dialog.open = false;
  Object.assign(dialog, { showModal() { this.open = true; }, close() { this.open = false; } });
  const key = element('input', 'api-key'); dialog.append(key);
  const dialogs = [dialog];
  const pane = element('section', 'output-panel'); pane.append(output);
  const sections = [outer, inner, output];
  for (let index = 3; index < count; index++) sections.push(section(`extra-${index}`));
  document.querySelectorAll = selector => {
    if (selector === 'details[data-collapse-key]') return sections;
    if (selector === 'a[href="#prompt"]') return [skip];
    if (selector === 'dialog[open]') return dialogs.filter(dialog => dialog.open);
    assert.fail(`Unexpected selector: ${selector}`);
  };
  let storage = stored;
  const localStorage = {
    getItem(key) { reads.push(key); if (unavailable) throw new Error('Storage disabled'); return storage; },
    setItem(key, value) { if (unavailable || writeFailure) throw new Error('Storage full'); writes.push([key, value]); storage = value; },
  };
  const context = createContext({ document, window: { localStorage } });
  runInContext(controller, context);
  return {
    outer, inner, output, prompt, dialog, key, settings, result, conditional, skip, sections, context, document,
    writes, reads, listeners, focusCalls, storage: () => storage,
    toggle(node, open) { node.open = open; node.dispatch('toggle'); },
    invalid(node) { for (const entry of listeners.get('invalid') || []) entry.handler({ target: node }); },
    clickSkip(overrides = {}) {
      let prevented = false;
      skip.dispatch('click', { button: 0, preventDefault() { prevented = true; }, ...overrides });
      return prevented;
    },
  };
}

test('section preferences restore and persist independently across reload without changing drafts', () => {
  const ui = createUI({ stored: JSON.stringify({ brief: false, video: true, output: true }) });
  assert.equal(ui.outer.open, false);
  assert.equal(ui.inner.open, true);
  assert.equal(ui.output.open, true);
  const before = [ui.prompt.value, ui.settings.value, ui.result.value];
  ui.toggle(ui.inner, false);
  assert.deepEqual(JSON.parse(ui.storage()), { brief: false, video: false, output: true });
  ui.toggle(ui.outer, true);
  assert.deepEqual(JSON.parse(ui.storage()), { brief: true, video: false, output: true });
  assert.deepEqual([ui.prompt.value, ui.settings.value, ui.result.value], before);
  assert.ok(ui.writes.every(([key]) => key === storageKey));
  const reloaded = createUI({ stored: ui.storage() });
  assert.equal(reloaded.outer.open, true);
  assert.equal(reloaded.inner.open, false);
  assert.equal(reloaded.output.open, true);
});

test('stored preferences accept only known Boolean entries and bounded input', () => {
  const ui = createUI({ stored: JSON.stringify({ brief: false, video: 'false', output: 1, unknown: false, prompt: 'stale secret' }) });
  assert.equal(ui.outer.open, false);
  assert.equal(ui.inner.open, true, 'Non-Boolean values keep the HTML default');
  assert.equal(ui.output.open, false);
  ui.toggle(ui.output, true);
  assert.deepEqual(JSON.parse(ui.storage()), { brief: false, video: true, output: true });
  assert.doesNotMatch(ui.storage(), /unknown|prompt|stale secret/);
  const tooLarge = createUI({ stored: JSON.stringify({ brief: false, padding: 'x'.repeat(8192) }) });
  assert.equal(tooLarge.outer.open, true);
  const many = createUI({ count: 70 });
  many.toggle(many.outer, false);
  assert.equal(Object.keys(JSON.parse(many.storage())).length, 64);
});

test('corrupt or unavailable storage never breaks native section interaction', () => {
  for (const stored of ['broken JSON', 'null', '[]', 'false', '"string"']) {
    const ui = createUI({ stored });
    assert.equal(ui.outer.open, true);
    assert.equal(ui.output.open, false);
    assert.doesNotThrow(() => ui.toggle(ui.outer, false));
    assert.equal(ui.outer.open, false);
  }
  for (const options of [{ unavailable: true }, { writeFailure: true }]) {
    const ui = createUI(options);
    assert.doesNotThrow(() => ui.toggle(ui.inner, false));
    assert.equal(ui.inner.open, false);
    assert.equal(ui.prompt.value, 'Keep my exact scene draft.');
  }
});

test('reveal and focus helpers open ancestor details without changing functional visibility or values', () => {
  const ui = createUI({ stored: JSON.stringify({ brief: false, video: false, output: false }) });
  assert.equal(ui.context.revealSection(ui.conditional), ui.conditional);
  assert.equal(ui.outer.open, true);
  assert.equal(ui.inner.open, true);
  assert.equal(ui.conditional.hidden, true);
  assert.equal(ui.conditional.disabled, true);
  assert.equal(ui.output.open, false, 'Unrelated sections remain collapsed');
  ui.toggle(ui.outer, false); ui.toggle(ui.inner, false);
  const options = { preventScroll: true };
  assert.equal(ui.context.focusSection('#prompt', options), ui.prompt);
  assert.equal(ui.outer.open, true); assert.equal(ui.inner.open, true);
  assert.equal(ui.document.activeElement, ui.prompt);
  assert.deepEqual(ui.focusCalls.at(-1), { id: 'prompt', options });
  assert.equal(ui.prompt.value, 'Keep my exact scene draft.');
  assert.equal(ui.context.revealSection(ui.output), ui.output);
  assert.equal(ui.output.open, true, 'The target details itself can be revealed');
  assert.equal(ui.context.focusSection('missing'), null);
});

test('invalid controls reveal their sections during capture before browser focus', () => {
  const ui = createUI({ stored: JSON.stringify({ brief: false, video: false }) });
  assert.equal(ui.listeners.get('invalid')[0].options.capture, true);
  ui.invalid(ui.prompt);
  assert.equal(ui.outer.open, true); assert.equal(ui.inner.open, true);
  assert.equal(ui.focusCalls.length, 0, 'Leave invalid-control focus and messages to the browser');
  assert.equal(ui.prompt.value, 'Keep my exact scene draft.');
});

test('skip-to-prompt opens nested sections and focuses the prompt, retaining modified link behavior', () => {
  const ui = createUI({ stored: JSON.stringify({ brief: false, video: false }) });
  assert.equal(ui.clickSkip({ ctrlKey: true }), false);
  assert.equal(ui.outer.open, false); assert.equal(ui.inner.open, false);
  assert.equal(ui.clickSkip(), true);
  assert.equal(ui.outer.open, true); assert.equal(ui.inner.open, true);
  assert.equal(ui.document.activeElement, ui.prompt);
});

test('closing a section moves hidden focus to its native summary and initializes only once', () => {
  const ui = createUI();
  ui.prompt.focus();
  ui.toggle(ui.inner, false);
  assert.equal(ui.document.activeElement, ui.inner.children[0]);
  assert.equal(ui.focusCalls.at(-1).options.preventScroll, true);
  assert.equal(ui.inner.handlers.keydown, undefined, 'Summary keyboard interaction remains native');
  ui.context.initializeCollapsibleSections();
  assert.equal(ui.reads.length, 1);
  assert.equal(ui.inner.handlers.toggle.length, 1);
  assert.equal(ui.listeners.get('invalid').length, 1);
  assert.equal(ui.skip.handlers.click.length, 1);
});

test('controller safely skips existing lightweight DOM harnesses without querySelectorAll', () => {
  const context = createContext({ document: {} });
  assert.doesNotThrow(() => runInContext(controller, context));
  assert.doesNotThrow(() => context.initializeCollapsibleSections());
});

test('revealing opens the dialog something lives in, closes one that covers it, and shows its side on narrow screens', () => {
  const ui = createUI(); ui.document.body = { dataset: { pane: 'brief' } };
  runInContext("focusSection('api-key')", ui.context);
  assert.equal(ui.dialog.open, true); assert.equal(ui.document.activeElement, ui.key); assert.equal(ui.document.body.dataset.pane, 'brief');
  runInContext("focusSection('output-text')", ui.context);
  assert.equal(ui.dialog.open, false, 'A modal dialog would cover the text'); assert.equal(ui.output.open, true); assert.equal(ui.document.body.dataset.pane, 'result');
});
