import test from 'node:test';
import assert from 'node:assert/strict';
import { createTimelineEditor } from '../public/timeline-editor.js';

const ids = ['output-script-view', 'output-timeline-view', 'script-view-button', 'timeline-view-button', 'timeline-tracks', 'timeline-inspector', 'timeline-warnings', 'timeline-status', 'timeline-apply', 'timeline-discard'];
const timed = 'integrated_multimodal_description:\n[Shot 1] A robot stands in a room. From 0 to 2 seconds, it waves. From 2 to 5 seconds, it bows.\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A';
const untimed = 'integrated_multimodal_description:\n[Shot 1] A robot stands in a room. It waves. It bows.\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A';

// These are event and geometry stubs, not a browser layout or pointer fidelity test.
function harness({ source = timed, options = { outputFormat: 'h3', duration: 5 }, failApply = false, onReveal } = {}) {
  const state = { source, options, applied: [], notifications: 0, failApply };
  let document;
  const listeners = () => ({
    events: new Map(),
    addEventListener(type, callback) {
      if (!this.events.has(type)) this.events.set(type, new Set());
      this.events.get(type).add(callback);
    },
    removeEventListener(type, callback) { this.events.get(type)?.delete(callback); },
    fire(type, values = {}) {
      const event = { type, target: this, currentTarget: this, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...values };
      for (const callback of [...(this.events.get(type) || [])]) callback(event);
      return event;
    },
  });
  const element = tagName => ({
    ...listeners(), tagName, id: '', className: '', hidden: false, disabled: false, value: '',
    dataset: {}, style: {}, attributes: {}, children: [], parentElement: null, _text: '',
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); },
    set textContent(value) { this._text = String(value); this.children = []; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    getAttribute(name) { return this.attributes[name] ?? null; },
    append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } },
    replaceChildren(...children) { this._text = ''; this.children = []; this.append(...children); },
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); },
    focus() { document.activeElement = this; },
    getBoundingClientRect() { return { x: 0, left: 0, right: 500, width: 500, height: 36 }; },
  });
  const elements = Object.fromEntries(ids.map(id => {
    const item = element(id.endsWith('button') || ['timeline-apply', 'timeline-discard'].includes(id) ? 'button' : 'div');
    item.id = id; return [id, item];
  }));
  const walk = node => [node, ...node.children.flatMap(walk)];
  const all = () => Object.values(elements).flatMap(walk);
  document = { ...listeners(), activeElement: null, createElement: element,
    getElementById: id => all().find(node => node.id === id) || null };
  const editor = createTimelineEditor({
    document, elements, getSource: () => state.source, getOptions: () => state.options, onReveal,
    onApply(text) {
      if (state.failApply) throw new Error('Synthetic commit failed');
      state.applied.push(text); state.source = text;
    },
    onChange() { state.notifications++; },
  });
  editor.setBusy(false, Boolean(source.trim()));
  const get = id => {
    const item = document.getElementById(id); assert.ok(item, 'Missing control ' + id); return item;
  };
  const click = id => { const item = get(id); assert.equal(item.disabled, false, id + ' should be enabled'); item.fire('click'); };
  return { state, document, elements, editor, get, click,
    all, duration(value) { const input = get('timeline-beat-duration'); input.value = String(value); input.fire('change'); },
    selectButtons: () => all().filter(node => node.className === 'timeline-block-select'),
    status: () => elements['timeline-status'].textContent,
  };
}

test('opening, returning to Script, and no-op Apply preserve exact bytes without committing', () => {
  const exact = '  ' + timed.replaceAll('\n', '\r\n') + '\r\n  ';
  const ui = harness({ source: exact });
  ui.click('timeline-view-button');
  assert.equal(ui.editor.isOpen, true);
  assert.equal(ui.editor.dirty, false);
  assert.equal(ui.state.source, exact);
  ui.click('script-view-button');
  assert.equal(ui.editor.isOpen, false);
  ui.click('timeline-view-button');
  ui.click('timeline-apply');
  assert.equal(ui.state.source, exact);
  assert.deepEqual(ui.state.applied, []);
  assert.equal(ui.editor.isOpen, false);
});

