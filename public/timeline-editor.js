import { parseTimeline, planTimes, timeLimits, usableTimes, retimeBeat, canMoveBeat, moveBeat, splitCount, splitBeat, canSpread, spreadBeats, cutLimits, moveCut, setClipLength, readableText, onClock } from '../timeline.mjs';

const trim = (value, digits = 3) => String(Number(Number(value).toFixed(digits)));
const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
const short = (text, length = 70) => text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;
// A spoken line faster than this many times its natural pace sounds rushed.
const RUSHED = 1.4;
const isRushed = beat => beat.kind === 'range' && beat.valid && beat.spoken > (beat.end - beat.start) * RUSHED;

/**
 * The timeline view of a script. It holds no edits of its own: every change goes
 * straight into the script through onEdit, and the timeline is read again from
 * the result, so what it shows is always what the script says.
 */
export function createTimelineEditor({ document, elements: els, getSource, getOptions, onEdit, onUndo = () => {}, onRedo = () => {}, onOpenChange = () => {}, onShowText = null, getFrames = () => [] }) {
  let model = null;
  let opened = false;
  let busy = false;
  let available = false;
  let lengthIsGuess = false;
  let selected = null;
  let drag = null;
  let landing = null;
  let controls = [];
  let parts = new Map();
  let fields = new Map();

  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const button = (id, text, className, handler, title) => {
    const element = node('button', className, text);
    element.type = 'button'; element.id = id;
    if (title) element.title = title;
    if (handler) element.addEventListener('click', handler);
    controls.push(element);
    return element;
  };
  const focus = id => document.getElementById(id)?.focus({ preventScroll: true });
  const locked = () => busy || !available || !opened || !model;
  const behaviour = () => ['link', 'push', 'free'].includes(els['timeline-behaviour'].value) ? els['timeline-behaviour'].value : 'link';
  const clock = (track, time, digits = 2) => trim(onClock(track, time), digits);
  const range = (track, beat) => beat.kind === 'point' ? `${clock(track, beat.start)} s` : `${clock(track, beat.start)}–${clock(track, beat.end)} s`;

  function status(message, error = false) {
    els['timeline-status'].textContent = message;
    els['timeline-status'].dataset.state = error ? 'error' : '';
  }
  function sync() {
    els['output-script-view'].hidden = opened;
    els['output-timeline-view'].hidden = !opened;
    els['script-view-button'].setAttribute('aria-pressed', String(!opened));
    els['timeline-view-button'].setAttribute('aria-pressed', String(opened));
    els['script-view-button'].disabled = busy && opened;
    els['timeline-view-button'].disabled = busy && !opened || !available;
    els['timeline-behaviour'].disabled = busy || !available;
    els['timeline-length'].disabled = busy || !available || !model;
    els['timeline-stretch'].disabled = busy || !available || !model || lengthIsGuess;
    for (const control of controls) control.disabled = busy || !available || control.dataset.fixed === 'true';
  }

  // ---- Reading the script ---------------------------------------------------

  const findSelected = () => {
    const track = model?.tracks.find(item => item.id === selected?.trackId);
    return { track, beat: track?.beats.find(item => item.id === selected?.beatId) };
  };
  function read() {
    const options = getOptions();
    model = parseTimeline(getSource(), options);
    lengthIsGuess = model.options.outputFormat === 'h3' && options.durationEstimated === true;
    if (!findSelected().beat) {
      const track = model.tracks.find(item => item.beats.length);
      selected = track ? { trackId: track.id, beatId: track.beats[0].id } : null;
    }
  }
  function clear() {
    controls = []; parts = new Map(); fields = new Map();
    for (const id of ['timeline-tracks', 'timeline-inspector', 'timeline-warnings']) els[id].replaceChildren();
  }
  /** Read the script again after it changed elsewhere, keeping the selection where possible. */
  function refresh(message) {
    if (!opened) return;
    stopDrag();
    try {
      read(); render();
      status(message ?? '');
    } catch (error) {
      model = null; clear();
      status(error.message || 'This script could not be read as a timeline.', true);
    }
    sync();
  }
  function open() {
    if (busy || !available || opened) return;
    opened = true;
    status('');
    refresh(); onOpenChange(true);
  }
  function close() {
    if (!opened) return;
    stopDrag();
    opened = false; model = null; clear(); status(''); sync(); onOpenChange(false);
  }

  // The time fields stay at the bottom of the view, on top of whatever is there.
  // The style sheet leaves that much room when an action is scrolled into sight.
  function measure() { els['output-timeline-view'].style.setProperty?.('--dock', `${els['timeline-dock'].offsetHeight || 0}px`); }
  function reveal() {
    const row = parts.get(`${selected?.trackId}/${selected?.beatId}`)?.row;
    if (!row || drag) return;
    measure(); row.scrollIntoView?.({ block: 'nearest' });
  }
  if (globalThis.ResizeObserver) new ResizeObserver(measure).observe(els['timeline-dock']);
  // Enter a time that was typed but not entered yet, because something else was pressed.
  function enterTyped(pressed) {
    const field = document.activeElement;
    if (opened && field !== pressed && field?.type === 'number' && field.id?.startsWith('timeline-') && field.value !== field.defaultValue) field.blur();
  }
  // That draws the timeline again and can move it, so the press carries on with the
  // control it was aimed at and not with whatever is under the pointer by then.
  function press(event) {
    const pressed = event.target?.closest?.('button,input');
    landing = null;
    enterTyped(event.target);
    const now = pressed?.id && !pressed.isConnected && document.getElementById(pressed.id);
    if (!now || event.button) return;
    event.preventDefault();
    now.focus({ preventScroll: true });
    if (now.type === 'number') now.select(); else landing = { control: now, x: event.clientX, y: event.clientY };
  }
  function release(event) {
    const { control, x, y } = landing ?? {};
    landing = null;
    if (control && (control.contains(event.target) || Math.hypot(event.clientX - x, event.clientY - y) < 8)) control.click();
  }

  // Put one change into the script, then show what the script now says.
  function commit(operation, message, { focusId, key = '', label = 'Timing change' } = {}) {
    if (locked()) return false;
    if (getSource() !== model.source) { refresh('The script changed, so the timeline was read again. Try that once more.'); if (focusId) focus(focusId); return false; }
    let result;
    try { result = operation(model); }
    catch (error) {
      render(); sync(); status(error.message || 'That timing change is not possible.', true);
      if (focusId) focus(focusId);
      return false;
    }
    if (result.beatId && selected) selected = { ...selected, beatId: result.beatId };
    if (result.text !== model.source || result.duration !== undefined) {
      try { onEdit(result.text, { label, key, options: model.options, ...(result.duration === undefined ? {} : { duration: result.duration }) }); }
      catch (error) { refresh(); status(`${error.message || 'The script could not be changed.'} Nothing was lost.`, true); return false; }
      refresh(message);
    } else { render(); sync(); status(''); }
    if (focusId) focus(focusId);
    if (result.beatId) reveal();
    return true;
  }
  function retime(track, beat, wanted, options = {}) {
    const done = { key: `${track.id}/${beat.id}`, label: `Retimed “${short(beat.label, 40)}”`, ...options };
    const worked = commit(() => retimeBeat(model, track.id, beat.id, wanted, options.behaviour ?? behaviour()), undefined, done);
    const { track: row, beat: now } = findSelected();
    if (worked && now) { status(`“${short(now.label, 60)}” ${now.kind === 'point' ? `now happens at ${clock(row, now.start, 3)} s` : `now runs from ${clock(row, now.start, 3)} to ${clock(row, now.end, 3)} s`}.`); reveal(); }
    return worked;
  }

  // ---- Choosing and dragging ------------------------------------------------

  function choose(track, beat) {
    selected = { trackId: track.id, beatId: beat.id };
    for (const [key, part] of parts) {
      const chosen = key === `${track.id}/${beat.id}`;
      part.row.dataset.selected = String(chosen); part.select.setAttribute('aria-pressed', String(chosen));
    }
    renderInspector(); sync();
  }
  function place(track, part, times) {
    const span = track.end - track.start, at = time => clamp((time - track.start) / span, 0, 1) * 100;
    const from = at(times.start), to = at(times.end);
    // Keep even a very short or misplaced action wide enough to grab, and inside the lane.
    if (part.point) part.bar.style.left = `clamp(0px, calc(${from}% - 7px), calc(100% - 14px))`;
    else { part.bar.style.left = `min(${from}%, calc(100% - 22px))`; part.bar.style.width = `max(${Math.max(0, to - from)}%, 22px)`; }
  }
  // While dragging, only the bars and numbers move; the script changes once, on release.
  function paint(track, times) {
    for (const beat of track.beats) {
      const now = { ...beat, ...times.get(beat.id) }, part = parts.get(`${track.id}/${beat.id}`);
      if (!part) continue;
      place(track, part, now); part.time.textContent = range(track, now);
      if (selected?.trackId !== track.id || selected.beatId !== beat.id) continue;
      for (const [name, value] of [['start', now.start], ['end', now.end]]) if (fields.has(name)) fields.get(name).value = clock(track, value, 3);
      if (fields.has('length')) fields.get('length').value = trim(now.end - now.start);
    }
  }
  function stopDrag() { drag?.stop(); }
  function startDrag(event, key, part) {
    if (locked() || drag || (event.button ?? 0) !== 0) return;
    enterTyped(event.target);
    const held = parts.get(key), width = held?.lane.getBoundingClientRect().width;
    if (!width) return;
    const { track, beat } = held, handle = held.handles[part];
    event.preventDefault(); event.stopPropagation();
    choose(track, beat);
    const mode = behaviour(), [start, end] = usableTimes(track, beat), limits = timeLimits(track, beat.id, part, mode), perPixel = (track.end - track.start) / width;
    const magnets = [track.start, track.end, ...track.beats.filter(other => other !== beat && other.valid).flatMap(other => [other.start, other.end])];
    let wanted = null;
    const move = moved => {
      if (moved.pointerId !== event.pointerId) return;
      const pixels = moved.clientX - event.clientX;
      if (!wanted && Math.abs(pixels) < 3) return;
      const raw = (part === 'end' ? end : start) + pixels * perPixel, fine = moved.ctrlKey || moved.metaKey;
      const step = fine ? 100 : 10, magnet = fine ? undefined : magnets.find(time => Math.abs(time - raw) <= Math.min(0.06, 6 * perPixel));
      const at = clamp(magnet ?? Math.round(onClock(track, raw) * step) / step - track.offset, limits.min, limits.max);
      const next = part === 'move' ? { start: at, end: at + end - start } : part === 'start' ? { start: at, end } : { start, end: at };
      try { paint(track, planTimes(track, beat.id, next, mode)); wanted = next; } catch { /* Keep the last position that works. */ }
    };
    const up = ended => {
      if (ended.pointerId !== event.pointerId) return;
      move(ended);
      const times = wanted; stop(true);
      if (times) retime(track, beat, times, { focusId: handle.id, key: '', behaviour: mode }); else reveal();
    };
    const cancel = ended => { if (ended.pointerId === event.pointerId) stop(); };
    const escape = pressed => { if (pressed.key === 'Escape') { pressed.preventDefault(); pressed.stopPropagation?.(); stop(); } };
    const events = { pointermove: move, pointerup: up, pointercancel: cancel, lostpointercapture: cancel };
    function stop(keep = false) {
      if (!drag) return;
      drag = null;
      for (const [name, listener] of Object.entries(events)) handle.removeEventListener(name, listener);
      document.removeEventListener('keydown', escape, true);
      if (wanted && !keep) { paint(track, new Map()); status('Drag cancelled. Nothing changed.'); }
    }
    drag = { stop };
    handle.focus?.({ preventScroll: true });
    for (const [name, listener] of Object.entries(events)) handle.addEventListener(name, listener);
    document.addEventListener('keydown', escape, true);
    // Without a hold on the pointer the bar would be left hanging, so it was only chosen.
    try { handle.setPointerCapture?.(event.pointerId); } catch { stop(); reveal(); }
  }
  function nudge(event, track, beat, part, focusId) {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    if (locked()) return;
    choose(track, beat);
    const size = event.ctrlKey || event.metaKey ? 0.01 : event.shiftKey ? 1 : 0.1, step = event.key === 'ArrowRight' ? size : -size;
    const [start, end] = usableTimes(track, beat), limits = timeLimits(track, beat.id, part, behaviour()), grid = size < 0.1 ? 100 : 10;
    const at = clamp(Math.round((onClock(track, part === 'end' ? end : start) + step) * grid) / grid - track.offset, limits.min, limits.max);
    retime(track, beat, part === 'move' ? { start: at, end: at + end - start } : part === 'start' ? { start: at, end } : { start, end: at }, { focusId, key: `${track.id}/${beat.id}/${part}` });
  }
  // Up and Down walk through every action in the video.
  function walk(event, track, beat) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || locked()) return;
    const all = model.tracks.flatMap(row => row.beats.map(item => [row, item])), next = all[all.findIndex(([row, item]) => row.id === track.id && item.id === beat.id) + step];
    event.preventDefault();
    if (!next) return;
    choose(...next); focus(`timeline-select-${next[0].id}-${next[1].id}`); reveal();
  }

  // ---- Drawing --------------------------------------------------------------

  function renderRow(track, beat, grid) {
    const point = beat.kind === 'point', key = `${track.id}/${beat.id}`, id = `${track.id}-${beat.id}`, chosen = selected?.trackId === track.id && selected.beatId === beat.id;
    const row = node('div', 'timeline-row');
    row.dataset.selected = String(chosen); row.dataset.invalid = String(!beat.valid); row.dataset.estimated = String(beat.estimated);
    const select = button(`timeline-select-${id}`, undefined, 'timeline-action', () => { choose(track, beat); reveal(); }, beat.label);
    const flag = !beat.valid ? 'needs new times' : isRushed(beat) ? 'too fast to say' : '';
    select.setAttribute('aria-label', `${beat.label.replace(/[.!?,;:]+$/, '')}, ${point ? `at ${clock(track, beat.start)} seconds` : `${clock(track, beat.start)} to ${clock(track, beat.end)} seconds`}${flag ? `, ${flag}` : ''}. Select to edit.`);
    select.setAttribute('aria-pressed', String(chosen));
    select.addEventListener('keydown', event => walk(event, track, beat));
    const time = node('span', 'timeline-time', range(track, beat));
    select.append(time, node('span', 'timeline-text', beat.label));
    if (flag) select.append(node('span', 'timeline-flag', flag));
    const lane = node('div', 'timeline-lane');
    // Faint lines in step with the ruler. A percentage position is measured
    // against the space left over, hence the division.
    if (grid.size < 1) { lane.style.backgroundSize = `${grid.size * 100}% 100%`; lane.style.backgroundPosition = `${grid.offset / (1 - grid.size) * 100}% 0`; }
    else lane.style.backgroundImage = 'none';
    const bar = node('div', 'timeline-bar');
    bar.dataset.point = String(point);
    const part = { track, beat, row, select, time, bar, lane, point, handles: {} };
    const name = beat.label.replace(/[.!?,;:]+$/, '');
    const handle = (kind, className, title, label) => {
      const element = button(`timeline-${kind}-${id}`, undefined, className, null, title);
      element.setAttribute('aria-label', label);
      element.addEventListener('pointerdown', event => startDrag(event, key, kind));
      element.addEventListener('keydown', event => nudge(event, track, beat, kind, element.id));
      bar.append(element); part.handles[kind] = element;
    };
    handle('move', 'timeline-bar-move', 'Drag to move. Arrow keys: 0.1 s, Shift: 1 s, Ctrl: 0.01 s.', `Move ${name}. Arrow keys move it by a tenth of a second.`);
    if (!point) {
      handle('start', 'timeline-edge timeline-edge-left', 'Drag to change when this starts', `Start of ${name}. Arrow keys adjust it by a tenth of a second.`);
      handle('end', 'timeline-edge timeline-edge-right', 'Drag to change when this ends', `End of ${name}. Arrow keys adjust it by a tenth of a second.`);
    }
    lane.append(bar); row.append(select, lane);
    parts.set(key, part); place(track, part, beat);
    return row;
  }
  function renderRuler(track) {
    const span = track.end - track.start, from = onClock(track, track.start), to = onClock(track, track.end);
    // Ticks on round times, at most eight or so across the shot.
    const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120].find(size => span / size <= 8) ?? 300, first = Math.ceil((from - 1e-9) / step) * step;
    const ruler = node('div', 'timeline-ruler');
    ruler.setAttribute('aria-hidden', 'true');
    for (let time = first; time <= to + 1e-9; time += step) {
      const at = (time - from) / span * 100, mark = node('span', '', trim(time, 2));
      mark.style.left = `${at}%`; mark.dataset.edge = at < 3 ? 'start' : at > 97 ? 'end' : '';
      ruler.append(mark);
    }
    return { ruler, grid: { size: step / span, offset: (first - from) / span } };
  }
  function renderFrames(track) {
    const span = track.end - track.start, last = track === model.tracks.at(-1), inside = getFrames(model).filter(frame => frame.time >= onClock(track, track.start) - 1e-6 && (last || frame.time < onClock(track, track.end) - 1e-6));
    if (!inside.length) return null;
    const strip = node('div', 'timeline-frames');
    for (const [i, frame] of inside.entries()) {
      const item = node('div', 'timeline-frame'), caption = node('span', '', frame.label);
      const place = time => clamp((time - onClock(track, track.start)) / span, 0, 0.94) * 100, room = i + 1 < inside.length ? place(inside[i + 1].time) - place(frame.time) : 100 - place(frame.time);
      item.style.left = `${place(frame.time)}%`; item.style.maxWidth = `${Math.max(room, 4)}%`;
      item.title = `${frame.label} at ${trim(frame.time, 2)} s`;
      if (frame.url) { const image = node('img'); image.src = frame.url; image.alt = ''; item.append(image); }
      item.append(caption); strip.append(item);
    }
    return strip;
  }
  function renderTrack(track) {
    const section = node('section', 'timeline-track'), heading = node('div', 'timeline-heading'), tools = node('div', 'timeline-tools');
    section.setAttribute('aria-label', track.label);
    const title = node('h3', '', track.label);
    title.append(node('span', 'timeline-range', `${clock(track, track.start)}–${clock(track, track.end)} s`));
    heading.append(title, tools); section.append(heading);
    if (track.cut) {
      const label = node('label', 'timeline-cut', 'Cut at'), input = node('input'), { min, max } = cutLimits(model, track.id);
      input.type = 'number'; input.step = 'any'; input.id = `timeline-cut-${track.id}`; input.defaultValue = input.value = clock(track, track.start, 3);
      input.min = clock(track, min, 3); input.max = clock(track, max, 3);
      input.title = `When this shot begins, from ${clock(track, min)} to ${clock(track, max)} s`;
      onChange(input, (value, focusId) => commit(() => moveCut(model, track.id, value - track.offset), `${track.label} now begins at ${trim(value)} s.`, { focusId, key: `cut/${track.id}`, label: `Moved the cut to ${track.label}` }));
      controls.push(input); label.append(input, node('span', '', 's')); tools.append(label);
    }
    if (canSpread(track)) tools.append(button(`timeline-spread-${track.id}`, track.estimated ? 'Write these times in' : 'Space evenly', 'text-button', () => commit(() => spreadBeats(model, track.id), track.estimated ? `The estimated times for ${track.label} are now in the script.` : `${track.label} is spaced evenly, with time for each spoken line.`, { focusId: `timeline-spread-${track.id}`, label: `Spaced ${track.label} evenly` }),
      track.estimated ? 'Put the estimated times into the script as they are' : 'Share this shot’s time between its actions, with enough for each spoken line'));
    if (track.estimated) section.append(node('p', 'timeline-note', 'Estimated times. The script has none for this shot; your first change writes them in.'));
    for (const note of track.notes) section.append(node('p', 'timeline-note', note));
    if (!track.editable) {
      section.append(node('p', 'timeline-note', track.reason), node('p', 'timeline-plain', track.text));
      return section;
    }
    const body = node('div', 'timeline-body'), { ruler, grid } = renderRuler(track), frames = renderFrames(track), head = node('div', 'timeline-scale'), lead = node('div', 'timeline-opening', track.opening ? `Opens on: ${short(readableText(track.opening), 160)}` : '');
    const scale = node('div', 'timeline-scale-lane');
    if (track.opening) lead.title = readableText(track.opening);
    if (frames) scale.append(frames);
    scale.append(ruler); head.append(lead, scale); body.append(head, ...track.beats.map(beat => renderRow(track, beat, grid)));
    section.append(body);
    return section;
  }
  // Each edit redraws the controls, so focus goes back to a changed field by id. Tab
  // moves on from there, as it would have without the redraw, and someone on the
  // way to something else is left alone.
  function onChange(input, apply) {
    let tab = 0;
    input.addEventListener('keydown', event => { tab = event.key === 'Tab' ? event.shiftKey ? -1 : 1 : 0; });
    input.addEventListener('change', () => {
      const step = tab, focusId = step || document.activeElement === input ? input.id : undefined, entered = Number(input.value);
      if (String(input.value).trim() === '' || !Number.isFinite(entered)) { render(); sync(); status('Enter a time in seconds.', true); if (focusId) focus(focusId); return; }
      if (!apply(entered, focusId) || !step) return;
      const usable = controls.filter(control => control.isConnected !== false && !control.disabled);
      usable[usable.findIndex(control => control.id === input.id) + step]?.focus();
    });
  }
  function numberField(name, text, value, limits, apply) {
    const id = `timeline-beat-${name}`, field = node('div', 'field'), label = node('label', '', text), input = node('input');
    input.type = 'number'; input.step = 'any'; input.id = id; input.defaultValue = value; input.value = value; input.min = limits[0]; input.max = limits[1];
    label.setAttribute('for', id); onChange(input, apply);
    field.append(label, input); controls.push(input); fields.set(name, input);
    return field;
  }
  function renderInspector() {
    const container = els['timeline-inspector'], { track, beat } = findSelected();
    container.replaceChildren(); fields = new Map();
    container.hidden = !beat;
    if (!beat) return;
    const point = beat.kind === 'point', [start, end] = usableTimes(track, beat), length = end - start, offset = track.offset;
    const text = node('p', 'timeline-chosen', beat.label);
    const row = node('div', 'timeline-fields'), limits = [clock(track, track.start, 3), clock(track, track.end, 3)];
    if (point) row.append(numberField('start', 'Time (s)', clock(track, beat.start, 3), limits, (value, focusId) => retime(track, beat, { start: value - offset }, { focusId })));
    else row.append(
      // The other edge stays where it is when it can; otherwise the action keeps its length.
      numberField('start', 'Start (s)', clock(track, beat.start, 3), limits, (value, focusId) => { const at = value - offset; return retime(track, beat, end - at >= 0.001 ? { start: at, end } : { start: at, end: Math.min(track.end, at + length) }, { focusId }); }),
      numberField('end', 'End (s)', clock(track, beat.end, 3), limits, (value, focusId) => { const at = value - offset; return retime(track, beat, at - start >= 0.001 ? { start, end: at } : { start: Math.max(track.start, at - length), end: at }, { focusId }); }),
      numberField('length', 'Length (s)', trim(beat.end - beat.start), ['0.001', trim(track.end - track.start)], (value, focusId) => retime(track, beat, { start, end: start + value }, { focusId })));
    const tools = node('div', 'timeline-tools');
    for (const [step, id, caption, title] of [[-1, 'timeline-move-earlier', '↑ Earlier', 'Trade places with the action before it'], [1, 'timeline-move-later', '↓ Later', 'Trade places with the action after it']]) {
      const swap = button(id, caption, 'small-button', () => commit(() => moveBeat(model, track.id, beat.id, step), `“${short(beat.label, 60)}” moved ${step < 0 ? 'earlier' : 'later'}.`, { focusId: id, label: `Moved “${short(beat.label, 40)}” ${step < 0 ? 'earlier' : 'later'}` }), title);
      swap.dataset.fixed = String(!canMoveBeat(track, beat.id, step));
      tools.append(swap);
    }
    const sentences = splitCount(model, track.id, beat.id);
    if (sentences > 1) tools.append(button('timeline-split', `Split into ${sentences} actions`, 'small-button', () => commit(() => splitBeat(model, track.id, beat.id), `Split into ${sentences} actions, each with its own time.`, { focusId: `timeline-select-${track.id}-${beat.id}`, label: `Split “${short(beat.label, 40)}”` }), 'Give each sentence its own share of this time'));
    if (onShowText) tools.append(button('timeline-show-text', 'Show in script', 'small-button', () => onShowText(beat.cueStart, beat.textEnd), 'Open the script with this action selected'));
    container.append(text, row, tools);
    const notes = [];
    if (!beat.valid) notes.push(!point && beat.end <= beat.start && beat.start >= track.start - 0.001 && beat.start <= track.end ? 'The script has this ending before it starts. Set new times to correct it.'
      : `The script puts this ${point ? `at ${clock(track, beat.start)}` : `from ${clock(track, beat.start)} to ${clock(track, beat.end)}`} s, but its shot runs from ${clock(track, track.start)} to ${clock(track, track.end)} s. Set new times to correct it.`);
    if (beat.spoken && beat.kind === 'range' && beat.valid) notes.push(isRushed(beat) ? `The spoken words need about ${trim(beat.spoken, 1)} s at a natural pace, and they have ${trim(length, 1)} s.` : `The spoken words take about ${trim(beat.spoken, 1)} s.`);
    if (offset) notes.push(`Chunks keep their own clock, so the script writes this as ${point ? trim(beat.start) : `${trim(beat.start)} to ${trim(beat.end)}`} s.`);
    for (const [i, note] of notes.entries()) { const line = node('p', i || beat.valid && !isRushed(beat) ? 'timeline-note' : 'timeline-note timeline-problem', note); container.append(line); }
  }
  function render() {
    // Everything is drawn again, so keep the keyboard where it was.
    const focused = document.activeElement?.id;
    controls = []; parts = new Map(); fields = new Map();
    const warnings = lengthIsGuess ? [`This script has no saved length, so the timeline uses ${trim(model.duration, 2)} s. Set Clip length if that is wrong.`, ...model.warnings] : model.warnings;
    els['timeline-warnings'].replaceChildren(...warnings.map(warning => node('p', 'timeline-note', warning)));
    els['timeline-length-field'].hidden = model.options.outputFormat === 'storyboard';
    els['timeline-length'].defaultValue = els['timeline-length'].value = trim(model.duration, 3);
    els['timeline-tracks'].replaceChildren(...model.tracks.map(renderTrack));
    if (!model.tracks.length) els['timeline-tracks'].append(node('p', 'timeline-note', 'There is nothing to time yet.'));
    renderInspector();
    if (focused?.startsWith('timeline-') && document.activeElement?.id !== focused) focus(focused);
  }

  els['script-view-button'].addEventListener('click', () => { close(); els['script-view-button'].focus(); });
  els['timeline-view-button'].addEventListener('click', open);
  els['timeline-length'].addEventListener('change', () => {
    const value = Number(els['timeline-length'].value), guess = lengthIsGuess;
    commit(() => setClipLength(model, value, { stretch: els['timeline-stretch'].checked && !guess }), `The clip is now ${trim(value)} s long${guess || !els['timeline-stretch'].checked ? '' : ', and every time was stretched to fit'}.`, { key: 'length', label: `Clip length ${trim(value)} s` });
  });
  document.addEventListener?.('mousedown', press, true);
  document.addEventListener?.('mouseup', release, true);
  els['output-timeline-view'].addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || locked()) return;
    const key = event.key.toLowerCase(), undo = key === 'z' && !event.shiftKey, redo = key === 'y' || key === 'z' && event.shiftKey;
    // Typing that has not been entered yet keeps the field's own undo.
    if (!undo && !redo || event.target?.value !== undefined && event.target.defaultValue !== undefined && event.target.type === 'number' && event.target.value !== event.target.defaultValue) return;
    event.preventDefault();
    if (undo) onUndo(); else onRedo();
  });
  sync();
  return {
    get isOpen() { return opened; },
    open, close, refresh,
    setBusy(value, hasOutput = available) {
      busy = Boolean(value); available = Boolean(hasOutput);
      if (busy) stopDrag();
      if (opened && !available && !busy) close();
      sync();
    },
  };
}
