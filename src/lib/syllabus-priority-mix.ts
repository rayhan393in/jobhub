/**
 * The caption under a syllabus topic — "22 subtopic · P1: 13 · P2: 9".
 *
 * Kept in its own module because `@/lib/syllabus` is `server-only` (it talks to
 * Supabase) while this is pure data shaping, worth testing on its own.
 */

export type PriorityBand = "P1" | "P2" | "P3";

/**
 * Builds the caption from the subtopics a page is about to render.
 *
 * `topics.metadata.priority_mix` is a stored snapshot written when badges
 * change. It drifts the moment a subtopic is added, retired or re-graded
 * without also rewriting the parent: the live tree then holds 22 subtopics
 * while the caption still claims 19, so the page prints one number in the
 * caption and lists a different number of rows underneath it.
 *
 * Deriving from the same children the page renders removes that whole class of
 * disagreement. `stored` is used only when there are no children to count,
 * which is the retired-topic case — deriving there would claim "0 subtopic"
 * for a topic the exam tree still points at.
 */
export function livePriorityMix(
  subtopics: Array<{ priority: PriorityBand | null }>,
  stored: string | null,
): string | null {
  if (subtopics.length === 0) return stored;

  const counts: Record<PriorityBand, number> = { P1: 0, P2: 0, P3: 0 };
  for (const st of subtopics) {
    if (st.priority) counts[st.priority] += 1;
  }

  // Same shape the database writes, so nothing downstream needs to change.
  const parts = [`${subtopics.length} subtopic`];
  for (const key of ["P1", "P2", "P3"] as const) {
    if (counts[key] > 0) parts.push(`${key}: ${counts[key]}`);
  }
  return parts.join(" · ");
}
