"use client";

import * as React from "react";
import {
  AlertTriangle, ArrowUpRight, CalendarClock, CheckCheck, CircleSlash, Copy, Eye, FileText, Filter,
  Layers, ListChecks, Pencil, Play, Plus, Radio, RefreshCcw, Search, Settings2, ShieldCheck,
  Trash2, Trophy, Users, Square, CheckSquare, PencilLine, Send,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonLink } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatDate, formatDateTime, formatNumber } from "@/lib/format";
import { LIVE_EXAM_OPENS_AT } from "@/lib/exams/window";
import { Dialog, Kpi, Notice, StatusPill, SyncPill } from "@/components/admin/exam-ui";
import { CourseSelector, useCoursePlan, type CourseOption } from "@/components/admin/course-context";
import {
  DISPLAY_STATUS_LABELS, configIssues, type DisplayExamStatus,
} from "@/lib/exams/status";
import {
  deriveTotalMarks, editability, publishableIds, selectionState, summarizeBulk, toggleAll, toggleOne,
} from "@/lib/exams/registry";

export type ExamRow = {
  id: string;
  title_bn: string;
  starts_at: string;
  ends_at: string;
  result_release_at: string;
  duration_minutes: number;
  question_count: number;
  total_marks: number;
  positive_marks: number;
  negative_marks: number;
  status: string;
  display_status: DisplayExamStatus;
  sync_status: string;
  config_version: number;
  source: "routine" | "independent";
  plan_id: string | null;
  plan_title: string | null;
  routine_day: string | null;
  day_number: number | null;
  attempts: number;
  submitted: number;
  average_score: number | null;
  has_attempts: boolean;
};

export type PlanOption = { id: string; title_bn: string; status: string; start_date: string | null; duration_days: number };
export type TemplateRow = {
  id: string;
  course_id: string | null;
  name_bn: string;
  exam_kind: string;
  question_count: number;
  pyq_count: number;
  practice_count: number;
  duration_minutes: number;
  total_marks: number;
  negative_marks: number;
  default_start_time: string;
  is_active: boolean;
};

type Payload = {
  exams: ExamRow[];
  allExams: number;
  plans: PlanOption[];
  templates: TemplateRow[];
  stats: Record<string, number> | null;
};

const EMPTY: Payload = { exams: [], allExams: 0, plans: [], templates: [], stats: null };

const STATUS_ORDER: DisplayExamStatus[] = [
  "draft", "scheduled", "live", "completed", "result_pending", "result_published", "cancelled", "archived",
];

type Tab = "registry" | "templates" | "create";

/** The editable fields of one exam, as the dialog holds them. */
type EditorState = {
  exam: ExamRow;
  titleBn: string;
  date: string;
  time: string;
  durationMinutes: number;
  questionCount: number;
  positiveMarks: number;
  negativeMarks: number;
};

