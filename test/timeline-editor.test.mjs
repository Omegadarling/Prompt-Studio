import test from 'node:test';
import assert from 'node:assert/strict';
import { createTimelineEditor } from '../public/timeline-editor.js';

const ids = ['output-script-view', 'output-timeline-view', 'script-view-button', 'timeline-view-button', 'timeline-tracks', 'timeline-inspector', 'timeline-warnings', 'timeline-status',
  'timeline-behaviour', 'timeline-length', 'timeline-length-field', 'timeline-stretch', 'timeline-dock'];
const h3 = body => `integrated_multimodal_description:\n${body}\n\noverall_soundscape:\nQuiet room tone.\n\nnon_diegetic_music:\nN/A`;
const timed = h3('[Shot 1] A robot stands in a room. From 0 to 2 seconds, it waves. From 2 to 5 seconds, it bows.');
const overlapping = h3('[Shot 1] Mira stands by a door. From 1 to 4 seconds, Mira opens the door. From 2 to 3 seconds, Mira (S1) says <d>[English] Ready.</d> At 4.5 seconds, the door clicks shut.');
const story = [1, 2].map(number => `[chunk ${number}]\ndetailed_description:\nNaturalistic style. [Shot 1] A robot stands. From ${number - 1} to 2 seconds, it waves. From 2 to 5 seconds, it bows.\n\noverall_soundscape:\nRoom tone.`).join('\n\n');

// These are event and geometry stubs, not a browser layout or pointer fidelity test.
function harness({ source = timed, options = { outputFormat: 'h3', duration: 5 }, frames = [] } = {}) {
  const state = { source, options, edits: [], opened: [], undone: 0, redone: 0, shown: [], frames, scrolled: [] };
  let document;
  const listeners = () => ({
    events: new Map(),
    addEventListener(type, callback) { if (!this.events.has(type)) this.events.set(type, new Set()); this.events.get(type).add(callback); },
    removeEventListener(type, callback) { this.events.get(type)?.delete(callback); },
    fire(type, values = {}) {
      const event = { type, target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...values };
      for (const callback of [...(this.events.get(type) || [])]) callback(event);
      return event;
    },
  });
  const element = tagName => ({
    ...listeners(), tagName: tagName.toUpperCase(), id: '', className: '', hidden: false, disabled: false, value: '', checked: false, dataset: {}, style: { setProperty(name, value) { this[name] = value; } }, attributes: {}, children: [], _text: '', offsetHeight: 120,
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); },
    set textContent(value) { this._text = String(value); this.children = []; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    append(...children) { for (const child of children) child.parent = this; this.children.push(...children); },
    replaceChildren(...children) { this._text = ''; this.children = []; this.append(...children); },
    get isConnected() { return all().includes(this); },
    contains(node) { return walk(this).includes(node); },
    closest(selector) { for (let node = this; node; node = node.parent) if (selector.split(',').some(one => one.startsWith('.') ? node.className.split(' ').includes(one.slice(1)) : node.tagName === one.toUpperCase())) return node; return null; },
    focus() { document.activeElement = this; },
    // Like a page: leaving a field enters what was typed, when the focus is already gone.
    blur() { document.activeElement = null; if (this.value !== this.defaultValue) this.fire('change'); },
    select() { this.selected = true; },
    click() { if (!this.disabled) this.fire('click'); },
    scrollIntoView(options) { state.scrolled.push([this.textContent, options.block]); },
    getBoundingClientRect() { return { left: 0, width: 500 }; },
  });
  const elements = Object.fromEntries(ids.map(id => [id, Object.assign(element('div'), { id })]));
  elements['timeline-behaviour'].value = 'link'; elements['timeline-stretch'].checked = true;
  const walk = node => [node, ...node.children.flatMap(walk)], all = () => Object.values(elements).flatMap(walk);
  document = { ...listeners(), activeElement: null, createElement: element, getElementById: id => all().find(node => node.id === id) || null };
  const editor = createTimelineEditor({
    document, elements, getSource: () => state.source, getOptions: () => state.options, getFrames: () => state.frames,
    onEdit(text, details) { if (state.fail) throw new Error('The result is locked.'); state.edits.push(details); state.source = text; if (details.duration) state.options = { ...state.options, duration: details.duration, durationEstimated: false }; },
    onUndo() { state.undone++; }, onRedo() { state.redone++; }, onOpenChange(value) { state.opened.push(value); }, onShowText(start, end) { state.shown.push(state.source.slice(start, end)); },
  });
  editor.setBusy(false, Boolean(source.trim()));
  const get = id => { const item = document.getElementById(id); assert.ok(item, `Missing control ${id}`); return item; };
  const ui = {
    state, document, elements, editor, get, all,
    click(id) { const item = get(id); assert.equal(item.disabled, false, `${id} should be enabled`); item.fire('click'); },
    write(id, value) { const input = get(id); assert.equal(input.disabled, false, `${id} should be enabled`); input.focus(); input.value = String(value); return input; },
    type(id, value, keys) { const input = ui.write(id, value); if (keys) input.fire('keydown', keys); input.fire('change'); },
    press(id, { button = 0, x = 100, y = 100 } = {}) { return document.fire('mousedown', { target: get(id), button, clientX: x, clientY: y }); },
    release(id, { x = 100, y = 100 } = {}) { document.fire('mouseup', { target: get(id), clientX: x, clientY: y }); },
    field: name => Number(get(`timeline-beat-${name}`).value),
    select: (beat, track = 'track-1') => ui.click(`timeline-select-${track}-${beat}`),
    byClass: name => all().filter(node => node.className === name),
    status: () => elements['timeline-status'].textContent,
    bar: beat => ui.byClass('timeline-bar')[beat - 1].style,
  };
  return ui;
}
const opened = options => { const ui = harness(options); ui.click('timeline-view-button'); return ui; };

