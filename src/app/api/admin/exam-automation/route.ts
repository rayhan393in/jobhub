import { NextResponse } from "next/server";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAdminClient } from "@/lib/supabase/admin";
import { requireApiPermission, requireApiPermissionSameOrigin } from "@/lib/api";
import {
  computeCoverage,
  decideForChange,
  detectIssues,
  findLinkedExam,
  planSync,
  resolveRule,
  type DetectedChange,
  type GenerationRule,
  type LinkedExam,
} from "@/lib/exams/automation";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Routine → Exam Automation.
 *
 * The pieces are deliberately split by trust:
 *
 *   detection  — the database trigger (`jh_log_routine_change`) notices a change
 *                while it happens and writes an `exam_sync_logs` row. Nothing
 *                here polls, so a change made by any route is caught.
 *   decision   — `@/lib/exams/automation` (pure) decides what should happen to
 *                the linked exam. This route only feeds it real rows.
 *   application— `jh_apply_exam_sync` executes the decided actions in a single
 *                transaction under row locks, and re-checks the freeze state
 *                itself. If this route's decision was stale, the function wins.
 *
 * An admin approving a change goes through exactly the same applier as the
 * automatic run: there is one write path, not two.
 */

type Supabase = SupabaseClient;

function adminDb(): Supabase | null {
  try {
    return getAdminClient();
  } catch {
    return null;
  }
}

/**
 * One detection row. The column list is the migration's real one — a select of
 * a column that does not exist makes PostgREST reject the WHOLE request, which
 * is how this dashboard used to fail with "স্বয়ংক্রিয়করণের তথ্য পড়া যায়নি।"
 * while every other admin page worked. When adding a field here, check it
 * against `information_schema.columns` for `exam_sync_logs` first.
 */
type LogRow = {
  id: string;
  course_id: string;
  plan_id: string | null;
  routine_id: string | null;
  schedule_id: string | null;
  routine_date: string | null;
  change_type: DetectedChange["change_type"];
  status: string;
  detail_bn: string | null;
  details: Record<string, unknown> | null;
  /** Version bookkeeping the applier writes on a reschedule. */
  previous_version: number | null;
  new_version: number | null;
  approved_at: string | null;
  created_at: string;
};

const LOG_SELECT =
  "id, course_id, plan_id, routine_id, schedule_id, routine_date, change_type, status, detail_bn, " +
  "details, previous_version, new_version, approved_at, created_at";

/**
 * How many queued days one "run"/"approve" applies. A first sync of a 90-day
 * routine would otherwise build 90 papers inside a single request.
 */
const RUN_BATCH_LIMIT = 20;

const RULE_SELECT =
  "id, course_id, plan_id, name_bn, generation_policy, selected_days, weekdays, question_count, " +
  "pyq_count, practice_count, duration_minutes, published_sync, follow_date_changes, is_enabled";

const EXAM_SELECT =
  "id, course_id, title_bn, starts_at, ends_at, result_release_at, status, sync_status, " +
  "source_plan_id, source_routine_day, routine_id, config_version, duration_minutes";

type RuleRow = {
  id: string;
  course_id: string;
  plan_id: string | null;
  name_bn: string | null;
  generation_policy: GenerationRule["generation_policy"];
  selected_days: number[] | null;
  weekdays: number[] | null;
  question_count: number | null;
  pyq_count: number | null;
  practice_count: number | null;
  duration_minutes: number | null;
  published_sync: GenerationRule["published_sync"] | null;
  follow_date_changes: boolean | null;
  is_enabled: boolean | null;
};

/** `ExamTiming` needs `result_release_at`, so build with it in one place. */
type ExamRow = {
  id: string;
  course_id: string;
  title_bn: string | null;
  starts_at: string;
  ends_at: string;
  result_release_at: string | null;
  status: string;
  sync_status: string;
  source_plan_id: string | null;
  source_routine_day: string | null;
  routine_id: string | null;
  config_version: number | null;
  duration_minutes: number | null;
};

function toLinkedExam(rows: ExamRow[], attempted: Set<string>): LinkedExam[] {
  return rows.map((row) => ({
    id: row.id,
    course_id: row.course_id,
    title_bn: row.title_bn ?? "",
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    // Ungated exams have no release moment; the exam's own end is the fallback.
    result_release_at: row.result_release_at ?? row.ends_at,
    status: row.status,
    sync_status: row.sync_status,
    source_plan_id: row.source_plan_id,
    source_routine_day: row.source_routine_day,
    routine_id: row.routine_id,
    config_version: Number(row.config_version ?? 1),
    duration_minutes: Number(row.duration_minutes ?? 60),
    has_submitted_attempts: attempted.has(row.id),
  }));
}

