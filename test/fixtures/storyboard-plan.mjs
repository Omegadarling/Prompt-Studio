// A typed model reply for transport/integration tests; no hand-written H3 syntax.
export function robotPlan(count = 2, { speech = true } = {}) {
  return {
    shared_continuity: 'Keep the same small red robot and green door throughout.',
    subjects: [{ key: 'mira', name: 'Mira', description: 'the small red robot', pictures: [1], retention: 'fully_preserved', reason: 'Robot identity is retained.' }],
    chunks: Array.from({ length: count }, () => ({
      style: 'The visual style follows the reference.', opening: 'Mira stands beside the green door.', subjects: ['mira'],
      summary: 'Mira stands beside a green door and speaks.', soundscape: 'Quiet room tone.', music: 'N/A',
    })),
    events: Array.from({ length: count }, (_, index) => ({
      start: index * (221 / 24) + 2, end: null, subjects: ['mira'], action: speech ? 'Mira speaks.' : 'Mira opens the green door.', continuation: '',
      dialogue: speech ? { speaker: 'mira', language: 'English', words: index === 0 ? 'Ready.' : 'Still ready.', delivery: '', voiceover: false } : null,
    })),
    cuts: [],
  };
}
