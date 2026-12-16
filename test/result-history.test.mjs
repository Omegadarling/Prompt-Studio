import test from 'node:test';
import assert from 'node:assert/strict';
import { createResultHistory } from '../public/result-history.js';

function setup(options = {}) {
  const ui = { text: '', time: 0 };
  ui.history = createResultHistory({ capture: () => ui.text ? { text: ui.text } : null, same: (a, b) => a.text === b.text, now: () => ui.time, ...options });
  ui.change = (text, label, key) => { ui.history.settle(); ui.text = text; ui.history.record(label, key); };
  ui.restore = entry => { if (entry) ui.text = entry.state.text; return ui.text; };
  ui.labels = () => ui.history.list().map(entry => `${entry.current ? '*' : ''}${entry.label}`);
  return ui;
}

test('changes undo and redo in order, and a new change replaces what was undone', () => {
  const ui = setup();
  assert.equal(ui.history.canUndo, false); assert.equal(ui.history.undo(), null);
  ui.change('one', 'Generated'); ui.change('two', 'AI fix'); ui.change('three', 'Timing change');
  assert.deepEqual(ui.labels(), ['*Timing change', 'AI fix', 'Generated']);
  assert.equal(ui.restore(ui.history.undo()), 'two'); assert.equal(ui.restore(ui.history.undo()), 'one');
  assert.equal(ui.history.canUndo, false); assert.equal(ui.history.undo(), null);
  assert.equal(ui.restore(ui.history.redo()), 'two'); assert.equal(ui.history.canRedo, true);
  ui.change('four', 'Generated'); assert.equal(ui.history.canRedo, false);
  assert.deepEqual(ui.labels(), ['*Generated', 'AI fix', 'Generated']);
});

test('typing becomes a version only when something would replace it, so undo never loses it', () => {
  const ui = setup();
  ui.change('generated', 'Generated'); ui.text = 'generated, then typed';
  assert.equal(ui.history.canUndo, true); assert.equal(ui.history.list().length, 1);
  assert.equal(ui.restore(ui.history.undo()), 'generated'); assert.equal(ui.restore(ui.history.redo()), 'generated, then typed');
  assert.deepEqual(ui.labels(), ['*Edited by hand', 'Generated']);
  ui.restore(ui.history.undo()); ui.text = 'another direction'; assert.equal(ui.history.canRedo, false, 'typing after undo starts a new branch');
  assert.equal(ui.restore(ui.history.undo()), 'generated'); assert.equal(ui.restore(ui.history.redo()), 'another direction');
  const pasted = setup(); pasted.text = 'pasted'; pasted.change('fixed', 'AI fix'); assert.deepEqual(pasted.labels(), ['*AI fix', 'Started with your text']);
});

test('repeated small steps of one kind count as a single change', () => {
  const ui = setup(); ui.change('0', 'Generated');
  for (const step of ['1', '2', '3']) { ui.time += 400; ui.change(step, 'Retimed', 'beat-1'); }
  assert.equal(ui.history.list().length, 2); ui.time += 2000; ui.change('4', 'Retimed', 'beat-1'); ui.time += 100; ui.change('5', 'Retimed', 'beat-2');
  assert.equal(ui.history.list().length, 4); assert.equal(ui.restore(ui.history.undo()), '4'); assert.equal(ui.restore(ui.history.undo()), '3'); assert.equal(ui.restore(ui.history.undo()), '0');
  ui.restore(ui.history.redo()); ui.change('6', 'Retimed', 'beat-1'); assert.equal(ui.restore(ui.history.undo()), '3', 'a step after undo never rewrites an older version');
});

test('any version can be reopened, and only the newest are kept', () => {
  const ui = setup({ limit: 3 }); for (const text of ['a', 'b', 'c', 'd']) ui.change(text, text.toUpperCase());
  assert.deepEqual(ui.labels(), ['*D', 'C', 'B']);
  const oldest = ui.history.list().at(-1); assert.equal(ui.restore(ui.history.open(oldest.id)), 'b'); assert.deepEqual(ui.labels(), ['D', 'C', '*B']);
  assert.equal(ui.history.open(oldest.id), null); assert.equal(ui.history.open(999), null); ui.history.record('Nothing new'); assert.equal(ui.history.list().length, 3);
  ui.history.clear(); assert.deepEqual(ui.history.list(), []); assert.equal(ui.history.canRedo, false);
});
