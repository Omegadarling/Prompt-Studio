import { VIDEO_MODELS, videoModel, formatForModel } from '../model-formats.mjs';

/**
 * Shows the script written for another video model. It follows the script by
 * itself, until someone edits the wording here; then their version is kept and
 * they are told when the script has moved on.
 */
export function createModelOutput({ document, elements: els, getScript, getOptions, onSelect = () => {}, onEdit = () => {} }) {
  let current = 'h3';
  let clip = 0;
  let result = null;
  let failure = '';
  let busy = false;
  let script = '';
  const edits = new Map();
  const buttons = new Map();

  const key = () => JSON.stringify([getScript(), getOptions()]);
  const texts = () => edits.get(current)?.texts ?? result?.parts.map(part => part.text) ?? [];
  const node = (tag, className, text) => { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; };

  for (const model of VIDEO_MODELS) {
    const button = node('button', 'format-choice', model.name);
    button.type = 'button'; button.id = `format-${model.id}`; button.title = model.rules;
    button.addEventListener('click', () => select(model.id));
    buttons.set(model.id, button);
  }
  els['model-formats'].replaceChildren(...buttons.values());

  function read() {
    result = null; failure = ''; script = key();
    if (current === 'h3' || !getScript().trim()) return;
    try { result = formatForModel(current, getScript(), getOptions()); }
    catch (error) { failure = error.message || 'This script could not be written for that model.'; }
    if (clip >= texts().length) clip = 0;
  }
  function render() {
    const model = videoModel(current), other = current !== 'h3', edited = edits.get(current), stale = Boolean(edited) && edited.script !== script, shown = texts();
    for (const [id, button] of buttons) button.setAttribute('aria-pressed', String(id === current));
    els['h3-output'].hidden = other; els['model-output-view'].hidden = !other;
    if (!other) return;
    els['model-output-rules'].textContent = model.rules;
    els['model-output-guide'].href = model.guide; els['model-output-guide'].textContent = `${model.name} guide`;
    els['model-output'].value = shown[clip] ?? ''; els['model-output'].readOnly = busy || !shown.length;
    els['model-output'].placeholder = failure || 'Your script will appear here in this model’s own layout.';
    els['model-output'].setAttribute('aria-label', `Prompt for ${model.name}${shown.length > 1 ? `, clip ${clip + 1} of ${shown.length}` : ''}`);
    els['model-output-clips'].hidden = shown.length < 2;
    els['model-output-clips'].replaceChildren(...shown.map((_, i) => {
      const part = result?.parts[i], button = node('button', 'format-choice', `Clip ${i + 1}${part ? ` · ${part.seconds} s` : ''}`);
      button.type = 'button'; button.setAttribute('aria-pressed', String(i === clip));
      button.addEventListener('click', () => { clip = i; render(); onSelect(current); });
      return button;
    }));
    els['model-output-edited'].hidden = !edited;
    els['model-output-edited-text'].textContent = stale ? 'You edited this version, and the script has changed since.' : 'You edited this version, so it no longer follows the script.';
    const lines = [...(failure ? [['problem', failure]] : []), ...(result?.warnings ?? []).map(text => ['problem', text]), ...(result?.notes ?? []).map(text => ['note', text])];
    els['model-output-notes'].replaceChildren(...lines.map(([kind, text]) => { const item = node('li', '', text); item.dataset.kind = kind; return item; }));
    els['model-output-notes'].hidden = !lines.length;
  }
  /** Write the script again if it changed. Edited versions are kept as they are. */
  function refresh() { if (key() !== script || current !== 'h3' && !result && !failure) read(); render(); }
  function select(id) {
    if (!videoModel(id) || busy && id !== current) return;
    if (id !== current) { current = id; clip = 0; read(); }
    render(); onSelect(current);
  }
  els['model-output'].addEventListener('input', () => {
    if (current === 'h3') return;
    const next = texts().slice(); next[clip] = els['model-output'].value;
    edits.set(current, { texts: next, script: edits.get(current)?.script ?? script });
    render(); onEdit();
  });
  els['model-output-rebuild'].addEventListener('click', () => { if (busy) return; edits.delete(current); read(); render(); onEdit(); els['model-output'].focus(); });
  render();
  return {
    get model() { return current; },
    get name() { return videoModel(current).name; },
    get text() { return current === 'h3' ? '' : texts()[clip] ?? ''; },
    /** What the copy and download buttons call this text. */
    get label() { return texts().length > 1 ? `clip ${clip + 1}` : 'prompt'; },
    get clip() { return texts().length > 1 ? clip + 1 : 0; },
    select, refresh,
    setBusy(value) { busy = Boolean(value); for (const button of buttons.values()) button.disabled = busy; els['model-output-rebuild'].disabled = busy; els['model-output'].readOnly = busy || !texts().length; },
    /** A new result replaces the wording that edits here were made to. */
    forgetEdits() { edits.clear(); },
    snapshot: () => ({ model: current, edits: [...edits].map(([model, edit]) => ({ model, texts: edit.texts })) }),
    restore(saved) {
      edits.clear(); clip = 0; current = videoModel(saved?.model) ? saved.model : 'h3'; read();
      for (const edit of saved?.edits ?? []) if (videoModel(edit.model) && edit.model !== 'h3') edits.set(edit.model, { texts: [...edit.texts], script });
      render();
    },
  };
}