test('opening and closing the timeline never touches the script', () => {
  const exact = `  ${timed.replaceAll('\n', '\r\n')}\r\n  `, ui = harness({ source: exact });
  ui.click('timeline-view-button');
  assert.equal(ui.editor.isOpen, true);
  assert.equal(ui.elements['output-timeline-view'].hidden, false); assert.equal(ui.elements['output-script-view'].hidden, true);
  assert.equal(ui.elements['timeline-view-button'].attributes['aria-pressed'], 'true');
  ui.select('beat-2');
  ui.click('script-view-button');
  assert.equal(ui.editor.isOpen, false); assert.equal(ui.elements['output-script-view'].hidden, false);
  assert.equal(ui.document.activeElement.id, 'script-view-button');
  assert.equal(ui.state.source, exact); assert.deepEqual(ui.state.edits, []); assert.deepEqual(ui.state.opened, [true, false]);
});

test('typed times go straight into the script, and the timeline shows what it now says', t => {
  const network = t.mock.method(globalThis, 'fetch', () => { throw new Error('Timing must not request inference'); });
  const ui = opened();
  assert.deepEqual(['start', 'end', 'length'].map(ui.field), [0, 2, 2]);
  ui.type('timeline-beat-end', 3);
  assert.equal(ui.state.source, timed.replace('From 0 to 2', 'From 0 to 3.000').replace('From 2 to 5', 'From 3.000 to 5'));
  assert.equal(ui.status(), '“it waves.” now runs from 0 to 3 s.');
  assert.equal(ui.document.activeElement.id, 'timeline-beat-end');
  assert.deepEqual(ui.state.edits[0], { label: 'Retimed “it waves.”', key: 'track-1/beat-1', options: { outputFormat: 'h3', duration: 5, storyboard: { secondsPerChunk: 10, chunkCount: 1 } } });
  ui.type('timeline-beat-length', 1.5);
  assert.match(ui.state.source, /From 0 to 1\.500 seconds, it waves\. From 1\.500 to 5 seconds, it bows\./);
  ui.select('beat-2');
  assert.deepEqual(['start', 'end'].map(ui.field), [1.5, 5]);
  ui.type('timeline-beat-start', 2); assert.equal(ui.state.edits.length, 3);
  ui.type('timeline-beat-start', 2); assert.equal(ui.state.edits.length, 3, 'the same time is not a change');
  assert.equal(network.mock.callCount(), 0);
});

