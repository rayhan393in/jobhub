import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerClient } from "@/lib/supabase/server";
import { fromDbError, assertSameOrigin, requireApiPermission } from "@/lib/api";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

const schema = z.object({
  key: z.enum(["platform", "exam_limits", "marking", "pdf_downloads", "result_policy"]),
  value: z.record(z.string(), z.unknown()),
});

export async function PATCH(request: Request) {
  const guard = await requireApiPermission("settings.manage");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  if (!assertSameOrigin(request)) return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 403 });

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return NextResponse.json({ error: "অবৈধ ডেটা।" }, { status: 400 });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "অবৈধ ডেটা।" }, { status: 422 });

  const supabase = await getServerClient();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });

  // Server-side sanity limits so the platform can never be configured into an
  // unsafe state (e.g. 10 000 questions per exam).
  const value: Record<string, unknown> = { ...parsed.data.value };
  if (parsed.data.key === "exam_limits") {
    const maxQuestions = Number(value.max_questions ?? 100);
    const maxDuration = Number(value.max_duration_minutes ?? 180);
    if (!Number.isFinite(maxQuestions) || maxQuestions < 1 || maxQuestions > 200) {
      return NextResponse.json({ error: "সর্বোচ্চ প্রশ্নসংখ্যা ১–২০০ এর মধ্যে হতে হবে।" }, { status: 422 });
    }
    if (!Number.isFinite(maxDuration) || maxDuration < 1 || maxDuration > 240) {
      return NextResponse.json({ error: "সর্বোচ্চ সময় ১–২৪০ মিনিটের মধ্যে হতে হবে।" }, { status: 422 });
    }
    value.max_questions = Math.round(maxQuestions);
    value.max_duration_minutes = Math.round(maxDuration);
  }
  if (parsed.data.key === "marking") {
    const positive = Number(value.positive_marks ?? 1);
    const negative = Number(value.negative_marks ?? 0.5);
    if (!Number.isFinite(positive) || positive <= 0 || positive > 10) {
      return NextResponse.json({ error: "সঠিক উত্তরের নম্বর ০–১০ এর মধ্যে হতে হবে।" }, { status: 422 });
    }
    if (!Number.isFinite(negative) || negative < 0 || negative > positive) {
      return NextResponse.json({ error: "ভুল উত্তরের কাটা ০ থেকে সঠিক নম্বরের মধ্যে হতে হবে।" }, { status: 422 });
    }
    value.positive_marks = positive;
    value.negative_marks = negative;
    value.unanswered_marks = Number(value.unanswered_marks ?? 0) || 0;
  }

  // The answer sheet is a product decision, not a hard-coded rule: the admin
  // decides whether a submitted paper immediately reveals the key once the
  // whole class has finished (see jh_get_attempt_review).
  if (parsed.data.key === "result_policy") {
    value.answer_sheet_on_submit = value.answer_sheet_on_submit !== false;
  }

  // Requirement 7: the admin decides which PDF downloads students may take.
  // Anything not supplied keeps its previous value, so toggling one switch never
  // silently switches the others off.
  if (parsed.data.key === "pdf_downloads") {
    const flags = ["question_paper", "answer_key", "performance_report", "embed_exam_id", "embed_user_info"] as const;
    const next: Record<string, boolean> = {};
    for (const flag of flags) next[flag] = value[flag] === true;
    const { data: existing } = await supabase
      .from("system_settings")
      .select("value")
      .eq("key", "pdf_downloads")
      .maybeSingle();
    const previous = (existing?.value ?? {}) as Record<string, unknown>;
    for (const flag of flags) {
      if (value[flag] === undefined) next[flag] = previous[flag] === true;
    }
    Object.assign(value, next);
  }

  const { error } = await supabase
    .from("system_settings")
    .upsert({ key: parsed.data.key, value, updated_by: user.id, updated_at: new Date().toISOString() });
  if (error) return fromDbError(error);

  await writeAudit(supabase, {
    action: "settings.update",
    entityType: "system_settings",
    entityId: parsed.data.key,
    details: { key: parsed.data.key, value },
  });

  return NextResponse.json({ ok: true, key: parsed.data.key, value }, { headers: { "Cache-Control": "no-store" } });
}