export function ExamManager({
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
  const [tab, setTab] = React.useState<Tab>("registry");
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const [statusFilter, setStatusFilter] = React.useState<"all" | DisplayExamStatus>("all");
  const [sourceFilter, setSourceFilter] = React.useState<"all" | "routine" | "independent">("all");
  const [planFilter, setPlanFilter] = React.useState<string>("all");
  const [query, setQuery] = React.useState("");

  const [detail, setDetail] = React.useState<ExamRow | null>(null);
  const [confirm, setConfirm] = React.useState<
    { kind: "cancel" | "archive" | "delete" | "complete" | "restore"; exam: ExamRow } | null
  >(null);
  const [reschedule, setReschedule] = React.useState<{ exam: ExamRow; date: string; time: string } | null>(null);
  /** Multi-select for "সব একসাথে প্রকাশ". Ids, not rows, so a reload cannot
   *  leave a stale selection pointing at an exam that changed. */
  const [selected, setSelected] = React.useState<Set<string>>(() => new Set());
  const [bulkOpen, setBulkOpen] = React.useState(false);
  const [editor, setEditor] = React.useState<EditorState | null>(null);

  const load = React.useCallback(
    async (courseId: string) => {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(`/api/admin/live-exams?courseId=${encodeURIComponent(courseId)}`, {
          cache: "no-store",
        });
        const data = (await response.json()) as Payload & { error?: string };
        if (!response.ok) throw new Error(data.error ?? "পরীক্ষার তালিকা লোড করা যায়নি।");
        setPayload({
          exams: data.exams ?? [],
          allExams: data.allExams ?? 0,
          plans: data.plans ?? [],
          templates: data.templates ?? [],
          stats: data.stats ?? null,
        });
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "লোড করা যায়নি।");
        setPayload(EMPTY);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  React.useEffect(() => {
    void load(course.courseId);
  }, [course.courseId, load]);

  // Reset the filters that are scoped to a course, so a stale plan filter can
  // never make the new course look empty.
  React.useEffect(() => {
    setPlanFilter("all");
    setDetail(null);
    setStatusFilter("all");
    setSourceFilter("all");
    setSelected(new Set());
  }, [course.courseId]);

  const visible = React.useMemo(
    () =>
      payload.exams.filter((exam) => {
        if (statusFilter !== "all" && exam.display_status !== statusFilter) return false;
        if (sourceFilter !== "all" && exam.source !== sourceFilter) return false;
        if (planFilter !== "all" && exam.plan_id !== planFilter) return false;
        if (query && !exam.title_bn.toLowerCase().includes(query.trim().toLowerCase())) return false;
        return true;
      }),
    [payload.exams, statusFilter, sourceFilter, planFilter, query],
  );

  const stats = payload.stats ?? {};

  async function act(
    action: "publish" | "cancel" | "complete" | "archive" | "restore" | "duplicate" | "delete",
    exam: ExamRow,
  ) {
    setBusy(true);
    setError(null);
    try {
      // Deletion is a different verb, and deliberately a different route
      // branch so the "only un-attempted exams" rule is enforced server-side.
      const response = await fetch("/api/admin/live-exams", {
        method: action === "delete" ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id: exam.id }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "কাজটি সম্পন্ন হয়নি।");
      const labels: Record<string, string> = {
        publish: "প্রকাশ করা হয়েছে",
        cancel: "বাতিল করা হয়েছে",
        complete: "সম্পন্ন হিসেবে চিহ্নিত",
        archive: "আর্কাইভ করা হয়েছে",
        restore: "পুনরুদ্ধার করা হয়েছে",
        duplicate: "কপি তৈরি হয়েছে (আগামীকাল একই সময়ে, ড্রাফট)",
        delete: "স্থায়ীভাবে মুছে ফেলা হয়েছে",
      };
      setNotice(`${exam.title_bn} — ${labels[action]}`);
      setConfirm(null);
      setDetail(null);
      await load(course.courseId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "কাজটি সম্পন্ন হয়নি।");
    } finally {
      setBusy(false);
    }
  }

  async function doReschedule() {
    if (!reschedule) return;
    setBusy(true);
    setError(null);
    try {
      const startsAt = `${reschedule.date}T${reschedule.time}:00+06:00`;
      const response = await fetch("/api/admin/live-exams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reschedule", id: reschedule.exam.id, startsAt }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "সময় বদলানো যায়নি।");
      setNotice("নতুন সময় সংরক্ষণ করা হয়েছে।");
      setReschedule(null);
      setDetail(null);
      await load(course.courseId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "সময় বদলানো যায়নি।");
    } finally {
      setBusy(false);
    }
  }

  /** Publishes every selected draft in ONE request and names what failed. */
  async function doBulkPublish() {
    const ids = publishableIds(payload.exams.filter((exam) => selected.has(exam.id)));
    if (ids.length === 0) {
      setError("প্রকাশ করার মতো ড্রাফট বাছাই করা হয়নি।");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/live-exams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "publish_many", courseId: course.courseId, ids }),
      });
      const data = (await response.json()) as {
        error?: string; published?: number; failed?: number; already?: number; repaired?: number;
        results?: { id: string; published: boolean; already?: boolean; repaired?: boolean; error?: string }[];
      };
      if (!response.ok) throw new Error(data.error ?? "প্রকাশ করা যায়নি।");

      const titleById = new Map(payload.exams.map((exam) => [exam.id, exam.title_bn]));
      const summary = summarizeBulk(
        {
          published: data.published ?? 0,
          failed: data.failed ?? 0,
          already: data.already ?? 0,
          repaired: data.repaired ?? 0,
          results: data.results ?? [],
        },
        (id) => titleById.get(id) ?? "অজানা পরীক্ষা",
      );
      if (summary.tone === "warning") setError(summary.message);
      else setNotice(summary.message);
      setBulkOpen(false);
      setSelected(new Set());
      await load(course.courseId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "প্রকাশ করা যায়নি।");
    } finally {
      setBusy(false);
    }
  }

  /** Saves an edit through `jh_edit_exam`; the database rebuilds the paper if needed. */
  async function doEdit() {
    if (!editor) return;
    setBusy(true);
    setError(null);
    try {
      const payloadPatch: Record<string, unknown> = {};
      if (editor.titleBn.trim() && editor.titleBn.trim() !== editor.exam.title_bn) {
        payloadPatch.titleBn = editor.titleBn.trim();
      }
      const startsAt = `${editor.date}T${editor.time}:00+06:00`;
      if (new Date(startsAt).getTime() !== new Date(editor.exam.starts_at).getTime()) {
        payloadPatch.startsAt = startsAt;
      }
      if (editor.durationMinutes !== editor.exam.duration_minutes) payloadPatch.durationMinutes = editor.durationMinutes;
      if (editor.questionCount !== editor.exam.question_count) payloadPatch.questionCount = editor.questionCount;
      if (editor.positiveMarks !== editor.exam.positive_marks) payloadPatch.positiveMarks = editor.positiveMarks;
      if (editor.negativeMarks !== editor.exam.negative_marks) payloadPatch.negativeMarks = editor.negativeMarks;

      if (Object.keys(payloadPatch).length === 0) {
        setEditor(null);
        return;
      }

      const response = await fetch("/api/admin/live-exams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "edit", id: editor.exam.id, ...payloadPatch }),
      });
      const data = (await response.json()) as { error?: string; exam?: { rebuilt_paper?: boolean } };
      if (!response.ok) throw new Error(data.error ?? "সম্পাদনা সংরক্ষণ করা যায়নি।");

      setNotice(
        data.exam?.rebuilt_paper
          ? `${editor.exam.title_bn} — সংরক্ষিত, নতুন প্রশ্নপত্র তৈরি হয়েছে (পুরনোটি সংরক্ষিত আছে)`
          : `${editor.exam.title_bn} — সংরক্ষিত`,
      );
      setEditor(null);
      setDetail(null);
      await load(course.courseId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "সম্পাদনা সংরক্ষণ করা যায়নি।");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-3">
      {/* header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-soft)] text-[var(--brand)]">
            <CalendarClock className="size-5" aria-hidden />
          </span>
          <div>
            <h1 className="text-[1.25rem] font-bold leading-tight tracking-[-0.02em] text-[var(--text)] sm:text-[1.5rem]">
              লাইভ এক্সাম ম্যানেজার
            </h1>
            <p className="mt-0.5 text-pretty text-[0.75rem] text-[var(--text-muted)]">
              পরীক্ষা তৈরি, সময়সূচি, প্রশ্ন যাচাই, প্রকাশ ও ফলাফল — সবই এক জায়গায়।
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setTab("create")} disabled={!canEdit}>
            <Plus className="size-4" aria-hidden /> নতুন পরীক্ষা
          </Button>
          <Button size="sm" variant="outline" onClick={() => void load(course.courseId)} loading={loading}>
            <RefreshCcw className="size-3.5" aria-hidden /> রিফ্রেশ
          </Button>
          <ButtonLink size="sm" variant="outline" href="/admin/live-exams/daily">
            <Settings2 className="size-3.5" aria-hidden /> দৈনিক জেনারেটর
          </ButtonLink>
        </div>
      </div>

      {/* course + filters */}
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <CourseSelector courses={courses} value={course.courseId} onChange={course.setCourse} />
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">রুটিন প্ল্যান</span>
            <select
              value={planFilter}
              onChange={(event) => setPlanFilter(event.target.value)}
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
          <div className="flex gap-1 rounded-xl border border-[var(--border)] p-1">
            {(["all", "routine", "independent"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setSourceFilter(option)}
                className={cn(
                  "rounded-lg px-2.5 py-1.5 text-[0.6875rem] font-semibold transition",
                  sourceFilter === option
                    ? "bg-[var(--brand)] text-white"
                    : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)]",
                )}
              >
                {option === "all" ? "সব উৎস" : option === "routine" ? "রুটিন-লিংকড" : "স্বতন্ত্র"}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error ? <Notice tone="error">{error}</Notice> : null}
      {notice ? <Notice tone="success">{notice}</Notice> : null}

      {/* KPI row — clickable, and each one filters the table */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {STATUS_ORDER.map((status) => (
          <Kpi
            key={status}
            icon={<StatusIcon status={status} />}
            value={formatNumber(stats[status] ?? 0)}
            label={DISPLAY_STATUS_LABELS[status].bn}
            tone={DISPLAY_STATUS_LABELS[status].tone}
            active={statusFilter === status}
            onClick={() => setStatusFilter(statusFilter === status ? "all" : status)}
          />
        ))}
      </div>

      {/* tabs */}
      <div className="flex gap-1 overflow-x-auto border-b border-[var(--border)] pb-0.5">
        {([
          { id: "registry", label: "পরীক্ষার তালিকা", icon: ListChecks },
          { id: "templates", label: "পরীক্ষা টেমপ্লেট", icon: Layers },
          { id: "create", label: "পরীক্ষা তৈরি", icon: Plus },
        ] as const).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={cn(
              "flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-1.5 text-[0.75rem] font-semibold transition",
              tab === item.id
                ? "border-[var(--brand)] text-[var(--brand)]"
                : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]",
            )}
          >
            <item.icon className="size-3.5" aria-hidden />
            {item.label}
          </button>
        ))}
      </div>

      {tab === "registry" ? (
        <Registry
          exams={visible}
          total={payload.exams.length}
          loading={loading}
          query={query}
          onQuery={setQuery}
          onOpen={setDetail}
          onReschedule={(exam) => setReschedule(toForm(exam))}
          onConfirm={(kind, exam) => setConfirm({ kind, exam })}
          canEdit={canEdit}
          selected={selected}
          onToggleOne={(id) => setSelected((current) => toggleOne(current, id))}
          onToggleAll={() => setSelected((current) => toggleAll(current, visible))}
          onBulkPublish={() => setBulkOpen(true)}
          onEdit={(exam) => setEditor(toEditor(exam))}
          busy={busy}
          filtersActive={statusFilter !== "all" || sourceFilter !== "all" || planFilter !== "all"}
          onClearFilters={() => {
            setStatusFilter("all");
            setSourceFilter("all");
            setPlanFilter("all");
          }}
        />
      ) : null}

      {tab === "templates" ? (
        <TemplatesTab
          templates={payload.templates}
          courseId={course.courseId}
          canEdit={canEdit}
          onChanged={() => void load(course.courseId)}
          onError={setError}
          onNotice={setNotice}
        />
      ) : null}

      {tab === "create" ? (
        <CreateTab
          courseId={course.courseId}
          plans={payload.plans}
          templates={payload.templates}
          canEdit={canEdit}
          onCreated={async (message) => {
            setNotice(message);
            setTab("registry");
            await load(course.courseId);
          }}
          onError={setError}
        />
      ) : null}

      {/* detail drawer */}
      <Dialog
        open={Boolean(detail)}
        title={detail?.title_bn ?? ""}
        description={detail ? `${formatDateTime(detail.starts_at)} · ${detail.duration_minutes} মিনিট` : undefined}
        onClose={() => setDetail(null)}
        width="md"
        footer={
          detail ? (
            <div className="flex flex-wrap gap-1.5">
              {detail.display_status === "draft" ? (
                <Button size="sm" loading={busy} disabled={!canEdit} onClick={() => void act("publish", detail)}>
                  <Play className="size-3.5" aria-hidden /> প্রকাশ করুন
                </Button>
              ) : null}
              {canEdit && editability(detail).editable ? (
                <Button size="sm" variant="outline" onClick={() => setEditor(toEditor(detail))}>
                  <PencilLine className="size-3.5" aria-hidden /> সম্পাদনা
                </Button>
              ) : null}
              {detail.status === "draft" || detail.status === "published" ? (
                <Button size="sm" variant="outline" disabled={!canEdit} onClick={() => setReschedule(toForm(detail))}>
                  <CalendarClock className="size-3.5" aria-hidden /> সময় বদলান
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" disabled={!canEdit} onClick={() => void act("duplicate", detail)}>
                <Copy className="size-3.5" aria-hidden /> ডুপ্লিকেট
              </Button>
              <Button size="sm" variant="ghost" onClick={() => window.open(`/exams/${detail.id}`, "_blank")}>
                <Eye className="size-3.5" aria-hidden /> শিক্ষার্থী দৃশ্য
              </Button>
              <Button size="sm" variant="ghost" disabled={!canEdit} onClick={() => setConfirm({ kind: "archive", exam: detail })}>
                আর্কাইভ
              </Button>
            </div>
          ) : null
        }
      >
        {detail ? <ExamDetail exam={detail} /> : null}
      </Dialog>

      {/* reschedule dialog */}
      <Dialog
        open={Boolean(reschedule)}
        title="পরীক্ষার সময় বদলান"
        description="শুধু ড্রাফট বা শুরু-না-হওয়া পরীক্ষার সময় বদলানো যায় — শুরু হয়ে গেলে ডেটাবেস নিজেই আটকে দেবে।"
        onClose={() => setReschedule(null)}
        footer={
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setReschedule(null)}>
              বাতিল
            </Button>
            <Button size="sm" loading={busy} onClick={() => void doReschedule()}>
              সংরক্ষণ
            </Button>
          </div>
        }
      >
        {reschedule ? (
          <div className="space-y-2">
            <label className="block">
              <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">তারিখ (ঢাকা)</span>
              <input
                type="date"
                value={reschedule.date}
                onChange={(event) => setReschedule({ ...reschedule, date: event.target.value })}
                className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
              />
            </label>
            <label className="block">
              <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">শুরুর সময়</span>
              <input
                type="time"
                value={reschedule.time}
                onChange={(event) => setReschedule({ ...reschedule, time: event.target.value })}
                className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
              />
            </label>
            <p className="text-[0.625rem] text-[var(--text-subtle)]">
              ফলাফল প্রকাশের সময় স্বয়ংক্রিয়ভাবে পরীক্ষা শেষের ৩০ মিনিট পরে সেট হবে।
            </p>
          </div>
        ) : null}
      </Dialog>

      {/* bulk publish */}
      <Dialog
        open={bulkOpen}
        title="সব একসাথে প্রকাশ করবেন?"
        description="বাছাই করা প্রতিটি ড্রাফটের প্রশ্নপত্র তৈরি হবে এবং শিক্ষার্থীদের জন্য নির্ধারিত হিসেবে দেখা যাবে।"
        onClose={() => setBulkOpen(false)}
        footer={
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setBulkOpen(false)}>
              বাতিল
            </Button>
            <Button size="sm" loading={busy} onClick={() => void doBulkPublish()}>
              <Send className="size-3.5" aria-hidden /> {formatNumber(publishableIds(payload.exams.filter((exam) => selected.has(exam.id))).length)}টি প্রকাশ করুন
            </Button>
          </div>
        }
      >
        <div className="space-y-2">
          <p className="text-[0.75rem] text-[var(--text-muted)]">
            প্রতিটি পরীক্ষার জন্য প্রশ্নব্যাংক যাচাই হবে। যেটিতে যথেষ্ট যাচাইকৃত প্রশ্ন নেই সেটি ড্রাফটই থাকবে,
            আর কারণটি প্রকাশের পরে বার্তায় দেখানো হবে। একটির ব্যর্থতায় বাকিগুলো আটকাবে না।
          </p>
          <p className="rounded-lg bg-[var(--surface-muted)] px-2.5 py-1.5 text-[0.6875rem] text-[var(--text-subtle)]">
            শুরু হয়ে যাওয়া বা জমা দেওয়া উত্তর আছে এমন পরীক্ষা এই কাজে ঢুকবে না — সেগুলো ডেটাবেস নিজেই আটকে দেয়।
          </p>
        </div>
      </Dialog>

      {/* edit dialog */}
      <EditDialog
        state={editor}
        busy={busy}
        onChange={setEditor}
        onClose={() => setEditor(null)}
        onSave={() => void doEdit()}
      />

      {/* confirmation */}
      <ConfirmDialog
        state={confirm}
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={(kind, exam) => void act(kind, exam)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------

function StatusIcon({ status }: { status: DisplayExamStatus }) {
  const className = "size-4";
  switch (status) {
    case "live":
      return <Radio className={className} aria-hidden />;
    case "scheduled":
      return <CalendarClock className={className} aria-hidden />;
    case "completed":
      return <CheckCheck className={className} aria-hidden />;
    case "result_published":
      return <Trophy className={className} aria-hidden />;
    case "result_pending":
      return <AlertTriangle className={className} aria-hidden />;
    case "cancelled":
      return <CircleSlash className={className} aria-hidden />;
    case "archived":
      return <FileText className={className} aria-hidden />;
    default:
      return <Pencil className={className} aria-hidden />;
  }
}

function toForm(exam: ExamRow) {
  const start = new Date(exam.starts_at);
  // Convert to a Dhaka wall-clock value for the <input type="time"> control.
  const dhaka = new Date(start.getTime() + 6 * 3_600_000);
  return {
    exam,
    date: dhaka.toISOString().slice(0, 10),
    time: dhaka.toISOString().slice(11, 16),
  };
}

function toEditor(exam: ExamRow): EditorState {
  const form = toForm(exam);
  return {
    exam,
    titleBn: exam.title_bn,
    date: form.date,
    time: form.time,
    durationMinutes: exam.duration_minutes,
    questionCount: exam.question_count,
    positiveMarks: Number(exam.positive_marks ?? 1),
    negativeMarks: Number(exam.negative_marks ?? 0),
  };
}

/**
 * One dialog for every field the freeze rule still allows.
 *
 * It shows what will happen *before* saving — specifically whether the paper
 * will be rebuilt, because that is the consequence an admin cares about: the
 * questions change. Marks are not editable independently; the total is derived
 * from questions × positive marks, and the database derives it too.
 */
function EditDialog({
  state, busy, onChange, onClose, onSave,
}: {
  state: EditorState | null;
  busy: boolean;
  onChange: (next: EditorState) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  if (!state) return null;
  const permission = editability(state.exam);
  const total = deriveTotalMarks(state.questionCount, state.positiveMarks);
  const configChanged =
    state.questionCount !== state.exam.question_count ||
    state.durationMinutes !== state.exam.duration_minutes ||
    state.positiveMarks !== Number(state.exam.positive_marks ?? 1) ||
    state.negativeMarks !== Number(state.exam.negative_marks ?? 0);
  const rebuilds = state.exam.status === "published" && configChanged;

  return (
    <Dialog
      open
      title="পরীক্ষা সম্পাদনা"
      description={
        state.exam.status === "published"
          ? "প্রকাশিত হয়েছে, কিন্তু শুরু হয়নি — এখনো সম্পাদনা করা যায়। শুরু হলে বা কেউ উত্তর জমা দিলে ডেটাবেস নিজেই বন্ধ করে দেবে।"
          : "ড্রাফট — যা খুশি বদলাতে পারেন, এখনো কোনো শিক্ষার্থী এটি দেখেনি।"
      }
      onClose={onClose}
      width="md"
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>
            বাতিল
          </Button>
          <Button size="sm" loading={busy} disabled={!permission.editable} onClick={onSave}>
            সংরক্ষণ
          </Button>
        </div>
      }
    >
      <div className="space-y-2.5">
        {!permission.editable ? (
          <p className="rounded-lg bg-amber-50 px-2.5 py-1.5 text-[0.6875rem] font-medium text-amber-800">
            {permission.reason}
          </p>
        ) : null}

        <label className="block">
          <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">পরীক্ষার নাম</span>
          <input
            value={state.titleBn}
            onChange={(event) => onChange({ ...state, titleBn: event.target.value })}
            className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
          />
        </label>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">তারিখ (ঢাকা)</span>
            <input
              type="date"
              value={state.date}
              onChange={(event) => onChange({ ...state, date: event.target.value })}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            />
          </label>
          <label className="block">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">শুরুর সময়</span>
            <input
              type="time"
              value={state.time}
              onChange={(event) => onChange({ ...state, time: event.target.value })}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            />
          </label>
        </div>

        <div className="grid gap-2 sm:grid-cols-3">
          <label className="block">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">সময়কাল (মিনিট)</span>
            <input
              type="number"
              min={1}
              max={240}
              value={state.durationMinutes}
              onChange={(event) => onChange({ ...state, durationMinutes: Number(event.target.value) })}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            />
          </label>
          <label className="block">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">প্রশ্নসংখ্যা</span>
            <input
              type="number"
              min={1}
              max={200}
              value={state.questionCount}
              onChange={(event) => onChange({ ...state, questionCount: Number(event.target.value) })}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            />
          </label>
          <label className="block">
            <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">সঠিক উত্তরের নম্বর</span>
            <input
              type="number"
              min={0.25}
              max={10}
              step={0.25}
              value={state.positiveMarks}
              onChange={(event) => onChange({ ...state, positiveMarks: Number(event.target.value) })}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            />
          </label>
        </div>

        <label className="block">
          <span className="text-[0.6875rem] font-semibold text-[var(--text-muted)]">ভুল উত্তরের কাটা</span>
          <input
            type="number"
            min={0}
            max={10}
            step={0.25}
            value={state.negativeMarks}
            onChange={(event) => onChange({ ...state, negativeMarks: Number(event.target.value) })}
            className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
          />
        </label>

        <div className="rounded-lg bg-[var(--surface-muted)] px-2.5 py-2 text-[0.6875rem] leading-relaxed text-[var(--text-subtle)]">
          <p>
            মোট নম্বর স্বয়ংক্রিয়: {formatNumber(state.questionCount)} × {formatNumber(state.positiveMarks)} ={" "}
            <strong className="text-[var(--text)]">{formatNumber(total)}</strong>
          </p>
          <p className="mt-1">
            {rebuilds
              ? "কনফিগ বদলেছে — সংরক্ষণে নতুন প্রশ্নপত্র তৈরি হবে, আর পুরনোটি সংস্করণ-ইতিহাসে থেকে যাবে।"
              : "প্রশ্নপত্র অপরিবর্তিত থাকবে — শুধু সময়/নাম সংরক্ষিত হবে।"}
          </p>
        </div>
      </div>
    </Dialog>
  );
}

function Registry({
  exams, total, loading, query, onQuery, onOpen, onReschedule, onConfirm, canEdit,
  selected, onToggleOne, onToggleAll, onBulkPublish, onEdit, busy, filtersActive, onClearFilters,
}: {
  exams: ExamRow[];
  total: number;
  loading: boolean;
  query: string;
  onQuery: (value: string) => void;
  onOpen: (exam: ExamRow) => void;
  onReschedule: (exam: ExamRow) => void;
  onConfirm: (kind: "cancel" | "archive" | "delete" | "complete" | "restore", exam: ExamRow) => void;
  canEdit: boolean;
  selected: ReadonlySet<string>;
  onToggleOne: (id: string) => void;
  onToggleAll: () => void;
  onBulkPublish: () => void;
  onEdit: (exam: ExamRow) => void;
  busy: boolean;
  filtersActive: boolean;
  onClearFilters: () => void;
}) {
  // A displayed exam is selectable only if it is still a draft — selecting a
  // published one would promise an action there is nothing to do for.
  const draftsShown = publishableIds(exams);
  const selection = selectionState(selected, exams);
  const chosenCount = draftsShown.filter((id) => selected.has(id)).length;

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-3 py-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-subtle)]" aria-hidden />
            <input
              value={query}
              onChange={(event) => onQuery(event.target.value)}
              placeholder="পরীক্ষার নাম খুঁজুন…"
              className="h-9 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] pl-8 pr-2 text-[0.75rem] outline-none focus:border-[var(--brand)] focus:bg-[var(--surface)]"
              aria-label="পরীক্ষা খুঁজুন"
            />
          </div>
          <span className="text-[0.625rem] font-medium text-[var(--text-subtle)]">
            {formatNumber(exams.length)} / {formatNumber(total)}
          </span>
          {filtersActive ? (
            <Button size="sm" variant="ghost" onClick={onClearFilters}>
              <Filter className="size-3" aria-hidden /> ফিল্টার মুছুন
            </Button>
          ) : null}
          {canEdit && draftsShown.length > 0 ? (
            <>
              <Button size="sm" variant="ghost" onClick={onToggleAll}>
                {selection === "all" ? <Square className="size-3" aria-hidden /> : <CheckSquare className="size-3" aria-hidden />}
                {selection === "all" ? "সব বাদ" : `সব ড্রাফট বাছাই (${formatNumber(draftsShown.length)})`}
              </Button>
              <Button size="sm" loading={busy} disabled={chosenCount === 0} onClick={onBulkPublish}>
                <Send className="size-3" aria-hidden /> সব একসাথে প্রকাশ{chosenCount > 0 ? ` (${formatNumber(chosenCount)})` : ""}
              </Button>
            </>
          ) : null}
        </div>

        {loading ? (
          <div className="space-y-1.5 p-3">
            {Array.from({ length: 5 }).map((_, index) => (
              <div key={index} className="h-11 animate-pulse rounded-lg bg-[var(--surface-muted)]" />
            ))}
          </div>
        ) : exams.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <CalendarClock className="mx-auto size-7 text-[var(--text-subtle)]" aria-hidden />
            <p className="mt-2 text-[0.8125rem] font-semibold text-[var(--text)]">
              {total === 0 ? "এই কোর্সে এখনো কোনো পরীক্ষা নেই" : "এই ফিল্টারে কোনো পরীক্ষা মিলছে না"}
            </p>
            <p className="mx-auto mt-1 max-w-sm text-[0.6875rem] text-[var(--text-muted)]">
              {total === 0
                ? "“পরীক্ষা তৈরি” ট্যাব থেকে প্রথম পরীক্ষা বানান — ড্রাফট হিসেবে তৈরি হবে, প্রকাশ আলাদা ধাপ।"
                : "ফিল্টার বদলান বা সব ফিল্টার মুছে দিন।"}
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-[var(--border)]">
            {exams.map((exam) => (
              <li
                key={exam.id}
                className={cn(
                  "flex flex-wrap items-center gap-2 px-3 py-2 hover:bg-[var(--surface-muted)]/60",
                  selected.has(exam.id) && "bg-[var(--brand-soft)]/40",
                )}
              >
                {canEdit && exam.status === "draft" ? (
                  <input
                    type="checkbox"
                    checked={selected.has(exam.id)}
                    onChange={() => onToggleOne(exam.id)}
                    className="size-3.5 shrink-0 accent-[var(--brand)]"
                    aria-label={`${exam.title_bn} বাছাই করুন`}
                  />
                ) : (
                  <span className="w-3.5 shrink-0" aria-hidden />
                )}
                <button
                  type="button"
                  onClick={() => onOpen(exam)}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className="truncate text-[0.8125rem] font-semibold text-[var(--text)]">{exam.title_bn}</span>
                    <StatusPill status={exam.display_status} />
                    {exam.source === "routine" ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-violet-50 px-1.5 py-0.5 text-[0.5625rem] font-semibold text-violet-700">
                        <ArrowUpRight className="size-2.5" aria-hidden />
                        {exam.plan_title ? `${exam.plan_title}${exam.day_number ? ` · দিন ${formatNumber(exam.day_number)}` : ""}` : "রুটিন"}
                      </span>
                    ) : (
                      <span className="rounded-md bg-[var(--surface-sunken)] px-1.5 py-0.5 text-[0.5625rem] font-semibold text-[var(--text-subtle)]">
                        স্বতন্ত্র
                      </span>
                    )}
                    <SyncPill status={exam.sync_status} />
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[0.625rem] text-[var(--text-subtle)]">
                    <span>{formatDateTime(exam.starts_at)}</span>
                    <span>{formatNumber(exam.question_count)} প্রশ্ন</span>
                    <span>{formatNumber(exam.duration_minutes)} মিনিট</span>
                    <span className="inline-flex items-center gap-0.5">
                      <Users className="size-2.5" aria-hidden /> {formatNumber(exam.attempts)}
                    </span>
                    {exam.average_score !== null ? <span>গড় {formatNumber(exam.average_score)}</span> : null}
                  </div>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <IconAction label="বিস্তারিত" onClick={() => onOpen(exam)}><Eye className="size-3.5" /></IconAction>
                  {canEdit && editability(exam).editable ? (
                    <IconAction label="সম্পাদনা" onClick={() => onEdit(exam)}><PencilLine className="size-3.5" /></IconAction>
                  ) : null}
                  {canEdit && (exam.status === "draft" || exam.status === "published") ? (
                    <IconAction label="সময় বদলান" onClick={() => onReschedule(exam)}><CalendarClock className="size-3.5" /></IconAction>
                  ) : null}
                  {canEdit && exam.display_status === "draft" ? (
                    <IconAction label="প্রকাশ" tone="success" onClick={() => onOpen(exam)}><Play className="size-3.5" /></IconAction>
                  ) : null}
                  {canEdit && !exam.has_attempts ? (
                    <IconAction label="মুছুন" tone="danger" onClick={() => onConfirm("delete", exam)}><Trash2 className="size-3.5" /></IconAction>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <aside className="space-y-2">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <h3 className="flex items-center gap-1.5 text-[0.75rem] font-bold text-[var(--text)]">
            <ShieldCheck className="size-3.5 text-[var(--brand)]" aria-hidden /> অপরিবর্তনীয়তার নিয়ম
          </h3>
          <ul className="mt-1.5 space-y-1 text-[0.625rem] leading-relaxed text-[var(--text-muted)]">
            <li>• পরীক্ষা শুরু হলে সময়, নম্বর, প্রশ্নসংখ্যা — কিছুই আর বদলানো যায় না।</li>
            <li>• শিক্ষার্থীর জমা দেওয়া উত্তর থাকলে কনফিগ স্থায়ীভাবে বন্ধ।</li>
            <li>• মুছে ফেলা যায় শুধু সেই পরীক্ষা যেখানে কেউ অংশ নেয়নি।</li>
            <li>• সম্পন্ন পরীক্ষা কেবল আর্কাইভ করা যায়, মোছা যায় না।</li>
          </ul>
          <p className="mt-2 rounded-lg bg-[var(--surface-muted)] px-2 py-1.5 text-[0.5625rem] text-[var(--text-subtle)]">
            এই নিয়মগুলো ডেটাবেস ট্রিগারে বলবৎ — API বা UI-এর বাগ দিয়েও ভাঙা যাবে না।
          </p>
        </div>
      </aside>
    </div>
  );
}

function IconAction({
  label, onClick, children, tone,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  tone?: "danger" | "success";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        "rounded-lg p-1.5 text-[var(--text-subtle)] transition hover:bg-[var(--surface-muted)]",
        tone === "danger" ? "hover:text-red-600" : tone === "success" ? "hover:text-emerald-600" : "hover:text-[var(--brand)]",
      )}
    >
      {children}
    </button>
  );
}

function ExamDetail({ exam }: { exam: ExamRow }) {
  const rows: [string, React.ReactNode][] = [
    ["অবস্থা", <StatusPill key="s" status={exam.display_status} />],
    ["উৎস", exam.source === "routine" ? `রুটিন — ${exam.plan_title ?? "প্ল্যান"}` : "স্বতন্ত্র (রুটিন বদলালেও অপরিবর্তিত)"],
    ["রুটিন দিন", exam.routine_day ? `${formatDate(exam.routine_day)}${exam.day_number ? ` (দিন ${formatNumber(exam.day_number)})` : ""}` : "—"],
    ["শুরু", formatDateTime(exam.starts_at)],
    ["শেষ", formatDateTime(exam.ends_at)],
    ["ফলাফল প্রকাশ", formatDateTime(exam.result_release_at)],
    ["সময়কাল", `${formatNumber(exam.duration_minutes)} মিনিট`],
    ["প্রশ্ন", formatNumber(exam.question_count)],
    ["মোট নম্বর", formatNumber(exam.total_marks)],
    ["অংশগ্রহণ", `${formatNumber(exam.attempts)} জন (${formatNumber(exam.submitted)} জমা)`],
    ["গড় স্কোর", exam.average_score === null ? "এখনো ফলাফল নেই" : formatNumber(exam.average_score)],
    ["সিঙ্ক", <SyncPill key="y" status={exam.sync_status} />],
    ["কনফিগ সংস্করণ", `v${formatNumber(exam.config_version ?? 1)}`],
  ];
  return (
    <dl className="space-y-1.5">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-3 border-b border-dashed border-[var(--border)] pb-1.5 last:border-0">
          <dt className="shrink-0 text-[0.6875rem] font-medium text-[var(--text-subtle)]">{label}</dt>
          <dd className="min-w-0 text-right text-[0.75rem] font-semibold text-[var(--text)]">{value}</dd>
        </div>
      ))}
      {exam.has_attempts ? (
        <p className="mt-2 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[0.625rem] font-medium text-amber-800">
          শিক্ষার্থীর প্রচেষ্টা আছে — কনফিগ ও সময় আর পরিবর্তনযোগ্য নয়, মুছে ফেলাও সম্ভব নয়।
        </p>
      ) : null}
    </dl>
  );
}

