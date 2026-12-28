"use client";

import * as React from "react";
import {
  AlertTriangle, ArrowRight, BadgeCheck, Ban, CheckCheck, Clock, Cog, History, Layers,
  ListChecks, PauseCircle, Play, RefreshCcw, ShieldCheck, Snowflake, Sparkles, Wand2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { AdvancedBuilder } from "./advanced-builder";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatDateTime, formatNumber, formatPercent } from "@/lib/format";
import { Dialog, Kpi, Notice, SyncPill } from "@/components/admin/exam-ui";
import { CourseSelector, useCoursePlan, type CourseOption } from "@/components/admin/course-context";

/**
 * The Exam Automation dashboard.
 *
 * Every number on this screen is read from the database (rules, sync logs,
 * linked exams, real attempts). There is no sample data: an empty course shows
 * zeroes and an explanation, which is the honest answer.
 *
 * The flow the admin sees is the flow the server runs:
 *   routine changes → detected (queue) → decided (the row says what will happen)
 *   → applied by `jh_apply_exam_sync` → history.
 * "রান করুন" and "অনুমোদন" call the same endpoint; the only difference is which
 * log rows are in scope. Nothing here is a preview of an unbuilt feature.
 */

type Rule = {
  id: string;
  plan_id: string | null;
  name_bn: string;
  generation_policy: "one_per_day" | "selected_days" | "weekly" | "topic_based" | "manual" | "none";
  selected_days: number[];
  weekdays: number[];
  question_count: number;
  pyq_count: number;
  practice_count: number;
  duration_minutes: number;
  published_sync: "auto" | "approval" | "never";
  follow_date_changes: boolean;
  is_enabled: boolean;
};

type QueueRow = {
  id: string;
  plan_id: string | null;
  schedule_id: string | null;
  routine_date: string | null;
  change_type: string;
  status: string;
  detail_bn: string;
  created_at: string;
  config_version: number | null;
  decision: string | null;
  reason: string;
  action_kind: string | null;
  rule_name: string | null;
  exam_title: string | null;
  exam_status: string | null;
  exam_frozen: boolean;
  delta_days: number | null;
};

type HistoryRow = {
  id: string;
  plan_id: string | null;
  change_type: string;
  status: string;
  detail_bn: string;
  created_at: string;
  resolved_at: string | null;
  routine_date: string | null;
  config_version: number | null;
};

type PlanStat = {
  id: string;
  title_bn: string;
  status: string;
  start_date: string | null;
  duration_days: number;
  linked_exams: number;
  rule_name: string | null;
};

type Coverage = {
  routineDays: number;
  linkedExams: number;
  synced: number;
  pending: number;
  outOfSync: number;
  frozen: number;
  failed: number;
  coveragePercent: number;
};

type Issue = { severity: "critical" | "warning" | "info"; code: string; message: string };

type Payload = {
  rules: Rule[];
  queue: QueueRow[];
  history: HistoryRow[];
  plans: PlanStat[];
  coverage: Coverage | null;
  issues: Issue[];
  stats: Record<string, number>;
};

const EMPTY: Payload = {
  rules: [], queue: [], history: [], plans: [], coverage: null, issues: [], stats: {},
};

const CHANGE_LABELS: Record<string, string> = {
  topic_changed: "টপিক বদল",
  date_changed: "তারিখ বদল",
  day_created: "নতুন দিন",
  day_deleted: "দিন বাদ",
  plan_archived: "প্ল্যান আর্কাইভ",
  manual_run: "হাতে চালানো",
};

const POLICY_LABELS: Record<Rule["generation_policy"], string> = {
  one_per_day: "প্রতিদিন একটি",
  selected_days: "নির্দিষ্ট দিনগুলোতে",
  weekly: "সাপ্তাহিক",
  topic_based: "টপিকভিত্তিক",
  manual: "শুধু হাতে",
  none: "স্বয়ংক্রিয় নয়",
};

const SYNC_LABELS: Record<Rule["published_sync"], string> = {
  auto: "স্বয়ংক্রিয় আপডেট",
  approval: "অনুমোদন সাপেক্ষ",
  never: "কখনো নয়",
};

