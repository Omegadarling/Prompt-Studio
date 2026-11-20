export const COMPLETION_SOUND_STORAGE_KEY = 'prompt-studio:completion-sound:v1';

// Short, original synthesized cues. No network requests or decoded audio files are needed.
const sounds = Object.freeze({
  chime: [
    { frequency: 659.25, delay: 0, duration: 0.38, level: 0.12 },
    { frequency: 987.77, delay: 0.16, duration: 0.50, level: 0.10 },
  ],
  bell: [
    { frequency: 784, delay: 0, duration: 0.72, level: 0.12 },
    { frequency: 1568, delay: 0, duration: 0.42, level: 0.035 },
    { frequency: 2352, delay: 0, duration: 0.28, level: 0.018 },
  ],
  pop: [
    { frequency: 500, endFrequency: 180, delay: 0, duration: 0.16, level: 0.20, attack: 0.004 },
  ],
  arcade: [
    { frequency: 523.25, delay: 0, duration: 0.115, level: 0.07, type: 'triangle' },
    { frequency: 659.25, delay: 0.105, duration: 0.115, level: 0.07, type: 'triangle' },
    { frequency: 783.99, delay: 0.21, duration: 0.28, level: 0.08, type: 'triangle' },
  ],
});
const validChoice = value => typeof value === 'string' && (value === 'none' || Object.hasOwn(sounds, value));

export function createCompletionSounds({
  getStorage = () => window.localStorage,
  createContext = () => new (window.AudioContext || window.webkitAudioContext)(),
} = {}) {
  let selected = 'none';
  let context = null;
  let pendingResume = null;
  let sequence = 0;
  const active = new Set();
  try {
    const saved = getStorage()?.getItem(COMPLETION_SOUND_STORAGE_KEY);
    if (validChoice(saved)) selected = saved;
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

  function select(value) {
    sequence += 1;
    stopActive();
    selected = validChoice(value) ? value : 'none';
    try { getStorage()?.setItem(COMPLETION_SOUND_STORAGE_KEY, selected); } catch { /* Session preference still works. */ }
    return selected;
  }

  // Call from a user gesture. Resuming never schedules a cue on its own.
  async function unlock() {
    if (selected === 'none') return false;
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
  function play() {
    sequence += 1;
    stopActive();
    try {
      if (selected === 'none' || !context || context.state !== 'running') return false;
      const start = context.currentTime + 0.01;
      for (const note of sounds[selected]) {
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
        voice.gain.gain.linearRampToValueAtTime(note.level, begins + (note.attack || 0.012));
        voice.gain.gain.exponentialRampToValueAtTime(0.0001, ends);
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

  async function preview() {
    const request = ++sequence;
    const choice = selected;
    const ready = await unlock();
    if (!ready || request !== sequence || choice !== selected) return false;
    return play();
  }

  return { get value() { return selected; }, select, unlock, play, preview };
}
