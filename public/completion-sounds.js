export const COMPLETION_SOUND_STORAGE_KEY = 'prompt-studio:completion-sound:v1';
export const NOTIFICATION_SOUND_STORAGE_KEY = 'prompt-studio:notification-sounds:v1';

// Short, original synthesized cues. No network requests or decoded audio files are needed.
const sounds = Object.freeze({
  none: { label: 'None', notes: [] },
  chime: { label: 'Chime', notes: [
    { frequency: 659.25, delay: 0, duration: 0.38, level: 0.12 },
    { frequency: 987.77, delay: 0.16, duration: 0.50, level: 0.10 },
  ] },
  bell: { label: 'Bell', notes: [
    { frequency: 784, delay: 0, duration: 0.72, level: 0.12 },
    { frequency: 1568, delay: 0, duration: 0.42, level: 0.035 },
    { frequency: 2352, delay: 0, duration: 0.28, level: 0.018 },
  ] },
  pop: { label: 'Soft pop', notes: [
    { frequency: 500, endFrequency: 180, delay: 0, duration: 0.16, level: 0.20, attack: 0.004 },
  ] },
  arcade: { label: 'Arcade', notes: [
    { frequency: 523.25, delay: 0, duration: 0.115, level: 0.07, type: 'triangle' },
    { frequency: 659.25, delay: 0.105, duration: 0.115, level: 0.07, type: 'triangle' },
    { frequency: 783.99, delay: 0.21, duration: 0.28, level: 0.08, type: 'triangle' },
  ] },
  glass: { label: 'Glass taps', notes: [
    { frequency: 1318.51, delay: 0, duration: 0.26, level: 0.104 },
    { frequency: 1975.53, delay: 0, duration: 0.20, level: 0.032 },
    { frequency: 1046.5, delay: 0.145, duration: 0.32, level: 0.086 },
  ] },
  fanfare: { label: 'Fanfare', notes: [
    { frequency: 392, delay: 0, duration: 0.11, level: 0.075, type: 'triangle' },
    { frequency: 523.25, delay: 0.095, duration: 0.13, level: 0.09, type: 'triangle' },
    { frequency: 783.99, delay: 0.21, duration: 0.43, level: 0.095, type: 'triangle' },
    { frequency: 1046.5, delay: 0.21, duration: 0.30, level: 0.055 },
  ] },
  'double-beep': { label: 'Double beep', notes: [
    { frequency: 550, endFrequency: 392, delay: 0, duration: 0.18, level: 0.15, type: 'triangle' },
    { frequency: 480, endFrequency: 300, delay: 0.205, duration: 0.21, level: 0.15, type: 'triangle' },
  ] },
  resolve: { label: 'Resolve', notes: [
    { frequency: 523.25, delay: 0, duration: 0.46, level: 0.10 },
    { frequency: 659.25, delay: 0.075, duration: 0.48, level: 0.085 },
    { frequency: 1046.5, delay: 0.25, duration: 0.30, level: 0.045 },
  ] },
});
const choices = Object.freeze(Object.entries(sounds).map(([value, { label }]) => Object.freeze({ value, label })));
const validChoice = value => typeof value === 'string' && Object.hasOwn(sounds, value);
const normalizeVolume = value => Math.min(400, Math.max(0, Math.round(value / 5) * 5));