test('invalid timing and missing shot headings show full read-only previews without editing controls', () => {
  for (const source of [
    timed.replace('From 2 to 5 seconds', 'From 1.234 to 30.000 seconds'),
    timed.replace('[Shot 1] ', ''),
    'A robot stands. At 2 seconds, it waves. Then it bows.',
  ]) {
    const ui = harness({ source });
    ui.click('timeline-view-button');
    assert.match(ui.status(), /read-only preview/);
    const cards = ui.all().filter(node => node.className === 'timeline-preview-card');
    assert.ok(cards.length >= 2);
    const shown = ui.elements['timeline-tracks'].textContent;
    assert.match(shown, /it waves/);
    assert.match(shown, /it bows/);
    if (source.includes('30.000')) assert.match(shown, /From 1\.234 to 30\.000 seconds/);
    assert.equal(ui.document.getElementById('timeline-beat-duration'), null);
    assert.equal(ui.document.getElementById('timeline-move-earlier'), null);
    cards.at(-1).fire('click');
    assert.match(ui.elements['timeline-inspector'].textContent, /it bows/);
    assert.equal(ui.editor.dirty, false);
    assert.equal(ui.state.source, source);
    ui.click('timeline-apply');
    assert.equal(ui.state.source, source);
    assert.deepEqual(ui.state.applied, []);
    ui.click('timeline-view-button');
    ui.click('timeline-discard');
    assert.equal(ui.state.source, source);
  }
});

test('duration and move controls stage changes, require a decision, and Apply commits once', t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('Timeline editing must not request inference'); });
  const ui = harness();
  ui.click('timeline-view-button');
  assert.equal(Number(ui.get('timeline-beat-duration').value), 2);
  ui.duration(3);
  assert.equal(ui.editor.dirty, true);
  assert.equal(ui.state.source, timed);
  ui.click('timeline-move-later');
  assert.equal(ui.state.source, timed);
  ui.click('script-view-button');
  assert.equal(ui.editor.isOpen, true);
  assert.match(ui.status(), /unapplied|Apply|Discard/i);
  assert.equal(ui.editor.requireDecision(), true);
  ui.click('timeline-apply');
  assert.equal(ui.editor.isOpen, false);
  assert.equal(ui.editor.dirty, false);
  assert.equal(ui.state.applied.length, 1);
  assert.ok(ui.state.source.indexOf('it bows.') < ui.state.source.indexOf('it waves.'));
  assert.match(ui.state.source, /From 0\.000 to 2\.000 seconds, it bows/);
  assert.match(ui.state.source, /From 2\.000 to 5\.000 seconds, it waves/);
  ui.editor.apply();
  assert.equal(ui.state.applied.length, 1);
  assert.equal(network.mock.callCount(), 0);
});

test('a dirty timeline reveals its collapsed parent before focusing Apply and keeps staged edits', () => {
  const parent = { open: true };
  const events = [];
  const ui = harness({ onReveal(target) {
    assert.equal(target, ui.elements['timeline-apply']);
    events.push('reveal');
    parent.open = true;
  } });
  const apply = ui.elements['timeline-apply'];
  apply.focus = () => {
    assert.equal(parent.open, true, 'Apply must be visible before focus is requested');
    events.push('focus');
    ui.document.activeElement = apply;
  };
  assert.equal(ui.editor.requireDecision(), false);
  assert.deepEqual(events, [], 'An unchanged timeline should not reveal or move focus');
  ui.click('timeline-view-button');
  ui.duration(3);
  parent.open = false;
  const notifications = ui.state.notifications;

  assert.equal(ui.editor.requireDecision(), true);
  assert.deepEqual(events, ['reveal', 'focus']);
  assert.equal(ui.document.activeElement, apply);
  assert.equal(ui.editor.isOpen, true);
  assert.equal(ui.editor.dirty, true);
  assert.equal(Number(ui.get('timeline-beat-duration').value), 3);
  assert.equal(ui.state.notifications, notifications, 'Revealing must not replace the staged timeline');
  assert.equal(ui.state.source, timed);
  assert.deepEqual(ui.state.applied, []);
  assert.match(ui.status(), /unapplied timeline edits/);

  ui.click('timeline-apply');
  assert.equal(ui.state.applied.length, 1);
  assert.match(ui.state.source, /From 0\.000 to 3\.000 seconds, it waves/);
  assert.equal(ui.editor.dirty, false);
});

test('Discard loses only staged timeline changes and leaves script bytes untouched', () => {
  const ui = harness();
  ui.click('timeline-view-button');
  ui.duration(2.75);
  ui.click('timeline-move-later');
  ui.click('timeline-discard');
  assert.equal(ui.editor.isOpen, false);
  assert.equal(ui.editor.dirty, false);
  assert.equal(ui.state.source, timed);
  assert.deepEqual(ui.state.applied, []);
  ui.click('timeline-view-button');
  assert.equal(Number(ui.get('timeline-beat-duration').value), 2);
});

