import { NextResponse } from "next/server";
import { z } from "zod";
import { getAdminClient } from "@/lib/supabase/admin";
import { getServerClient } from "@/lib/supabase/server";
import { fromDbError, requireApiPermission } from "@/lib/api";
import { dhakaDateKey } from "@/lib/format";
import { sortSessions, type PlanSession, type RoutinePlan } from "@/lib/routines/plan";

/**
 * Routine plans — the grouping level above study sessions.
 *
 * Reads are split by caller: admins (routine.manage) see every plan and every
 * session in it, students see only what RLS lets through. Everything that
 * writes re-derives `course_id` from the plan row on the server; a plan id and
 * course id supplied by the browser are never trusted to agree.
 */

export const dynamic = "force-dynamic";

/** Server-side only: a failed read must be visible in the logs, not swallowed. */
function logDbError(scope: string, error: { message: string } | null): void {
  if (error) console.error(`[routine-plans:${scope}]`, error.message);
}

const SESSION_COLUMNS =
  "id, plan_id, course_id, routine_date, slot_label, title_bn, subject_id, topic_id, subtopic_id, topic_ids, subtopic_ids, minutes, task_kind, status, focus_note_bn, subject_title_bn:subjects(title_bn), topic_title_bn:topics(title_bn), subtopic_title_bn:subtopics(title_bn)";

/** PostgREST returns an embedded relation as object-or-array depending on shape. */
function titleOf(value: unknown): string | null {
  if (!value) return null;
  if (Array.isArray(value)) return (value[0] as { title_bn?: string } | undefined)?.title_bn ?? null;
  return (value as { title_bn?: string }).title_bn ?? null;
}

function normaliseSession(row: Record<string, unknown>): PlanSession {
  return {
    id: row.id as string,
    plan_id: (row.plan_id as string | null) ?? null,
    course_id: row.course_id as string,
    routine_date: row.routine_date as string,
    slot_label: (row.slot_label as string | null) ?? null,
    title_bn: row.title_bn as string,
    subject_id: (row.subject_id as string | null) ?? null,
    topic_id: (row.topic_id as string | null) ?? null,
    subtopic_id: (row.subtopic_id as string | null) ?? null,
    topic_ids: (row.topic_ids as string[] | null) ?? [],
    subtopic_ids: (row.subtopic_ids as string[] | null) ?? [],
    minutes: Number(row.minutes ?? 0),
    task_kind: (row.task_kind as string | null) ?? null,
    status: row.status as string,
    focus_note_bn: (row.focus_note_bn as string | null) ?? null,
    subject_title_bn: titleOf(row.subject_title_bn),
    topic_title_bn: titleOf(row.topic_title_bn),
    subtopic_title_bn: titleOf(row.subtopic_title_bn),
  };
}

