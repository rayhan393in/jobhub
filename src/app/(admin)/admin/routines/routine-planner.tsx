"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Archive, CalendarDays, CheckCircle2, ChevronLeft, ChevronRight, Clock, Copy, Eye, EyeOff,
  FileClock, FileUp, Layers, Loader2, Pencil, Plus, Search, Trash2, TriangleAlert, Upload,
  Users, X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { formatDate, formatNumber } from "@/lib/format";
import {
  LEVEL_LABELS, MODE_LABELS, PLAN_STATUS_LABELS, formatMinutes, groupSessionsByDay,
  planStats, priorityFromSlot, publishBlockers,
  type PlanSession, type PlanDay, type RoutinePlan,
} from "@/lib/routines/plan";
import { RoutineImportWizard } from "./routine-import-wizard";

type Course = { id: string; title_bn: string };

type Payload = {
  courseId: string;
  plans: RoutinePlan[];
  subjects: { id: string; title_bn: string }[];
  sessions: PlanSession[];
  today: string;
  generalCount?: number;
};

type Tab = "overview" | "days" | "import" | "history" | "settings";

const TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: "overview", label: "সারসংক্ষেপ", icon: <Layers className="size-3.5" /> },
  { id: "days", label: "রুটিন দিনসমূহ", icon: <CalendarDays className="size-3.5" /> },
  { id: "import", label: "CSV ইমপোর্ট", icon: <FileUp className="size-3.5" /> },
  { id: "history", label: "ইমপোর্ট ইতিহাস", icon: <FileClock className="size-3.5" /> },
  { id: "settings", label: "সেটিংস", icon: <Pencil className="size-3.5" /> },
];

const STATUS_TONE = { draft: "warning", published: "success", archived: "neutral" } as const;

