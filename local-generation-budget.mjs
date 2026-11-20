// Full scripts need room for many events/chunks. Small helper passes keep their
// existing limits; their task is not to return another complete long script.
// An explicit repair normally returns one part; replyKind 'script' marks the
// rare repair that must return a whole long script in one reply.
export function localGenerationBudget(context = {}) {
  const compact = context.replyKind !== 'script' && (context.task === 'expand' || context.task === 'repair' || context.replyKind === 'patch');
  return compact
    ? { outputTokens: 12288, contextTokens: 32768 }
    : { outputTokens: 32768, contextTokens: 65536 };
}