test('keyboard handles and move controls edit the selected block without a pointer', () => {
  const ui = harness();
  ui.click('timeline-view-button');
  const first = ui.selectButtons()[0];
  const edge = ui.all().find(node => node.className === 'timeline-edge timeline-edge-right');
  assert.ok(edge);
  edge.fire('keydown', { key: 'ArrowRight' });
  assert.equal(Number(ui.get('timeline-beat-duration').value), 2.1);
  assert.equal(ui.document.activeElement.id, edge.id);
  ui.click('timeline-move-later');
  assert.equal(ui.document.activeElement.id, 'timeline-move-later');
  assert.equal(ui.get('timeline-move-earlier').disabled, false);
  ui.click('timeline-move-earlier');
  assert.equal(ui.document.activeElement.id, 'timeline-move-earlier');
  assert.equal(ui.selectButtons()[0].id, first.id);
  assert.equal(ui.state.source, timed);
  ui.click('timeline-apply');
  assert.match(ui.state.source, /From 0\.000 to 2\.100 seconds, it waves/);
});

test('pointer-edge listeners stage resize with fixed geometry and native drop listeners reorder', () => {
  const ui = harness();
  ui.click('timeline-view-button');
  const edge = ui.all().find(node => node.className === 'timeline-edge timeline-edge-right');
  edge.fire('pointerdown', { button: 0, pointerId: 7, clientX: 200 });
  ui.document.fire('pointermove', { pointerId: 7, clientX: 300 });
  ui.document.fire('pointerup', { pointerId: 7, clientX: 300 });
  assert.equal(Number(ui.get('timeline-beat-duration').value), 3);
  assert.equal(ui.state.source, timed);
  const [first, second] = ui.selectButtons();
  const dataTransfer = { effectAllowed: '', dropEffect: '', setData() {} };
  first.fire('dragstart', { dataTransfer });
  second.parentElement.fire('drop', { dataTransfer });
  assert.equal(ui.editor.dirty, true);
  assert.equal(ui.state.source, timed);
  ui.click('timeline-apply');
  assert.ok(ui.state.source.indexOf('it bows.') < ui.state.source.indexOf('it waves.'));
});

test('estimated untimed blocks remain unchanged until an explicit edit is applied', () => {
  const ui = harness({ source: untimed, options: { outputFormat: 'h3', duration: 5, durationEstimated: true } });
  ui.click('timeline-view-button');
  assert.match(ui.elements['timeline-warnings'].textContent, /estimate/i);
  assert.equal(ui.state.source, untimed);
  ui.click('timeline-apply');
  assert.equal(ui.state.source, untimed);
  assert.deepEqual(ui.state.applied, []);
  ui.click('timeline-view-button');
  ui.duration(3);
  assert.equal(ui.state.source, untimed);
  ui.click('timeline-apply');
  assert.match(ui.state.source, /From 0\.000 to 3\.000 seconds/);
  assert.equal(ui.state.applied.length, 1);
});

test('stale script text refuses Apply and retains the staged draft for a decision', () => {
  const ui = harness();
  ui.click('timeline-view-button');
  ui.duration(3);
  const newer = timed + '\nA manual edit.';
  ui.state.source = newer;
  ui.click('timeline-apply');
  assert.equal(ui.state.source, newer);
  assert.deepEqual(ui.state.applied, []);
  assert.equal(ui.editor.isOpen, true);
  assert.equal(ui.editor.dirty, true);
  assert.match(ui.status(), /changed|reopen/i);
  ui.click('timeline-discard');
  assert.equal(ui.state.source, newer);
});