export function RoutinePlanner({
  courses,
  initialCourseId,
}: {
  courses: Course[];
  initialCourseId: string;
}) {
  const router = useRouter();
  const [courseId, setCourseId] = React.useState(initialCourseId);
  /** `null` = nothing chosen yet; `"general"` = legacy plan-less sessions. */
  const [planKey, setPlanKey] = React.useState<string | null>(null);
  const [payload, setPayload] = React.useState<Payload | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<Tab>("overview");
  const [planForm, setPlanForm] = React.useState<null | { titleBn: string; durationDays: number; startDate: string; level: RoutinePlan["level"] }>(null);

  const activePlan = payload?.plans.find((plan) => plan.id === planKey) ?? null;

  /**
   * One loader for every tab. Switching course CLEARS the plan and the payload
   * first, so a slow response for the old course can never paint over the new
   * one — that is the "no cross-course data mixing" rule enforced in code, not
   * by hoping the admin clicks in the right order.
   */
  const load = React.useCallback(
    async (nextCourseId: string, nextPlanKey: string | null) => {
      if (!nextCourseId) return;
      setLoading(true);
      setError(null);
      const query = new URLSearchParams({ courseId: nextCourseId });
      if (nextPlanKey && nextPlanKey !== "general") query.set("planId", nextPlanKey);
      if (nextPlanKey === "general") query.set("planKey", "general");
      try {
        const response = await fetch(`/api/admin/routine-plans?${query}`, { cache: "no-store" });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? "রুটিন পড়া যায়নি।");
        setPayload(body as Payload);
      } catch (loadError) {
        setPayload(null);
        setError((loadError as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  React.useEffect(() => {
    void load(courseId, planKey);
  }, [courseId, planKey, load]);

  function changeCourse(next: string) {
    setCourseId(next);
    setPlanKey(null); // mandatory reset — a plan belongs to exactly one course
    setPayload(null);
    setTab("overview");
  }

  async function planAction(id: string, action: "publish" | "unpublish" | "archive" | "restore" | "duplicate" | "delete") {
    setError(null);
    setNotice(null);
    if (action === "delete" && !window.confirm("এই প্ল্যানটি মুছে ফেলবেন? এমpty ড্রাফট ছাড়া মুছতে দেওয়া হয় না।")) return;
    if (action === "archive" && !window.confirm("আর্কাইভ করলে শিক্ষার্থীরা এই প্ল্যান আর দেখবে না। চালিয়ে যাবেন?")) return;
    const response = await fetch("/api/admin/routine-plans", {
      method: action === "delete" ? "DELETE" : "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "delete" ? { id } : { id, action }),
    });
    const body = await response.json();
    if (!response.ok) {
      setError(body.error ?? "কাজটি সম্পন্ন হয়নি।");
      return;
    }
    setNotice(
      action === "publish" ? "প্ল্যান প্রকাশিত হয়েছে — শিক্ষার্থীরা এখন দেখতে পাবে।"
        : action === "unpublish" ? "প্রকাশ বাতিল — শিক্ষার্থীরা আর দেখবে না।"
        : action === "duplicate" ? "প্ল্যান কপি হয়েছে (ড্রাফট)।"
        : "সম্পন্ন।",
    );
    router.refresh();
    await load(courseId, planKey);
  }

  // Derived once, in one place: every view below reads this object instead of
  // re-deriving day groups or re-checking publish rules with slightly different
  // inputs.
  const view = React.useMemo(() => {
    const sessions = payload?.sessions ?? [];
    const planStart = activePlan?.start_date ?? null;
    const subjectIds = (payload?.subjects ?? []).map((subject) => subject.id);
    return {
      sessions,
      planStart,
      days: groupSessionsByDay(sessions, planStart),
      stats: planStats(sessions, activePlan),
      blockers: activePlan
        ? publishBlockers({ sessions, planStartDate: planStart, courseSubjectIds: subjectIds })
        : [],
    };
  }, [payload, activePlan]);

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-3">
      {/* ---------------------------------------------------------------- header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-[1.375rem] font-extrabold tracking-tight text-[var(--text)]">
            <span className="flex size-8 items-center justify-center rounded-xl bg-gradient-to-br from-violet-600 to-fuchsia-500 text-white">
              <CalendarDays className="size-4" aria-hidden />
            </span>
            Routine Manager
          </h1>
          <p className="mt-0.5 text-[0.75rem] text-[var(--text-muted)]">
            কোর্সভিত্তিক স্টাডি প্ল্যান তৈরি, ইমপোর্ট, সম্পাদনা ও প্রকাশ করুন
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" className="bg-gradient-to-r from-violet-600 to-fuchsia-500" onClick={() => setPlanForm({ titleBn: "", durationDays: 30, startDate: payload?.today ?? "", level: "standard" })}>
            <Plus className="size-3.5" aria-hidden /> নতুন প্ল্যান তৈরি
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setTab("import")}>
            <Upload className="size-3.5" aria-hidden /> CSV ইমপোর্ট
          </Button>
        </div>
      </div>

      {/* -------------------------------------------------- course + plan picker */}
      <div className="jh-card grid gap-2.5 p-3 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[0.625rem] font-semibold uppercase tracking-[0.06em] text-[var(--text-subtle)]">
            কোর্স নির্বাচন (Course)
          </span>
          <select
            value={courseId}
            onChange={(event) => changeCourse(event.target.value)}
            className="jh-input h-10 w-full text-[0.8125rem]"
          >
            {courses.map((course) => (
              <option key={course.id} value={course.id}>{course.title_bn}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-[0.625rem] font-semibold uppercase tracking-[0.06em] text-[var(--text-subtle)]">
            রুটিন প্ল্যান (Routine Plan)
          </span>
          <div className="flex items-center gap-1.5">
            <select
              value={planKey ?? ""}
              onChange={(event) => setPlanKey(event.target.value || null)}
              className="jh-input h-10 w-full text-[0.8125rem]"
              disabled={!payload}
            >
              <option value="">— প্ল্যান বেছে নিন —</option>
              {payload?.plans.map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.title_bn} · {PLAN_STATUS_LABELS[plan.status]}
                </option>
              ))}
            </select>
            {activePlan ? (
              <Badge tone={STATUS_TONE[activePlan.status]} dot>{PLAN_STATUS_LABELS[activePlan.status]}</Badge>
            ) : null}
          </div>
        </label>
      </div>

      {error ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-red-100 bg-red-50 px-2.5 py-2 text-[0.6875rem] font-medium text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
          <X className="mt-0.5 size-3 shrink-0" aria-hidden /> {error}
        </p>
      ) : null}
      {notice ? (
        <p className="flex items-start gap-1.5 rounded-lg border border-mint-100 bg-mint-50 px-2.5 py-2 text-[0.6875rem] font-medium text-mint-700 dark:border-mint-600/30 dark:bg-mint-600/10 dark:text-mint-400">
          <CheckCircle2 className="mt-0.5 size-3 shrink-0" aria-hidden /> {notice}
        </p>
      ) : null}

      {planForm ? (
        <NewPlanCard
          courses={courses}
          courseId={courseId}
          value={planForm}
          onChange={setPlanForm}
          onCancel={() => setPlanForm(null)}
          onCreated={async (id) => {
            setPlanForm(null);
            setNotice("নতুন প্ল্যান তৈরি হয়েছে (ড্রাফট)।");
            await load(courseId, id);
            setPlanKey(id);
          }}
          onError={setError}
        />
      ) : null}

      {/* --------------------------------------------------------------- KPIs */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <Kpi icon={<CalendarDays className="size-3.5" />} label="মোট দিন" value={formatNumber(view.stats.dayCount)} />
        <Kpi icon={<Layers className="size-3.5" />} label="মোট সেশন" value={formatNumber(view.stats.sessionCount)} />
        <Kpi icon={<Clock className="size-3.5" />} label="মোট সময়" value={formatMinutes(view.stats.totalMinutes)} />
        <Kpi icon={<CheckCircle2 className="size-3.5" />} label="প্রকাশিত দিন" value={formatNumber(view.stats.publishedDays)} tone="success" />
        <Kpi icon={<Pencil className="size-3.5" />} label="ড্রাফট দিন" value={formatNumber(view.stats.draftDays)} tone="warning" />
        <Kpi icon={<Archive className="size-3.5" />} label="আর্কাইভড" value={formatNumber(view.stats.archivedDays)} />
      </div>

      {/* ---------------------------------------------------------------- tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--border)] pb-0">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={cn(
              "flex items-center gap-1.5 rounded-t-lg border-b-2 px-3 py-2 text-[0.75rem] font-semibold transition-colors",
              tab === item.id
                ? "border-violet-600 text-violet-700 dark:text-violet-300"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]",
            )}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-6 text-[0.75rem] text-[var(--text-muted)]">
          <Loader2 className="size-4 animate-spin" aria-hidden /> রুটিন লোড হচ্ছে…
        </div>
      ) : null}

      {!loading && tab === "import" ? (
        <RoutineImportWizard
          courses={courses}
          courseId={courseId}
          plans={payload?.plans ?? []}
          onImported={async () => {
            await load(courseId, planKey);
            setTab("days");
          }}
          onPlanCreated={async (id) => {
            await load(courseId, id);
            setPlanKey(id);
          }}
        />
      ) : null}

      {!loading && tab === "overview" ? (
        <OverviewTab
          payload={payload}
          activePlan={activePlan}
          stats={view.stats}
          blockers={view.blockers}
          onSelectPlan={(key) => setPlanKey(key)}
          onAction={planAction}
        />
      ) : null}

      {!loading && tab === "days" ? (
        activePlan ? (
          <DaysTab
            plan={activePlan}
            days={view.days}
            subjects={payload?.subjects ?? []}
            onChanged={() => void load(courseId, planKey)}
            onError={setError}
            onNotice={setNotice}
          />
        ) : (
          <EmptyState
            title="একটি প্ল্যান বেছে নিন"
            body="দিনভিত্তিক বিল্ডার দেখতে উপরের তালিকা থেকে প্ল্যান নির্বাচন করুন, অথবা নতুন প্ল্যান তৈরি করুন।"
          />
        )
      ) : null}

      {!loading && tab === "history" ? <HistoryTab courseId={courseId} /> : null}

      {!loading && tab === "settings" && activePlan ? (
        <SettingsTab plan={activePlan} onSaved={() => void load(courseId, planKey)} onError={setError} onNotice={setNotice} />
      ) : null}

      {!loading && tab === "settings" && !activePlan ? (
        <EmptyState title="প্ল্যান বেছে নিন" body="সেটিংস দেখতে একটি প্ল্যান নির্বাচন করুন।" />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Kpi({ icon, label, value, tone }: { icon: React.ReactNode; label: string; value: string; tone?: "success" | "warning" }) {
  return (
    <div className="jh-card flex items-center gap-2 p-2.5">
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-lg",
          tone === "success" ? "bg-mint-50 text-mint-600 dark:bg-mint-600/15"
            : tone === "warning" ? "bg-amber-50 text-amber-600 dark:bg-amber-500/15"
            : "bg-violet-50 text-violet-600 dark:bg-violet-500/15",
        )}
      >
        {icon}
      </span>
      <div className="min-w-0">
        <p className="truncate text-[0.5625rem] uppercase tracking-[0.06em] text-[var(--text-subtle)]">{label}</p>
        <p className="truncate text-[0.9375rem] font-bold tabular-nums text-[var(--text)]">{value}</p>
      </div>
    </div>
  );
}

function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-4 py-10 text-center">
      <CalendarDays className="mx-auto size-7 text-[var(--text-subtle)]" aria-hidden />
      <p className="mt-2 text-[0.8125rem] font-bold text-[var(--text)]">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">{body}</p>
    </div>
  );
}

function NewPlanCard({
  courses, courseId, value, onChange, onCancel, onCreated, onError,
}: {
  courses: Course[];
  courseId: string;
  value: { titleBn: string; durationDays: number; startDate: string; level: RoutinePlan["level"] };
  onChange: (next: typeof value) => void;
  onCancel: () => void;
  onCreated: (id: string) => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const course = courses.find((item) => item.id === courseId);

  async function submit() {
    setBusy(true);
    const response = await fetch("/api/admin/routine-plans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        courseId,
        titleBn: value.titleBn,
        durationDays: value.durationDays,
        startDate: value.startDate || null,
        level: value.level,
      }),
    });
    const body = await response.json();
    setBusy(false);
    if (!response.ok) {
      onError(body.error ?? "প্ল্যান তৈরি হয়নি।");
      return;
    }
    onCreated(body.plan.id as string);
  }

  return (
    <div className="jh-card space-y-2 border-violet-200 p-3 dark:border-violet-500/30">
      <p className="text-[0.6875rem] font-bold text-[var(--text)]">
        নতুন প্ল্যান · {course?.title_bn ?? "কোর্স"}
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="block sm:col-span-2">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">প্ল্যানের নাম</span>
          <Input
            value={value.titleBn}
            onChange={(event) => onChange({ ...value, titleBn: event.target.value })}
            placeholder="যেমন: বিসিএস প্রিলি — ৯০ দিনের রুটিন"
            className="h-9 text-[0.75rem]"
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">মোট দিন</span>
          <Input
            type="number"
            min={1}
            max={400}
            value={value.durationDays}
            onChange={(event) => onChange({ ...value, durationDays: Number(event.target.value) || 1 })}
            className="h-9 text-[0.75rem]"
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">শুরুর তারিখ</span>
          <Input
            type="date"
            value={value.startDate}
            onChange={(event) => onChange({ ...value, startDate: event.target.value })}
            className="h-9 text-[0.75rem]"
          />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">লেভেল</span>
          <select
            value={value.level}
            onChange={(event) => onChange({ ...value, level: event.target.value as RoutinePlan["level"] })}
            className="jh-input h-9 text-[0.75rem]"
          >
            {Object.entries(LEVEL_LABELS).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
        </label>
        <div className="flex items-end gap-1.5">
          <Button size="sm" loading={busy} onClick={submit} disabled={value.titleBn.trim().length < 2}>
            <Plus className="size-3.5" aria-hidden /> তৈরি করুন
          </Button>
          <Button size="sm" variant="ghost" onClick={onCancel}>বাতিল</Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function OverviewTab({
  payload, activePlan, stats, blockers, onSelectPlan, onAction,
}: {
  payload: Payload | null;
  activePlan: RoutinePlan | null;
  stats: ReturnType<typeof planStats>;
  blockers: string[];
  onSelectPlan: (key: string) => void;
  onAction: (id: string, action: "publish" | "unpublish" | "archive" | "restore" | "duplicate" | "delete") => Promise<void>;
}) {
  if (!payload) return null;
  return (
    <div className="grid gap-3 lg:grid-cols-[1.6fr_1fr]">
      <div className="jh-card p-0">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2">
          <p className="text-[0.75rem] font-bold text-[var(--text)]">পনি্ন এই কোর্সের প্ল্যানসমূহ</p>
          <Badge tone="neutral">{formatNumber(payload.plans.length)}টি</Badge>
        </div>
        {payload.plans.length === 0 ? (
          <p className="px-3 py-6 text-center text-[0.6875rem] text-[var(--text-muted)]">
            এই কোর্সে এখনো কোনো প্ল্যান নেই — “নতুন প্ল্যান তৈরি” দিয়ে শুরু করুন।
          </p>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {payload.plans.map((plan) => (
              <li key={plan.id} className="flex flex-wrap items-center gap-1.5 px-3 py-2">
                <button type="button" onClick={() => onSelectPlan(plan.id)} className="min-w-0 flex-1 text-left">
                  <p className="truncate text-[0.75rem] font-semibold text-[var(--text)]">{plan.title_bn}</p>
                  <p className="text-[0.5625rem] text-[var(--text-subtle)]">
                    {formatNumber(plan.duration_days)} দিন · {LEVEL_LABELS[plan.level]} ·{" "}
                    {plan.start_date ? formatDate(`${plan.start_date}T12:00:00`) : "তারিখ নেই"}
                  </p>
                </button>
                <Badge tone={STATUS_TONE[plan.status]} dot>{PLAN_STATUS_LABELS[plan.status]}</Badge>
                <div className="flex items-center gap-0.5">
                  {plan.status !== "published" ? (
                    <Button size="sm" variant="ghost" title="প্রকাশ" onClick={() => void onAction(plan.id, "publish")}>
                      <Eye className="size-3.5" aria-hidden />
                    </Button>
                  ) : (
                    <Button size="sm" variant="ghost" title="প্রকাশ বাতিল" onClick={() => void onAction(plan.id, "unpublish")}>
                      <EyeOff className="size-3.5" aria-hidden />
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" title="কপি" onClick={() => void onAction(plan.id, "duplicate")}>
                    <Copy className="size-3.5" aria-hidden />
                  </Button>
                  <Button size="sm" variant="ghost" title="আর্কাইভ" onClick={() => void onAction(plan.id, "archive")}>
                    <Archive className="size-3.5" aria-hidden />
                  </Button>
                  <Button size="sm" variant="ghost" title="মুছুন" onClick={() => void onAction(plan.id, "delete")}>
                    <Trash2 className="size-3.5 text-red-600" aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-2">
        <div className="jh-card p-3">
          <p className="text-[0.75rem] font-bold text-[var(--text)]">প্ল্যান সারসংক্ষেপ</p>
          {!activePlan ? (
            <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">পরিসংখ্যান দেখতে একটি প্ল্যান নির্বাচন করুন।</p>
          ) : (
            <dl className="mt-1.5 space-y-1 text-[0.6875rem]">
              {[
                ["প্ল্যান", activePlan.title_bn],
                ["মোট দিন (ঘোষিত)", formatNumber(activePlan.duration_days)],
                ["দিন আছে (বাস্তব)", formatNumber(stats.dayCount)],
                ["প্রথম দিন", stats.firstDate ?? "—"],
                ["শেষ দিন", stats.lastDate ?? "—"],
                ["দৈনিক গড় সময়", stats.dayCount ? formatMinutes(Math.round(stats.totalMinutes / stats.dayCount)) : "—"],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-2">
                  <dt className="text-[var(--text-muted)]">{label}</dt>
                  <dd className="truncate font-semibold text-[var(--text)]">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {activePlan && stats.durationGap !== null && stats.durationGap !== 0 ? (
            <p className="mt-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-[0.5625rem] font-medium text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
              ঘোষিত {formatNumber(activePlan.duration_days)} দিনের বিপরীতে {formatNumber(stats.dayCount)} দিনের সেশন আছে —
              পার্থক্য {formatNumber(Math.abs(stats.durationGap))} দিন।
            </p>
          ) : null}
        </div>

        {activePlan ? (
          <div className="jh-card p-3">
            <p className="text-[0.75rem] font-bold text-[var(--text)]">প্রকাশের প্রস্তুতি</p>
            {blockers.length === 0 ? (
              <p className="mt-1 flex items-start gap-1 text-[0.6875rem] font-medium text-mint-700 dark:text-mint-400">
                <CheckCircle2 className="mt-0.5 size-3 shrink-0" aria-hidden /> সব যাচাই পাস — প্রকাশ করা যাবে।
              </p>
            ) : (
              <ul className="mt-1 space-y-1">
                {blockers.map((blocker) => (
                  <li key={blocker} className="flex items-start gap-1 text-[0.625rem] leading-relaxed text-amber-700 dark:text-amber-300">
                    <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden /> {blocker}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        <div className="jh-card p-3">
          <p className="flex items-center gap-1 text-[0.75rem] font-bold text-[var(--text)]">
            <Users className="size-3.5" aria-hidden /> শিক্ষার্থী-ভিউ
          </p>
          <p className="mt-1 text-[0.625rem] leading-relaxed text-[var(--text-muted)]">
            শুধু <strong>প্রকাশিত</strong> প্ল্যানের প্রকাশিত সেশন শিক্ষার্থী ড্যাশবোর্ডে যায়। ড্রাফট প্ল্যান
            প্রকাশ না করা পর্যন্ত অদৃশ্য থাকে — এটি ডেটাবেস-স্তরের RLS দিয়েও বাধ্যতামূলক।
          </p>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function DaysTab({
  plan, days, subjects, onChanged, onError, onNotice,
}: {
  plan: RoutinePlan;
  days: PlanDay[];
  subjects: { id: string; title_bn: string }[];
  onChanged: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [expanded, setExpanded] = React.useState<string | null>(days[0]?.date ?? null);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const [editing, setEditing] = React.useState<PlanSession | null>(null);
  const [adding, setAdding] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<"desktop" | "mobile" | null>(null);

  const filtered = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return days;
    return days.filter(
      (day) =>
        day.date.includes(needle)
        || String(day.dayNumber ?? "").includes(needle)
        || day.sessions.some((session) =>
          [session.title_bn, session.subject_title_bn, session.topic_title_bn, session.slot_label]
            .filter(Boolean)
            .some((value) => (value as string).toLowerCase().includes(needle)),
        ),
    );
  }, [days, query]);

  async function bulk(op: "publish" | "archive" | "draft" | "delete" | "shift_dates", dayOffset?: number) {
    if (selected.size === 0) return;
    if (op === "delete" && !window.confirm(`${selected.size}টি সেশন মুছে ফেলবেন? এটি ফেরানো যাবে না।`)) return;
    setBusy(true);
    const response = await fetch("/api/admin/routine-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "bulk", planId: plan.id, ids: [...selected], op, dayOffset }),
    });
    const body = await response.json();
    setBusy(false);
    if (!response.ok) {
      onError(body.error ?? "বাল্ক কাজ ব্যর্থ হয়েছে।");
      return;
    }
    onNotice(`${formatNumber(body.affected ?? 0)}টি সেশনে কাজটি হয়েছে।`);
    setSelected(new Set());
    onChanged();
  }

  async function removeSession(id: string) {
    if (!window.confirm("এই সেশনটি মুছে ফেলবেন?")) return;
    const response = await fetch("/api/admin/routine-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete", id }),
    });
    const body = await response.json();
    if (!response.ok) {
      onError(body.error ?? "সেশন মুছতে সমস্যা হয়েছে।");
      return;
    }
    onChanged();
  }

  async function copyDay(fromDate: string) {
    const toDate = window.prompt("কোন তারিখে কপি করবেন? (YYYY-MM-DD)");
    if (!toDate || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) return;
    const response = await fetch("/api/admin/routine-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "copy_day", planId: plan.id, fromDate, toDate }),
    });
    const body = await response.json();
    if (!response.ok) {
      onError(body.error ?? "দিন কপি করা যায়নি।");
      return;
    }
    onNotice(`${formatNumber(body.copied ?? 0)}টি সেশন কপি হয়েছে (ড্রাফট)।`);
    onChanged();
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-subtle)]" aria-hidden />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="দিন, তারিখ, বিষয় বা টপিক দিয়ে খুঁজুন…"
            className="h-9 pl-8 text-[0.75rem]"
          />
        </div>
        <Button size="sm" variant="secondary" onClick={() => setPreview(preview ? null : "desktop")}>
          <Eye className="size-3.5" aria-hidden /> শিক্ষার্থী প্রিভিউ
        </Button>
      </div>

      {selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50/60 px-2.5 py-1.5 dark:border-violet-500/30 dark:bg-violet-500/10">
          <span className="text-[0.6875rem] font-semibold text-violet-800 dark:text-violet-200">
            {formatNumber(selected.size)}টি নির্বাচিত
          </span>
          <Button size="sm" variant="ghost" loading={busy} onClick={() => void bulk("publish")}>প্রকাশ</Button>
          <Button size="sm" variant="ghost" loading={busy} onClick={() => void bulk("draft")}>ড্রাফট</Button>
          <Button size="sm" variant="ghost" loading={busy} onClick={() => void bulk("archive")}>আর্কাইভ</Button>
          <Button
            size="sm"
            variant="ghost"
            loading={busy}
            onClick={() => {
              const value = window.prompt("কত দিন সরাবেন? (যেমন 1 বা -1)");
              const offset = Number(value);
              if (!Number.isInteger(offset) || offset === 0) return;
              void bulk("shift_dates", offset);
            }}
          >
            তারিখ সরান
          </Button>
          <Button size="sm" variant="ghost" loading={busy} onClick={() => void bulk("delete")}>
            <Trash2 className="size-3.5 text-red-600" aria-hidden /> মুছুন
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>বাতিল</Button>
        </div>
      ) : null}

      {preview ? (
        <StudentPreview plan={plan} days={days} mode={preview} onMode={setPreview} onClose={() => setPreview(null)} />
      ) : null}

      {filtered.length === 0 ? (
        <EmptyState
          title="এই প্ল্যানে এখনো কোনো দিন নেই"
          body="CSV ইমপোর্ট ট্যাব থেকে দিন যোগ করুন, অথবা নিচের “দিন যোগ করুন” দিয়ে হাতে একটি দিন তৈরি করুন।"
        />
      ) : null}

      <div className="space-y-1.5">
        {filtered.slice(0, 200).map((day) => {
          const open = expanded === day.date;
          return (
            <div key={day.date} className="jh-card overflow-hidden p-0">
              <button
                type="button"
                onClick={() => setExpanded(open ? null : day.date)}
                className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-[var(--surface-muted)]"
              >
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet-600 text-[0.625rem] font-bold text-white">
                  {day.dayNumber ? formatNumber(day.dayNumber) : "—"}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[0.75rem] font-semibold text-[var(--text)]">
                    দিন {day.dayNumber ? formatNumber(day.dayNumber) : "?"} · {formatDate(`${day.date}T12:00:00`)}
                  </p>
                  <p className="text-[0.5625rem] text-[var(--text-subtle)]">
                    {formatNumber(day.sessions.length)} সেশন · {formatMinutes(day.totalMinutes)}
                  </p>
                </div>
                <ChevronRight className={cn("size-3.5 text-[var(--text-subtle)] transition-transform", open && "rotate-90")} aria-hidden />
              </button>

              {open ? (
                <div className="border-t border-[var(--border)]">
                  <ul className="divide-y divide-[var(--border)]">
                    {day.sessions.map((session, index) => {
                      const priority = priorityFromSlot(session.slot_label);
                      return (
                        <li key={session.id} className="flex flex-wrap items-center gap-1.5 px-3 py-1.5">
                          <input
                            type="checkbox"
                            checked={selected.has(session.id)}
                            onChange={(event) => {
                              const next = new Set(selected);
                              if (event.target.checked) next.add(session.id);
                              else next.delete(session.id);
                              setSelected(next);
                            }}
                            aria-label="সেশন নির্বাচন"
                          />
                          <span className="w-4 text-[0.625rem] tabular-nums text-[var(--text-subtle)]">{formatNumber(index + 1)}</span>
                          {priority ? <Badge tone="brand">{priority}</Badge> : null}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[0.6875rem] font-semibold text-[var(--text)]">
                              {session.subject_title_bn ?? "বিষয়বিহীন"}
                              {session.topic_title_bn ? ` → ${session.topic_title_bn}` : ""}
                            </p>
                            <p className="truncate text-[0.5625rem] text-[var(--text-subtle)]">
                              {session.title_bn} · {session.slot_label ?? "স্লট নেই"}
                              {session.subtopic_title_bn ? ` · ${session.subtopic_title_bn}` : ""}
                            </p>
                          </div>
                          <span className="text-[0.625rem] tabular-nums text-[var(--text-muted)]">{formatMinutes(session.minutes)}</span>
                          <Badge tone={session.status === "published" ? "success" : session.status === "draft" ? "warning" : "neutral"}>
                            {session.status === "published" ? "প্রকাশিত" : session.status === "draft" ? "ড্রাফট" : "আর্কাইভড"}
                          </Badge>
                          <div className="flex items-center gap-0.5">
                            <Button size="sm" variant="ghost" onClick={() => setEditing(session)} title="সম্পাদনা">
                              <Pencil className="size-3" aria-hidden />
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => void removeSession(session.id)} title="মুছুন">
                              <Trash2 className="size-3 text-red-600" aria-hidden />
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center gap-1.5 px-3 py-1.5">
                    <Button size="sm" variant="ghost" onClick={() => setAdding(day.date)}>
                      <Plus className="size-3.5" aria-hidden /> সেশন যোগ করুন
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void copyDay(day.date)}>
                      <Copy className="size-3.5" aria-hidden /> দিন কপি করুন
                    </Button>
                    <span className="ml-auto text-[0.5625rem] font-semibold text-[var(--text-subtle)]">
                      দিনের মোট: {formatMinutes(day.totalMinutes)}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {adding || editing ? (
        <SessionDialog
          plan={plan}
          subjects={subjects}
          date={editing?.routine_date ?? adding ?? plan.start_date ?? ""}
          session={editing}
          onClose={() => {
            setEditing(null);
            setAdding(null);
          }}
          onSaved={() => {
            setEditing(null);
            setAdding(null);
            onChanged();
          }}
          onError={onError}
        />
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------

function StudentPreview({
  plan, days, mode, onMode, onClose,
}: {
  plan: RoutinePlan;
  days: PlanDay[];
  mode: "desktop" | "mobile";
  onMode: (mode: "desktop" | "mobile") => void;
  onClose: () => void;
}) {
  const [index, setIndex] = React.useState(0);
  const day = days[index];
  // The preview must tell the truth: a draft plan is invisible to students, and
  // showing it as if it were live would be a lie the admin acts on.
  const live = plan.status === "published";

  return (
    <div className="jh-card p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <p className="flex-1 text-[0.75rem] font-bold text-[var(--text)]">শিক্ষার্থী প্রিভিউ</p>
        <div className="flex items-center gap-0.5 rounded-lg border border-[var(--border)] p-0.5">
          <button type="button" onClick={() => onMode("desktop")} className={cn("rounded px-2 py-1 text-[0.625rem] font-semibold", mode === "desktop" ? "bg-violet-600 text-white" : "text-[var(--text-muted)]")}>
            ডেস্কটপ
          </button>
          <button type="button" onClick={() => onMode("mobile")} className={cn("rounded px-2 py-1 text-[0.625rem] font-semibold", mode === "mobile" ? "bg-violet-600 text-white" : "text-[var(--text-muted)]")}>
            মোবাইল
          </button>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}><X className="size-3.5" aria-hidden /></Button>
      </div>

      {!live ? (
        <p className="mt-1.5 flex items-start gap-1 rounded-md bg-amber-50 px-2 py-1.5 text-[0.625rem] font-medium text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
          <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
          এই প্ল্যান <strong>ড্রাফট</strong> — শিক্ষার্থীরা এখনই এটা দেখবে না। এটা শুধু চেহারা দেখার প্রিভিউ।
        </p>
      ) : null}

      <div className={cn("mx-auto mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-2", mode === "mobile" ? "max-w-[22rem]" : "w-full")}>
        <div className="rounded-lg bg-[var(--surface)] p-2.5">
          <p className="text-[0.625rem] font-bold text-violet-700 dark:text-violet-300">{plan.title_bn}</p>
          {plan.description_bn ? <p className="mt-0.5 text-[0.5625rem] text-[var(--text-muted)]">{plan.description_bn}</p> : null}
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <Button size="sm" variant="ghost" onClick={() => setIndex(Math.max(0, index - 1))} disabled={index === 0}>
              <ChevronLeft className="size-3.5" aria-hidden /> পূর্ববর্তী
            </Button>
            <span className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">
              দিন {day ? formatNumber(index + 1) : 0} / {formatNumber(days.length)}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setIndex(Math.min(days.length - 1, index + 1))} disabled={index >= days.length - 1}>
              পরবর্তী <ChevronRight className="size-3.5" aria-hidden />
            </Button>
          </div>
          {day ? (
            <div className="mt-1 space-y-1">
              <p className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">
                {formatDate(`${day.date}T12:00:00`)} · {formatMinutes(day.totalMinutes)}
              </p>
              {day.sessions.map((session) => (
                <div key={session.id} className="rounded-md border border-[var(--border)] px-2 py-1">
                  <p className="text-[0.625rem] font-semibold text-[var(--text)]">
                    {session.subject_title_bn ?? session.title_bn}
                  </p>
                  <p className="text-[0.5625rem] text-[var(--text-muted)]">
                    {session.topic_title_bn ?? session.title_bn}
                    {session.subtopic_title_bn ? ` → ${session.subtopic_title_bn}` : ""}
                  </p>
                  <p className="text-[0.5rem] text-[var(--text-subtle)]">
                    {session.slot_label ?? ""} · {formatMinutes(session.minutes)}
                  </p>
                </div>
              ))}
            </div>
          ) : (
            <p className="py-4 text-center text-[0.625rem] text-[var(--text-muted)]">কোনো দিন নেই।</p>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function SessionDialog({
  plan, subjects, date, session, onClose, onSaved, onError,
}: {
  plan: RoutinePlan;
  subjects: { id: string; title_bn: string }[];
  date: string;
  session: PlanSession | null;
  onClose: () => void;
  onSaved: () => void;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [subjectsLoaded, setSubjectsLoaded] = React.useState(subjects);
  const [form, setForm] = React.useState({
    routineDate: session?.routine_date ?? date,
    subjectId: session?.subject_id ?? "",
    titleBn: session?.title_bn ?? "",
    slotLabel: session?.slot_label ?? "",
    minutes: session?.minutes ?? 45,
    taskKind: (session?.task_kind ?? "study") as "study" | "practice" | "revision" | "exam" | "rest",
    focusNoteBn: session?.focus_note_bn ?? "",
  });

  React.useEffect(() => setSubjectsLoaded(subjects), [subjects]);

  async function submit() {
    setBusy(true);
    const payload = {
      routineDate: form.routineDate,
      titleBn: form.titleBn,
      slotLabel: form.slotLabel,
      subjectId: form.subjectId || null,
      minutes: form.minutes,
      taskKind: form.taskKind,
      focusNoteBn: form.focusNoteBn,
    };
    const response = await fetch("/api/admin/routine-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        session
          ? { action: "update", id: session.id, session: payload }
          : { action: "create", planId: plan.id, session: payload },
      ),
    });
    const body = await response.json();
    setBusy(false);
    if (!response.ok) {
      onError(body.error ?? "সংরক্ষণ হয়নি।");
      return;
    }
    onSaved();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center" role="dialog" aria-modal>
      <div className="w-full max-w-lg rounded-xl bg-[var(--surface)] p-3 shadow-xl">
        <div className="flex items-center justify-between">
          <p className="text-[0.8125rem] font-bold text-[var(--text)]">{session ? "সেশন সম্পাদনা" : "নতুন সেশন"}</p>
          <Button size="sm" variant="ghost" onClick={onClose}><X className="size-3.5" aria-hidden /></Button>
        </div>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">তারিখ</span>
            <Input type="date" value={form.routineDate} onChange={(event) => setForm({ ...form, routineDate: event.target.value })} className="h-9 text-[0.75rem]" />
          </label>
          <label className="block">
            <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">স্লট লেবেল (P1/P2/P3/P4)</span>
            <Input value={form.slotLabel} onChange={(event) => setForm({ ...form, slotLabel: event.target.value })} placeholder="P1 Main · ২ ঘণ্টা" className="h-9 text-[0.75rem]" />
          </label>
          <label className="block">
            <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">বিষয়</span>
            <select value={form.subjectId} onChange={(event) => setForm({ ...form, subjectId: event.target.value })} className="jh-input h-9 text-[0.75rem]">
              <option value="">— বিষয়বিহীন কার্যক্রম —</option>
              {subjectsLoaded.map((subject) => (
                <option key={subject.id} value={subject.id}>{subject.title_bn}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">সময় (মিনিট)</span>
            <Input type="number" min={5} max={480} value={form.minutes} onChange={(event) => setForm({ ...form, minutes: Number(event.target.value) || 45 })} className="h-9 text-[0.75rem]" />
          </label>
          <label className="block sm:col-span-2">
            <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">শিরোনাম</span>
            <Input value={form.titleBn} onChange={(event) => setForm({ ...form, titleBn: event.target.value })} placeholder="দিন ১ · P1 Main — বাংলা ব্যাকরণ" className="h-9 text-[0.75rem]" />
          </label>
          <label className="block">
            <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">ধরন</span>
            <select value={form.taskKind} onChange={(event) => setForm({ ...form, taskKind: event.target.value as typeof form.taskKind })} className="jh-input h-9 text-[0.75rem]">
              <option value="study">পড়া</option>
              <option value="practice">প্র্যাকটিস</option>
              <option value="revision">রিভিশন</option>
              <option value="exam">পরীক্ষা</option>
              <option value="rest">বিশ্রাম</option>
            </select>
          </label>
          <label className="block sm:col-span-2">
            <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">নির্দেশনা</span>
            <Textarea value={form.focusNoteBn} onChange={(event) => setForm({ ...form, focusNoteBn: event.target.value })} rows={2} className="text-[0.75rem]" />
          </label>
        </div>
        <div className="mt-2 flex justify-end gap-1.5">
          <Button size="sm" variant="ghost" onClick={onClose}>বাতিল</Button>
          <Button size="sm" loading={busy} onClick={submit} disabled={form.titleBn.trim().length < 2}>
            সংরক্ষণ
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

type Batch = {
  id: string;
  file_name: string;
  mode: string;
  status: string;
  total_rows: number;
  imported_rows: number;
  rejected_rows: number;
  skipped_rows: number;
  created_at: string;
  admin_name: string;
  plan_title: string;
  errors: { row: number; field: string; message: string }[];
};

function HistoryTab({ courseId }: { courseId: string }) {
  const [batches, setBatches] = React.useState<Batch[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [openId, setOpenId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      const response = await fetch(`/api/admin/routine-plans/history?courseId=${courseId}`, { cache: "no-store" });
      const body = await response.json();
      if (cancelled) return;
      setBatches(body.batches ?? []);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-6 text-[0.75rem] text-[var(--text-muted)]">
        <Loader2 className="size-4 animate-spin" aria-hidden /> ইতিহাস লোড হচ্ছে…
      </div>
    );
  }
  if (batches.length === 0) {
    return <EmptyState title="এখনো কোনো ইমপোর্ট হয়নি" body="CSV ইমপোর্ট ট্যাব থেকে প্রথম ইমপোর্ট করলে এখানে তার রেকর্ড দেখা যাবে।" />;
  }

  return (
    <div className="jh-card overflow-x-auto p-0">
      <table className="w-full min-w-[46rem] text-[0.6875rem]">
        <thead className="border-b border-[var(--border)] bg-[var(--surface-muted)] text-[0.5625rem] uppercase tracking-[0.05em] text-[var(--text-subtle)]">
          <tr>
            {["ফাইল", "প্ল্যান", "মোড", "তারিখ", "মোট", "সফল", "বাতিল", "অ্যাডমিন", "স্ট্যাটাস"].map((head) => (
              <th key={head} className="px-2 py-1.5 text-left font-semibold">{head}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {batches.map((batch) => (
            <React.Fragment key={batch.id}>
              <tr className="cursor-pointer hover:bg-[var(--surface-muted)]" onClick={() => setOpenId(openId === batch.id ? null : batch.id)}>
                <td className="max-w-40 truncate px-2 py-1.5 font-medium text-[var(--text)]">{batch.file_name}</td>
                <td className="max-w-32 truncate px-2 py-1.5 text-[var(--text-muted)]">{batch.plan_title}</td>
                <td className="px-2 py-1.5 text-[var(--text-muted)]">{MODE_LABELS[batch.mode] ?? batch.mode}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-[var(--text-muted)]">{formatDate(batch.created_at)}</td>
                <td className="px-2 py-1.5 tabular-nums">{formatNumber(batch.total_rows)}</td>
                <td className="px-2 py-1.5 tabular-nums text-mint-700 dark:text-mint-400">{formatNumber(batch.imported_rows)}</td>
                <td className="px-2 py-1.5 tabular-nums text-red-600 dark:text-red-400">{formatNumber(batch.rejected_rows)}</td>
                <td className="px-2 py-1.5 text-[var(--text-muted)]">{batch.admin_name}</td>
                <td className="px-2 py-1.5">
                  <Badge tone={batch.status === "completed" ? "success" : batch.status === "failed" ? "danger" : "warning"}>
                    {batch.status === "completed" ? "সম্পন্ন" : batch.status === "failed" ? "ব্যর্থ" : "চলছে"}
                  </Badge>
                </td>
              </tr>
              {openId === batch.id && Array.isArray(batch.errors) && batch.errors.length > 0 ? (
                <tr>
                  <td colSpan={9} className="bg-[var(--surface-muted)] px-2 py-1.5">
                    <p className="text-[0.5625rem] font-semibold text-[var(--text-subtle)]">বাতিল হওয়া সারি</p>
                    <ul className="mt-0.5 space-y-0.5">
                      {batch.errors.slice(0, 30).map((item, index) => (
                        <li key={index} className="text-[0.5625rem] text-red-700 dark:text-red-300">
                          সারি {formatNumber(item.row)} · {item.field}: {item.message}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ) : null}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------

function SettingsTab({
  plan, onSaved, onError, onNotice,
}: {
  plan: RoutinePlan;
  onSaved: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const [busy, setBusy] = React.useState(false);
  const [form, setForm] = React.useState({
    titleBn: plan.title_bn,
    descriptionBn: plan.description_bn ?? "",
    durationDays: plan.duration_days,
    startDate: plan.start_date ?? "",
    endDate: plan.end_date ?? "",
    targetBn: plan.target_bn ?? "",
    level: plan.level,
  });

  React.useEffect(() => {
    setForm({
      titleBn: plan.title_bn,
      descriptionBn: plan.description_bn ?? "",
      durationDays: plan.duration_days,
      startDate: plan.start_date ?? "",
      endDate: plan.end_date ?? "",
      targetBn: plan.target_bn ?? "",
      level: plan.level,
    });
  }, [plan]);

  async function save() {
    setBusy(true);
    const response = await fetch("/api/admin/routine-plans", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: plan.id,
        action: "update",
        titleBn: form.titleBn,
        descriptionBn: form.descriptionBn,
        durationDays: form.durationDays,
        startDate: form.startDate || null,
        endDate: form.endDate || null,
        targetBn: form.targetBn,
        level: form.level,
      }),
    });
    const body = await response.json();
    setBusy(false);
    if (!response.ok) {
      onError(body.error ?? "সংরক্ষণ হয়নি।");
      return;
    }
    onNotice("প্ল্যান সেটিংস সংরক্ষিত হয়েছে।");
    onSaved();
  }

  return (
    <div className="jh-card max-w-3xl space-y-2 p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block sm:col-span-2">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">প্ল্যানের নাম</span>
          <Input value={form.titleBn} onChange={(event) => setForm({ ...form, titleBn: event.target.value })} className="h-9 text-[0.75rem]" />
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">বর্ণনা</span>
          <Textarea rows={2} value={form.descriptionBn} onChange={(event) => setForm({ ...form, descriptionBn: event.target.value })} className="text-[0.75rem]" />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">মোট দিন</span>
          <Input type="number" min={1} max={400} value={form.durationDays} onChange={(event) => setForm({ ...form, durationDays: Number(event.target.value) || 1 })} className="h-9 text-[0.75rem]" />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">লেভেল</span>
          <select value={form.level} onChange={(event) => setForm({ ...form, level: event.target.value as RoutinePlan["level"] })} className="jh-input h-9 text-[0.75rem]">
            {Object.entries(LEVEL_LABELS).map(([key, label]) => (<option key={key} value={key}>{label}</option>))}
          </select>
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">শুরুর তারিখ</span>
          <Input type="date" value={form.startDate} onChange={(event) => setForm({ ...form, startDate: event.target.value })} className="h-9 text-[0.75rem]" />
        </label>
        <label className="block">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">শেষ তারিখ</span>
          <Input type="date" value={form.endDate} onChange={(event) => setForm({ ...form, endDate: event.target.value })} className="h-9 text-[0.75rem]" />
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-0.5 block text-[0.5625rem] text-[var(--text-subtle)]">কাদের জন্য</span>
          <Input value={form.targetBn} onChange={(event) => setForm({ ...form, targetBn: event.target.value })} className="h-9 text-[0.75rem]" />
        </label>
      </div>
      <div className="flex justify-end">
        <Button size="sm" loading={busy} onClick={save} disabled={form.titleBn.trim().length < 2}>সংরক্ষণ করুন</Button>
      </div>
    </div>
  );
}