const HISTORY_TONE: Record<string, "success" | "warning" | "danger" | "neutral" | "info"> = {
  synced: "success",
  pending_review: "warning",
  out_of_sync: "warning",
  frozen: "info",
  failed: "danger",
  cancelled: "neutral",
};

type Tab = "queue" | "rules" | "history";

const emptyRule = (planId: string | null): Rule => ({
  id: "",
  plan_id: planId,
  name_bn: planId ? "প্ল্যানের নিয়ম" : "কোর্স ডিফল্ট নিয়ম",
  generation_policy: "one_per_day",
  selected_days: [],
  weekdays: [],
  question_count: 100,
  pyq_count: 60,
  practice_count: 40,
  duration_minutes: 60,
  published_sync: "approval",
  follow_date_changes: false,
  is_enabled: true,
});

export function AutomationDashboard({
  courses,
  initialCourseId,
  canEdit,
}: {
  courses: CourseOption[];
  initialCourseId: string;
  canEdit: boolean;
}) {
  const course = useCoursePlan({ courses, defaultCourseId: initialCourseId });
  const [payload, setPayload] = React.useState<Payload>(EMPTY);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<Tab>("queue");
  const [selected, setSelected] = React.useState<string[]>([]);
  const [confirmDismiss, setConfirmDismiss] = React.useState(false);
  const [editing, setEditing] = React.useState<Rule | null>(null);

  const load = React.useCallback(async (courseId: string) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/exam-automation?courseId=${encodeURIComponent(courseId)}`, {
        cache: "no-store",
      });
      const data = (await response.json()) as Payload & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "অটোমেশনের তথ্য লোড করা যায়নি।");
      setPayload({
        rules: data.rules ?? [],
        queue: data.queue ?? [],
        history: data.history ?? [],
        plans: data.plans ?? [],
        coverage: data.coverage ?? null,
        issues: data.issues ?? [],
        stats: data.stats ?? {},
      });
      setSelected([]);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "অটোমেশনের তথ্য লোড করা যায়নি।");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (course.courseId) void load(course.courseId);
  }, [course.courseId, load]);

  const post = React.useCallback(
    async (body: Record<string, unknown>, successMessage: string) => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const response = await fetch("/api/admin/exam-automation", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, courseId: course.courseId }),
        });
        const data = (await response.json()) as {
          error?: string;
          applied?: number;
          created?: number;
          rescheduled?: number;
          cancelled?: number;
          frozen?: number;
          skipped?: number;
          dismissed?: number;
          remaining?: number;
          message?: string;
        };
        if (!response.ok) throw new Error(data.error ?? "কাজটি সম্পন্ন হয়নি।");
        const parts: string[] = [];
        if (data.created) parts.push(`${data.created}টি ড্রাফট তৈরি`);
        if (data.rescheduled) parts.push(`${data.rescheduled}টি সময় বদল`);
        if (data.cancelled) parts.push(`${data.cancelled}টি বাতিল`);
        if (data.frozen) parts.push(`${data.frozen}টি ফ্রোজেন (অপরিবর্তিত)`);
        if (data.dismissed) parts.push(`${data.dismissed}টি উপেক্ষা করা`);
        if (data.skipped) parts.push(`${data.skipped}টি আগেই সম্পন্ন`);
        // `remaining` is the server telling the truth about a bounded batch: a
        // 90-day first sync does not all happen in one click, and the admin has
        // to know that rather than assume the rest failed.
        if (data.remaining) parts.push(`${data.remaining}টি দিন বাকি — আবার চালান`);
        setNotice(parts.length > 0 ? `${successMessage} — ${parts.join(", ")}।` : successMessage);
        setConfirmDismiss(false);
        await load(course.courseId);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "কাজটি সম্পন্ন হয়নি।");
      } finally {
        setBusy(false);
      }
    },
    [course.courseId, load],
  );

  const stats = payload.stats;
  const coverage = payload.coverage;
  const queue = payload.queue;
  const allSelected = queue.length > 0 && selected.length === queue.length;

  const toggle = (id: string) =>
    setSelected((current) => (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]));

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-3">
      {/* header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
            <Wand2 className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-[1.25rem] font-bold leading-tight tracking-[-0.02em] text-[var(--text)] sm:text-[1.5rem]">
              এক্সাম অটোমেশন
            </h1>
            <p className="mt-0.5 text-pretty text-[0.75rem] text-[var(--text-muted)]">
              রুটিন বদলালে পরীক্ষা কীভাবে বদলাবে তা এখানেই ঠিক হয় — শুরু হওয়া পরীক্ষা কখনোই বদলায় না।
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void post({ action: "run" }, "সিঙ্ক চালানো হয়েছে")} disabled={!canEdit || busy}>
            <Play className="size-3.5" aria-hidden /> সিঙ্ক চালান
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void load(course.courseId)}
            loading={loading}
          >
            <RefreshCcw className="size-3.5" aria-hidden /> রিফ্রেশ
          </Button>
        </div>
      </div>

      {/* course + plan */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <CourseSelector courses={courses} value={course.courseId} onChange={course.setCourse} />
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">রুটিন প্ল্যান</span>
            <select
              value={course.planId ?? "all"}
              onChange={(event) => course.setPlan(event.target.value === "all" ? null : event.target.value)}
              className="h-11 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-[0.8125rem] text-[var(--text)] outline-none focus:border-[var(--brand)]"
            >
              <option value="all">সব প্ল্যান</option>
              {payload.plans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.title_bn}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <AdvancedBuilder
        key={`${course.courseId}:${course.planId ?? payload.plans.find((p) => p.status === "published")?.id ?? payload.plans[0]?.id ?? ""}`}
        courseId={course.courseId}
        planId={course.planId ?? payload.plans.find((p) => p.status === "published")?.id ?? payload.plans[0]?.id ?? null}
      />

      {error ? <Notice tone="error">{error}</Notice> : null}
      {notice ? <Notice tone="success">{notice}</Notice> : null}

      {/* KPIs — all measured */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <Kpi icon={<ListChecks className="size-4" aria-hidden />} value={formatNumber(stats.undecided ?? 0)} label="সিদ্ধান্ত অপেক্ষমাণ" tone="warning" />
        <Kpi icon={<Clock className="size-4" aria-hidden />} value={formatNumber(stats.needs_approval ?? 0)} label="অনুমোদন দরকার" tone="accent" />
        <Kpi icon={<AlertTriangle className="size-4" aria-hidden />} value={formatNumber(stats.out_of_sync ?? 0)} label="অসামঞ্জস্য" tone="danger" />
        <Kpi icon={<Snowflake className="size-4" aria-hidden />} value={formatNumber(stats.frozen_skipped ?? 0)} label="ফ্রোজেন (অপরিবর্তিত)" tone="info" />
        <Kpi icon={<BadgeCheck className="size-4" aria-hidden />} value={formatNumber(stats.synced ?? 0)} label="সিঙ্ক সম্পন্ন" tone="success" />
        <Kpi icon={<Cog className="size-4" aria-hidden />} value={formatNumber(stats.active_rules ?? 0)} label="সক্রিয় নিয়ম" tone="brand" />
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-3">
          {/* tabs */}
          <div className="flex gap-1 overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1">
            {([
              ["queue", `পরিবর্তনের কিউ (${queue.length})`, ListChecks],
              ["rules", `জেনারেশন নিয়ম (${payload.rules.length})`, Cog],
              ["history", "সিঙ্ক ইতিহাস", History],
            ] as const).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-[0.75rem] font-semibold transition",
                  tab === key
                    ? "bg-[var(--brand)] text-white shadow-sm"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]",
                )}
              >
                <Icon className="size-3.5" aria-hidden /> {label}
              </button>
            ))}
          </div>

          {tab === "queue" ? (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2.5">
                <div className="min-w-0">
                  <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">সিদ্ধান্তের অপেক্ষায়</h2>
                  <p className="text-[0.6875rem] text-[var(--text-muted)]">
                    প্রতিটি সারিতে লেখা আছে কী ঘটবে — অনুমোদন দিলে ঠিক সেটাই কার্যকর হবে।
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {queue.length > 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setSelected(allSelected ? [] : queue.map((row) => row.id))}
                    >
                      {allSelected ? "সব বাদ" : "সব বাছাই"}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    disabled={!canEdit || busy || selected.length === 0}
                    onClick={() => void post({ action: "approve", logIds: selected }, "অনুমোদিত ও প্রয়োগ করা হয়েছে")}
                  >
                    <CheckCheck className="size-3.5" aria-hidden /> বাছাইগুলো অনুমোদন ({selected.length})
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canEdit || busy || selected.length === 0}
                    onClick={() => setConfirmDismiss(true)}
                  >
                    <Ban className="size-3.5" aria-hidden /> উপেক্ষা
                  </Button>
                </div>
              </div>

              {loading ? (
                <div className="space-y-2 p-3">
                  {[0, 1, 2].map((index) => (
                    <div key={index} className="h-14 animate-pulse rounded-xl bg-[var(--surface-muted)]" />
                  ))}
                </div>
              ) : queue.length === 0 ? (
                <div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
                  <BadgeCheck className="size-7 text-emerald-500" aria-hidden />
                  <p className="text-[0.8125rem] font-semibold text-[var(--text)]">কোনো পরিবর্তন অপেক্ষমাণ নেই</p>
                  <p className="max-w-md text-[0.6875rem] text-[var(--text-muted)]">
                    রুটিনে টপিক, তারিখ বা দিন বদলালে সেই পরিবর্তন স্বয়ংক্রিয়ভাবে এখানে জমা হবে।
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-[var(--border)]">
                  {queue.map((row) => (
                    <li key={row.id} className="flex items-start gap-2.5 px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={selected.includes(row.id)}
                        onChange={() => toggle(row.id)}
                        className="mt-1 size-4 shrink-0 rounded border-[var(--border)] accent-[var(--brand)]"
                        aria-label="সারিটি বাছাই করুন"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone="brand">{CHANGE_LABELS[row.change_type] ?? row.change_type}</Badge>
                          <span className="text-[0.6875rem] font-medium text-[var(--text-muted)]">
                            {row.routine_date ?? "—"}
                          </span>
                          {row.config_version ? (
                            <span className="text-[0.625rem] text-[var(--text-subtle)]">v{row.config_version}</span>
                          ) : null}
                          {row.exam_frozen ? <SyncPill status="frozen" /> : null}
                        </div>
                        <p className="mt-1 truncate text-[0.8125rem] font-semibold text-[var(--text)]">
                          {row.exam_title ?? row.detail_bn}
                        </p>
                        <p className="mt-0.5 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
                          {row.reason}
                          {row.delta_days !== null
                            ? ` (${row.delta_days > 0 ? "+" : ""}${row.delta_days} দিন)`
                            : ""}
                        </p>
                        <p className="mt-0.5 text-[0.625rem] text-[var(--text-subtle)]">
                          {row.rule_name ? `নিয়ম: ${row.rule_name} · ` : "নিয়ম নেই · "}
                          {formatDateTime(row.created_at)}
                        </p>
                      </div>
                      {row.decision ? (
                        <Badge tone={row.action_kind?.startsWith("mark_frozen") ? "info" : "accent"}>
                          {row.decision}
                        </Badge>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {tab === "rules" ? (
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2.5">
                <div className="min-w-0">
                  <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">জেনারেশন নিয়ম</h2>
                  <p className="text-[0.6875rem] text-[var(--text-muted)]">
                    প্ল্যানের নিজস্ব নিয়ম কোর্স ডিফল্টকে ছাড়িয়ে যায়; নিষ্ক্রিয় নিয়ম মানে এই প্ল্যানে অটোমেশন বন্ধ।
                  </p>
                </div>
                <Button
                  size="sm"
                  disabled={!canEdit}
                  onClick={() => {
                    const planId = course.planId ?? null;
                    const existing = payload.rules.find((rule) => (rule.plan_id ?? null) === planId);
                    setEditing(existing ?? emptyRule(planId));
                  }}
                >
                  <Sparkles className="size-3.5" aria-hidden />
                  {course.planId ? "এই প্ল্যানের নিয়ম" : "কোর্স ডিফল্ট নিয়ম"}
                </Button>
              </div>
              {payload.rules.length === 0 ? (
                <div className="flex flex-col items-center gap-1.5 px-4 py-10 text-center">
                  <Cog className="size-7 text-[var(--text-subtle)]" aria-hidden />
                  <p className="text-[0.8125rem] font-semibold text-[var(--text)]">এখনো কোনো নিয়ম নেই</p>
                  <p className="max-w-md text-[0.6875rem] text-[var(--text-muted)]">
                    নিয়ম না থাকলে রুটিন বদলালেও কোনো পরীক্ষা স্বয়ংক্রিয়ভাবে তৈরি বা বদলাবে না — শুধু লগ হবে।
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-[var(--border)]">
                  {payload.rules.map((rule) => (
                    <li key={rule.id} className="flex flex-wrap items-start gap-2 px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[0.8125rem] font-bold text-[var(--text)]">{rule.name_bn}</span>
                          <Badge tone={rule.plan_id ? "brand" : "neutral"}>
                            {rule.plan_id
                              ? (payload.plans.find((plan) => plan.id === rule.plan_id)?.title_bn ?? "প্ল্যান")
                              : "কোর্স ডিফল্ট"}
                          </Badge>
                          <Badge tone={rule.is_enabled ? "success" : "neutral"}>
                            {rule.is_enabled ? "সক্রিয়" : "নিষ্ক্রিয়"}
                          </Badge>
                        </div>
                        <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
                          {POLICY_LABELS[rule.generation_policy]} · {rule.question_count} প্রশ্ন (
                          {rule.pyq_count} PYQ : {rule.practice_count} প্র্যাকটিস) · {rule.duration_minutes} মিনিট
                        </p>
                        <p className="mt-0.5 text-[0.625rem] text-[var(--text-subtle)]">
                          প্রকাশিত পরীক্ষা: {SYNC_LABELS[rule.published_sync]}
                          {rule.follow_date_changes ? " · তারিখ পরিবর্তন অনুসরণ করে" : " · তারিখ পরিবর্তন অনুসরণ করে না"}
                          {rule.generation_policy === "selected_days" && rule.selected_days.length > 0
                            ? ` · দিন ${rule.selected_days.join(", ")}`
                            : ""}
                          {rule.generation_policy === "weekly" && rule.weekdays.length > 0
                            ? ` · বার ${rule.weekdays.join(", ")}`
                            : ""}
                        </p>
                      </div>
                      <Button size="sm" variant="outline" disabled={!canEdit} onClick={() => setEditing(rule)}>
                        সম্পাদনা
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {tab === "history" ? (
            <div className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
              <div className="border-b border-[var(--border)] px-3 py-2.5">
                <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">সিঙ্ক ইতিহাস</h2>
                <p className="text-[0.6875rem] text-[var(--text-muted)]">
                  প্রতিটি সিদ্ধান্ত স্থায়ীভাবে সংরক্ষিত — কে, কখন, কোন ভার্সনে বদলেছে।
                </p>
              </div>
              {payload.history.length === 0 ? (
                <div className="px-4 py-8 text-center text-[0.75rem] text-[var(--text-muted)]">
                  এখনো কোনো সম্পন্ন সিঙ্ক নেই।
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-left text-[0.75rem]">
                    <thead className="bg-[var(--surface-muted)] text-[0.625rem] uppercase tracking-wide text-[var(--text-subtle)]">
                      <tr>
                        <th className="px-3 py-2 font-semibold">তারিখ</th>
                        <th className="px-3 py-2 font-semibold">পরিবর্তন</th>
                        <th className="px-3 py-2 font-semibold">অবস্থা</th>
                        <th className="px-3 py-2 font-semibold">বিবরণ</th>
                        <th className="px-3 py-2 font-semibold">সম্পন্ন</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {payload.history.map((row) => (
                        <tr key={row.id}>
                          <td className="whitespace-nowrap px-3 py-2 text-[var(--text-muted)]">
                            {formatDateTime(row.created_at)}
                          </td>
                          <td className="px-3 py-2">{CHANGE_LABELS[row.change_type] ?? row.change_type}</td>
                          <td className="px-3 py-2">
                            <Badge tone={HISTORY_TONE[row.status] ?? "neutral"}>{row.status}</Badge>
                          </td>
                          <td className="max-w-[280px] truncate px-3 py-2 text-[var(--text-muted)]" title={row.detail_bn}>
                            {row.detail_bn}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-[var(--text-subtle)]">
                            {row.resolved_at ? formatDateTime(row.resolved_at) : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </div>

        {/* side rail: coverage, issues, plans */}
        <div className="space-y-3">
          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex items-center gap-1.5">
              <Layers className="size-3.5 text-[var(--brand)]" aria-hidden />
              <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">সিঙ্ক কভারেজ</h2>
            </div>
            <p className="mt-1 text-[1.5rem] font-extrabold leading-none text-[var(--text)]">
              {coverage ? formatPercent(coverage.coveragePercent) : "—"}
            </p>
            <p className="mt-0.5 text-[0.625rem] text-[var(--text-subtle)]">
              রুটিনের {formatNumber(coverage?.routineDays ?? 0)} দিনের মধ্যে {formatNumber(coverage?.synced ?? 0)}টি পরীক্ষা সিঙ্ক
            </p>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--surface-muted)]">
              <div
                className="h-full rounded-full bg-[var(--brand)]"
                style={{ width: `${Math.min(100, coverage?.coveragePercent ?? 0)}%` }}
              />
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-1.5 text-[0.625rem]">
              {[
                ["সংযুক্ত পরীক্ষা", coverage?.linkedExams ?? 0],
                ["অনুমোদন অপেক্ষমাণ", coverage?.pending ?? 0],
                ["অসামঞ্জস্য", coverage?.outOfSync ?? 0],
                ["ফ্রোজেন", coverage?.frozen ?? 0],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-lg bg-[var(--surface-muted)] px-2 py-1">
                  <dt className="text-[var(--text-subtle)]">{label}</dt>
                  <dd className="font-bold text-[var(--text)]">{formatNumber(Number(value))}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="size-3.5 text-[var(--brand)]" aria-hidden />
              <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">যা ঠিক করতে হবে</h2>
            </div>
            {payload.issues.length === 0 ? (
              <p className="mt-1.5 text-[0.6875rem] text-[var(--text-muted)]">
                কোনো সমস্যা পাওয়া যায়নি — সব সংযুক্ত পরীক্ষা নিয়মের সাথে মিলছে।
              </p>
            ) : (
              <ul className="mt-1.5 space-y-1.5">
                {payload.issues.slice(0, 8).map((issue) => (
                  <li key={issue.code + issue.message} className="flex items-start gap-1.5">
                    <span
                      className={cn(
                        "mt-1 size-1.5 shrink-0 rounded-full",
                        issue.severity === "critical"
                          ? "bg-red-500"
                          : issue.severity === "warning"
                            ? "bg-amber-500"
                            : "bg-sky-500",
                      )}
                    />
                    <span className="text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">{issue.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="flex items-center gap-1.5">
              <PauseCircle className="size-3.5 text-[var(--brand)]" aria-hidden />
              <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">প্ল্যানভিত্তিক অবস্থা</h2>
            </div>
            {payload.plans.length === 0 ? (
              <p className="mt-1.5 text-[0.6875rem] text-[var(--text-muted)]">এই কোর্সে কোনো রুটিন প্ল্যান নেই।</p>
            ) : (
              <ul className="mt-1.5 divide-y divide-[var(--border)]">
                {payload.plans.map((plan) => (
                  <li key={plan.id} className="py-1.5">
                    <button
                      type="button"
                      onClick={() => course.setPlan(plan.id === course.planId ? null : plan.id)}
                      className="flex w-full items-start justify-between gap-2 text-left"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[0.75rem] font-semibold text-[var(--text)]">
                          {plan.title_bn}
                        </span>
                        <span className="block text-[0.625rem] text-[var(--text-subtle)]">
                          {plan.duration_days} দিন · {plan.linked_exams} পরীক্ষা ·{" "}
                          {plan.rule_name ?? "নিয়ম নেই"}
                        </span>
                      </span>
                      <ArrowRight className="mt-0.5 size-3 shrink-0 text-[var(--text-subtle)]" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      {/* dismiss confirmation — destructive in the sense that the change stops
          being actionable, so it is never one click. */}
      <Dialog
        open={confirmDismiss}
        onClose={() => setConfirmDismiss(false)}
        title="পরিবর্তনগুলো উপেক্ষা করবেন?"
        description="পরীক্ষা অপরিবর্তিত থাকবে। শুধু এই পরিবর্তনগুলো আর কাজের তালিকায় থাকবে না।"
        width="sm"
        footer={
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setConfirmDismiss(false)}>
              বাতিল
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={busy}
              onClick={() => void post({ action: "dismiss", logIds: selected }, "উপেক্ষা করা হয়েছে")}
            >
              হ্যাঁ, উপেক্ষা করুন
            </Button>
          </div>
        }
      >
        <p className="text-[0.75rem] text-[var(--text-muted)]">
          {selected.length}টি পরিবর্তন উপেক্ষা করা হবে। এগুলো ইতিহাসে “cancelled” হিসেবে থেকে যাবে।
        </p>
      </Dialog>

      {editing ? (
        <RuleDialog
          key={editing.id || `new-${editing.plan_id ?? "course"}`}
          rule={editing}
          plans={payload.plans}
          busy={busy}
          onClose={() => setEditing(null)}
          onSave={(rule) =>
            void post(
              {
                action: "save_rule",
                rule: {
                  planId: rule.plan_id,
                  nameBn: rule.name_bn,
                  generationPolicy: rule.generation_policy,
                  selectedDays: rule.selected_days,
                  weekdays: rule.weekdays,
                  questionCount: rule.question_count,
                  pyqCount: rule.pyq_count,
                  practiceCount: rule.practice_count,
                  durationMinutes: rule.duration_minutes,
                  publishedSync: rule.published_sync,
                  followDateChanges: rule.follow_date_changes,
                  isEnabled: rule.is_enabled,
                },
              },
              "নিয়ম সংরক্ষণ করা হয়েছে",
            ).then(() => setEditing(null))
          }
        />
      ) : null}
    </div>
  );
}

/**
 * One dialog for both creating and editing. The recipe is edited as PYQ +
 * practice and the total is derived, so an impossible paper (total ≠ parts)
 * cannot be typed in the first place.
 */
function RuleDialog({
  rule,
  plans,
  busy,
  onClose,
  onSave,
}: {
  rule: Rule;
  plans: PlanStat[];
  busy: boolean;
  onClose: () => void;
  onSave: (rule: Rule) => void;
}) {
  const [draft, setDraft] = React.useState<Rule>(rule);
  const set = <K extends keyof Rule>(key: K, value: Rule[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const total = draft.pyq_count + draft.practice_count;

  const dayChip = (day: number) => {
    const days = draft.selected_days.includes(day)
      ? draft.selected_days.filter((entry) => entry !== day)
      : [...draft.selected_days, day].sort((a, b) => a - b);
    set("selected_days", days);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={rule.id ? "নিয়ম সম্পাদনা" : "নতুন নিয়ম"}
      description="কোর্স ডিফল্ট বা নির্দিষ্ট প্ল্যান — দুটোই এখান থেকে নির্ধারিত হয়।"
      width="lg"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            বাতিল
          </Button>
          <Button size="sm" loading={busy} onClick={() => onSave(draft)}>
            সংরক্ষণ করুন
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <label className="flex flex-col gap-1">
          <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">নিয়মের নাম</span>
          <input
            value={draft.name_bn}
            onChange={(event) => set("name_bn", event.target.value)}
            className="h-10 rounded-xl border border-[var(--border)] px-3 text-[0.8125rem] outline-none focus:border-[var(--brand)]"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">কোথায় প্রযোজ্য</span>
          <select
            value={draft.plan_id ?? ""}
            onChange={(event) => set("plan_id", event.target.value || null)}
            className="h-10 rounded-xl border border-[var(--border)] px-3 text-[0.8125rem] outline-none focus:border-[var(--brand)]"
          >
            <option value="">কোর্স ডিফল্ট (সব প্ল্যান)</option>
            {plans.map((plan) => (
              <option key={plan.id} value={plan.id}>
                {plan.title_bn}
              </option>
            ))}
          </select>
        </label>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">জেনারেশন নীতি</span>
            <select
              value={draft.generation_policy}
              onChange={(event) => set("generation_policy", event.target.value as Rule["generation_policy"])}
              className="h-10 rounded-xl border border-[var(--border)] px-3 text-[0.8125rem] outline-none focus:border-[var(--brand)]"
            >
              {Object.entries(POLICY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">প্রকাশিত পরীক্ষার সিঙ্ক</span>
            <select
              value={draft.published_sync}
              onChange={(event) => set("published_sync", event.target.value as Rule["published_sync"])}
              className="h-10 rounded-xl border border-[var(--border)] px-3 text-[0.8125rem] outline-none focus:border-[var(--brand)]"
            >
              {Object.entries(SYNC_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {draft.generation_policy === "selected_days" ? (
          <div className="flex flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">কোন কোন দিনে (প্ল্যানের দিন)</span>
            <div className="flex flex-wrap gap-1">
              {Array.from({ length: 30 }, (_, index) => index + 1).map((day) => (
                <button
                  key={day}
                  type="button"
                  onClick={() => dayChip(day)}
                  className={cn(
                    "size-7 rounded-lg border text-[0.6875rem] font-semibold transition",
                    draft.selected_days.includes(day)
                      ? "border-[var(--brand)] bg-[var(--brand)] text-white"
                      : "border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--brand)]/40",
                  )}
                >
                  {day}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {draft.generation_policy === "weekly" ? (
          <div className="flex flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">সপ্তাহের বার</span>
            <div className="flex flex-wrap gap-1">
              {["সোম", "মঙ্গল", "বুধ", "বৃহ", "শুক্র", "শনি", "রবি"].map((label, index) => {
                const day = index + 1;
                const active = draft.weekdays.includes(day);
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() =>
                      set(
                        "weekdays",
                        active ? draft.weekdays.filter((entry) => entry !== day) : [...draft.weekdays, day].sort(),
                      )
                    }
                    className={cn(
                      "rounded-lg border px-2 py-1 text-[0.6875rem] font-semibold transition",
                      active
                        ? "border-[var(--brand)] bg-[var(--brand)] text-white"
                        : "border-[var(--border)] text-[var(--text-muted)] hover:border-[var(--brand)]/40",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="grid gap-2 sm:grid-cols-3">
          <label className="flex flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">PYQ প্রশ্ন</span>
            <input
              type="number"
              min={0}
              max={200}
              value={draft.pyq_count}
              onChange={(event) => set("pyq_count", Number(event.target.value))}
              className="h-10 rounded-xl border border-[var(--border)] px-3 text-[0.8125rem] outline-none focus:border-[var(--brand)]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">প্র্যাকটিস প্রশ্ন</span>
            <input
              type="number"
              min={0}
              max={200}
              value={draft.practice_count}
              onChange={(event) => set("practice_count", Number(event.target.value))}
              className="h-10 rounded-xl border border-[var(--border)] px-3 text-[0.8125rem] outline-none focus:border-[var(--brand)]"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">মোট (স্বয়ংক্রিয়)</span>
            <input
              value={total}
              readOnly
              className="h-10 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 text-[0.8125rem] font-semibold outline-none"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1">
          <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">সময় (মিনিট)</span>
          <input
            type="number"
            min={1}
            max={240}
            value={draft.duration_minutes}
            onChange={(event) => set("duration_minutes", Number(event.target.value))}
            className="h-10 rounded-xl border border-[var(--border)] px-3 text-[0.8125rem] outline-none focus:border-[var(--brand)]"
          />
        </label>

        <div className="space-y-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-2.5">
          <label className="flex items-center gap-2 text-[0.75rem] text-[var(--text)]">
            <input
              type="checkbox"
              checked={draft.follow_date_changes}
              onChange={(event) => set("follow_date_changes", event.target.checked)}
              className="size-4 rounded accent-[var(--brand)]"
            />
            রুটিনের তারিখ বদলালে পরীক্ষাও একই ব্যবধানে সরবে
          </label>
          <label className="flex items-center gap-2 text-[0.75rem] text-[var(--text)]">
            <input
              type="checkbox"
              checked={draft.is_enabled}
              onChange={(event) => set("is_enabled", event.target.checked)}
              className="size-4 rounded accent-[var(--brand)]"
            />
            নিয়মটি সক্রিয়
          </label>
          <p className="text-[0.625rem] leading-relaxed text-[var(--text-subtle)]">
            শুরু হয়ে যাওয়া, সম্পন্ন, বা শিক্ষার্থীর উত্তর থাকা পরীক্ষা কোনো নিয়মেই বদলানো যাবে না।
          </p>
        </div>
      </div>
    </Dialog>
  );
}
