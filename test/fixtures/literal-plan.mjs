import { literalGenerationTransport } from '../../literal-generation.mjs';
import { scanStoryboardSourceTimes } from '../../storyboard-source-timing.mjs';

export const LITERAL_BRIEF = 'Rook opens the green door. Rook walks through it. Rook waves once.';
export const literalJob = overrides => ({ creativity: 'literal', outputFormat: 'storyboard', prompt: LITERAL_BRIEF,
  storyboard: { secondsPerChunk: 5, chunkCount: 3 }, music: 'none', assets: [{ id: 'rook', type: 'picture', description: 'Rook, the small red robot. Identity only.' }], ...overrides });

/** Synthetic metadata/IDs for tests and browser smoke checks. No model requests. */
export function makeLiteralPlan(raw) {
  const { input, units, plan } = literalGenerationTransport(raw);
  const sources = input.mode === 'reference' && input.assets?.length ? ['Picture 1'] : [];
  return {
    shared_continuity: 'Rook retains the supplied identity.',
    subjects: [{ key: 'rook', name: 'Rook', description: 'Rook has the supplied identity.', sources, retention: 'fully_preserved', reason: 'The supplied identity is retained.' }],
    chunks: plan.chunks.map(() => ({ subjects: ['rook'], summary: 'The assigned source action takes place.', soundscape: 'Sound only as described in the source.', music: 'N/A' })),
    units: units.map((unit, index) => {
      const chunk = Math.min(plan.chunks.length, Math.floor(index * plan.chunks.length / units.length) + 1);
      const window = plan.chunks[chunk - 1], same = units.filter((_, i) => Math.min(plan.chunks.length, Math.floor(i * plan.chunks.length / units.length) + 1) === chunk);
      const position = same.findIndex(other => other.id === unit.id), step = (window.globalEnd - window.globalStart) / (same.length + 1);
      const cues = scanStoryboardSourceTimes(unit.text);
      return { id: unit.id, chunk, start: cues[0]?.start ?? window.globalStart + step * position + step / 4,
        end: cues.length ? (cues.at(-1).kind === 'range' ? cues.at(-1).end : null) : window.globalStart + step * (position + 1),
        subjects: ['rook'], cut: false, dialogues: [] };
    }),
  };
}