export function createCompletionSounds({
  getStorage = () => window.localStorage,
  createContext = () => new (window.AudioContext || window.webkitAudioContext)(),
} = {}) {
  const selected = { completion: 'none', error: 'none', repair: 'none' };
  const events = Object.keys(selected);
  let volume = 100;
  let context = null;
  let pendingResume = null;
  let sequence = 0;
  const active = new Set();
  try {
    const storage = getStorage();
    const legacy = storage?.getItem(COMPLETION_SOUND_STORAGE_KEY);
    if (validChoice(legacy) && legacy !== 'none') {
      selected.completion = legacy;
      selected.error = 'double-beep';
      selected.repair = 'resolve';
    }
    const saved = JSON.parse(storage?.getItem(NOTIFICATION_SOUND_STORAGE_KEY) || 'null');
    for (const event of events) {
      if (validChoice(saved?.[event])) selected[event] = saved[event];
    }
    if (Number.isFinite(saved?.volume)) volume = normalizeVolume(saved.volume);
  } catch { /* A blocked preference store must not prevent editing or sound playback. */ }

  function disconnect(voice) {
    active.delete(voice);
    try { voice.oscillator.onended = null; voice.oscillator.disconnect(); } catch { /* Already released. */ }
    try { voice.gain?.disconnect(); } catch { /* Already released. */ }
  }

  function stopActive() {
    for (const voice of active) {
      try { voice.oscillator.stop(); } catch { /* May already have ended. */ }
      disconnect(voice);
    }
  }

  function savePreferences() {
    sequence += 1;
    stopActive();
    try {
      getStorage()?.setItem(NOTIFICATION_SOUND_STORAGE_KEY, JSON.stringify({ ...selected, volume }));
    } catch { /* Session preferences still work. */ }
  }

  function getChoice(event) {
    return Object.hasOwn(selected, event) ? selected[event] : 'none';
  }

  function select(event, value) {
    if (!Object.hasOwn(selected, event)) return 'none';
    const choice = validChoice(value) ? value : 'none';
    if (selected[event] !== choice) {
      selected[event] = choice;
      savePreferences();
    }
    return choice;
  }

  function setVolume(value) {
    if (!Number.isFinite(value)) return volume;
    const next = normalizeVolume(value);
    if (next !== volume) {
      volume = next;
      savePreferences();
    }
    return volume;
  }

  // Call from a user gesture. Resuming never schedules a cue on its own.
  async function unlock() {
    if (volume === 0 || events.every(event => selected[event] === 'none')) return false;
    try {
      if (!context || context.state === 'closed') context = createContext();
      if (context.state === 'running') return true;
      if (pendingResume) return await pendingResume;
      const target = context;
      const resumed = Promise.resolve(target.resume()).then(
        () => context === target && target.state === 'running',
        () => false,
      );
      pendingResume = resumed;
      void resumed.then(() => { if (pendingResume === resumed) pendingResume = null; });
      return await resumed;
    } catch { return false; }
  }

  // A suspended context is silent: do not defer a completion until a later gesture.
  function play(event) {
    try {
      const choice = getChoice(event);
      if (choice === 'none' || volume === 0 || !context || context.state !== 'running') return false;
      sequence += 1;
      stopActive();
      const scale = volume / 100;
      const start = context.currentTime + 0.01;
      for (const note of sounds[choice].notes) {
        const oscillator = context.createOscillator();
        const voice = { oscillator, gain: null };
        active.add(voice);
        voice.gain = context.createGain();
        const begins = start + note.delay;
        const ends = begins + note.duration;
        oscillator.type = note.type || 'sine';
        oscillator.frequency.setValueAtTime(note.frequency, begins);
        if (note.endFrequency) oscillator.frequency.exponentialRampToValueAtTime(note.endFrequency, ends);
        voice.gain.gain.setValueAtTime(0, begins);
        voice.gain.gain.linearRampToValueAtTime(note.level * scale, begins + (note.attack || 0.012));
        voice.gain.gain.exponentialRampToValueAtTime(0.0001 * scale, ends);
        voice.gain.gain.linearRampToValueAtTime(0, ends + 0.01);
        oscillator.connect(voice.gain);
        voice.gain.connect(context.destination);
        oscillator.onended = () => disconnect(voice);
        oscillator.start(begins);
        oscillator.stop(ends + 0.015);
      }
      return true;
    } catch {
      stopActive();
      return false;
    }
  }

  async function preview(event) {
    if (getChoice(event) === 'none' || volume === 0) return false;
    const request = ++sequence;
    const ready = await unlock();
    if (request !== sequence) return null;
    return ready && play(event);
  }

  return { choices, getChoice, select, get volume() { return volume; }, setVolume, unlock, play, preview };
}
