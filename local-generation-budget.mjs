// Full scripts need room for many events/chunks. Small helper passes keep their
// existing limits; their task is not to return another complete long script.
export function localGenerationBudget(context = {}) {
  const compact = context.task === 'expand' || context.task === 'repair' || context.replyKind === 'patch';
  return compact
    ? { outputTokens: 12288, contextTokens: 32768 }
    : { outputTokens: 32768, contextTokens: 65536 };
}
