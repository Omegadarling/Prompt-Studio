import { parseTimeline, resizeTimelineBeat, moveTimelineBeat, setTimelineBeatTimes, setTimelineTrackMode, changedTimelineTracks, applyTimeline, MIN_BEAT_DURATION } from '../timeline.mjs';

const seconds = value => `${Number(Number(value).toFixed(2))}s`;
const typed = (value, digits = 3) => String(Number(Number(value).toFixed(digits)));
const minimum = beat => beat?.minDuration ?? MIN_BEAT_DURATION;
const contextKey = options => JSON.stringify(options.outputFormat === 'storyboard' ? ['storyboard', options.storyboard?.secondsPerChunk, options.storyboard?.chunkCount] : ['h3', options.duration]);
const caption = beat => beat.kind === 'gap' ? 'Unspecified interval' : (beat.label || beat.text || 'Action').replace(/\s+/g, ' ').trim();
// The caption inside a spoken label, which supplies its own punctuation.
const named = beat => caption(beat).replace(/[.!?,;:]+$/, '');
const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
const round = value => Math.round(value * 1000) / 1000;
const isPoint = beat => beat.cueKind === 'point' && beat.start === beat.end;
const when = beat => isPoint(beat) ? `at ${seconds(beat.start)}` : `${seconds(beat.start)}–${seconds(beat.end)}`;
// Written times are rounded to the millisecond, so allow that much at a shot's edges.
const ROUNDING = 0.0005;
const startsInside = (track, beat) => beat.start >= track.start - ROUNDING && beat.start <= track.end;
const endsInside = (track, beat) => beat.end <= track.end + ROUNDING && beat.end >= track.start;
// An action the script times outside its shot, or ending before it starts.
const misplaced = (track, beat) => !startsInside(track, beat) || !endsInside(track, beat) || (beat.cueKind === 'range' && beat.end <= beat.start);
// The length such an action keeps once it is brought inside its shot.
const usableLength = (track, beat) => beat.cueKind === 'point' ? 0 : Math.min(track.end - track.start, beat.end > beat.start ? beat.end - beat.start : 1);
function fitted(track, beat) {
  if (!misplaced(track, beat)) return [beat.start, beat.end];
  const length = usableLength(track, beat), start = clamp(beat.start, track.start, track.end - length);
  return [start, start + length];
}
// New times for an independent action after dragging or nudging one part of it.
// The part that moves lands on a tenth of a second, which keeps dragged times
// tidy; exact values can be typed. An edge that is not being moved is left
// undefined, so it stays exactly as written.
function freeTimes(track, beat, part, delta) {
  const [start, end] = fitted(track, beat), outside = misplaced(track, beat), length = end - start;
  if (!delta && !outside) return [undefined, undefined];
  const tenth = value => Math.round(value * 10) / 10;
  if (part === 'move' || beat.cueKind === 'point') {
    const at = clamp(tenth(start + delta), track.start, track.end - length);
    return [at, round(at + length)];
  }
  const least = Math.min(MIN_BEAT_DURATION, length);
  if (part === 'start') return [clamp(tenth(start + delta), track.start, end - least), outside ? end : undefined];
  return [outside ? start : undefined, clamp(tenth(end + delta), start + least, track.end)];
}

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
  let changedTracks = new Set();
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
      const first = track && (track.beats.find(item => item.kind === 'action') || track.beats[0] || track.previewBlocks[0]);
      selected = first ? { trackId: track.id, beatId: first.id } : null;
      render();
      const readOnly = model.tracks.some(item => !item.editable);
      status(model.tracks.some(item => item.editable)
        ? `Select an action, then set when it starts and ends.${readOnly ? ' Rows needing attention show their complete text as read-only previews.' : ''}`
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
    render(); status(message || (model.dirty ? 'Unapplied changes. Apply to update the script, or Discard to keep the original.' : 'No unapplied changes. The timing matches the script.'));
    notify();
    if (focusId) document.getElementById(focusId)?.focus();
  }
  // Every edit redraws the controls, so focus is put back by id. A value committed
  // with Tab moves focus on to the next control, as it would have without the redraw.
  const TAB_ORDER = ['timeline-beat-start', 'timeline-beat-end', 'timeline-beat-duration', 'timeline-move-earlier', 'timeline-move-later', 'timeline-apply'];
  function focusAfter(id, direction = 0) {
    for (let at = TAB_ORDER.indexOf(id) + direction; direction && at >= 0 && at < TAB_ORDER.length; at += direction) {
      const target = document.getElementById(TAB_ORDER[at]);
      if (target && !target.disabled) { target.focus(); return; }
    }
    document.getElementById(id)?.focus();
  }
  function edit(operation, focusId, direction = 0) {
    if (busy || !hasOutput) return;
    try { change(operation()); if (focusId) focusAfter(focusId, direction); }
    catch (error) {
      status(error.message || 'That timing change is not available.', true); render();
      if (focusId) document.getElementById(focusId)?.focus();
    }
  }
  function selectedBeat() {
    const track = model?.tracks.find(item => item.id === selected?.trackId);
    return { track, beat: track?.beats.find(item => item.id === selected?.beatId) || track?.previewBlocks?.find(item => item.id === selected?.beatId) };
  }
  function resize(track, beat, duration, focusId, direction) {
    edit(() => resizeTimelineBeat(model, track.id, beat.id, duration), focusId, direction);
  }
  function retime(track, beat, start, end, focusId, direction) {
    edit(() => setTimelineBeatTimes(model, track.id, beat.id, start, end), focusId, direction);
  }
  function reorder(track, beat, index, focusId) {
    edit(() => moveTimelineBeat(model, track.id, beat.id, index), focusId);
  }
  function select(track, beat, focusId = `timeline-select-${track.id}-${beat.id}`) {
    selected = { trackId: track.id, beatId: beat.id };
    render(); sync();
    document.getElementById(focusId)?.focus();
  }
  // Switch a shot between blocks that share time and actions timed one by one.
  function switchMode(track) {
    if (busy || !hasOutput) return;
    const mode = track.mode === 'free' ? 'sequence' : 'free', hadChanges = changedTracks.has(track.id);
    try {
      const next = setTimelineTrackMode(model, track.id, mode);
      const row = next.tracks.find(item => item.id === track.id);
      const cue = selected?.trackId === track.id ? /-(\d+)$/.exec(selected.beatId)?.[1] : null;
      const beat = row.beats.find(item => item.id === `${mode === 'free' ? 'cue' : 'beat'}-${cue}`) || row.beats.find(item => item.kind === 'action') || row.beats[0];
      selected = { trackId: row.id, beatId: beat.id };
      change(next, `${mode === 'free' ? `Each action in ${track.label} now has its own start and end.` : `${track.label} is shown again as blocks that share time.`}${hadChanges ? ' Its unapplied changes were reset.' : ''}`, `timeline-mode-${track.id}`);
    } catch (error) { status(error.message || 'That view is not available for this shot.', true); }
  }
  // One drag: every pointer move derives a new draft from the draft the drag began with.
  function startDrag(event, draft) {
    const base = model;
    const initialX = event.clientX;
    const pointerId = event.pointerId;
    const move = moveEvent => {
      if (busy || !hasOutput || moveEvent.pointerId !== pointerId) return;
      try { change(draft(base, moveEvent.clientX - initialX)); }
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
    const maxDuration = target.duration + neighbor.duration - minimum(neighbor);
    selected = { trackId: track.id, beatId: track.beats[index].id };
    startDrag(event, (base, pixels) => {
      const delta = pixels / width * (track.end - track.start);
      const duration = Math.max(minimum(target), Math.min(maxDuration, Math.round((target.duration + delta) * 100) / 100));
      return resizeTimelineBeat(base, track.id, target.id, duration);
    });
  }
  function edge(track, index, side, lane) {
    const targetIndex = side === 'left' ? index - 1 : index;
    const target = track.beats[targetIndex];
    const neighbor = track.beats[targetIndex + 1];
    if (!track.editable || !target || !neighbor || target.duration + neighbor.duration <= minimum(target) + minimum(neighbor)) return null;
    const handle = node('button', `timeline-edge timeline-edge-${side}`);
    handle.type = 'button';
    handle.title = `Drag ${side} edge to share time with the adjacent block`;
    handle.setAttribute('aria-label', `${side === 'left' ? 'Start' : 'End'} of ${named(track.beats[index])}. Use arrow keys to adjust by 0.1 seconds.`);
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
  // Blocks that tile the shot: each edge is shared with the neighbouring block.
  function renderSequence(track, lane) {
    for (const [index, beat] of track.beats.entries()) {
      const block = node('div', `timeline-block${beat.kind === 'gap' ? ' timeline-gap' : ''}`);
      block.dataset.selected = String(selected?.beatId === beat.id && selected?.trackId === track.id);
      block.style.flexBasis = `${Math.max(0, beat.duration) / (track.end - track.start || 1) * 100}%`;
      const selectButton = button('', 'timeline-block-select', () => select(track, beat));
      selectButton.id = `timeline-select-${track.id}-${beat.id}`;
      selectButton.setAttribute('aria-label', `${named(beat)}, ${seconds(beat.start)} to ${seconds(beat.end)}. Select to edit.`);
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
  }
  function dragFree(event, track, beat, part, lane) {
    if (busy || !hasOutput || (event.button !== undefined && event.button !== 0)) return;
    event.preventDefault(); event.stopPropagation();
    const width = lane.getBoundingClientRect().width;
    if (!width) return;
    const reselect = selected?.trackId !== track.id || selected?.beatId !== beat.id;
    selected = { trackId: track.id, beatId: beat.id };
    if (reselect) { render(); sync(); }
    startDrag(event, (base, pixels) => {
      const delta = Math.round(pixels / width * (track.end - track.start) * 100) / 100;
      return setTimelineBeatTimes(base, track.id, beat.id, ...freeTimes(track, beat, part, delta));
    });
  }
  function nudge(event, track, beat, part, focusId) {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    selected = { trackId: track.id, beatId: beat.id };
    retime(track, beat, ...freeTimes(track, beat, part, event.key === 'ArrowRight' ? 0.1 : -0.1), focusId);
  }
  // One row per action, in script order: its bar can sit anywhere inside the shot,
  // so actions may overlap or leave a pause.
  function renderFree(track, rows, grid) {
    const span = track.end - track.start || 1;
    const position = time => clamp((time - track.start) / span, 0, 1) * 100;
    // Faint lines under the bars, in step with the ruler. A percentage position is
    // measured against the space left over, hence the division.
    const lines = grid.size < 1 ? { size: `${grid.size * 100}% 100%`, position: `${grid.offset / (1 - grid.size) * 100}% 0` } : null;
    for (const beat of track.beats) {
      const point = beat.cueKind === 'point', wrong = misplaced(track, beat);
      const row = node('div', 'timeline-row');
      row.dataset.selected = String(selected?.beatId === beat.id && selected?.trackId === track.id);
      row.dataset.invalid = String(wrong);
      const selectButton = button('', 'timeline-block-select', () => select(track, beat));
      selectButton.id = `timeline-select-${track.id}-${beat.id}`;
      selectButton.setAttribute('aria-label', `${named(beat)}, ${point ? `at ${seconds(beat.start)}` : `${seconds(beat.start)} to ${seconds(beat.end)}`}${wrong ? ', needs new times' : ''}. Select to edit.`);
      selectButton.setAttribute('aria-pressed', row.dataset.selected);
      selectButton.title = caption(beat);
      selectButton.append(node('span', 'timeline-block-time', when(beat) + (wrong ? ' · needs new times' : '')), node('span', 'timeline-block-text', caption(beat)));
      const lane = node('div', 'timeline-row-lane');
      if (lines) { lane.style.backgroundSize = lines.size; lane.style.backgroundPosition = lines.position; }
      else lane.style.backgroundImage = 'none';
      const bar = node('div', 'timeline-bar');
      bar.dataset.point = String(point);
      const from = position(beat.start), to = position(beat.end);
      // Keep even a very short or misplaced action wide enough to grab, and inside the lane.
      if (point) bar.style.left = `clamp(0px, calc(${from}% - 6px), calc(100% - 12px))`;
      else { bar.style.left = `min(${from}%, calc(100% - 22px))`; bar.style.width = `max(${Math.max(0, to - from)}%, 22px)`; }
      const grip = node('button', 'timeline-bar-move');
      grip.type = 'button';
      grip.id = `timeline-move-${track.id}-${beat.id}`;
      grip.title = 'Drag to move this action. Arrow keys move it by 0.1 seconds.';
      grip.setAttribute('aria-label', `Move ${named(beat)}. Use arrow keys to move it by 0.1 seconds.`);
      grip.addEventListener('pointerdown', event => dragFree(event, track, beat, 'move', lane));
      grip.addEventListener('click', () => select(track, beat, grip.id));
      grip.addEventListener('keydown', event => nudge(event, track, beat, 'move', grip.id));
      bar.append(grip); renderedControls.push(grip);
      if (!point) for (const [side, part] of [['left', 'start'], ['right', 'end']]) {
        const handle = node('button', `timeline-edge timeline-edge-${side}`);
        handle.type = 'button';
        handle.id = `timeline-edge-${track.id}-${beat.id}-${side}`;
        handle.title = `Drag to change when this action ${part}s`;
        handle.setAttribute('aria-label', `${part === 'start' ? 'Start' : 'End'} of ${named(beat)}. Use arrow keys to adjust by 0.1 seconds.`);
        handle.addEventListener('pointerdown', event => dragFree(event, track, beat, part, lane));
        handle.addEventListener('keydown', event => nudge(event, track, beat, part, handle.id));
        bar.append(handle); renderedControls.push(handle);
      }
      lane.append(bar); row.append(selectButton, lane); rows.append(row);
      renderedControls.push(selectButton);
    }
  }
  function renderTrack(track) {
    const section = node('section', 'timeline-track');
    const heading = node('div', 'timeline-track-heading');
    const title = node('h3', '', track.label);
    if (changedTracks.has(track.id)) title.append(node('span', 'timeline-track-edited', ' · edited'));
    heading.append(title, node('span', 'timeline-track-range', `${seconds(track.start)}–${seconds(track.end)}`));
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
    const free = track.mode === 'free';
    if (free && track.note) section.append(node('p', 'timeline-track-note timeline-track-info', track.note));
    if (track.switchable) {
      const toggle = button(free ? 'Back to blocks that share time' : 'Time each action separately', 'secondary-button timeline-mode-button', () => switchMode(track));
      toggle.id = `timeline-mode-${track.id}`;
      toggle.title = free
        ? 'Show this shot as blocks that follow one another, share their edges and can be reordered.'
        : 'Give every action its own start and end, so actions can overlap or leave a pause.';
      section.append(toggle); renderedControls.push(toggle);
    }
    const viewport = node('div', 'timeline-scroll');
    trackViewports.set(track.id, viewport);
    viewport.setAttribute('tabindex', '0');
    viewport.setAttribute('aria-label', `${track.label} timeline. Scroll horizontally for more detail.`);
    const canvas = node('div', 'timeline-canvas');
    const ruler = node('div', 'timeline-ruler');
    ruler.setAttribute('aria-hidden', 'true');
    // Ticks on round times, at most eight or so across the shot.
    const span = track.end - track.start || 1;
    const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120].find(size => span / size <= 8) ?? 300;
    const firstTick = Math.ceil((track.start - 1e-9) / step) * step;
    for (let time = firstTick; time <= track.end + 1e-9; time += step) {
      const at = (time - track.start) / span * 100;
      const mark = node('span', '', seconds(time));
      mark.style.left = `${at}%`;
      mark.dataset.edge = at < 3 ? 'start' : at > 97 ? 'end' : '';
      ruler.append(mark);
    }
    const lane = node('div', free ? 'timeline-rows' : 'timeline-lane');
    if (free) renderFree(track, lane, { size: step / span, offset: (firstTick - track.start) / span }); else renderSequence(track, lane);
    canvas.append(ruler, lane); viewport.append(canvas); section.append(viewport);
    return section;
  }
  function numberField(labelText, id, value, { min, max, fixed = false } = {}, onValue) {
    const field = node('div', 'field');
    const label = node('label', '', labelText);
    const input = node('input');
    input.type = 'number'; input.id = id; input.step = 'any'; input.value = value;
    if (min !== undefined) input.min = typed(min, 6);
    if (max !== undefined) input.max = typed(max, 6);
    label.setAttribute('for', id);
    input.setAttribute('aria-describedby', 'timeline-edit-help');
    input.dataset.fixed = String(fixed);
    let tab = 0;
    input.addEventListener('keydown', event => { tab = event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : 0; });
    input.addEventListener('change', () => {
      const entered = Number(input.value);
      if (String(input.value).trim() === '' || !Number.isFinite(entered)) { status('Enter a time in seconds.', true); render(); document.getElementById(id)?.focus(); return; }
      onValue(entered, tab);
    });
    field.append(label, input); renderedControls.push(input);
    return field;
  }
  function sequenceInspector(container, track, beat) {
    container.append(node('h3', '', `${track.label} · Selected block`), node('p', 'timeline-selected-text', beat.kind === 'gap' ? 'Unspecified interval. This gap adds no new action text.' : beat.text));
    const fields = node('div', 'timeline-edit-controls');
    const index = track.beats.indexOf(beat);
    const previous = track.beats[index - 1], next = track.beats[index + 1];
    const neighbor = next || previous;
    const room = (first, second) => Boolean(first && second && first.duration + second.duration > minimum(first) + minimum(second));
    const canResize = room(beat, neighbor);
    fields.append(
      numberField('Start (seconds)', 'timeline-beat-start', typed(beat.start), { fixed: !room(previous, beat), min: previous ? previous.start + minimum(previous) : track.start, max: beat.end - minimum(beat) },
        (value, tab) => retime(track, beat, value, undefined, 'timeline-beat-start', tab)),
      numberField('End (seconds)', 'timeline-beat-end', typed(beat.end), { fixed: !room(beat, next), min: beat.start + minimum(beat), max: next ? next.end - minimum(next) : track.end },
        (value, tab) => retime(track, beat, undefined, value, 'timeline-beat-end', tab)),
      numberField('Duration (seconds)', 'timeline-beat-duration', typed(beat.duration), { fixed: !canResize, min: minimum(beat), max: neighbor ? beat.duration + neighbor.duration - minimum(neighbor) : undefined },
        (value, tab) => resize(track, beat, value, 'timeline-beat-duration', tab)));
    const earlier = button('← Move earlier', 'secondary-button', () => reorder(track, beat, index - 1, 'timeline-move-earlier'));
    earlier.id = 'timeline-move-earlier'; earlier.dataset.fixed = String(!track.editable || index === 0);
    const later = button('Move later →', 'secondary-button', () => reorder(track, beat, index + 1, 'timeline-move-later'));
    later.id = 'timeline-move-later'; later.dataset.fixed = String(!track.editable || index === track.beats.length - 1);
    fields.append(earlier, later); container.append(fields);
    renderedControls.push(earlier, later);
    const help = node('p', 'field-help', canResize
      ? `These blocks follow one another, so a new start, end or duration takes its time from the block beside it and the shot stays ${seconds(track.end - track.start)} long.${track.switchable ? ' To leave a pause or let actions overlap, choose “Time each action separately” above this shot.' : ''}`
      : 'This block has no adjustable neighboring interval. Its duration is fixed.');
    help.id = 'timeline-edit-help'; container.append(help);
  }
  function freeInspector(container, track, beat) {
    const point = beat.cueKind === 'point', wrong = misplaced(track, beat);
    const shot = `${typed(track.start)} to ${typed(track.end)} seconds`;
    container.append(node('h3', '', `${track.label} · Selected action`), node('p', 'timeline-selected-text', beat.text || 'This cue has no action text of its own.'));
    if (wrong) {
      container.append(node('p', 'timeline-problem', `${!point && beat.end <= beat.start && startsInside(track, beat) && endsInside(track, beat)
        ? `The script has this action ending before it starts (from ${typed(beat.start)} to ${typed(beat.end)} seconds).`
        : `The script times this action ${point ? `at ${typed(beat.start)}` : `from ${typed(beat.start)} to ${typed(beat.end)}`} seconds, but its shot runs from ${shot}.`} Set new times here to correct it.`));
    }
    const fields = node('div', 'timeline-edit-controls');
    const length = usableLength(track, beat);
    const limits = { min: Math.ceil(track.start * 1000 - 1e-4) / 1000, max: Math.floor(track.end * 1000 + 1e-4) / 1000 };
    fields.append(numberField(point ? 'Time (seconds)' : 'Start (seconds)', 'timeline-beat-start', typed(beat.start), limits, (value, tab) => {
      // The end stays where it is when it can; otherwise the action keeps its length.
      const keepEnd = !point && endsInside(track, beat) && beat.end - value >= 0.001;
      retime(track, beat, value, point || keepEnd ? undefined : Math.min(track.end, value + length), 'timeline-beat-start', tab);
    }));
    if (!point) {
      fields.append(
        numberField('End (seconds)', 'timeline-beat-end', typed(beat.end), limits, (value, tab) => {
          const keepStart = startsInside(track, beat) && value - beat.start >= 0.001;
          retime(track, beat, keepStart ? undefined : Math.max(track.start, value - length), value, 'timeline-beat-end', tab);
        }),
        numberField('Duration (seconds)', 'timeline-beat-duration', typed(beat.duration), { min: 0.001, max: track.end - track.start }, (value, tab) => {
          if (startsInside(track, beat)) resize(track, beat, value, 'timeline-beat-duration', tab);
          else retime(track, beat, track.start, track.start + value, 'timeline-beat-duration', tab);
        }));
    }
    container.append(fields);
    const help = node('p', 'field-help', `This ${point ? 'moment' : 'action'} has its own ${point ? 'time' : 'start and end'}, anywhere from ${shot}. Other actions do not move, and only these numbers change in the script.`);
    help.id = 'timeline-edit-help'; container.append(help);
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
    if (track.mode === 'free') freeInspector(container, track, beat); else sequenceInspector(container, track, beat);
  }
  function render() {
    if (!model) return;
    renderedControls = [];
    try { changedTracks = new Set(changedTimelineTracks(model)); } catch { changedTracks = new Set(); }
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
