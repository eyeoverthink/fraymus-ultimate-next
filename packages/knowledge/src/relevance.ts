// The post-rerank relevance floor (misc.ts parseMinRelevance / applyRelevanceFloor in the original).

/** Default floor on the reranked score. Same value the saved baselines were recorded with. */
export const RAG_MIN_FINAL_SCORE = 0.62;

export function parseMinRelevance(raw: string | null | undefined, fallback: number): number {
  if (raw === null || raw === undefined) return fallback;
  const trimmed = String(raw).trim();
  if (trimmed === '' || trimmed === 'auto') return fallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(1, Math.max(0, parsed));
}

/**
 * Apply the relevance floor to a reranked candidate list. It runs between reranking and the
 * same-document penalty: the floor judges relevance, the penalty judges redundancy, and flooring
 * after the penalty would drop the fourth chunk of the one document that answers the question.
 * An empty result is a real answer: nothing was relevant enough, so no context block is added.
 */
export function applyRelevanceFloor<T extends { finalScore: number }>(
  results: T[],
  minFinalScore: number,
): { survivors: T[]; belowFloor: number } {
  if (!(minFinalScore > 0)) return { survivors: results, belowFloor: 0 };
  const survivors = results.filter((r) => r.finalScore >= minFinalScore);
  return { survivors, belowFloor: results.length - survivors.length };
}