test('changed duration or storyboard context refuses a stale timeline commit', () => {
  const story = '[chunk 1]\nsubject_definitions:\n<Subject 1> is a robot.\n\nsummary:\n[reference generation] A robot moves.\n\nretention_analysis:\n<Subject 1>: fully_preserved\n\ndetailed_description:\nNaturalistic style. [Shot 1] A robot stands in a room. From 0 to 2 seconds, it waves. From 2 to 5 seconds, it bows.\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A';
  const cases = [
    { source: timed, options: { outputFormat: 'h3', duration: 5 }, next: { outputFormat: 'h3', duration: 10 } },
    { source: story, options: { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 5, chunkCount: 1 } },
      next: { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 6, chunkCount: 1 } } },
    { source: story, options: { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 5, chunkCount: 1 } },
      next: { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 5, chunkCount: 2 } } },
  ];
  for (const item of cases) {
    const ui = harness(item);
    ui.click('timeline-view-button');
    ui.duration(3);
    ui.state.options = item.next;
    ui.click('timeline-apply');
    assert.equal(ui.state.source, item.source);
    assert.deepEqual(ui.state.applied, []);
    assert.equal(ui.editor.dirty, true);
    assert.equal(ui.editor.isOpen, true);
    assert.match(ui.status(), /changed|settings|reopen/i);
  }
});

test('a failed commit keeps the draft available and can be retried once the failure clears', () => {
  const ui = harness({ failApply: true });
  ui.click('timeline-view-button');
  ui.duration(3);
  ui.click('timeline-apply');
  assert.equal(ui.state.source, timed);
  assert.equal(ui.editor.dirty, true);
  assert.equal(ui.editor.isOpen, true);
  assert.match(ui.status(), /Synthetic commit failed|kept/i);
  ui.state.failApply = false;
  ui.click('timeline-apply');
  assert.equal(ui.state.applied.length, 1);
  assert.equal(ui.editor.isOpen, false);
});

test('busy state blocks controller actions and mutations until released', () => {
  const ui = harness();
  ui.editor.setBusy(true, true);
  ui.editor.open();
  assert.equal(ui.editor.isOpen, false);
  ui.editor.setBusy(false, true);
  ui.click('timeline-view-button');
  ui.duration(3);
  ui.editor.setBusy(true, true);
  ui.duration(2);
  ui.editor.apply(); ui.editor.discard(); ui.editor.requestScript();
  assert.equal(ui.editor.isOpen, true);
  assert.equal(ui.editor.dirty, true);
  assert.equal(ui.state.source, timed);
  assert.equal(ui.elements['timeline-apply'].disabled, true);
  ui.editor.setBusy(false, true);
  ui.click('timeline-apply');
  assert.match(ui.state.source, /From 0\.000 to 3\.000 seconds/);
});

test('cancelling an edge drag restores the preceding draft without losing earlier edits', () => {
  const ui = harness();
  ui.click('timeline-view-button');
  ui.duration(2.5);
  ui.all().find(node => node.className === 'timeline-edge timeline-edge-right')
    .fire('pointerdown', { button: 0, pointerId: 8, clientX: 200 });
  ui.document.fire('pointermove', { pointerId: 8, clientX: 250 });
  assert.equal(Number(ui.get('timeline-beat-duration').value), 3);
  ui.document.fire('pointercancel', { pointerId: 8 });
  assert.equal(Number(ui.get('timeline-beat-duration').value), 2.5);
  assert.equal(ui.editor.dirty, true);
  assert.equal(ui.state.source, timed);
  ui.click('timeline-apply');
  assert.match(ui.state.source, /From 0\.000 to 2\.500 seconds/);
});

test('reset cancels outstanding pointer listeners before a fresh timeline is opened', () => {
  const ui = harness();
  ui.click('timeline-view-button');
  ui.all().find(node => node.className === 'timeline-edge timeline-edge-right')
    .fire('pointerdown', { button: 0, pointerId: 9, clientX: 200 });
  ui.editor.reset();
  ui.click('timeline-view-button');
  ui.document.fire('pointermove', { pointerId: 9, clientX: 300 });
  assert.equal(Number(ui.get('timeline-beat-duration').value), 2);
  assert.equal(ui.editor.dirty, false);
  assert.equal(ui.state.source, timed);
});

test('a pointer drag cannot mutate timing while the controller becomes busy', () => {
  const ui = harness();
  ui.click('timeline-view-button');
  ui.all().find(node => node.className === 'timeline-edge timeline-edge-right')
    .fire('pointerdown', { button: 0, pointerId: 10, clientX: 200 });
  ui.editor.setBusy(true, true);
  ui.document.fire('pointermove', { pointerId: 10, clientX: 300 });
  assert.equal(ui.editor.dirty, false);
  assert.equal(Number(ui.get('timeline-beat-duration').value), 2);
  ui.document.fire('pointerup', { pointerId: 10, clientX: 300 });
  ui.editor.setBusy(false, true);
  ui.click('timeline-apply');
  assert.equal(ui.state.source, timed);
  assert.deepEqual(ui.state.applied, []);
});
