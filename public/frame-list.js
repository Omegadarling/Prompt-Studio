/**
 * The storyboard: one row per picture, in order. It shows what it is given and
 * reports what people do with it. The pictures themselves, their times and
 * their texts are kept by the page.
 */
export function createFrameList({ document, elements: els, maxText = 6000, onStart, onCut, onText, onMove, onRemove, onFiles, onReference, onSuggestion }) {
  const list = els['frame-list'];
  let rows = [];
  let dragged = '';

  const node = (tag, className, text) => { const element = document.createElement(tag); if (className) element.className = className; if (text !== undefined) element.textContent = text; return element; };
  const trim = value => String(Number(value.toFixed(2)));
  function button(className, text, label, action) {
    const element = node('button', className, text);
    element.type = 'button'; element.setAttribute('aria-label', label); element.title = label;
    element.addEventListener('click', action);
    return element;
  }

  function renderRow(frame, index, count, busy) {
    const name = `frame ${frame.number}`, row = node('li', 'frame'), controls = {};
    row.dataset.frameId = frame.id;
    row.setAttribute('aria-label', `Frame ${frame.number} of ${count}`);

    const grip = node('span', 'frame-grip', '⠿');
    grip.draggable = !busy; grip.title = 'Drag to another place'; grip.setAttribute('aria-hidden', 'true');
    grip.addEventListener('dragstart', event => { dragged = frame.id; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', ''); row.dataset.dragging = 'true'; });
    grip.addEventListener('dragend', () => { dragged = ''; row.dataset.dragging = ''; mark(null); });

    const chooser = node('input');
    chooser.type = 'file'; chooser.hidden = true; chooser.tabIndex = -1; chooser.accept = 'image/png,image/jpeg,image/webp';
    chooser.addEventListener('change', () => { const file = chooser.files?.[0]; chooser.value = ''; if (file) onFiles([file], frame.id); });
    const picture = button('frame-picture', undefined, frame.url ? `Replace the picture of ${name}: ${frame.file}` : `Choose a picture for ${name}`, () => { if (!picture.disabled) chooser.click(); });
    if (frame.url) { const image = node('img'); image.src = frame.url; image.alt = ''; picture.append(image); } else picture.append(node('span', '', 'Choose a picture'));
    picture.disabled = busy;

    const body = node('div', 'frame-body'), head = node('div', 'frame-head');
    head.append(node('strong', '', `Frame ${frame.number}`));
    const time = node('label', 'frame-time', 'from '), start = node('input');
    start.type = 'number'; start.min = '0'; start.step = 'any'; start.id = `frame-start-${frame.id}`; start.value = frame.start; start.disabled = busy;
    start.setAttribute('aria-label', `Start of ${name} in seconds. Empty spaces it evenly.`);
    start.title = 'Leave it empty to space the frames evenly';
    start.addEventListener('change', () => onStart(frame.id, start.value));
    // Enter sets the time. In this form it would start writing the prompt.
    start.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) { event.preventDefault(); onStart(frame.id, start.value); } });
    const until = node('span'), retime = now => { start.placeholder = now ? trim(now.start) : ''; until.textContent = now ? ` to ${trim(now.end)} s` : ' s'; };
    retime(frame.time);
    time.append(start, until);
    head.append(time);
    if (index) {
      const begins = node('select', 'frame-begins');
      begins.setAttribute('aria-label', `How ${name} begins`); begins.id = `frame-begins-${frame.id}`;
      for (const [value, text] of [['flow', 'Same shot'], ['cut', 'Cut']]) { const option = node('option', '', text); option.value = value; begins.append(option); }
      begins.title = 'Cut straight to this picture, or let the shot before it run into it';
      begins.value = frame.cut ? 'cut' : 'flow'; begins.disabled = busy;
      begins.addEventListener('change', () => onCut(frame.id, begins.value === 'cut'));
      head.append(begins);
    }
    const actions = node('span', 'frame-actions');
    controls.up = button('asset-move', '↑', `Move ${name} earlier`, () => onMove(frame.id, index - 1)); controls.up.disabled = busy || !index;
    controls.down = button('asset-move', '↓', `Move ${name} later`, () => onMove(frame.id, index + 1)); controls.down.disabled = busy || index === count - 1;
    const remove = button('text-button', 'Remove', `Remove ${name}`, () => onRemove(frame.id)); remove.disabled = busy;
    actions.append(controls.up, controls.down, remove); head.append(actions);

    const text = node('textarea');
    text.id = `frame-text-${frame.id}`; text.rows = 2; text.maxLength = maxText; text.value = frame.description; text.disabled = busy;
    text.placeholder = index ? 'What happens from here until the next frame' : 'What we see first, and what happens until the next frame';
    text.setAttribute('aria-label', `What happens in ${name}`);
    text.addEventListener('input', () => onText(frame.id, text.value));
    controls.text = text; controls.start = start;
    body.append(head, text, chooser);

    if (frame.status) { const status = node('p', 'asset-media-status', frame.status); status.dataset.state = frame.error ? 'error' : ''; status.setAttribute('role', 'status'); body.append(status); }
    if (frame.proposal) {
      const proposal = node('div', 'asset-description-proposal');
      proposal.append(node('p', '', frame.proposal), button('text-button', 'Use this text', `Use the suggested text for ${name}`, () => onSuggestion(frame.id, true)), button('text-button', 'Keep mine', `Keep your own text for ${name}`, () => onSuggestion(frame.id, false)));
      body.append(proposal);
    }
    const side = node('div', 'frame-side'), aside = button('text-button frame-aside', 'Move to references', `Use ${name} as a reference instead of a storyboard frame`, () => onReference(frame.id));
    aside.disabled = busy;
    side.append(picture, aside);
    row.append(grip, side, body);
    return { id: frame.id, row, controls, retime };
  }

  // ---- Dragging a row, or dropping files, onto the list ----------------------

  function mark(place) {
    for (const [i, item] of rows.entries()) item.row.dataset.drop = place === null ? '' : place === i ? 'before' : place === rows.length && i === rows.length - 1 ? 'after' : '';
  }
  const placeAt = y => { const at = rows.findIndex(({ row }) => { const box = row.getBoundingClientRect(); return y < box.top + box.height / 2; }); return at < 0 ? rows.length : at; };
  const hasFiles = event => Array.from(event.dataTransfer?.types ?? []).includes('Files');
  els['frames-field'].addEventListener('dragover', event => {
    if (!dragged && !hasFiles(event)) return;
    event.preventDefault();
    if (dragged) mark(placeAt(event.clientY)); else els['frames-field'].dataset.drop = 'true';
  });
  els['frames-field'].addEventListener('dragleave', event => { if (!els['frames-field'].contains(event.relatedTarget)) { els['frames-field'].dataset.drop = ''; mark(null); } });
  els['frames-field'].addEventListener('drop', event => {
    els['frames-field'].dataset.drop = '';
    if (dragged) {
      event.preventDefault();
      const from = rows.findIndex(item => item.id === dragged), to = placeAt(event.clientY), id = dragged;
      dragged = ''; mark(null);
      if (from >= 0 && to !== from && to !== from + 1) onMove(id, to > from ? to - 1 : to);
    } else if (hasFiles(event)) { event.preventDefault(); onFiles(Array.from(event.dataTransfer.files)); }
  });

  return {
    /** Show other times in the rows as they are. Someone who typed one is on the way to the next field. */
    retime(times) { for (const [i, row] of rows.entries()) row.retime(times[i]); },
    /** Draw the frames again, keeping the keyboard where it was. */
    render(frames, { busy = false, focusId = '', control = 'text' } = {}) {
      const active = document.activeElement, focused = active?.id, selection = active?.selectionStart == null ? null : [active.selectionStart, active.selectionEnd];
      rows = frames.map((frame, i) => renderRow(frame, i, frames.length, busy));
      list.replaceChildren(...rows.map(item => item.row));
      const moved = rows.find(item => item.id === focusId);
      if (moved) { const target = moved.controls[control]?.disabled ? moved.controls.text : moved.controls[control]; target.focus(); return; }
      if (!focused?.startsWith('frame-')) return;
      const same = document.getElementById(focused);
      same?.focus({ preventScroll: true });
      if (selection && same?.setSelectionRange && same.type !== 'number') same.setSelectionRange(...selection);
    },
  };
}
