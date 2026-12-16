/**
 * Every version of the result, so any change can be taken back: a generation,
 * an AI fix, a timing change or an edit by hand.
 *
 * capture() returns the result as it is now, or null when there is none.
 * same(a, b) says whether two captured states hold the same result.
 */
export function createResultHistory({ capture, same, limit = 60, now = () => Date.now() }) {
  let entries = [];
  let index = -1;
  let sequence = 0;
  let merging = null;

  function push(label, state) {
    entries = [...entries.slice(0, index + 1), { id: ++sequence, label, at: now(), state }].slice(-limit);
    index = entries.length - 1;
  }
  // Typing is not recorded key by key. It becomes a version of its own when
  // something else is about to replace it.
  const typed = () => { const state = capture(); return state && (index < 0 || !same(entries[index].state, state)) ? state : null; };
  function settle() {
    const state = typed();
    if (state) { push(index < 0 ? 'Started with your text' : 'Edited by hand', state); merging = null; }
  }
  function goTo(next) {
    merging = null;
    if (next < 0 || next >= entries.length || next === index) return null;
    index = next;
    return entries[index];
  }
  return {
    settle,
    /** Record a change that has just been made. Changes with the same key in quick succession count as one. */
    record(label, key = '') {
      const state = typed();
      if (!state) return;
      const time = now();
      if (key && merging?.key === key && merging.id === entries[index]?.id && time - merging.at < 1500) entries[index] = { ...entries[index], at: time, state };
      else push(label, state);
      merging = key ? { key, id: entries[index].id, at: time } : null;
    },
    undo() { settle(); return goTo(index - 1); },
    redo() { settle(); return goTo(index + 1); },
    open(id) { settle(); return goTo(entries.findIndex(entry => entry.id === id)); },
    clear() { entries = []; index = -1; merging = null; },
    /** The version on screen, as last recorded. */
    get current() { return entries[index] ?? null; },
    get canUndo() { return index > 0 || index === 0 && Boolean(typed()); },
    get canRedo() { return index < entries.length - 1 && !typed(); },
    /** Newest first, with the one on screen marked. */
    list: () => entries.map((entry, i) => ({ id: entry.id, label: entry.label, at: entry.at, state: entry.state, current: i === index })).reverse(),
  };
}