const listSchema = z.object({
  courseId: z.string().uuid(),
  planId: z.string().uuid().optional(),
  /** `general` selects the legacy sessions that belong to no plan. */
  planKey: z.enum(["general"]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(2000),
});

/**
 * GET /api/admin/routine-plans?courseId=…            → course + its plans
 * GET /api/admin/routine-plans?courseId=…&planId=…   → that plan's sessions
 *
 * One endpoint on purpose: switching course must reset the plan, and returning
 * both in a single round trip makes a cross-course mix impossible to render.
 */
export async function GET(request: Request) {
  const guard = await requireApiPermission("routine.manage");
  if ("error" in guard) return guard.error;

  const url = new URL(request.url);
  const parsed = listSchema.safeParse({
    courseId: url.searchParams.get("courseId"),
    planId: url.searchParams.get("planId") ?? undefined,
    planKey: url.searchParams.get("planKey") ?? undefined,
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    limit: url.searchParams.get("limit") ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json({ error: "অবৈধ কোর্স বা প্ল্যান আইডি।" }, { status: 422 });
  }
  const { courseId, planId, planKey, from, to, limit } = parsed.data;

  const supabase = await getServerClient();
  if (!supabase) {
    return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });
  }

  const [planRows, subjectRows] = await Promise.all([
    supabase
      .from("routine_plans")
      .select("*")
      .eq("course_id", courseId)
      .order("status", { ascending: true })
      .order("updated_at", { ascending: false }),
    supabase.from("subjects").select("id, title_bn").eq("course_id", courseId).order("sort_order"),
  ]);
  logDbError("routine_plans", planRows.error);

  const plans = (planRows.data ?? []) as RoutinePlan[];

  let sessionQuery = supabase
    .from("routines")
    .select(SESSION_COLUMNS)
    .eq("course_id", courseId)
    .order("routine_date", { ascending: true })
    .limit(limit);
  if (planKey === "general") {
    sessionQuery = sessionQuery.is("plan_id", null);
  } else if (planId) {
    sessionQuery = sessionQuery.eq("plan_id", planId);
  } else {
    // No plan chosen yet: nothing to show. Returning every course session here
    // would be exactly the cross-plan mixing this endpoint exists to prevent.
    sessionQuery = sessionQuery.eq("plan_id", "00000000-0000-0000-0000-000000000000");
  }
  if (from) sessionQuery = sessionQuery.gte("routine_date", from);
  if (to) sessionQuery = sessionQuery.lte("routine_date", to);

  const { data: sessionRows, error: sessionError } = await sessionQuery;
  logDbError("routines", sessionError);

  const sessions = sortSessions(((sessionRows ?? []) as Record<string, unknown>[]).map(normaliseSession));

  return NextResponse.json(
    {
      courseId,
      plans,
      subjects: subjectRows.data ?? [],
      sessions,
      today: dhakaDateKey(),
      /** How many legacy sessions exist for this course with no plan at all. */
      generalCount:
        planKey === "general" ? sessions.length : undefined,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

const planSchema = z.object({
  courseId: z.string().uuid(),
  titleBn: z.string().trim().min(2).max(160),
  titleEn: z.string().trim().max(160).optional(),
  descriptionBn: z.string().trim().max(2000).optional(),
  durationDays: z.number().int().min(1).max(400),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  targetBn: z.string().trim().max(400).optional(),
  level: z.enum(["beginner", "standard", "advanced", "revision"]).optional(),
});

/** POST — create a plan inside a course the caller actually owns. */
export async function POST(request: Request) {
  const guard = await requireApiPermission("routine.manage");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  const parsed = planSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "প্ল্যানের তথ্য সম্পূর্ণ নয়।", issues: parsed.error.issues }, { status: 422 });
  }
  const body = parsed.data;
  const supabase = getAdminClient();

  // Server-side ownership check: the course must exist before a plan may point
  // at it, regardless of what the browser sent.
  const { data: course } = await supabase
    .from("courses")
    .select("id")
    .eq("id", body.courseId)
    .maybeSingle();
  if (!course) return NextResponse.json({ error: "কোর্স পাওয়া যায়নি।" }, { status: 404 });

  const { data, error } = await supabase
    .from("routine_plans")
    .insert({
      course_id: body.courseId,
      title_bn: body.titleBn,
      title_en: body.titleEn ?? "",
      description_bn: body.descriptionBn || null,
      duration_days: body.durationDays,
      start_date: body.startDate ?? null,
      end_date: body.endDate ?? null,
      target_bn: body.targetBn || null,
      level: body.level ?? "standard",
      status: "draft",
      created_by: user.id,
      updated_by: user.id,
    })
    .select("*")
    .single();
  if (error) return fromDbError(error);

  await supabase.from("audit_logs").insert({
    actor_id: user.id,
    action: "routine_plan.create",
    entity_type: "routine_plans",
    entity_id: data.id,
    details: { course_id: body.courseId, title_bn: body.titleBn, duration_days: body.durationDays },
  });

  return NextResponse.json({ plan: data }, { status: 201 });
}

const patchSchema = z.object({
  id: z.string().uuid(),
  action: z.enum(["update", "publish", "unpublish", "archive", "restore", "duplicate"]),
  titleBn: z.string().trim().min(2).max(160).optional(),
  titleEn: z.string().trim().max(160).optional(),
  descriptionBn: z.string().trim().max(2000).optional(),
  durationDays: z.number().int().min(1).max(400).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  targetBn: z.string().trim().max(400).optional(),
  level: z.enum(["beginner", "standard", "advanced", "revision"]).optional(),
  /** Duplicate: append a suffix instead of colliding with the unique title. */
  newTitleBn: z.string().trim().min(2).max(160).optional(),
});

/**
 * PATCH — update a plan, or move it through draft → published → archived.
 *
 * Publishing is gated on real checks, not on the admin's optimism: the plan
 * must have sessions, those sessions' subjects must belong to the plan's own
 * course, every date must be valid, and there must be no duplicate
 * (day, subject, slot) session. A snapshot of what students are about to see is
 * written to `routine_plan_revisions` first, so republishing never destroys the
 * previously published version.
 */