function asChange(row: LogRow): DetectedChange {
  return {
    id: row.id,
    course_id: row.course_id,
    plan_id: row.plan_id,
    routine_id: row.routine_id,
    routine_date: row.routine_date,
    change_type: row.change_type,
    status: row.status,
    detail_bn: row.detail_bn ?? "",
    details: row.details,
  };
}

/** The previous routine date, needed to turn a date change into a day delta. */
function previousDateOf(change: DetectedChange): string | null {
  const raw = (change.details as Record<string, unknown> | null)?.previous_date;
  return typeof raw === "string" ? raw : null;
}

/**
 * GET /api/admin/exam-automation?courseId=&planId=
 *
 * Returns everything the dashboard renders: rules, the pending queue with the
 * decision already computed (so the admin sees the consequence before
 * approving), sync history, coverage and issues.
 */
export async function GET(request: Request) {
  const guard = await requireApiPermission("exam.publish");
  if ("error" in guard) return guard.error;

  const url = new URL(request.url);
  const courseId = url.searchParams.get("courseId");
  const planId = url.searchParams.get("planId");

  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });
  if (!courseId) {
    return NextResponse.json({ rules: [], queue: [], history: [], coverage: null, issues: [], plans: [] });
  }

  const [rulesRes, logsRes, examsRes, plansRes, attemptsRes] = await Promise.all([
    supabase.from("exam_generation_rules").select(RULE_SELECT).eq("course_id", courseId).order("created_at"),
    supabase
      .from("exam_sync_logs")
      .select(LOG_SELECT)
      .eq("course_id", courseId)
      .order("created_at", { ascending: false })
      .limit(300),
    supabase
      .from("exam_schedules")
      .select(EXAM_SELECT)
      .eq("course_id", courseId)
      .not("source_plan_id", "is", null)
      .order("starts_at", { ascending: false })
      .limit(400),
    supabase
      .from("routine_plans")
      .select("id, title_bn, status, start_date, duration_days")
      .eq("course_id", courseId)
      .order("created_at", { ascending: true }),
    // Frozen-ness is decided from real attempts, never guessed from the clock
    // alone: an exam somebody has answered is untouchable.
    supabase.from("exam_attempts").select("schedule_id, status").in("status", ["submitted", "expired"]),
  ]);

  const firstError = rulesRes.error ?? logsRes.error ?? examsRes.error ?? plansRes.error ?? attemptsRes.error;
  if (firstError) {
    console.error("[exam-automation] read failed:", firstError.message);
    return NextResponse.json({ error: "স্বয়ংক্রিয়করণের তথ্য পড়া যায়নি।" }, { status: 500 });
  }

  const examsWithAttempts = new Set((attemptsRes.data ?? []).map((row) => row.schedule_id as string));
  const exams = toLinkedExam((examsRes.data ?? []) as unknown as ExamRow[], examsWithAttempts);

  const rules: GenerationRule[] = ((rulesRes.data ?? []) as unknown as RuleRow[]).map((row) => ({
    id: row.id,
    course_id: row.course_id,
    plan_id: row.plan_id,
    name_bn: row.name_bn ?? "স্বয়ংক্রিয় নিয়ম",
    generation_policy: row.generation_policy,
    selected_days: row.selected_days ?? [],
    weekdays: row.weekdays ?? [],
    question_count: Number(row.question_count ?? 0),
    pyq_count: Number(row.pyq_count ?? 0),
    practice_count: Number(row.practice_count ?? 0),
    duration_minutes: Number(row.duration_minutes ?? 60),
    published_sync: row.published_sync ?? "approval",
    follow_date_changes: Boolean(row.follow_date_changes),
    is_enabled: Boolean(row.is_enabled),
  }));

  const allLogs = (logsRes.data ?? []) as unknown as LogRow[];
  const scoped = planId ? allLogs.filter((log) => log.plan_id === planId) : allLogs;
  const undecided = scoped.filter((log) =>
    ["detected", "pending_review", "out_of_sync"].includes(log.status) && (!planId || log.plan_id === planId),
  );

  // The decision is computed for the queue so the admin sees the consequence
  // ("exam moves 2 days") before pressing approve — not after.
  const outcome = planSync(undecided.map(asChange), rules, exams);
  const decisionByLog = new Map(outcome.summary.map((line) => [line.logId, line]));

  const queue = undecided.map((log) => {
    const decision = decisionByLog.get(log.id);
    const rule = resolveRule(rules, log.course_id, log.plan_id);
    const linked = exams.find((exam) => exam.id === log.schedule_id) ?? null;
    const action = outcome.actions.find((entry) => entry.logId === log.id);
    return {
      ...log,
      decision: decision?.decision ?? null,
      reason: decision?.reason ?? "কোনো নিয়ম মেলেনি",
      action_kind: action?.kind ?? null,
      rule_name: rule?.name_bn ?? null,
      exam_title: linked?.title_bn ?? null,
      exam_status: linked?.status ?? null,
      exam_frozen: linked?.has_submitted_attempts ?? false,
      delta_days:
        action && action.kind === "reschedule" ? action.payload.deltaDays : null,
    };
  });

  const history = scoped.filter((log) => !undecided.includes(log));
  const planDays = new Map<string, number>();
  for (const exam of exams) {
    if (exam.source_plan_id) planDays.set(exam.source_plan_id, (planDays.get(exam.source_plan_id) ?? 0) + 1);
  }
  const plans = (plansRes.data ?? []).map((plan) => ({
    id: plan.id as string,
    title_bn: plan.title_bn as string,
    status: plan.status as string,
    start_date: plan.start_date as string,
    duration_days: Number(plan.duration_days ?? 0),
    linked_exams: planDays.get(plan.id as string) ?? 0,
    rule_name: resolveRule(rules, courseId, plan.id as string)?.name_bn ?? null,
  }));

  // Coverage is measured against the plan's real day count, not against the
  // number of log rows — a silent exam still counts as coverage.
  const coveragePlans = planId ? plans.filter((plan) => plan.id === planId) : plans;
  const routineDays = coveragePlans.reduce((sum, plan) => sum + plan.duration_days, 0);
  const coverage = computeCoverage({
    routineDays,
    exams: exams
      .filter((exam) => !planId || exam.source_plan_id === planId)
      .map((exam) => ({ sync_status: exam.sync_status, source_plan_id: exam.source_plan_id })),
  });

  const issues = detectIssues({ exams, rules, courseId });

  const stats = {
    undecided: queue.length,
    needs_approval: queue.filter((row) => row.status === "pending_review").length,
    out_of_sync: queue.filter((row) => row.status === "out_of_sync").length,
    frozen_skipped: scoped.filter((log) => log.status === "frozen").length,
    synced: scoped.filter((log) => log.status === "synced").length,
    failed: scoped.filter((log) => log.status === "failed").length,
    active_rules: rules.filter((rule) => rule.is_enabled).length,
  };

  return NextResponse.json(
    { courseId, rules, queue, history, plans, coverage, issues, stats },
    { headers: { "Cache-Control": "no-store" } },
  );
}