test('a refused time is explained and leaves the script and the fields as they were', () => {
  const ui = opened();
  ui.type('timeline-beat-end', 4.95); assert.match(ui.status(), /too little time for the action after it \(“it bows\.”\)/);
  assert.equal(ui.elements['timeline-status'].dataset.state, 'error'); assert.equal(ui.field('end'), 2);
  ui.type('timeline-beat-end', 9); assert.match(ui.status(), /inside its shot, from 0 to 5 seconds/);
  ui.type('timeline-beat-end', ''); assert.equal(ui.status(), 'Enter a time in seconds.');
  assert.equal(ui.field('end'), 2); assert.equal(ui.document.activeElement.id, 'timeline-beat-end');
  assert.equal(ui.state.source, timed); assert.deepEqual(ui.state.edits, []);
});

test('Tab moves on after a time is entered, and stays when it is refused', () => {
  const ui = opened({ source: overlapping });
  ui.type('timeline-beat-start', 0.5, { key: 'Tab' }); assert.equal(ui.document.activeElement.id, 'timeline-beat-end');
  ui.type('timeline-beat-end', 3.5, { key: 'Tab', shiftKey: true }); assert.equal(ui.document.activeElement.id, 'timeline-beat-start');
  ui.type('timeline-beat-end', 9, { key: 'Tab' }); assert.equal(ui.document.activeElement.id, 'timeline-beat-end');
  ui.type('timeline-beat-length', 2, { key: 'Enter' }); assert.equal(ui.document.activeElement.id, 'timeline-beat-length');
  ui.type('timeline-beat-length', 1.5, { key: 'Tab' }); assert.equal(ui.document.activeElement.id, 'timeline-move-later', 'the last field leads on to the next button that can be used');
  const cuts = opened({ source: h3('[Shot 1] A robot stands. From 0 to 2 seconds, it waves. [Shot 2] At 00:02.000, it turns. From 2 to 5 seconds, it bows.') });
  cuts.type('timeline-cut-track-2', 3, { key: 'Tab' }); assert.match(cuts.state.source, /At 00:03\.000/); assert.equal(cuts.document.activeElement.id, 'timeline-select-track-2-beat-1');
});

test('a typed time goes in when something else is pressed, and the press lands where it was aimed', () => {
  const ui = opened();
  ui.write('timeline-beat-start', 0.5); ui.press('timeline-beat-end');
  assert.match(ui.state.source, /From 0\.500 to 2 seconds/); assert.equal(ui.document.activeElement, ui.get('timeline-beat-end'), 'the next number goes into the field that was clicked'); assert.equal(ui.get('timeline-beat-end').selected, true);
  ui.type('timeline-beat-end', 1.5); assert.match(ui.state.source, /From 0\.500 to 1\.500 seconds/);
  ui.write('timeline-beat-end', 1.8); ui.press('timeline-select-track-1-beat-2'); assert.match(ui.elements['timeline-inspector'].textContent, /it waves/, 'a button acts on release');
  ui.release('timeline-select-track-1-beat-2'); assert.match(ui.state.source, /From 0\.500 to 1\.800 seconds/); assert.match(ui.elements['timeline-inspector'].textContent, /it bows/);
  const edits = ui.state.edits.length; ui.write('timeline-beat-end', 4); ui.press('timeline-move-earlier'); ui.release('timeline-beat-start', { x: 300 }); assert.equal(ui.state.edits.length, edits + 1, 'letting go somewhere else only enters the time');
  ui.release('timeline-move-earlier'); assert.equal(ui.state.edits.length, edits + 1, 'and is not remembered');
  ui.write('timeline-beat-end', 4.5); ui.press('timeline-move-earlier'); ui.release('timeline-show-text', { y: 104 }); assert.equal(ui.state.edits.length, edits + 3, 'the panel may have moved under a still pointer'); assert.deepEqual(ui.state.shown, []); assert.match(ui.status(), /moved earlier/);
  ui.press('timeline-move-later'); ui.release('timeline-move-later'); assert.equal(ui.state.edits.length, edits + 3, 'without typing the page does its own clicking');
  ui.write('timeline-beat-end', 1.5); ui.press('timeline-move-later', { button: 2 }); ui.release('timeline-move-later'); assert.equal(ui.state.edits.length, edits + 4, 'a right click only enters the time');
});

