import { parseTimeline, resizeTimelineBeat, moveTimelineBeat, applyTimeline, MIN_BEAT_DURATION } from '../timeline.mjs';

const seconds = value => `${Number(Number(value).toFixed(2))}s`;
const minimum = beat => beat?.minDuration ?? MIN_BEAT_DURATION;
const contextKey = options => JSON.stringify(options.outputFormat === 'storyboard' ? ['storyboard', options.storyboard?.secondsPerChunk, options.storyboard?.chunkCount] : ['h3', options.duration]);
const caption = beat => beat.kind === 'gap' ? 'Unspecified interval' : (beat.label || beat.text || 'Action').replace(/\s+/g, ' ').trim();

// Draft timing lives here until an explicit Apply. Merely opening this view never changes source text.
export function createTimelineEditor({ document, elements, getSource, getOptions, onApply, onChange = () => {}, onReveal = () => {} }) {
  const ids = ['output-script-view', 'output-timeline-view', 'script-view-button', 'timeline-view-button', 'timeline-tracks', 'timeline-inspector', 'timeline-warnings', 'timeline-status', 'timeline-apply', 'timeline-discard'];
  const els = Object.fromEntries(ids.map(id => [id, elements[id]]));
  let model = null;
  let opened = false;
  let busy = false;
  let hasOutput = false;
  let selected = null;
  let dragged = null;
  let cancelPointer = null;
  let releasePointer = null;
  let renderedControls = [];
  let trackViewports = new Map();
  let contextualWarning = '';
  let openedContext = '';

  const dirty = () => Boolean(model?.dirty);
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (text, className, handler) => {
    const element = node('button', className, text);
    element.type = 'button';
    element.addEventListener('click', handler);
    return element;
  };
  function status(message, error = false) {
    els['timeline-status'].textContent = message;
    els['timeline-status'].dataset.state = error ? 'error' : '';
  }
  function sync() {
    els['output-script-view'].hidden = opened;
    els['output-timeline-view'].hidden = !opened;
    els['script-view-button'].setAttribute('aria-pressed', String(!opened));
    els['timeline-view-button'].setAttribute('aria-pressed', String(opened));
    els['script-view-button'].disabled = busy;
    els['timeline-view-button'].disabled = busy || !hasOutput;
    els['timeline-apply'].disabled = busy || !hasOutput || !model;
    els['timeline-discard'].disabled = busy;
    for (const control of renderedControls) control.disabled = busy || !hasOutput || control.dataset.fixed === 'true';
  }
  function notify() { sync(); onChange(); }
  function requireDecision() {
    if (!dirty()) return false;
    status('You have unapplied timeline edits. Apply them or Discard them before returning to Script, saving, opening a project, or generating again.');
    onReveal(els['timeline-apply']);
    els['timeline-apply'].focus();
    return true;
  }
  function reset() {
    if (cancelPointer) cancelPointer();
    model = null; opened = false; selected = null; dragged = null;
    renderedControls = [];
    status(''); notify();
  }
  function requestScript() {
    if (busy || requireDecision()) return;
    reset(); els['script-view-button'].focus();
  }
  function open() {
    if (busy || !hasOutput || opened || !getSource().trim()) return;
    try {
      const options = getOptions();
      model = parseTimeline(getSource(), options);
      openedContext = contextKey(options);
      contextualWarning = options.durationEstimated ? 'This older or manually entered result has no saved duration. The current Duration setting is used as an estimate.' : '';
      opened = true;
      const track = model.tracks.find(item => item.beats.length) || model.tracks.find(item => item.previewBlocks?.length);
      selected = track ? { trackId: track.id, beatId: (track.beats[0] || track.previewBlocks[0]).id } : null;
      render();
      status(model.tracks.some(item => item.editable)
        ? 'Select a block to edit its duration or order. Rows needing attention show their complete text as read-only previews.'
        : 'The complete narrative is shown below as a read-only preview. Fix the listed format or timing issues in Script to enable editing.');
      notify();
    } catch (error) {
      model = null; opened = true;
      els['timeline-tracks'].replaceChildren(); els['timeline-inspector'].replaceChildren(); els['timeline-warnings'].replaceChildren();
      status(error.message || 'This script could not be opened as a timeline. Return to Script to edit its structure.', true);
      notify();
    }
  }
  function apply() {
    if (busy || !hasOutput || !model) return;
    if (getSource() !== model.source) {
      status('The script changed after this timeline opened. Discard these timeline edits and reopen Timeline from the current script.', true);
      return;
    }
    if (contextKey(getOptions()) !== openedContext) {
      status('The timing settings changed after this timeline opened. Discard these edits and reopen Timeline with the current timing settings.', true);
      return;
    }
    try {
      const result = applyTimeline(model);
      const changed = result.text !== getSource();
      if (changed) onApply(result.text, model.options);
      reset();
      els['script-view-button'].focus();
    } catch (error) { status(error.message || 'Could not apply these edits. Your script and timeline draft were kept.', true); }
  }
  function discard() {
    if (busy) return;
    reset(); els['script-view-button'].focus();
  }
  function change(nextModel, message, focusId) {
    model = nextModel;
    render(); status(message || 'Unapplied changes. Apply to update the script, or Discard to keep the original.');
    notify();
    if (focusId) document.getElementById(focusId)?.focus();
  }
  function edit(operation, focusId) {
    if (busy || !hasOutput) return;
    try { change(operation(), undefined, focusId); }
    catch (error) { status(error.message || 'That timing change is not available.', true); render(); }
  }
  function selectedBeat() {
    const track = model?.tracks.find(item => item.id === selected?.trackId);
    return { track, beat: track?.beats.find(item => item.id === selected?.beatId) || track?.previewBlocks?.find(item => item.id === selected?.beatId) };
  }
  function resize(track, beat, duration, focusId) {
    edit(() => resizeTimelineBeat(model, track.id, beat.id, duration), focusId);
  }
  function reorder(track, beat, index, focusId) {
    edit(() => moveTimelineBeat(model, track.id, beat.id, index), focusId);
  }
  function select(track, beat) {
    selected = { trackId: track.id, beatId: beat.id };
    render(); sync();
    document.getElementById(`timeline-select-${track.id}-${beat.id}`)?.focus();
  }
  function dragEdge(event, track, index, side, lane) {
    if (busy || !hasOutput || !track.editable || (event.button !== undefined && event.button !== 0)) return;
    const targetIndex = side === 'left' ? index - 1 : index;
    if (targetIndex < 0 || targetIndex >= track.beats.length - 1) return;
    const target = track.beats[targetIndex];
    const neighbor = track.beats[targetIndex + 1];
    if (target.duration + neighbor.duration <= minimum(target) + minimum(neighbor)) return;
    event.preventDefault(); event.stopPropagation();
    const width = lane.getBoundingClientRect().width;
    if (!width) return;
    const base = model;
    const initialX = event.clientX;
    const maxDuration = target.duration + neighbor.duration - minimum(neighbor);
    const pointerId = event.pointerId;
    selected = { trackId: track.id, beatId: track.beats[index].id };
    const move = moveEvent => {
      if (busy || !hasOutput || moveEvent.pointerId !== pointerId) return;
      const delta = (moveEvent.clientX - initialX) / width * (track.end - track.start);
      const duration = Math.max(minimum(target), Math.min(maxDuration, Math.round((target.duration + delta) * 100) / 100));
      try { change(resizeTimelineBeat(base, track.id, target.id, duration)); }
      catch (error) { status(error.message, true); }
    };
    const cleanup = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', cancel);
      cancelPointer = null;
      releasePointer = null;
    };
    const finish = finishEvent => { if (finishEvent.pointerId === pointerId) cleanup(); };
    const cancel = cancelEvent => {
      if (cancelEvent && cancelEvent.pointerId !== pointerId) return;
      cleanup(); change(base, 'Drag cancelled. Earlier timeline edits are still available.');
    };
    cancelPointer = cancel;
    releasePointer = cleanup;
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', cancel);
  }
  function edge(track, index, side, lane) {
    const targetIndex = side === 'left' ? index - 1 : index;
    const target = track.beats[targetIndex];
    const neighbor = track.beats[targetIndex + 1];
    if (!track.editable || !target || !neighbor || target.duration + neighbor.duration <= minimum(target) + minimum(neighbor)) return null;
    const handle = node('button', `timeline-edge timeline-edge-${side}`);
    handle.type = 'button';
    handle.title = `Drag ${side} edge to share time with the adjacent block`;
    handle.setAttribute('aria-label', `${side === 'left' ? 'Start' : 'End'} of ${caption(track.beats[index])}. Use arrow keys to adjust by 0.1 seconds.`);
    handle.addEventListener('pointerdown', event => dragEdge(event, track, index, side, lane));
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const next = target.duration + (event.key === 'ArrowRight' ? 0.1 : -0.1);
      resize(track, target, Math.round(next * 100) / 100, handle.id);
    });
    handle.id = `timeline-edge-${track.id}-${track.beats[index].id}-${side}`;
    renderedControls.push(handle);
    return handle;
  }
  function renderTrack(track) {
    const section = node('section', 'timeline-track');
    const heading = node('div', 'timeline-track-heading');
    heading.append(node('h3', '', track.label), node('span', 'timeline-track-range', `${seconds(track.start)}–${seconds(track.end)}`));
    section.append(heading);
    if (track.estimated) section.append(node('p', 'timeline-track-note', 'Estimated timing · written into the script only when this row is edited and applied.'));
    if (!track.editable) section.append(node('p', 'timeline-track-note', track.reason || 'This row is read only. Edit its timing in Script.'));
    if (!track.editable) {
      const list = node('div', 'timeline-preview-list');
      for (const preview of track.previewBlocks || []) {
        const card = button('', 'timeline-preview-card', () => select(track, preview));
        card.id = `timeline-select-${track.id}-${preview.id}`;
        card.dataset.selected = String(selected?.beatId === preview.id && selected?.trackId === track.id);
        card.setAttribute('aria-pressed', card.dataset.selected);
        card.setAttribute('aria-label', `${preview.timingText || 'Untimed text'}: ${preview.text}. Read only.`);
        card.append(node('span', 'timeline-preview-time', preview.timingText || 'Untimed text · read only'), node('span', 'timeline-preview-text', preview.text));
        list.append(card); renderedControls.push(card);
      }
      section.append(list);
      return section;
    }
    const viewport = node('div', 'timeline-scroll');
    trackViewports.set(track.id, viewport);
    viewport.setAttribute('tabindex', '0');
    viewport.setAttribute('aria-label', `${track.label} timeline. Scroll horizontally for more detail.`);
    const canvas = node('div', 'timeline-canvas');
    const ruler = node('div', 'timeline-ruler');
    ruler.setAttribute('aria-hidden', 'true');
    for (let tick = 0; tick <= 4; tick++) ruler.append(node('span', '', seconds(track.start + (track.end - track.start) * tick / 4)));
    const lane = node('div', 'timeline-lane');
    for (const [index, beat] of track.beats.entries()) {
      const block = node('div', `timeline-block${beat.kind === 'gap' ? ' timeline-gap' : ''}`);
      block.dataset.selected = String(selected?.beatId === beat.id && selected?.trackId === track.id);
      block.style.flexBasis = `${Math.max(0, beat.duration) / (track.end - track.start || 1) * 100}%`;
      const selectButton = button('', 'timeline-block-select', () => select(track, beat));
      selectButton.id = `timeline-select-${track.id}-${beat.id}`;
      selectButton.setAttribute('aria-label', `${caption(beat)}, ${seconds(beat.start)} to ${seconds(beat.end)}. Select to edit.`);
      selectButton.setAttribute('aria-pressed', block.dataset.selected);
      selectButton.title = `${caption(beat)} (${seconds(beat.duration)})`;
      selectButton.append(node('span', 'timeline-block-time', `${seconds(beat.start)}–${seconds(beat.end)}`), node('span', 'timeline-block-text', caption(beat)));
      selectButton.draggable = track.editable && track.beats.length > 1;
      selectButton.addEventListener('dragstart', event => {
        if (busy || !track.editable) { event.preventDefault(); return; }
        dragged = { trackId: track.id, beatId: beat.id };
        event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', beat.id);
      });
      selectButton.addEventListener('dragend', () => { dragged = null; });
      block.addEventListener('dragover', event => { if (dragged?.trackId === track.id && !busy) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } });
      block.addEventListener('drop', event => {
        if (busy || dragged?.trackId !== track.id) return;
        event.preventDefault(); event.stopPropagation();
        const source = track.beats.find(item => item.id === dragged.beatId);
        dragged = null;
        if (!source || source.id === beat.id) return;
        selected = { trackId: track.id, beatId: source.id };
        reorder(track, source, index, `timeline-select-${track.id}-${source.id}`);
      });
      block.append(selectButton); renderedControls.push(selectButton);
      for (const side of ['left', 'right']) { const handle = edge(track, index, side, lane); if (handle) block.append(handle); }
      lane.append(block);
    }
    canvas.append(ruler, lane); viewport.append(canvas); section.append(viewport);
    return section;
  }
  function renderInspector() {
    const container = els['timeline-inspector'];
    container.replaceChildren();
    const { track, beat } = selectedBeat();
    if (!beat) { container.append(node('p', 'field-help', 'No action text was found. Return to Script to add the narrative.')); return; }
    if (!track.editable) {
      container.append(node('h3', '', `${track.label} · Read-only preview`), node('p', 'timeline-selected-text', beat.sourceText), node('p', 'field-help', track.reason));
      return;
    }
    container.append(node('h3', '', `${track.label} · Selected block`), node('p', 'timeline-selected-text', beat.kind === 'gap' ? 'Unspecified interval. This gap adds no new action text.' : beat.text));
    const fields = node('div', 'timeline-edit-controls');
    const durationField = node('div', 'field');
    const label = node('label', '', 'Duration (seconds)');
    const input = node('input');
    input.type = 'number'; input.id = 'timeline-beat-duration'; input.min = String(minimum(beat)); input.step = 'any'; input.value = String(Number(beat.duration.toFixed(6)));
    label.setAttribute('for', input.id);
    input.setAttribute('aria-describedby', 'timeline-edit-help');
    const index = track.beats.indexOf(beat);
    const neighbor = track.beats[index + 1] || track.beats[index - 1];
    const canResize = track.editable && neighbor && beat.duration + neighbor.duration > minimum(beat) + minimum(neighbor);
    input.dataset.fixed = String(!canResize);
    if (neighbor) input.max = String(Number((beat.duration + neighbor.duration - minimum(neighbor)).toFixed(6)));
    input.addEventListener('change', () => resize(track, beat, Number(input.value), input.id));
    durationField.append(label, input);
    const earlier = button('← Move earlier', 'secondary-button', () => reorder(track, beat, index - 1, 'timeline-move-earlier'));
    earlier.id = 'timeline-move-earlier'; earlier.dataset.fixed = String(!track.editable || index === 0);
    const later = button('Move later →', 'secondary-button', () => reorder(track, beat, index + 1, 'timeline-move-later'));
    later.id = 'timeline-move-later'; later.dataset.fixed = String(!track.editable || index === track.beats.length - 1);
    fields.append(durationField, earlier, later); container.append(fields);
    const help = node('p', 'field-help', canResize ? `Duration changes share time with the ${index < track.beats.length - 1 ? 'next' : 'previous'} block. This row remains ${seconds(track.end - track.start)} long.` : 'This block has no adjustable neighboring interval. Its duration is fixed.');
    help.id = 'timeline-edit-help'; container.append(help);
    renderedControls.push(input, earlier, later);
  }
  function render() {
    if (!model) return;
    renderedControls = [];
    const scrollPositions = new Map([...trackViewports].map(([id, viewport]) => [id, viewport.scrollLeft || 0]));
    trackViewports = new Map();
    els['timeline-tracks'].replaceChildren(...model.tracks.map(renderTrack));
    for (const [id, viewport] of trackViewports) viewport.scrollLeft = scrollPositions.get(id) || 0;
    els['timeline-warnings'].replaceChildren();
    for (const warning of [...(contextualWarning ? [contextualWarning] : []), ...model.warnings]) els['timeline-warnings'].append(node('p', 'field-help', warning));
    renderInspector(); sync();
  }
  els['script-view-button'].addEventListener('click', requestScript);
  els['timeline-view-button'].addEventListener('click', open);
  els['timeline-apply'].addEventListener('click', apply);
  els['timeline-discard'].addEventListener('click', discard);
  sync();
  return {
    get dirty() { return dirty(); }, get isOpen() { return opened; },
    open, requestScript, apply, discard, reset, requireDecision,
    setBusy(value, available = hasOutput) { busy = Boolean(value); if (busy && releasePointer) releasePointer(); hasOutput = Boolean(available); sync(); },
  };
}