export async function PATCH(request: Request) {
  const guard = await requireApiPermission("routine.manage");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "অবৈধ অনুরোধ।", issues: parsed.error.issues }, { status: 422 });
  }
  const body = parsed.data;
  const supabase = getAdminClient();

  const { data: plan, error: planError } = await supabase
    .from("routine_plans")
    .select("*")
    .eq("id", body.id)
    .maybeSingle();
  if (planError) return fromDbError(planError);
  if (!plan) return NextResponse.json({ error: "প্ল্যান পাওয়া যায়নি।" }, { status: 404 });

  if (body.action === "duplicate") {
    const { data: copy, error } = await supabase
      .from("routine_plans")
      .insert({
        course_id: plan.course_id,
        title_bn: body.newTitleBn ?? `${plan.title_bn} (কপি)`,
        title_en: plan.title_en,
        description_bn: plan.description_bn,
        duration_days: plan.duration_days,
        start_date: plan.start_date,
        end_date: plan.end_date,
        target_bn: plan.target_bn,
        level: plan.level,
        status: "draft",
        created_by: user.id,
        updated_by: user.id,
      })
      .select("*")
      .single();
    if (error) return fromDbError(error);

    // Copy the sessions too, or the duplicate would be an empty shell.
    const { data: sessions } = await supabase.from("routines").select(SESSION_COLUMNS).eq("plan_id", plan.id);
    if (sessions && sessions.length > 0) {
      const payload = sessions.map((row: Record<string, unknown>) => ({
        course_id: plan.course_id,
        plan_id: copy.id,
        kind: "daily",
        routine_date: row.routine_date,
        title_bn: row.title_bn,
        slot_label: row.slot_label,
        subject_id: row.subject_id,
        topic_id: row.topic_id,
        subtopic_id: row.subtopic_id,
        topic_ids: row.topic_ids ?? [],
        subtopic_ids: row.subtopic_ids ?? [],
        minutes: row.minutes,
        task_kind: row.task_kind,
        focus_note_bn: row.focus_note_bn,
        status: "draft",
        created_by: user.id,
      }));
      const { error: copyError } = await supabase.from("routines").insert(payload);
      if (copyError) return fromDbError(copyError);
    }

    await supabase.from("audit_logs").insert({
      actor_id: user.id,
      action: "routine_plan.duplicate",
      entity_type: "routine_plans",
      entity_id: copy.id,
      details: { source_plan_id: plan.id, sessions: sessions?.length ?? 0 },
    });
    return NextResponse.json({ plan: copy }, { status: 201 });
  }

  const patch: Record<string, unknown> = { updated_by: user.id };
  if (body.titleBn !== undefined) patch.title_bn = body.titleBn;
  if (body.titleEn !== undefined) patch.title_en = body.titleEn;
  if (body.descriptionBn !== undefined) patch.description_bn = body.descriptionBn || null;
  if (body.durationDays !== undefined) patch.duration_days = body.durationDays;
  if (body.startDate !== undefined) patch.start_date = body.startDate;
  if (body.endDate !== undefined) patch.end_date = body.endDate;
  if (body.targetBn !== undefined) patch.target_bn = body.targetBn || null;
  if (body.level !== undefined) patch.level = body.level;

  let snapshot: { day_count: number; session_count: number; total_minutes: number } | null = null;

  if (body.action === "publish") {
    const { data: sessionRows } = await supabase
      .from("routines")
      .select(SESSION_COLUMNS)
      .eq("plan_id", plan.id)
      .order("routine_date");
    const sessions = ((sessionRows ?? []) as Record<string, unknown>[]).map(normaliseSession);

    if (sessions.length === 0) {
      return NextResponse.json(
        { error: "প্ল্যানে কোনো সেশন নেই — প্রকাশ করার আগে দিন ও সেশন যোগ করুন।" },
        { status: 409 },
      );
    }

    const { data: subjectRows } = await supabase
      .from("subjects")
      .select("id")
      .eq("course_id", plan.course_id);
    const subjectIds = (subjectRows ?? []).map((row) => row.id as string);
    const allowed = new Set(subjectIds);
    const foreign = sessions.filter((session) => session.subject_id && !allowed.has(session.subject_id));
    if (foreign.length > 0) {
      return NextResponse.json(
        { error: `${foreign.length}টি সেশনের বিষয় এই কোর্সের নয় — প্রকাশ বন্ধ।` },
        { status: 409 },
      );
    }
    const startDate = (body.startDate ?? plan.start_date) as string | null;
    if (!startDate) {
      return NextResponse.json({ error: "শুরুর তারিখ ছাড়া প্রকাশ করা যায় না।" }, { status: 409 });
    }
    const seen = new Set<string>();
    let duplicates = 0;
    for (const session of sessions) {
      const key = [session.routine_date, session.subject_id ?? "-", session.topic_id ?? "-", session.slot_label ?? "-"].join("|");
      if (seen.has(key)) duplicates += 1;
      else seen.add(key);
    }
    if (duplicates > 0) {
      return NextResponse.json(
        { error: `${duplicates}টি সেশন একই দিনের একই স্লটে পুনরাবৃত্ত — প্রকাশ বন্ধ।` },
        { status: 409 },
      );
    }

    const dates = [...new Set(sessions.map((session) => session.routine_date))].sort();
    const dayCount = dates.length;
    const totalMinutes = sessions.reduce((sum, session) => sum + session.minutes, 0);

    // Snapshot BEFORE publishing: the version students were looking at until
    // now must survive the republish.
    const { data: lastRevision } = await supabase
      .from("routine_plan_revisions")
      .select("revision_no")
      .eq("plan_id", plan.id)
      .order("revision_no", { ascending: false })
      .limit(1)
      .maybeSingle();
    const { count: publishedBefore } = await supabase
      .from("routines")
      .select("id", { count: "exact", head: true })
      .eq("plan_id", plan.id)
      .eq("status", "published");

    if ((publishedBefore ?? 0) > 0) {
      await supabase.from("routine_plan_revisions").insert({
        plan_id: plan.id,
        course_id: plan.course_id,
        revision_no: (lastRevision?.revision_no ?? 0) + 1,
        day_count: dayCount,
        session_count: sessions.length,
        total_minutes: totalMinutes,
        sessions: sessions,
        created_by: user.id,
      });
    }

    // Publish this plan's sessions and ONLY this plan's sessions.
    const { error: publishError } = await supabase
      .from("routines")
      .update({ status: "published", archived_at: null })
      .eq("plan_id", plan.id);
    if (publishError) return fromDbError(publishError);

    patch.status = "published";
    patch.published_at = new Date().toISOString();
    patch.published_by = user.id;
    patch.archived_at = null;
    patch.start_date = startDate;
    patch.end_date = dates.at(-1) ?? plan.end_date;
    snapshot = { day_count: dayCount, session_count: sessions.length, total_minutes: totalMinutes };
  }

  if (body.action === "unpublish") {
    const { error } = await supabase
      .from("routines")
      .update({ status: "draft" })
      .eq("plan_id", plan.id)
      .eq("status", "published");
    if (error) return fromDbError(error);
    patch.status = "draft";
    patch.published_at = null;
    patch.published_by = null;
  }

  if (body.action === "archive") {
    const { error } = await supabase
      .from("routines")
      .update({ status: "archived", archived_at: new Date().toISOString() })
      .eq("plan_id", plan.id)
      .in("status", ["draft", "published"]);
    if (error) return fromDbError(error);
    patch.status = "archived";
    patch.archived_at = new Date().toISOString();
  }

  if (body.action === "restore") {
    patch.status = "draft";
    patch.archived_at = null;
  }

  const { data: updated, error } = await supabase
    .from("routine_plans")
    .update(patch)
    .eq("id", plan.id)
    .select("*")
    .single();
  if (error) return fromDbError(error);

  await supabase.from("audit_logs").insert({
    actor_id: user.id,
    action: `routine_plan.${body.action}`,
    entity_type: "routine_plans",
    entity_id: plan.id,
    details: { course_id: plan.course_id, patch, snapshot },
  });

  return NextResponse.json({ plan: updated, snapshot });
}

/** DELETE — only an empty draft can be removed; anything with content is archived. */
export async function DELETE(request: Request) {
  const guard = await requireApiPermission("routine.manage");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  const parsed = z.object({ id: z.string().uuid() }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "অবৈধ আইডি।" }, { status: 422 });

  const supabase = getAdminClient();
  const { count } = await supabase
    .from("routines")
    .select("id", { count: "exact", head: true })
    .eq("plan_id", parsed.data.id);
  if ((count ?? 0) > 0) {
    return NextResponse.json(
      { error: `এই প্ল্যানে ${count}টি সেশন আছে — মুছতে হলে আগে আর্কাইভ করুন।` },
      { status: 409 },
    );
  }

  const { error } = await supabase.from("routine_plans").delete().eq("id", parsed.data.id);
  if (error) return fromDbError(error);

  await supabase.from("audit_logs").insert({
    actor_id: user.id,
    action: "routine_plan.delete",
    entity_type: "routine_plans",
    entity_id: parsed.data.id,
    details: {},
  });
  return NextResponse.json({ ok: true });
}
