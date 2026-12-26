/**
 * Playful, IELTS-flavored thinking verbs shown while Gemini enriches a term in context.
 * Rotated at a steady cadence so learners always get clear visual proof that AI is actively working.
 */
const AI_THINKING_VERBS = [
  'Discombobulating',
  'Cogitating',
  'Elucidating',
  'Perusing',
  'Ruminating',
  'Deciphering',
  'Synthesizing',
  'Untangling',
  'Scrutinizing',
  'Distilling',
  'Etymologizing',
  'Paraphrasing',
  'Deconstructing',
  'Pondering',
  'Noodling',
  'Conjuring',
  'Extrapolating',
  'Dissecting',
] as const;

export function pickRandomThinkingVerb(previous?: string): string {
  const pool = previous ? AI_THINKING_VERBS.filter((v) => v !== previous) : AI_THINKING_VERBS;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx] ?? AI_THINKING_VERBS[0];
}