test('leaving a changed field for something outside the timeline does not pull the focus back', () => {
  const ui = opened(), brief = { id: 'prompt' };
  for (const [id, value] of [['timeline-beat-end', 2.5], ['timeline-beat-end', ''], ['timeline-beat-end', 99], ['timeline-length', 6]]) {
    const field = ui.write(id, value); ui.document.activeElement = brief; field.fire('change');
    assert.equal(ui.document.activeElement, brief, `${id} ${value}`);
  }
  assert.match(ui.state.source, /From 0 to 3\.000 seconds/, 'both real changes went in');
});

test('a bar can be dragged straight after typing, and a drag that cannot start leaves nothing hanging', () => {
  const ui = opened();
  ui.write('timeline-beat-end', 1); ui.get('timeline-move-track-1-beat-2').fire('pointerdown', { button: 0, pointerId: 1, clientX: 100 }); assert.match(ui.state.source, /From 0 to 1\.000 seconds/); assert.match(ui.elements['timeline-inspector'].textContent, /it bows/);
  const grip = ui.get('timeline-move-track-1-beat-2'); grip.fire('pointerup', { pointerId: 1, clientX: 100 });
  const lost = ui.get('timeline-end-track-1-beat-1'); lost.setPointerCapture = () => { throw new Error('InvalidStateError'); };
  lost.fire('pointerdown', { button: 0, pointerId: 2, clientX: 100 }); lost.fire('pointermove', { pointerId: 2, clientX: 300 }); assert.equal(ui.field('end'), 1);
  const edge = ui.get('timeline-end-track-1-beat-2'); edge.fire('pointerdown', { button: 0, pointerId: 3, clientX: 500 }); edge.fire('pointerup', { pointerId: 3, clientX: 400 });
  assert.match(ui.state.source, /From 1\.000 to 4\.000 seconds/, 'the next drag works');
});

test('the chosen action stays clear of the time fields', () => {
  const ui = opened({ source: overlapping }), last = () => ui.state.scrolled.at(-1);
  ui.select('beat-3'); assert.match(last()[0], /the door clicks shut/); assert.equal(last()[1], 'nearest'); assert.equal(ui.elements['output-timeline-view'].style['--dock'], '120px');
  ui.get('timeline-select-track-1-beat-3').fire('keydown', { key: 'ArrowUp' }); assert.match(last()[0], /Ready/);
  const seen = ui.state.scrolled.length, edge = ui.get('timeline-end-track-1-beat-1');
  edge.fire('pointerdown', { button: 0, pointerId: 1, clientX: 100 }); edge.fire('pointermove', { pointerId: 1, clientX: 160 }); assert.equal(ui.state.scrolled.length, seen, 'nothing scrolls during a drag');
  edge.fire('pointerup', { pointerId: 1, clientX: 160 }); assert.match(last()[0], /opens the door/);
  ui.editor.refresh(); const quiet = ui.state.scrolled.length; ui.editor.refresh(); assert.equal(ui.state.scrolled.length, quiet, 'nor when the script is only read again');
});

test('an action moves as a whole when its start passes its end, and a moment has one time', () => {
  const ui = opened({ source: overlapping });
  ui.select('beat-2'); assert.match(ui.elements['timeline-inspector'].textContent, /Mira says “Ready\.”/);
  ui.type('timeline-beat-start', 4); assert.deepEqual(['start', 'end'].map(ui.field), [4, 5]);
  ui.select('beat-3');
  assert.equal(ui.document.getElementById('timeline-beat-end'), null); assert.equal(ui.document.getElementById('timeline-beat-length'), null);
  ui.type('timeline-beat-start', 4.75);
  assert.equal(ui.status(), '“the door clicks shut.” now happens at 4.75 s.');
  assert.equal(ui.state.source, overlapping.replace('From 2 to 3', 'From 4.000 to 5.000').replace('At 4.5', 'At 4.750'));
});

