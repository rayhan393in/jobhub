import { z } from "zod";

/**
 * The shape of a taxonomy review request.
 *
 * Lives outside the route so the workbench contract can be tested without
 * pulling in `server-only` auth machinery. Two ways to name the rows:
 *
 *   - `ids` — the tick boxes, at most 500 per call.
 *   - `allPendingForCourseId` — "everything still waiting in this course",
 *     resolved server-side. Expanding 37 subjects and ticking 185 boxes is not
 *     a review, it is data entry.
 *
 * At least one must be present; a request that names nothing would update
 * nothing and still report success.
 */
export const reviewSchema = z
  .object({
    entity: z.enum(["topic", "subtopic", "micro_topic"]),
    ids: z.array(z.string().uuid()).min(1).max(500).optional(),
    action: z.enum(["approve", "reject"]),
    allPendingForCourseId: z.string().uuid().optional(),
  })
  .refine((value) => Boolean(value.ids?.length || value.allPendingForCourseId), {
    message: "ids অথবা allPendingForCourseId দিন।",
  });