// ---------------------------------------------------------------------------
// POST — run / approve / dismiss
// ---------------------------------------------------------------------------

const ruleSchema = z.object({
  planId: z.string().uuid().nullish(),
  nameBn: z.string().min(1).max(120),
  generationPolicy: z.enum(["one_per_day", "selected_days", "weekly", "topic_based", "manual", "none"]),
  selectedDays: z.array(z.number().int().min(1).max(400)).max(60).optional(),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7).optional(),
  questionCount: z.number().int().min(1).max(200),
  pyqCount: z.number().int().min(0).max(200),
  practiceCount: z.number().int().min(0).max(200),
  durationMinutes: z.number().int().min(1).max(240),
  publishedSync: z.enum(["auto", "approval", "never"]),
  followDateChanges: z.boolean(),
  isEnabled: z.boolean(),
});

const postSchema = z.object({
  action: z.enum(["run", "approve", "dismiss", "save_rule"]),
  rule: ruleSchema.optional(),
  courseId: z.string().uuid(),
  planId: z.string().uuid().nullish(),
  logIds: z.array(z.string().uuid()).max(200).optional(),
  note: z.string().max(500).optional(),
});

export async function POST(request: Request) {
  const guard = await requireApiPermissionSameOrigin(request, "exam.publish");
  if ("error" in guard) return guard.error;
  const { user } = guard;

  let body: z.infer<typeof postSchema>;
  try {
    body = postSchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "অবৈধ অনুরোধ।" }, { status: 422 });
  }

  const supabase = adminDb();
  if (!supabase) return NextResponse.json({ error: "সার্ভার কনফিগারেশন নেই।" }, { status: 500 });
  if (body.action === "approve" && !body.logIds?.length) {
    return NextResponse.json({ error: "অনুমোদনের জন্য কোনো পরিবর্তন বাছাই করা হয়নি।" }, { status: 422 });
  }

  if (body.action === "save_rule") {
    const rule = body.rule;
    if (!rule) return NextResponse.json({ error: "নিয়মের তথ্য নেই।" }, { status: 422 });
    // The recipe must add up: the soft 60:40 split is a default, not a licence
    // to author an impossible paper.
    if (rule.pyqCount + rule.practiceCount > rule.questionCount) {
      return NextResponse.json(
        { error: "PYQ ও প্র্যাকটিসের যোগফল মোট প্রশ্নসংখ্যার চেয়ে বেশি হতে পারে না।" },
        { status: 422 },
      );
    }
    if (rule.practiceCount !== rule.questionCount - rule.pyqCount) {
      return NextResponse.json(
        { error: "মোট প্রশ্ন = PYQ + প্র্যাকটিস — তিনটি সংখ্যা মিলতে হবে।" },
        { status: 422 },
      );
    }
    if (rule.generationPolicy === "selected_days" && !rule.selectedDays?.length) {
      return NextResponse.json({ error: "“নির্দিষ্ট দিন” নীতিতে অন্তত একটি দিন বাছাই করুন।" }, { status: 422 });
    }
    if (rule.generationPolicy === "weekly" && !rule.weekdays?.length) {
      return NextResponse.json({ error: "“সাপ্তাহিক” নীতিতে অন্তত একটি বার বাছাই করুন।" }, { status: 422 });
    }
    // A plan rule must belong to a plan of THIS course — the plan id came from
    // the client, so it is verified against the database, never trusted.
    if (rule.planId) {
      const { data: plan } = await supabase
        .from("routine_plans")
        .select("id, course_id")
        .eq("id", rule.planId)
        .maybeSingle();
      if (!plan || plan.course_id !== body.courseId) {
        return NextResponse.json({ error: "প্ল্যানটি এই কোর্সের নয়।" }, { status: 422 });
      }
    }
    // The unique index is on `coalesce(plan_id, …)`, which PostgREST cannot
    // target as an ON CONFLICT column, so resolve the existing row explicitly.
    let existingQuery = supabase.from("exam_generation_rules").select("id").eq("course_id", body.courseId);
    existingQuery = rule.planId ? existingQuery.eq("plan_id", rule.planId) : existingQuery.is("plan_id", null);
    const { data: existing, error: existingError } = await existingQuery.maybeSingle();
    if (existingError) {
      console.error("[exam-automation] rule lookup failed:", existingError.message);
      return NextResponse.json({ error: "নিয়ম পড়া যায়নি।" }, { status: 500 });
    }

    const values = {
      course_id: body.courseId,
      plan_id: rule.planId ?? null,
      name_bn: rule.nameBn,
      generation_policy: rule.generationPolicy,
      selected_days: rule.selectedDays ?? [],
      weekdays: rule.weekdays ?? [],
      question_count: rule.questionCount,
      pyq_count: rule.pyqCount,
      practice_count: rule.practiceCount,
      duration_minutes: rule.durationMinutes,
      published_sync: rule.publishedSync,
      follow_date_changes: rule.followDateChanges,
      is_enabled: rule.isEnabled,
    };

    const { data: saved, error } = existing
      ? await supabase.from("exam_generation_rules").update(values).eq("id", existing.id).select(RULE_SELECT).single()
      : await supabase
          .from("exam_generation_rules")
          .insert({ ...values, created_by: user.id })
          .select(RULE_SELECT)
          .single();

    if (error) {
      console.error("[exam-automation] rule save failed:", error.message);
      return NextResponse.json({ error: "নিয়ম সংরক্ষণ করা যায়নি।" }, { status: 500 });
    }
    await writeAudit(supabase, {
      action: "exam_automation.save_rule",
      entityType: "exam_generation_rule",
      entityId: (saved as { id?: string } | null)?.id ?? null,
      details: { plan_id: rule.planId ?? null, policy: rule.generationPolicy, enabled: rule.isEnabled },
    });
    return NextResponse.json({ ok: true, rule: saved });
  }

  const { data: rulesData, error: rulesError } = await supabase
    .from("exam_generation_rules")
    .select(RULE_SELECT)
    .eq("course_id", body.courseId);
  if (rulesError) {
    console.error("[exam-automation] rules read failed:", rulesError.message);
    return NextResponse.json({ error: "নিয়ম পড়া যায়নি।" }, { status: 500 });
  }
  const rules: GenerationRule[] = ((rulesData ?? []) as unknown as RuleRow[]).map((row) => ({
    id: row.id,
    course_id: row.course_id,
    plan_id: row.plan_id,
    name_bn: row.name_bn ?? "স্বয়ংক্রিয় নিয়ম",
    generation_policy: row.generation_policy,
    selected_days: row.selected_days ?? [],
    weekdays: row.weekdays ?? [],
    question_count: Number(row.question_count ?? 0),
    pyq_count: Number(row.pyq_count ?? 0),
    practice_count: Number(row.practice_count ?? 0),
    duration_minutes: Number(row.duration_minutes ?? 60),
    published_sync: row.published_sync ?? "approval",
    follow_date_changes: Boolean(row.follow_date_changes),
    is_enabled: Boolean(row.is_enabled),
  }));

  let query = supabase.from("exam_sync_logs").select(LOG_SELECT).eq("course_id", body.courseId);
  if (body.action === "approve") query = query.in("id", body.logIds ?? []);
  else query = query.in("status", ["detected", "pending_review", "out_of_sync"]);
  if (body.planId) query = query.eq("plan_id", body.planId);
  const { data: logsData, error: logsError } = await query.order("created_at", { ascending: true }).limit(200);
  if (logsError) {
    console.error("[exam-automation] logs read failed:", logsError.message);
    return NextResponse.json({ error: "সিঙ্ক লগ পড়া যায়নি।" }, { status: 500 });
  }

  let logRows = (logsData ?? []) as unknown as LogRow[];

  if (body.action === "dismiss") {
    if (logRows.length === 0) return NextResponse.json({ ok: true, dismissed: 0 });
    // Dismissal closes the log row and records who did it. It never touches the
    // exam: "ignore this routine change" must not silently move a paper.
    const { error } = await supabase
      .from("exam_sync_logs")
      // Only real columns. `resolved_at`/`resolved_by`/`resolution_note` do not
      // exist on this table: the closure is stamped by `approved_at`/`approved_by`
      // (the same pair the applier writes) and the reason goes into `detail_bn`,
      // so the history still says who closed it and why.
      .update({
        status: "cancelled",
        approved_at: new Date().toISOString(),
        approved_by: user.id,
        detail_bn: body.note?.trim()
          ? `অ্যাডমিন এই পরিবর্তনটি উপেক্ষা করেছেন — ${body.note.trim()}`
          : "অ্যাডমিন এই পরিবর্তনটি উপেক্ষা করেছেন",
      })
      .in("id", logRows.map((row) => row.id));
    if (error) {
      console.error("[exam-automation] dismiss failed:", error.message);
      return NextResponse.json({ error: "উপেক্ষা করা যায়নি।" }, { status: 500 });
    }
    await writeAudit(supabase, {
      action: "exam_automation.dismiss",
      entityType: "exam_sync_log",
      entityId: logRows[0].id,
      details: { count: logRows.length, plan_id: body.planId ?? null, note: body.note ?? null },
    });
    return NextResponse.json({ ok: true, dismissed: logRows.length });
  }

  // A routine imported before any rule existed has no log rows at all — the
  // trigger only records when an exam or a rule already covers the day. Left
  // alone that is a dead end: "run sync" would decide nothing forever. `run`
  // therefore first asks the database which routine days are neither covered by
  // an exam nor already decided, and enqueues those. `approve` never does this:
  // it acts only on the rows the admin actually ticked.
  if (body.action === "run") {
    const { data: enqueued, error: enqueueError } = await supabase.rpc("jh_enqueue_routine_sync", {
      p_course_id: body.courseId,
      p_plan_id: body.planId ?? null,
    });
    if (enqueueError) {
      console.error("[exam-automation] enqueue failed:", enqueueError.message);
      return NextResponse.json({ error: "সিঙ্কের সারি তৈরি করা যায়নি।" }, { status: 500 });
    }
    if (typeof enqueued === "number" && enqueued > 0) {
      // Re-read the queue so the newly enqueued days are decided in THIS run.
      let refreshed = supabase
        .from("exam_sync_logs")
        .select(LOG_SELECT)
        .eq("course_id", body.courseId)
        .in("status", ["detected", "pending_review", "out_of_sync"])
        .order("routine_date", { ascending: true })
        .limit(200);
      if (body.planId) refreshed = refreshed.eq("plan_id", body.planId);
      const { data: fresh, error: refreshError } = await refreshed;
      if (refreshError) {
        console.error("[exam-automation] refresh failed:", refreshError.message);
        return NextResponse.json({ error: "সিঙ্ক লগ পড়া যায়নি।" }, { status: 500 });
      }
      logRows = (fresh ?? []) as unknown as LogRow[];
    }
  }

  // A first sync of a 90-day routine can enqueue 90 days at once. Creating 90
  // papers in one HTTP request is how a request times out halfway and leaves the
  // admin unsure what happened, so a run applies a bounded batch and says how
  // many days are still waiting. The queue is stable (oldest date first), so
  // pressing the button again picks up exactly where this run stopped.
  const pendingTotal = logRows.length;
  const batch = logRows.slice(0, RUN_BATCH_LIMIT);
  const remaining = pendingTotal - batch.length;

  // run and approve share one path: decide, then hand the decision to the
  // transactional applier.
  const exams = await loadLinkedExams(supabase, body.courseId);
  const changes = batch.map(asChange);

  // Decide one change at a time: a reschedule needs THAT change's previous
  // date, which a single shared context cannot express.
  const actions: ReturnType<typeof decideForChange>["actions"] = [];
  const summary: ReturnType<typeof decideForChange>["summary"] = [];
  for (const change of changes) {
    const result = decideForChange(change, resolveRule(rules, change.course_id, change.plan_id), findLinkedExam(change, exams), {
      previousRoutineDate: previousDateOf(change),
    });
    actions.push(...result.actions);
    summary.push(...result.summary);
  }
  const outcome = { actions, summary };

  if (outcome.actions.length === 0) {
    return NextResponse.json({
      ok: true,
      applied: 0,
      skipped: 0,
      remaining,
      summary: outcome.summary,
      message:
        remaining > 0
          ? `${remaining}টি দিন এখনো বাকি — আবার চালান।`
          : "পরিবর্তনের জন্য কোনো কার্যকর পদক্ষেপ নেই।",
    });
  }

  const { data, error } = await supabase.rpc("jh_apply_exam_sync", {
    p_actions: outcome.actions,
    p_actor: user.id,
  });
  if (error) {
    console.error("[exam-automation] apply failed:", error.message);
    const message = /permission/i.test(error.message)
      ? "এই কাজের অনুমতি নেই।"
      : "সিঙ্ক প্রয়োগ করা যায়নি। আবার চেষ্টা করুন।";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  const result = (Array.isArray(data) ? data[0] : data) ?? {};

  await writeAudit(supabase, {
    action: body.action === "approve" ? "exam_automation.approve" : "exam_automation.run",
    entityType: "exam_sync_log",
    entityId: logRows[0]?.id ?? null,
    details: { plan_id: body.planId ?? null, changes: changes.length, actions: outcome.actions.length, result, },
  });

  return NextResponse.json({
    ok: true,
    ...result,
    remaining,
    summary: outcome.summary,
    ...(remaining > 0 ? { message: `${remaining}টি দিন এখনো বাকি — আবার চালান।` } : {}),
  });
}

async function loadLinkedExams(supabase: Supabase, courseId: string): Promise<LinkedExam[]> {
  const { data } = await supabase
    .from("exam_schedules")
    .select(EXAM_SELECT)
    .eq("course_id", courseId)
    .not("source_plan_id", "is", null)
    .limit(400);
  const rows = (data ?? []) as unknown as ExamRow[];
  const ids = rows.map((row) => row.id);
  const attempted = new Set<string>();
  if (ids.length > 0) {
    const { data } = await supabase
      .from("exam_attempts")
      .select("schedule_id, status")
      .in("schedule_id", ids)
      .in("status", ["submitted", "expired"]);
    for (const row of data ?? []) attempted.add(row.schedule_id as string);
  }
  return toLinkedExam(rows, attempted);
}