test('a drag moves the bars as it goes and changes the script once, on release', () => {
  const ui = opened(), edge = ui.get('timeline-end-track-1-beat-1');
  // The stub lane is 500 px wide for a 5 second shot.
  edge.fire('pointerdown', { button: 0, pointerId: 7, clientX: 200 });
  edge.fire('pointermove', { pointerId: 7, clientX: 252 });
  assert.equal(ui.bar(1).width, 'max(50%, 22px)'); assert.equal(ui.bar(2).left, 'min(50%, calc(100% - 22px))', 'the touching action follows');
  assert.equal(ui.field('end'), 2.5); assert.match(ui.byClass('timeline-time')[1].textContent, /^2\.5–5 s$/);
  assert.equal(ui.state.source, timed, 'nothing is written while dragging');
  edge.fire('pointermove', { pointerId: 8, clientX: 900 }); assert.equal(ui.field('end'), 2.5, 'another finger is ignored');
  edge.fire('pointerup', { pointerId: 7, clientX: 300 });
  assert.equal(ui.state.source, timed.replace('From 0 to 2', 'From 0 to 3.000').replace('From 2 to 5', 'From 3.000 to 5'));
  assert.equal(ui.state.edits.length, 1); assert.equal(ui.state.edits[0].key, '', 'each drag is its own step to undo');
  assert.equal(ui.document.activeElement.id, 'timeline-end-track-1-beat-1');
  edge.fire('pointermove', { pointerId: 7, clientX: 100 }); assert.equal(ui.state.edits.length, 1, 'a finished drag no longer listens');
  const far = ui.get('timeline-end-track-1-beat-1');
  far.fire('pointerdown', { button: 0, pointerId: 9, clientX: 300 }); far.fire('pointerup', { pointerId: 9, clientX: 4000 });
  assert.match(ui.state.source, /From 0 to 4\.900 seconds/, 'an edge stops where the next action would vanish');
});

test('whole actions drag within their shot, snap to neighbours, and move finely with Ctrl', () => {
  const ui = opened({ source: overlapping });
  ui.get('timeline-behaviour').value = 'free';
  const drag = (beat, from, to, keys = {}) => { const grip = ui.get(`timeline-move-track-1-${beat}`); grip.fire('pointerdown', { button: 0, pointerId: 1, clientX: from }); grip.fire('pointerup', { pointerId: 1, clientX: to, ...keys }); };
  drag('beat-2', 250, 0); assert.deepEqual(['start', 'end'].map(ui.field), [0, 1], 'it stops at the start and keeps its length');
  drag('beat-2', 100, 205); assert.equal(ui.field('start'), 1, 'it catches on the edge of another action');
  drag('beat-2', 100, 137); assert.equal(ui.field('start'), 1.4);
  drag('beat-2', 100, 137, { ctrlKey: true }); assert.equal(ui.field('start'), 1.77);
  const edits = ui.state.edits.length; drag('beat-2', 100, 101); assert.equal(ui.state.edits.length, edits, 'a click with a shaky hand only selects');
  assert.equal(ui.document.getElementById('timeline-start-track-1-beat-3'), null, 'a moment has no edges');
});

test('cancelling a drag, or the app becoming busy, puts everything back', () => {
  for (const cancel of [ui => ui.document.fire('keydown', { key: 'Escape' }), ui => ui.get('timeline-end-track-1-beat-1').fire('pointercancel', { pointerId: 4 }), ui => { ui.editor.setBusy(true); ui.editor.setBusy(false); }]) {
    const ui = opened(), edge = ui.get('timeline-end-track-1-beat-1');
    edge.fire('pointerdown', { button: 0, pointerId: 4, clientX: 200 }); edge.fire('pointermove', { pointerId: 4, clientX: 350 });
    assert.equal(ui.field('end'), 3.5);
    cancel(ui);
    assert.equal(ui.field('end'), 2); assert.equal(ui.bar(1).width, 'max(40%, 22px)'); assert.match(ui.status(), /Nothing changed/);
    edge.fire('pointerup', { pointerId: 4, clientX: 350 });
    assert.equal(ui.state.source, timed); assert.deepEqual(ui.state.edits, []);
  }
});

