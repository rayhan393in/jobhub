import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminClient } from "@/lib/supabase/admin";
import { fromDbError as dbErrorResponse, requireApiPermission } from "@/lib/api";

/**
 * Routine sessions inside a plan — the day-wise builder's write path.
 *
 * Ownership is re-derived on the server every time: the plan is loaded from the
 * id, and the session's course is taken from THAT plan. A `courseId` or
 * `planId` supplied by the browser is only ever used to find the parent, never
 * trusted as the value written.
 */

export const dynamic = "force-dynamic";

/**
 * `fromDbError` maps Postgres codes to readable responses but cannot explain
 * which operation failed. The builder's most common failures are slot conflicts,
 * so the caller's hint is prepended — the admin gets "একই স্লটে …" instead of a
 * generic duplicate-key sentence.
 */
function fromDbError(error: unknown, hint?: string) {
  const response = dbErrorResponse(error);
  if (!hint) return response;
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/duplicate key/i.test(message)) {
    return NextResponse.json({ error: hint }, { status: 409 });
  }
  return response;
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const sessionFields = {
  routineDate: z.string().regex(datePattern, "তারিখ YYYY-MM-DD হতে হবে।"),
  titleBn: z.string().trim().min(2).max(200),
  slotLabel: z.string().trim().max(60).optional().default(""),
  subjectId: z.string().uuid().nullable().optional(),
  topicId: z.string().uuid().nullable().optional(),
  subtopicId: z.string().uuid().nullable().optional(),
  topicIds: z.array(z.string().uuid()).max(20).optional().default([]),
  subtopicIds: z.array(z.string().uuid()).max(30).optional().default([]),
  minutes: z.number().int().min(5).max(480),
  taskKind: z.enum(["study", "practice", "revision", "exam", "rest"]).default("study"),
  focusNoteBn: z.string().trim().max(600).optional().default(""),
  status: z.enum(["draft", "published", "archived", "cancelled"]).default("draft"),
};

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), planId: z.string().uuid(), session: z.object(sessionFields) }),
  z.object({ action: z.literal("update"), id: z.string().uuid(), session: z.object(sessionFields).partial() }),
  z.object({ action: z.literal("delete"), id: z.string().uuid() }),
  z.object({ action: z.literal("duplicate"), id: z.string().uuid(), routineDate: z.string().regex(datePattern).optional() }),
  /** Copy every session of one day onto another date. */
  z.object({
    action: z.literal("copy_day"),
    planId: z.string().uuid(),
    fromDate: z.string().regex(datePattern),
    toDate: z.string().regex(datePattern),
  }),
  z.object({
    action: z.literal("bulk"),
    planId: z.string().uuid(),
    ids: z.array(z.string().uuid()).min(1).max(400),
    op: z.enum(["publish", "archive", "draft", "delete", "shift_dates"]),
    /** shift_dates: whole-day offset applied to each selected session's date. */
    dayOffset: z.number().int().min(-400).max(400).optional(),
  }),
]);

type Admin = ReturnType<typeof getAdminClient>;

async function planCourse(supabase: Admin, planId: string) {
  const { data } = await supabase
    .from("routine_plans")
    .select("id, course_id, start_date, status")
    .eq("id", planId)
    .maybeSingle();
  return data as { id: string; course_id: string; start_date: string | null; status: string } | null;
}

/**
 * A session's subject/topic must belong to the plan's course. This is the check
 * that keeps a CSV (or a crafted request) from attaching another programme's
 * syllabus to this one.
 */
async function taxonomyBelongs(
  supabase: Admin,
  courseId: string,
  input: { subjectId?: string | null; topicId?: string | null; subtopicId?: string | null },
): Promise<string | null> {
  if (input.subjectId) {
    const { data } = await supabase
      .from("subjects")
      .select("id")
      .eq("course_id", courseId)
      .eq("id", input.subjectId)
      .maybeSingle();
    if (!data) return "বিষয়টি এই কোর্সের নয়।";
  }
  if (input.topicId) {
    const { data } = await supabase
      .from("topics")
      .select("id, subjects!inner(course_id)")
      .eq("id", input.topicId)
      .eq("subjects.course_id", courseId)
      .maybeSingle();
    if (!data) return "টপিকটি এই কোর্সের নয়।";
  }
  if (input.subtopicId) {
    const { data } = await supabase
      .from("subtopics")
      .select("id, topics!inner(subjects!inner(course_id))")
      .eq("id", input.subtopicId)
      .eq("topics.subjects.course_id", courseId)
      .maybeSingle();
    if (!data) return "সাবটপিকটি এই কোর্সের নয়।";
  }
  return null;
}

function shiftDate(date: string, days: number): string {
  const base = Date.parse(`${date}T00:00:00Z`);
  return new Date(base + days * 86_400_000).toISOString().slice(0, 10);
}

