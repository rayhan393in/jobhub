import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiPermission, requireApiPermissionSameOrigin } from "@/lib/api";
import { getServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
const review = z.object({ questionId: z.string().uuid(), source: z.enum(["previous", "editorial"]).nullable(),
  difficulty: z.enum(["hard", "easy"]).nullable(), reason: z.string().trim().min(3).max(1000) })
  .refine((value) => value.source !== null || value.difficulty !== null);

export async function GET(request: Request) {
  const guard = await requireApiPermission("question.edit");
  if ("error" in guard) return guard.error;
  const id = z.string().uuid().safeParse(new URL(request.url).searchParams.get("questionId"));
  if (!id.success) return NextResponse.json({ error: "প্রশ্নটি সঠিক নয়।" }, { status: 422 });
  const db = await getServerClient();
  if (!db) return NextResponse.json({ error: "ডেটাবেস সংযোগ নেই।" }, { status: 503 });
  const { data, error } = await db.rpc("jh_get_exam_builder_review", { p_question_id: id.data });
  if (error) {
    console.error("[exam-builder] review read failed", error.code);
    return NextResponse.json({ error: "আগের পর্যালোচনা পড়া যায়নি।" }, { status: error.code === "P0002" ? 404 : 500 });
  }
  return NextResponse.json(data);
}

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "question.edit");
  if ("error" in guard) return guard.error;
  let data: unknown;
  try { data = await request.json(); } catch { return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 400 }); }
  const parsed = review.safeParse(data);
  if (!parsed.success) return NextResponse.json({ error: "শ্রেণিবিন্যাস ও কমপক্ষে তিন অক্ষরের কারণ দিন।" }, { status: 422 });
  const db = await getServerClient();
  if (!db) return NextResponse.json({ error: "ডেটাবেস সংযোগ নেই।" }, { status: 503 });
  const { questionId, source, difficulty, reason } = parsed.data;
  const { error } = await db.rpc("jh_review_exam_builder_question", { p_question_id: questionId, p_source_class: source, p_difficulty_class: difficulty, p_reason: reason });
  if (error) {
    if (error.code === "23514") return NextResponse.json({ error: "Previous Year হিসেবে রাখতে পরীক্ষার নাম ও যাচাইকৃত exact evidence দরকার; Previous metadata থাকা প্রশ্ন Editorial হিসেবে রাখা যাবে না।" }, { status: 422 });
    console.error("[exam-builder] review failed", error.message);
    return NextResponse.json({ error: "পর্যালোচনা সংরক্ষণ করা যায়নি।" }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