test('arrow keys move bars and edges in small, large and fine steps', () => {
  const ui = opened({ source: overlapping }), press = (id, keys) => ui.get(id).fire('keydown', keys);
  press('timeline-move-track-1-beat-2', { key: 'ArrowRight' }); assert.deepEqual(['start', 'end'].map(ui.field), [2.1, 3.1]);
  assert.equal(ui.document.activeElement.id, 'timeline-move-track-1-beat-2'); assert.equal(ui.state.edits[0].key, 'track-1/beat-2/move', 'repeated presses can undo together');
  press('timeline-start-track-1-beat-2', { key: 'ArrowLeft' }); assert.equal(ui.field('start'), 2);
  press('timeline-end-track-1-beat-2', { key: 'ArrowRight', shiftKey: true }); assert.equal(ui.field('end'), 4.1);
  press('timeline-end-track-1-beat-2', { key: 'ArrowRight', ctrlKey: true }); assert.equal(ui.field('end'), 4.11);
  press('timeline-end-track-1-beat-2', { key: 'Enter' }); assert.equal(ui.state.edits.length, 4);
  press('timeline-select-track-1-beat-2', { key: 'ArrowDown' }); assert.equal(ui.document.activeElement.id, 'timeline-select-track-1-beat-3');
  press('timeline-select-track-1-beat-3', { key: 'ArrowDown' }); assert.equal(ui.document.activeElement.id, 'timeline-select-track-1-beat-3');
  press('timeline-select-track-1-beat-3', { key: 'ArrowUp' }); assert.equal(ui.document.activeElement.id, 'timeline-select-track-1-beat-2');
});

test('the chosen behaviour decides what else moves', () => {
  const source = h3('[Shot 1] A robot stands. From 0 to 2 seconds, it waves. From 2 to 3 seconds, it bows. From 3 to 4 seconds, it turns.');
  for (const [mode, expected] of [['link', /From 0 to 2\.500 .* From 2\.500 to 3 .* From 3 to 4/], ['push', /From 0 to 2\.500 .* From 2\.500 to 3\.500 .* From 3\.500 to 4\.500/], ['free', /From 0 to 2\.500 .* From 2 to 3 .* From 3 to 4/]]) {
    const ui = opened({ source }); ui.get('timeline-behaviour').value = mode;
    ui.type('timeline-beat-end', 2.5); assert.match(ui.state.source, expected, mode);
  }
});

test('actions trade places, split and spread from the buttons beside them', () => {
  const ui = opened({ source: h3('[Shot 1] A robot stands. From 0 to 2 seconds, it waves. It smiles. From 2 to 5 seconds, it bows.') });
  assert.equal(ui.get('timeline-move-earlier').disabled, true);
  ui.click('timeline-move-later');
  assert.match(ui.state.source, /From 0\.000 to 3\.000 seconds, it bows\. From 3\.000 to 5\.000 seconds, it waves\. It smiles\.|From 0 to 3\.000 seconds, it bows\. From 3\.000 to 5 seconds, it waves\. It smiles\./);
  assert.match(ui.elements['timeline-inspector'].textContent, /it waves/, 'the moved action stays selected');
  assert.equal(ui.get('timeline-move-later').disabled, true);
  assert.equal(ui.get('timeline-split').textContent, 'Split into 2 actions'); ui.click('timeline-split');
  assert.equal(ui.byClass('timeline-row').length, 3); assert.equal(ui.document.getElementById('timeline-split'), null);
  ui.click('timeline-spread-track-1'); assert.match(ui.status(), /Shot 1 is spaced evenly/);
  assert.match(ui.state.source, /From 0(?:\.000)? to 1\.700 seconds, it bows\. From 1\.700 to 3\.300 seconds, it waves\. From 3\.300 to 5(?:\.000)? seconds, it smiles\./);
  ui.click('timeline-show-text'); assert.match(ui.state.shown[0], /^From 1\.700 to 3\.300 seconds, it waves\.$/);
});

test('cuts and the clip’s length are edited in place', () => {
  const ui = opened({ source: h3('[Shot 1] A robot stands. From 0 to 3 seconds, it waves. [Shot 2] At 00:03.000, it turns. From 3 to 5 seconds, it bows.') });
  ui.type('timeline-cut-track-2', 2.5);
  assert.match(ui.state.source, /From 0 to 2\.500 seconds, it waves\. \[Shot 2\] At 00:02\.500, it turns\. From 2\.500 to 5 seconds/); assert.equal(ui.status(), 'Shot 2 now begins at 2.5 s.');
  ui.type('timeline-cut-track-2', 4.99); assert.match(ui.status(), /without squeezing out an action/); assert.equal(ui.get('timeline-cut-track-2').value, '2.5');
  ui.type('timeline-length', 10);
  assert.match(ui.state.source, /From 0 to 5\.000 seconds, it waves\. \[Shot 2\] At 00:05\.000, it turns\. From 5\.000 to 10\.000 seconds/);
  assert.equal(ui.state.edits.at(-1).duration, 10); assert.equal(ui.elements['timeline-length'].value, '10');
  ui.elements['timeline-stretch'].checked = false; const before = ui.state.source; ui.type('timeline-length', 12);
  assert.equal(ui.state.source, before); assert.equal(ui.state.options.duration, 12);
  ui.type('timeline-length', 0); assert.match(ui.status(), /between 0 and 600/);
});