function ConfirmDialog({
  state, busy, onClose, onConfirm,
}: {
  state: { kind: "cancel" | "archive" | "delete" | "complete" | "restore"; exam: ExamRow } | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (kind: "cancel" | "archive" | "delete" | "complete" | "restore", exam: ExamRow) => void;
}) {
  const copy: Record<string, { title: string; body: string; action: string; danger: boolean }> = {
    cancel: { title: "পরীক্ষা বাতিল করবেন?", body: "বাতিল করা পরীক্ষা শিক্ষার্থীরা আর দেখবে না। পরে আর্কাইভ করা যাবে।", action: "বাতিল করুন", danger: true },
    archive: { title: "আর্কাইভ করবেন?", body: "আর্কাইভ করা পরীক্ষা তালিকা থেকে সরে যাবে, ইতিহাস থাকবে।", action: "আর্কাইভ", danger: false },
    delete: { title: "স্থায়ীভাবে মুছবেন?", body: "এই পরীক্ষার পেপার ও প্রশ্ন-লিংক মুছে যাবে। কেউ অংশ নেয়নি বলে এটি অনুমোদিত। এই কাজ ফেরানো যাবে না।", action: "মুছে ফেলুন", danger: true },
    complete: { title: "সম্পন্ন হিসেবে চিহ্নিত করবেন?", body: "এরপর কনফিগ স্থায়ীভাবে বন্ধ হয়ে যাবে।", action: "সম্পন্ন করুন", danger: false },
    restore: { title: "পুনরুদ্ধার করবেন?", body: "পরীক্ষাটি আর্কাইভ থেকে ফিরে আসবে।", action: "পুনরুদ্ধার", danger: false },
  };
  const meta = state ? copy[state.kind] : null;
  return (
    <Dialog open={Boolean(state)} title={meta?.title ?? ""} onClose={onClose} width="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>ফিরে যান</Button>
          <Button
            size="sm"
            variant={meta?.danger ? "danger" : "primary"}
            loading={busy}
            onClick={() => state && onConfirm(state.kind, state.exam)}
          >
            {meta?.action}
          </Button>
        </div>
      }
    >
      <p className="text-[0.75rem] leading-relaxed text-[var(--text-muted)]">{meta?.body}</p>
      {state ? <p className="mt-2 rounded-lg bg-[var(--surface-muted)] px-2.5 py-1.5 text-[0.6875rem] font-semibold">{state.exam.title_bn}</p> : null}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

function TemplatesTab({
  templates, courseId, canEdit, onChanged, onError, onNotice,
}: {
  templates: TemplateRow[];
  courseId: string;
  canEdit: boolean;
  onChanged: () => void;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
}) {
  const empty = {
    id: "", name_bn: "", question_count: 100, pyq_count: 60, practice_count: 40,
    duration_minutes: 60, total_marks: 100, negative_marks: 0.25, default_start_time: LIVE_EXAM_OPENS_AT,
    exam_kind: "daily", course_id: courseId as string | null, is_active: true,
  };
  const [form, setForm] = React.useState<typeof empty | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function save() {
    if (!form) return;
    setBusy(true);
    try {
      const response = await fetch("/api/admin/exam-templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: form.id ? "update" : "create",
          ...(form.id ? { id: form.id } : {}),
          courseId: form.course_id,
          nameBn: form.name_bn,
          examKind: form.exam_kind,
          questionCount: form.question_count,
          pyqCount: form.pyq_count,
          practiceCount: form.practice_count,
          durationMinutes: form.duration_minutes,
          totalMarks: form.total_marks,
          negativeMarks: form.negative_marks,
          defaultStartTime: form.default_start_time,
          isActive: form.is_active,
        }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "সংরক্ষণ করা যায়নি।");
      onNotice("টেমপ্লেট সংরক্ষণ করা হয়েছে।");
      setForm(null);
      onChanged();
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : "সংরক্ষণ করা যায়নি।");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <p className="text-[0.6875rem] text-[var(--text-muted)]">
          টেমপ্লেট শুধু ঘর প্রি-ফিল করে — কোনো পরীক্ষা নিজে থেকে তৈরি করে না।
        </p>
        <Button size="sm" disabled={!canEdit} onClick={() => setForm({ ...empty, course_id: courseId })}>
          <Plus className="size-3.5" aria-hidden /> নতুন টেমপ্লেট
        </Button>
      </div>

      {templates.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border)] px-4 py-8 text-center">
          <Layers className="mx-auto size-6 text-[var(--text-subtle)]" aria-hidden />
          <p className="mt-2 text-[0.8125rem] font-semibold">এখনো কোনো টেমপ্লেট নেই</p>
          <p className="mt-1 text-[0.6875rem] text-[var(--text-muted)]">
            “BCS Daily MCQ — ১০০ প্রশ্ন, ৬০ PYQ : ৪০ প্র্যাকটিস, ৬০ মিনিট” বানিয়ে রাখলে প্রতিদিন নতুন করে ঘর ভরতে হবে না।
          </p>
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {templates.map((template) => (
            <div key={template.id} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 truncate text-[0.8125rem] font-bold">{template.name_bn}</p>
                <Badge tone={template.is_active ? "success" : "neutral"}>{template.is_active ? "সক্রিয়" : "নিষ্ক্রিয়"}</Badge>
              </div>
              <p className="mt-1 text-[0.625rem] text-[var(--text-muted)]">
                {formatNumber(template.question_count)} প্রশ্ন · PYQ {formatNumber(template.pyq_count)} · প্র্যাকটিস{" "}
                {formatNumber(template.practice_count)}
              </p>
              <p className="text-[0.625rem] text-[var(--text-subtle)]">
                {formatNumber(template.duration_minutes)} মিনিট · শুরু {template.default_start_time.slice(0, 5)} ·{" "}
                {template.course_id ? "এই কোর্স" : "সব কোর্স"}
              </p>
              <div className="mt-2 flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!canEdit}
                  onClick={() =>
                    setForm({
                      id: template.id,
                      name_bn: template.name_bn,
                      question_count: template.question_count,
                      pyq_count: template.pyq_count,
                      practice_count: template.practice_count,
                      duration_minutes: template.duration_minutes,
                      total_marks: Number(template.total_marks),
                      negative_marks: Number(template.negative_marks),
                      default_start_time: template.default_start_time.slice(0, 5),
                      exam_kind: template.exam_kind,
                      course_id: template.course_id,
                      is_active: template.is_active,
                    })
                  }
                >
                  <Pencil className="size-3" aria-hidden /> সম্পাদনা
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!canEdit}
                  onClick={async () => {
                    await fetch("/api/admin/exam-templates", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "toggle", id: template.id, isActive: !template.is_active }),
                    });
                    onChanged();
                  }}
                >
                  {template.is_active ? "নিষ্ক্রিয়" : "সক্রিয়"}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog
        open={Boolean(form)}
        title={form?.id ? "টেমপ্লেট সম্পাদনা" : "নতুন টেমপ্লেট"}
        onClose={() => setForm(null)}
        footer={
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setForm(null)}>বাতিল</Button>
            <Button size="sm" loading={busy} onClick={() => void save()}>সংরক্ষণ</Button>
          </div>
        }
      >
        {form ? (
          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2">
              <span className="text-[0.6875rem] font-semibold">নাম</span>
              <input
                value={form.name_bn}
                onChange={(event) => setForm({ ...form, name_bn: event.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-[var(--border)] px-2.5 text-[0.75rem]"
              />
            </label>
            {([
              ["প্রশ্নসংখ্যা", "question_count"],
              ["PYQ", "pyq_count"],
              ["প্র্যাকটিস", "practice_count"],
              ["সময়কাল (মিনিট)", "duration_minutes"],
              ["মোট নম্বর", "total_marks"],
              ["নেগেটিভ মার্ক", "negative_marks"],
            ] as const).map(([label, key]) => (
              <label key={key}>
                <span className="text-[0.6875rem] font-semibold">{label}</span>
                <input
                  type="number"
                  value={form[key]}
                  onChange={(event) => setForm({ ...form, [key]: Number(event.target.value) })}
                  className="mt-1 h-9 w-full rounded-lg border border-[var(--border)] px-2.5 text-[0.75rem]"
                />
              </label>
            ))}
            <label>
              <span className="text-[0.6875rem] font-semibold">ডিফল্ট শুরুর সময়</span>
              <input
                type="time"
                value={form.default_start_time}
                onChange={(event) => setForm({ ...form, default_start_time: event.target.value })}
                className="mt-1 h-9 w-full rounded-lg border border-[var(--border)] px-2.5 text-[0.75rem]"
              />
            </label>
            <label>
              <span className="text-[0.6875rem] font-semibold">কোর্স</span>
              <select
                value={form.course_id ?? ""}
                onChange={(event) => setForm({ ...form, course_id: event.target.value || null })}
                className="mt-1 h-9 w-full rounded-lg border border-[var(--border)] px-2.5 text-[0.75rem]"
              >
                <option value={courseId}>শুধু এই কোর্স</option>
                <option value="">সব কোর্স</option>
              </select>
            </label>
            {(() => {
              const issues = configIssues({
                question_count: form.question_count,
                total_marks: form.total_marks,
                positive_marks: 1,
                negative_marks: form.negative_marks,
                duration_minutes: form.duration_minutes,
                pyq_count: form.pyq_count,
                practice_count: form.practice_count,
              });
              return issues.length > 0 ? (
                <div className="col-span-2"><Notice tone="error">{issues[0]}</Notice></div>
              ) : null;
            })()}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Create wizard — 5 steps, all real inputs, server-validated on submit
// ---------------------------------------------------------------------------

type CreateForm = {
  title: string;
  source: "routine" | "independent";
  planId: string;
  routineDay: string;
  templateId: string;
  date: string;
  time: string;
  duration: number;
  questions: number;
  totalMarks: number;
  negative: number;
  pyq: number;
  practice: number;
  publish: boolean;
};

function todayDhaka(): string {
  return new Date(Date.now() + 6 * 3_600_000).toISOString().slice(0, 10);
}

function CreateTab({
  courseId, plans, templates, canEdit, onCreated, onError,
}: {
  courseId: string;
  plans: PlanOption[];
  templates: TemplateRow[];
  canEdit: boolean;
  onCreated: (message: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [form, setForm] = React.useState<CreateForm>({
    title: "দৈনিক লাইভ MCQ",
    source: "routine",
    planId: "",
    routineDay: "",
    templateId: "",
    date: todayDhaka(),
    time: LIVE_EXAM_OPENS_AT,
    duration: 60,
    questions: 100,
    totalMarks: 100,
    negative: 0.25,
    pyq: 60,
    practice: 40,
    publish: false,
  });
  const [busy, setBusy] = React.useState(false);
  const [availability, setAvailability] = React.useState<
    { ok: boolean; shortfall: number; lines: { label: string; available: number; required: number; missing: number }[] } | null
  >(null);
  const [checking, setChecking] = React.useState(false);

  const activePlans = plans.filter((plan) => plan.status !== "archived");
  const issues = configIssues({
    question_count: form.questions,
    total_marks: form.totalMarks,
    positive_marks: 1,
    negative_marks: form.negative,
    duration_minutes: form.duration,
    pyq_count: form.pyq,
    practice_count: form.practice,
  });

  function applyTemplate(id: string) {
    const template = templates.find((row) => row.id === id);
    if (!template) {
      setForm((prev) => ({ ...prev, templateId: "" }));
      return;
    }
    setForm((prev) => ({
      ...prev,
      templateId: id,
      title: template.name_bn,
      questions: template.question_count,
      pyq: template.pyq_count,
      practice: template.practice_count,
      duration: template.duration_minutes,
      totalMarks: Number(template.total_marks),
      negative: Number(template.negative_marks),
      time: template.default_start_time.slice(0, 5),
    }));
  }

  async function check() {
    setChecking(true);
    try {
      const response = await fetch(
        `/api/admin/live-exams/availability?courseId=${courseId}&pyq=${form.pyq}&practice=${form.practice}`,
        { cache: "no-store" },
      );
      const data = (await response.json()) as { report?: typeof availability; error?: string };
      if (!response.ok) throw new Error(data.error ?? "যাচাই করা যায়নি।");
      setAvailability(data.report ?? null);
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : "যাচাই করা যায়নি।");
    } finally {
      setChecking(false);
    }
  }

  async function submit() {
    setBusy(true);
    try {
      const response = await fetch("/api/admin/live-exams", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          courseId,
          titleBn: form.title,
          source: form.source,
          planId: form.source === "routine" ? form.planId || null : null,
          routineDay: form.source === "routine" ? form.routineDay || null : null,
          templateId: form.templateId || null,
          examKind: "daily",
          date: form.date,
          startTime: form.time,
          durationMinutes: form.duration,
          questionCount: form.questions,
          totalMarks: form.totalMarks,
          positiveMarks: 1,
          negativeMarks: form.negative,
          pyqCount: form.pyq,
          practiceCount: form.practice,
          publish: form.publish,
        }),
      });
      const data = (await response.json()) as { error?: string; availability?: typeof availability };
      if (!response.ok) {
        if (data.availability) setAvailability(data.availability);
        throw new Error(data.error ?? "পরীক্ষা তৈরি হয়নি।");
      }
      await onCreated("পরীক্ষা ড্রাফট হিসেবে তৈরি হয়েছে। প্রকাশ করতে তালিকা থেকে “প্রকাশ করুন” চাপুন।");
    } catch (caught) {
      onError(caught instanceof Error ? caught.message : "পরীক্ষা তৈরি হয়নি।");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="sm:col-span-2">
            <span className="text-[0.6875rem] font-semibold">পরীক্ষার নাম</span>
            <input
              value={form.title}
              onChange={(event) => setForm({ ...form, title: event.target.value })}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            />
          </label>

          <label className="sm:col-span-2">
            <span className="text-[0.6875rem] font-semibold">টেমপ্লেট (ঐচ্ছিক)</span>
            <select
              value={form.templateId}
              onChange={(event) => applyTemplate(event.target.value)}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            >
              <option value="">টেমপ্লেট ছাড়া</option>
              {templates.filter((template) => template.is_active).map((template) => (
                <option key={template.id} value={template.id}>{template.name_bn}</option>
              ))}
            </select>
          </label>

          <fieldset className="sm:col-span-2">
            <legend className="text-[0.6875rem] font-semibold">উৎস</legend>
            <div className="mt-1 flex gap-2">
              {([
                ["routine", "রুটিন-লিংকড", "রুটিন বদলালে পরীক্ষা সিঙ্ক হবে"],
                ["independent", "স্বতন্ত্র", "রুটিন বদলালেও অপরিবর্তিত থাকবে"],
              ] as const).map(([value, label, hint]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setForm({ ...form, source: value })}
                  className={cn(
                    "flex-1 rounded-xl border px-2.5 py-2 text-left transition",
                    form.source === value
                      ? "border-[var(--brand)] bg-[var(--brand-soft)]"
                      : "border-[var(--border)] hover:border-[var(--brand)]/40",
                  )}
                >
                  <span className="block text-[0.75rem] font-bold">{label}</span>
                  <span className="block text-[0.5625rem] text-[var(--text-muted)]">{hint}</span>
                </button>
              ))}
            </div>
          </fieldset>

          {form.source === "routine" ? (
            <>
              <label>
                <span className="text-[0.6875rem] font-semibold">রুটিন প্ল্যান</span>
                <select
                  value={form.planId}
                  onChange={(event) => setForm({ ...form, planId: event.target.value })}
                  className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
                >
                  <option value="">প্ল্যান বাছুন…</option>
                  {activePlans.map((plan) => (
                    <option key={plan.id} value={plan.id}>{plan.title_bn}</option>
                  ))}
                </select>
              </label>
              <label>
                <span className="text-[0.6875rem] font-semibold">রুটিন দিন</span>
                <input
                  type="date"
                  value={form.routineDay}
                  onChange={(event) => setForm({ ...form, routineDay: event.target.value })}
                  className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
                />
              </label>
            </>
          ) : (
            <p className="sm:col-span-2 rounded-lg bg-[var(--surface-muted)] px-2.5 py-1.5 text-[0.625rem] text-[var(--text-muted)]">
              স্বতন্ত্র পরীক্ষা কোনো প্ল্যানের সাথে যুক্ত হবে না — পরে রুটিন বদলালেও এটি বদলাবে না।
            </p>
          )}

          <label>
            <span className="text-[0.6875rem] font-semibold">তারিখ (ঢাকা)</span>
            <input
              type="date"
              value={form.date}
              onChange={(event) => setForm({ ...form, date: event.target.value })}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            />
          </label>
          <label>
            <span className="text-[0.6875rem] font-semibold">শুরুর সময়</span>
            <input
              type="time"
              value={form.time}
              onChange={(event) => setForm({ ...form, time: event.target.value })}
              className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
            />
          </label>

          {([
            ["প্রশ্নসংখ্যা", "questions"],
            ["সময়কাল (মিনিট)", "duration"],
            ["মোট নম্বর", "totalMarks"],
            ["নেগেটিভ মার্ক", "negative"],
            ["PYQ সংখ্যা", "pyq"],
            ["প্র্যাকটিস সংখ্যা", "practice"],
          ] as const).map(([label, key]) => (
            <label key={key}>
              <span className="text-[0.6875rem] font-semibold">{label}</span>
              <input
                type="number"
                step={key === "negative" ? "0.25" : "1"}
                value={form[key]}
                onChange={(event) => setForm({ ...form, [key]: Number(event.target.value) })}
                className="mt-1 h-10 w-full rounded-xl border border-[var(--border)] px-3 text-[0.8125rem]"
              />
            </label>
          ))}
        </div>

        {issues.length > 0 ? <Notice tone="error">{issues[0]}</Notice> : null}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            size="sm"
            onClick={() => void submit()}
            loading={busy}
            disabled={!canEdit || issues.length > 0 || (form.source === "routine" && !form.planId)}
          >
            <Plus className="size-3.5" aria-hidden /> {form.publish ? "তৈরি ও প্রকাশ" : "ড্রাফট হিসেবে তৈরি করুন"}
          </Button>
          <label className="flex items-center gap-1.5 text-[0.6875rem] font-medium">
            <input
              type="checkbox"
              checked={form.publish}
              onChange={(event) => setForm({ ...form, publish: event.target.checked })}
              className="size-3.5 rounded border-[var(--border)]"
            />
            তৈরি করেই প্রকাশ করুন (প্রশ্ন যথেষ্ট থাকলে)
          </label>
        </div>
      </div>

      <aside className="space-y-2">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <h3 className="flex items-center gap-1.5 text-[0.75rem] font-bold">
            <Settings2 className="size-3.5 text-[var(--brand)]" aria-hidden /> প্রশ্নের প্রাপ্যতা
          </h3>
          <p className="mt-0.5 text-[0.625rem] text-[var(--text-muted)]">
            প্রকাশের আগে দেখুন ব্যাংকে সত্যিই যথেষ্ট প্রশ্ন আছে কি না।
          </p>
          <Button size="sm" variant="outline" className="mt-2 w-full" loading={checking} onClick={() => void check()}>
            যাচাই করুন
          </Button>
          {availability ? (
            <div className="mt-2 space-y-1">
              {availability.lines.map((line) => (
                <div key={line.label} className="flex items-center justify-between text-[0.625rem]">
                  <span className="text-[var(--text-muted)]">{line.label}</span>
                  <span className={cn("font-semibold", line.missing > 0 ? "text-red-600" : "text-emerald-600")}>
                    {formatNumber(line.available)} / {formatNumber(line.required)}
                  </span>
                </div>
              ))}
              <Notice tone={availability.ok ? "success" : "error"}>
                {availability.ok
                  ? "যথেষ্ট প্রশ্ন আছে — প্রকাশ করা যাবে।"
                  : `${formatNumber(availability.shortfall)}টি প্রশ্ন কম।`}
              </Notice>
            </div>
          ) : null}
        </div>
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <h3 className="flex items-center gap-1.5 text-[0.75rem] font-bold">
            <CalendarClock className="size-3.5 text-[var(--brand)]" aria-hidden /> সময়ের সারাংশ
          </h3>
          <dl className="mt-1.5 space-y-1 text-[0.625rem]">
            <div className="flex justify-between"><dt className="text-[var(--text-muted)]">শুরু</dt><dd className="font-semibold">{form.date} · {form.time}</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--text-muted)]">শেষ</dt><dd className="font-semibold">{form.duration} মিনিট পরে</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--text-muted)]">ফলাফল</dt><dd className="font-semibold">শেষের ৩০ মিনিট পরে</dd></div>
            <div className="flex justify-between"><dt className="text-[var(--text-muted)]">PYQ : প্র্যাকটিস</dt><dd className="font-semibold">{form.pyq} : {form.practice}</dd></div>
          </dl>
        </div>
      </aside>
    </div>
  );
}
