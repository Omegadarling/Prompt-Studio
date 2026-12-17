import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelOutput } from '../public/model-output.js';

const ids = ['model-formats', 'h3-output', 'model-output-view', 'model-output', 'model-output-rules', 'model-output-guide', 'model-output-clips', 'model-output-notes', 'model-output-edited', 'model-output-edited-text', 'model-output-rebuild'];
const h3 = body => `integrated_multimodal_description:\n${body}\n\noverall_soundscape:\nRain.\n\nnon_diegetic_music:\nN/A`;
const script = h3('[Shot 1] A fox sits. From 0 to 5 seconds, it turns.');
function setup(options = {}) {
  const state = { script, options: { duration: 5, assets: [] }, selected: [], edited: 0, ...options };
  const element = () => ({ listeners: {}, children: [], dataset: {}, attributes: {}, textContent: '', value: '', hidden: false, disabled: false, addEventListener(type, handler) { this.listeners[type] = handler; }, setAttribute(name, value) { this.attributes[name] = value; }, replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); }, focus() {} });
  const els = Object.fromEntries(ids.map(id => [id, element()]));
  const output = createModelOutput({ document: { createElement: element }, elements: els, getScript: () => state.script, getOptions: () => state.options, onSelect: id => state.selected.push(id), onEdit: () => state.edited++ });
  return { state, els, output, notes: () => els['model-output-notes'].children.map(item => item.textContent), choose: id => els['model-formats'].children.find(button => button.id === `format-${id}`).listeners.click(), type(value) { els['model-output'].value = value; els['model-output'].listeners.input(); } };
}

test('choosing a model shows the script in its layout, and H3 brings the script back', () => {
  const ui = setup();
  assert.deepEqual(ui.els['model-formats'].children.map(button => button.textContent), ['MiniMax H3', 'HappyWan', 'PixVerse V7', 'Seedance 2.5', 'Magi-2']);
  assert.equal(ui.els['model-output-view'].hidden, true); assert.equal(ui.output.text, '');
  ui.choose('seedance');
  assert.equal(ui.els['h3-output'].hidden, true); assert.match(ui.els['model-output'].value, /0s-5s: A fox sits\. It turns\./); assert.equal(ui.output.name, 'Seedance 2.5'); assert.equal(ui.output.text, ui.els['model-output'].value);
  assert.match(ui.els['model-output-guide'].href, /^https:\/\/docs\.byteplus\.com\//); assert.deepEqual(ui.notes(), ['Set the length to 5 s.']); assert.equal(ui.els['model-output-clips'].hidden, true);
  ui.choose('h3'); assert.equal(ui.els['h3-output'].hidden, false); assert.deepEqual(ui.state.selected, ['seedance', 'h3']); assert.equal(ui.state.script, script, 'the script itself never changes');
});

test('it follows the script until someone edits it, and never overwrites their version', () => {
  const ui = setup(); ui.choose('pixverse');
  ui.state.script = h3('[Shot 1] A fox sits. From 0 to 5 seconds, it yawns.'); ui.output.refresh(); assert.match(ui.output.text, /It yawns/);
  ui.type('My own wording'); assert.equal(ui.state.edited, 1); assert.equal(ui.els['model-output-edited'].hidden, false); assert.match(ui.els['model-output-edited-text'].textContent, /no longer follows/);
  ui.state.script = script; ui.output.refresh(); assert.equal(ui.output.text, 'My own wording'); assert.match(ui.els['model-output-edited-text'].textContent, /script has changed since/);
  ui.choose('happywan'); assert.match(ui.output.text, /Overall Setup/); ui.choose('pixverse'); assert.equal(ui.output.text, 'My own wording');
  ui.els['model-output-rebuild'].listeners.click(); assert.match(ui.output.text, /It turns/); assert.equal(ui.els['model-output-edited'].hidden, true);
});

test('a long video is shown clip by clip, each edited on its own', () => {
  const ui = setup({ script: h3('[Shot 1] A room. From 0 to 20 seconds, it fills. From 20 to 40 seconds, it drains.'), options: { duration: 40, assets: [] } }); ui.choose('seedance');
  assert.deepEqual(ui.els['model-output-clips'].children.map(button => button.textContent), ['Clip 1 · 20 s', 'Clip 2 · 20 s']); assert.equal(ui.output.label, 'clip 1');
  ui.els['model-output-clips'].children[1].listeners.click(); assert.match(ui.output.text, /It drains/); assert.equal(ui.output.clip, 2);
  ui.type('Second clip, mine'); ui.els['model-output-clips'].children[0].listeners.click(); assert.match(ui.output.text, /It fills/);
  ui.state.options = { duration: 5, assets: [] }; ui.state.script = script; ui.output.forgetEdits(); ui.output.refresh(); assert.equal(ui.els['model-output-clips'].hidden, true);
});

test('problems are explained instead of shown as an empty box, and busy locks the choices', () => {
  const ui = setup({ script: 'overall_soundscape:\nRain.' }); ui.choose('happywan');
  assert.equal(ui.output.text, ''); assert.match(ui.notes()[0], /main description is missing/); assert.equal(ui.els['model-output'].readOnly, true);
  ui.state.script = ''; ui.output.refresh(); assert.deepEqual(ui.notes(), []);
  ui.output.setBusy(true); ui.choose('seedance'); assert.equal(ui.output.model, 'happywan'); assert.ok(ui.els['model-formats'].children.every(button => button.disabled));
});

test('the chosen model and edited wording are saved and restored with a project', () => {
  const ui = setup(); ui.choose('seedance'); ui.type('Mine'); const saved = JSON.parse(JSON.stringify(ui.output.snapshot()));
  assert.deepEqual(saved, { model: 'seedance', edits: [{ model: 'seedance', texts: ['Mine'] }] });
  const other = setup(); other.output.restore(saved); assert.equal(other.output.text, 'Mine'); assert.equal(other.els['model-output-view'].hidden, false); other.output.restore(undefined); assert.equal(other.output.model, 'h3');
  other.output.restore({ model: 'unknown', edits: [{ model: 'unknown', texts: ['x'] }] }); assert.equal(other.output.model, 'h3');
});