test('a script with no saved length says so until one is set, and setting it stretches nothing', () => {
  const ui = opened({ options: { outputFormat: 'h3', duration: 5, durationEstimated: true } });
  assert.match(ui.elements['timeline-warnings'].textContent, /no saved length, so the timeline uses 5 s/); assert.equal(ui.elements['timeline-stretch'].disabled, true);
  ui.type('timeline-length', 8);
  assert.equal(ui.state.source, timed); assert.equal(ui.state.options.duration, 8); assert.equal(ui.elements['timeline-warnings'].textContent, '');
});

test('storyboards read on the whole video’s clock while the script keeps each chunk’s own', () => {
  const ui = opened({ source: story, options: { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: 2 } } });
  assert.deepEqual(ui.byClass('timeline-range').map(node => node.textContent), ['0–10.13 s', '10.13–19.33 s']);
  assert.equal(ui.elements['timeline-length-field'].hidden, true);
  ui.select('beat-2', 'track-2');
  assert.deepEqual(['start', 'end'].map(ui.field), [11.208, 14.208]); assert.match(ui.elements['timeline-inspector'].textContent, /script writes this as 2 to 5 s/);
  ui.type('timeline-beat-start', 12);
  assert.match(ui.state.source.slice(ui.state.source.indexOf('[chunk 2]')), /From 1 to 2\.792 seconds, it waves\. From 2\.792 to 5 seconds, it bows\./);
  assert.equal(ui.field('start'), 12, 'the time reads back exactly as it was typed');
  assert.equal(ui.state.source.slice(0, ui.state.source.indexOf('[chunk 2]')), story.slice(0, story.indexOf('[chunk 2]')));
});

test('estimates, problems and rushed lines are pointed out where they are', () => {
  const guessed = opened({ source: h3('[Shot 1] A robot stands. It waves. It bows.') });
  assert.match(guessed.elements['timeline-tracks'].textContent, /Estimated times/); assert.deepEqual(guessed.byClass('timeline-row').map(row => row.dataset.estimated), ['true', 'true']);
  assert.equal(guessed.get('timeline-spread-track-1').textContent, 'Write these times in'); guessed.click('timeline-spread-track-1');
  assert.match(guessed.state.source, /From 0\.000 to 2\.500 seconds, it waves\. From 2\.500 to 5\.000 seconds, it bows\./); assert.doesNotMatch(guessed.elements['timeline-tracks'].textContent, /Estimated/);
  const wrong = opened({ source: timed.replace('From 2 to 5', 'From 2 to 30') });
  assert.match(wrong.elements['timeline-warnings'].textContent, /one action is timed outside the shot/); assert.deepEqual(wrong.byClass('timeline-row').map(row => row.dataset.invalid), ['false', 'true']);
  wrong.select('beat-2'); assert.match(wrong.elements['timeline-inspector'].textContent, /puts this from 2 to 30 s, but its shot runs from 0 to 5 s/);
  wrong.type('timeline-beat-end', 4); assert.equal(wrong.elements['timeline-warnings'].textContent, ''); assert.match(wrong.state.source, /From 0\.000 to 4\.000|From 2 to 4\.000/);
  const rushed = opened({ source: h3('[Shot 1] Mira stands. From 0 to 1 seconds, Mira (S1) says <d>[English] We should really leave before the tide comes in.</d> From 1 to 5 seconds, she runs.') });
  assert.match(rushed.byClass('timeline-flag')[0].textContent, /too fast to say/); assert.match(rushed.elements['timeline-inspector'].textContent, /need about 3\.6 s at a natural pace, and they have 1 s/);
});