export async function POST(request: Request) {
  const guard = await requireApiPermission("routine.manage");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "অবৈধ অনুরোধ।", issues: parsed.error.issues }, { status: 422 });
  }
  const body = parsed.data;
  const supabase = getAdminClient();

  if (body.action === "create") {
    const plan = await planCourse(supabase, body.planId);
    if (!plan) return NextResponse.json({ error: "প্ল্যান পাওয়া যায়নি।" }, { status: 404 });

    const problem = await taxonomyBelongs(supabase, plan.course_id, body.session);
    if (problem) return NextResponse.json({ error: problem }, { status: 422 });

    const { data, error } = await supabase
      .from("routines")
      .insert({
        course_id: plan.course_id,
        plan_id: plan.id,
        kind: "daily",
        routine_date: body.session.routineDate,
        title_bn: body.session.titleBn,
        title_en: "",
        slot_label: body.session.slotLabel || null,
        subject_id: body.session.subjectId ?? null,
        topic_id: body.session.topicId ?? null,
        subtopic_id: body.session.subtopicId ?? null,
        topic_ids: body.session.topicIds,
        subtopic_ids: body.session.subtopicIds,
        minutes: body.session.minutes,
        task_kind: body.session.taskKind,
        focus_note_bn: body.session.focusNoteBn || null,
        // A new session in a published plan starts as a draft: adding to a live
        // plan must not silently change what students see until it is published.
        status: plan.status === "published" ? "draft" : body.session.status,
        created_by: user.id,
      })
      .select("id")
      .single();
    if (error) return fromDbError(error, "সেশন যোগ করা যায়নি — একই দিনে একই স্লটে একই বিষয় ইতিমধ্যেই আছে কি?");

    await supabase.from("audit_logs").insert({
      actor_id: user.id,
      action: "routine_session.create",
      entity_type: "routines",
      entity_id: data.id,
      details: { plan_id: plan.id, course_id: plan.course_id, date: body.session.routineDate },
    });
    return NextResponse.json({ id: data.id }, { status: 201 });
  }

  if (body.action === "copy_day") {
    const plan = await planCourse(supabase, body.planId);
    if (!plan) return NextResponse.json({ error: "প্ল্যান পাওয়া যায়নি।" }, { status: 404 });
    if (body.fromDate === body.toDate) {
      return NextResponse.json({ error: "একই তারিখে কপি করা যায় না।" }, { status: 422 });
    }
    const { data: source } = await supabase
      .from("routines")
      .select("*")
      .eq("plan_id", plan.id)
      .eq("routine_date", body.fromDate);
    if (!source || source.length === 0) {
      return NextResponse.json({ error: "কপি করার জন্য ওই দিনে কোনো সেশন নেই।" }, { status: 404 });
    }
    const payload = source.map((row) => ({
      course_id: plan.course_id,
      plan_id: plan.id,
      kind: "daily",
      routine_date: body.toDate,
      title_bn: row.title_bn,
      title_en: row.title_en,
      slot_label: row.slot_label,
      subject_id: row.subject_id,
      topic_id: row.topic_id,
      subtopic_id: row.subtopic_id,
      topic_ids: row.topic_ids,
      subtopic_ids: row.subtopic_ids,
      minutes: row.minutes,
      task_kind: row.task_kind,
      focus_note_bn: row.focus_note_bn,
      status: "draft",
      created_by: user.id,
    }));
    const { error } = await supabase.from("routines").insert(payload);
    if (error) return fromDbError(error, "দিন কপি করা যায়নি — লক্ষ্য তারিখের স্লট ইতিমধ্যেই পূর্ণ কি?");

    await supabase.from("audit_logs").insert({
      actor_id: user.id,
      action: "routine_session.copy_day",
      entity_type: "routine_plans",
      entity_id: plan.id,
      details: { from: body.fromDate, to: body.toDate, sessions: payload.length },
    });
    return NextResponse.json({ copied: payload.length }, { status: 201 });
  }

  if (body.action === "bulk") {
    const plan = await planCourse(supabase, body.planId);
    if (!plan) return NextResponse.json({ error: "প্ল্যান পাওয়া যায়নি।" }, { status: 404 });

    // Scope every bulk operation to this plan: an id from another plan must not
    // be reachable through a request that names this one.
    const { data: owned } = await supabase
      .from("routines")
      .select("id, routine_date")
      .eq("plan_id", plan.id)
      .in("id", body.ids);
    const ownedIds = (owned ?? []).map((row) => row.id as string);
    if (ownedIds.length === 0) {
      return NextResponse.json({ error: "নির্বাচিত কোনো সেশন এই প্ল্যানের নয়।" }, { status: 422 });
    }

    if (body.op === "delete") {
      const { error } = await supabase.from("routines").delete().in("id", ownedIds);
      if (error) return fromDbError(error);
    } else if (body.op === "shift_dates") {
      const offset = body.dayOffset ?? 0;
      for (const row of owned ?? []) {
        const { error } = await supabase
          .from("routines")
          .update({ routine_date: shiftDate(row.routine_date as string, offset) })
          .eq("id", row.id as string);
        if (error) return fromDbError(error, "তারিখ সরানো যায়নি — গন্তব্য স্লটে সংঘর্ষ হচ্ছে।");
      }
    } else {
      const status = body.op === "publish" ? "published" : body.op === "archive" ? "archived" : "draft";
      const patch: Record<string, unknown> = { status };
      if (body.op === "archive") patch.archived_at = new Date().toISOString();
      if (body.op === "publish") patch.archived_at = null;
      const { error } = await supabase.from("routines").update(patch).in("id", ownedIds);
      if (error) return fromDbError(error);
    }

    await supabase.from("audit_logs").insert({
      actor_id: user.id,
      action: `routine_session.bulk_${body.op}`,
      entity_type: "routine_plans",
      entity_id: plan.id,
      details: { ids: ownedIds.length, day_offset: body.dayOffset ?? null },
    });
    return NextResponse.json({ affected: ownedIds.length });
  }

  // update / delete / duplicate operate on a single session.
  const { data: session } = await supabase
    .from("routines")
    .select("id, plan_id, course_id, routine_date, status")
    .eq("id", body.id)
    .maybeSingle();
  if (!session) return NextResponse.json({ error: "সেশন পাওয়া যায়নি।" }, { status: 404 });

  if (body.action === "delete") {
    const { error } = await supabase.from("routines").delete().eq("id", session.id);
    if (error) return fromDbError(error);
    await supabase.from("audit_logs").insert({
      actor_id: user.id,
      action: "routine_session.delete",
      entity_type: "routines",
      entity_id: session.id,
      details: { plan_id: session.plan_id, date: session.routine_date },
    });
    return NextResponse.json({ ok: true });
  }

  if (body.action === "duplicate") {
    const { data: source } = await supabase.from("routines").select("*").eq("id", session.id).maybeSingle();
    if (!source) return NextResponse.json({ error: "সেশন পাওয়া যায়নি।" }, { status: 404 });
    const { data, error } = await supabase
      .from("routines")
      .insert({
        course_id: source.course_id,
        plan_id: source.plan_id,
        kind: source.kind,
        routine_date: body.routineDate ?? source.routine_date,
        title_bn: source.title_bn,
        title_en: source.title_en,
        slot_label: source.slot_label,
        subject_id: source.subject_id,
        topic_id: source.topic_id,
        subtopic_id: source.subtopic_id,
        topic_ids: source.topic_ids,
        subtopic_ids: source.subtopic_ids,
        minutes: source.minutes,
        task_kind: source.task_kind,
        focus_note_bn: source.focus_note_bn,
        status: "draft",
        created_by: user.id,
      })
      .select("id")
      .single();
    if (error) return fromDbError(error, "সেশন কপি করা যায়নি — একই দিনে একই স্লট ইতিমধ্যেই আছে কি?");
    return NextResponse.json({ id: data.id }, { status: 201 });
  }

  // update
  const patch = body.session;
  const problem = await taxonomyBelongs(supabase, session.course_id, patch);
  if (problem) return NextResponse.json({ error: problem }, { status: 422 });

  const update: Record<string, unknown> = {};
  if (patch.routineDate !== undefined) update.routine_date = patch.routineDate;
  if (patch.titleBn !== undefined) update.title_bn = patch.titleBn;
  if (patch.slotLabel !== undefined) update.slot_label = patch.slotLabel || null;
  if (patch.subjectId !== undefined) update.subject_id = patch.subjectId;
  if (patch.topicId !== undefined) update.topic_id = patch.topicId;
  if (patch.subtopicId !== undefined) update.subtopic_id = patch.subtopicId;
  if (patch.topicIds !== undefined) update.topic_ids = patch.topicIds;
  if (patch.subtopicIds !== undefined) update.subtopic_ids = patch.subtopicIds;
  if (patch.minutes !== undefined) update.minutes = patch.minutes;
  if (patch.taskKind !== undefined) update.task_kind = patch.taskKind;
  if (patch.focusNoteBn !== undefined) update.focus_note_bn = patch.focusNoteBn || null;
  if (patch.status !== undefined) update.status = patch.status;
  update.updated_at = new Date().toISOString();

  const { error } = await supabase.from("routines").update(update).eq("id", session.id);
  if (error) return fromDbError(error);

  await supabase.from("audit_logs").insert({
    actor_id: user.id,
    action: "routine_session.update",
    entity_type: "routines",
    entity_id: session.id,
    details: update,
  });
  return NextResponse.json({ ok: true });
}
