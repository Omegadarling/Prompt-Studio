import { normalizeSummaryPrefixes } from './summary-format.mjs';
import { normalizeDialogueSpeakers } from './speaker-format.mjs';
import { applyVoiceDirections } from './voices.mjs';

// Only output-producing paths call this. Read-only validation must describe
// exactly the text the user sees, not an invisibly normalized version.
export function normalizeGeneratedFormat(text, input) {
  const summary = normalizeSummaryPrefixes(text, input);
  const speakers = normalizeDialogueSpeakers(summary, input);
  return applyVoiceDirections(speakers, input);
}