test('shots with nothing to time show their text and why', () => {
  const ui = opened({ source: h3('[Shot 1] A robot stands in one continuous shot.') });
  assert.match(ui.elements['timeline-tracks'].textContent, /one continuous moment/); assert.match(ui.elements['timeline-tracks'].textContent, /one continuous shot/);
  assert.equal(ui.elements['timeline-inspector'].hidden, true);
});

test('a script that changed elsewhere is read again instead of being overwritten', () => {
  const ui = opened(), newer = timed.replace('it bows', 'it spins');
  ui.state.source = newer; ui.type('timeline-beat-end', 3);
  assert.equal(ui.state.source, newer); assert.deepEqual(ui.state.edits, []); assert.match(ui.status(), /read again/); assert.match(ui.elements['timeline-tracks'].textContent, /it spins/);
  ui.type('timeline-beat-end', 3); assert.match(ui.state.source, /From 3\.000 to 5 seconds, it spins/);
  ui.state.source = h3('[Shot 1] Rain falls. From 0 to 5 seconds, a door opens.'); ui.editor.refresh(); assert.match(ui.elements['timeline-inspector'].textContent, /a door opens/);
  ui.state.options = { outputFormat: 'h3', duration: NaN }; ui.editor.refresh(); assert.match(ui.status(), /Set a clip length/);
});

test('a change the app cannot take leaves the timeline on the real script', () => {
  const ui = opened(); ui.state.fail = true;
  ui.type('timeline-beat-end', 3); assert.equal(ui.status(), 'The result is locked. Nothing was lost.'); assert.equal(ui.field('end'), 2); assert.equal(ui.state.source, timed);
  ui.state.fail = false; ui.type('timeline-beat-end', 3); assert.equal(ui.state.edits.length, 1);
});

test('busy locks every control, and losing the output closes the timeline', () => {
  const ui = opened(); ui.editor.setBusy(true);
  for (const id of ['timeline-beat-end', 'timeline-end-track-1-beat-1', 'timeline-move-track-1-beat-1', 'timeline-behaviour', 'timeline-length', 'script-view-button']) assert.equal(ui.get(id).disabled, true, id);
  ui.get('timeline-end-track-1-beat-1').fire('keydown', { key: 'ArrowRight' }); ui.get('timeline-end-track-1-beat-1').fire('pointerdown', { button: 0, pointerId: 1, clientX: 0 });
  const input = ui.get('timeline-beat-end'); input.value = '3'; input.fire('change');
  assert.equal(ui.state.source, timed); assert.equal(ui.editor.isOpen, true, 'work in progress keeps the view');
  ui.editor.setBusy(false); ui.type('timeline-beat-end', 3); assert.equal(ui.state.edits.length, 1);
  ui.editor.setBusy(false, false); assert.equal(ui.editor.isOpen, false); assert.equal(ui.elements['timeline-view-button'].disabled, true);
  const blocked = harness(); blocked.editor.setBusy(true); blocked.editor.open(); assert.equal(blocked.editor.isOpen, false);
});

test('undo and redo keys reach the app, except while a time is being typed', () => {
  const ui = opened(), press = (target, keys) => ui.elements['output-timeline-view'].fire('keydown', { target, ...keys });
  press(ui.get('timeline-select-track-1-beat-1'), { key: 'z', ctrlKey: true }); press(ui.get('timeline-beat-end'), { key: 'Z', metaKey: true, shiftKey: true }); press(ui.get('timeline-beat-end'), { key: 'y', ctrlKey: true });
  assert.deepEqual([ui.state.undone, ui.state.redone], [1, 2]);
  const input = ui.get('timeline-beat-end'); input.value = '3'; press(input, { key: 'z', ctrlKey: true }); assert.equal(ui.state.undone, 1);
});

test('storyboard pictures sit at their times above the actions', () => {
  const ui = opened({ source: story, options: { outputFormat: 'storyboard', storyboard: { secondsPerChunk: 10, chunkCount: 2 } }, frames: [{ label: 'Frame 1', time: 0, url: 'blob:a' }, { label: 'Frame 2', time: 5 }, { label: 'Frame 3', time: 12 }] });
  assert.deepEqual(ui.byClass('timeline-frames').map(strip => strip.children.map(frame => frame.textContent)), [['Frame 1', 'Frame 2'], ['Frame 3']]);
});
