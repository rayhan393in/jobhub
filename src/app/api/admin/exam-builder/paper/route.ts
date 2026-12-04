import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission, requireApiPermissionSameOrigin } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
const uuid = z.string().uuid();
export async function GET(request: Request) {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;
  const params = new URL(request.url).searchParams;
  const parsed = z.object({ scheduleId: uuid, questionId: uuid.nullable() }).safeParse({ scheduleId: params.get("scheduleId"), questionId: params.get("questionId") });
  if (!parsed.success) return NextResponse.json({ error: "ড্রাফট বা প্রশ্ন সঠিক নয়।" }, { status: 422 });
  const db = await getServerClient();
  if (!db) return NextResponse.json({ error: "ডেটাবেস সংযোগ নেই।" }, { status: 503 });
  const { scheduleId, questionId } = parsed.data;
  const { data, error } = questionId
    ? await db.rpc("jh_advanced_replacement_candidates", { p_schedule_id: scheduleId, p_question_id: questionId })
    : params.get("validate") === "1"
      ? await db.rpc("jh_validate_advanced_exam_draft", { p_schedule_id: scheduleId })
      : await db.rpc("jh_get_advanced_exam_draft", { p_schedule_id: scheduleId });
  if (error) {
    console.error("[exam-builder] paper read failed", error.code);
    return NextResponse.json({ error: "প্রশ্নপত্র বা বিকল্প পাওয়া যায়নি; সময় শেষ হলে বদলানো যাবে না।" }, { status: 422 });
  }
  return NextResponse.json(data);
}
export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 400 }); }
  const parsed = z.object({ scheduleId: uuid, oldQuestionId: uuid, newQuestionId: uuid }).safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "ড্রাফট বা প্রশ্ন সঠিক নয়।" }, { status: 422 });
  const db = await getServerClient();
  if (!db) return NextResponse.json({ error: "ডেটাবেস সংযোগ নেই।" }, { status: 503 });
  const { scheduleId, oldQuestionId, newQuestionId } = parsed.data;
  const { data, error } = await db.rpc("jh_replace_advanced_draft_question", { p_schedule_id: scheduleId, p_old_question_id: oldQuestionId, p_new_question_id: newQuestionId });
  if (error) {
    console.error("[exam-builder] question replacement failed", error.code);
    return NextResponse.json({ error: "প্রশ্ন বদলানো যায়নি। বিকল্পটি আর যোগ্য নয় বা পরীক্ষা লক হয়ে গেছে।" }, { status: 409 });
  }
  return NextResponse.json(data);
}
