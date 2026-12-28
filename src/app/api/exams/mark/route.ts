import { z } from "zod";
import { assertSameOrigin, fail, fromDbError, fromZodError, ok, readJson } from "@/lib/api";
import { getCurrentUser } from "@/lib/auth";
import { setAnswerMark } from "@/lib/exam-service";
import { setAnswerMarkSchema } from "@/lib/validation";

export const runtime = "nodejs";

/**
 * The student's own self-check on one question ("I think this is right").
 *
 * Deliberately separate from `/api/exams/answer`: picking a mark must never be
 * able to set, clear or overwrite an actual answer, and the mark never reaches
 * scoring. A student can therefore flag doubts without touching their result.
 */
export async function POST(request: Request) {
  if (!assertSameOrigin(request)) return fail("Cross-origin request rejected.", 403);

  const user = await getCurrentUser();
  if (!user) return fail("Please sign in.", 401);

  let body: z.infer<typeof setAnswerMarkSchema>;
  try {
    body = setAnswerMarkSchema.parse(await readJson(request));
  } catch (error) {
    if (error instanceof z.ZodError) return fromZodError(error);
    return fail("Invalid mark.", 400);
  }

  try {
    const result = await setAnswerMark({
      attemptId: body.attemptId,
      questionId: body.questionId,
      mark: body.mark,
    });
    return ok(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return fromDbError(error);
  }
}
