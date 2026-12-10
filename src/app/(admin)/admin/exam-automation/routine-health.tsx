"use client";

import * as React from "react";
import { AlertTriangle, CalendarCheck2, CalendarClock, CheckCircle2, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { toBn } from "@/lib/exams/routine-audit";

/**
 * "Routine health" — the question the old dashboard could not answer.
 *
 * Everything above this panel reacted to a *change*. If nobody edited the
 * routine, the engine had nothing to say even when 90 published sessions had
 * zero exams. This panel asks the opposite question — what does the routine
 * imply right now? — and gives the two buttons that close the gap:
 *
 *   refill     creates the exams the routine is missing
 *   lifecycle  closes exams whose window has passed
 *
 * Both are bounded per click, and both report how much work is left, because a
 * 90-day refill must not look like a hang.
 */

type Audit = {
  missing: { date: string; sessions: number; slots: string[]; stale: boolean }[];
  lifecycle: { kind: "complete" | "cancel"; examId: string; routineDate: string | null; reason: string }[];
  healthy: number;
  pastDays: number;
  futureDays: number;
};

type FocusLine = {
  slot: string;
  headline: string;
  detail: string;
  tone: "danger" | "warning" | "success" | "neutral";
  topic_id: string | null;
};

type Payload = {
  plan: { id: string; title_bn: string; status: string; start_date: string | null } | null;
  audit: Audit | null;
  focus: FocusLine[];
  coverage: { days: number; covered: number; missing: number } | null;
  today: string;
};

const TONE_CLASS: Record<FocusLine["tone"], string> = {
  danger: "border-red-200 bg-red-50 dark:border-red-500/30 dark:bg-red-500/10",
  warning: "border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10",
  success: "border-mint-200 bg-mint-50 dark:border-mint-600/30 dark:bg-mint-600/10",
  neutral: "border-[var(--border)] bg-[var(--surface-muted)]",
};

export function RoutineHealth({ courseId }: { courseId: string }) {
  const { toast } = useToast();
  const [data, setData] = React.useState<Payload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    if (!courseId) {
      setData(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const response = await fetch(`/api/admin/exam-automation/deep?courseId=${encodeURIComponent(courseId)}`, {
        cache: "no-store",
      });
      const payload = (await response.json()) as Payload & { error?: string };
      if (!response.ok) throw new Error(payload.error ?? "রুটিনের অবস্থা পড়া যায়নি।");
      setData(payload);
    } catch (error) {
      toast((error as Error).message, "error");
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [courseId, toast]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function act(action: "refill" | "lifecycle") {
    if (!data?.plan) return;
    setBusy(action);
    try {
      const body =
        action === "refill"
          ? { action, planId: data.plan.id, limit: 15 }
          : { action, courseId };
      const response = await fetch("/api/admin/exam-automation/deep", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json()) as {
        created?: number;
        still_missing?: number;
        completed?: number;
        cancelled?: number;
        error?: string;
      };
      if (!response.ok) {
        toast(payload.error ?? "কাজটি সম্পন্ন হয়নি।", "error");
        return;
      }
      if (action === "refill") {
        toast(
          payload.still_missing
            ? `${toBn(payload.created ?? 0)}টি পরীক্ষা তৈরি — আরো ${toBn(payload.still_missing)}টি বাকি।`
            : `${toBn(payload.created ?? 0)}টি পরীক্ষা তৈরি — রুটিনের সব দিন এখন আচ্ছাদিত।`,
          "success",
        );
      } else {
        toast(
          `${toBn(payload.completed ?? 0)}টি পরীক্ষা সম্পন্ন হিসেবে বন্ধ হয়েছে${
            payload.cancelled ? `, ${toBn(payload.cancelled)}টি বাতিল` : ""
          }।`,
          "success",
        );
      }
      await load();
    } catch {
      toast("সংযোগ ব্যর্থ — আবার চেষ্টা করুন।", "error");
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-8 text-[0.75rem] text-[var(--text-muted)]">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> রুটিনের অবস্থা দেখা হচ্ছে…
      </div>
    );
  }

  if (!data?.plan) {
    return (
      <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--surface)] px-4 py-8 text-center">
        <CalendarClock className="mx-auto size-6 text-[var(--text-subtle)]" aria-hidden />
        <p className="mt-2 text-[0.8125rem] font-semibold text-[var(--text)]">এই কোর্সে কোনো প্রকাশিত রুটিন নেই</p>
        <p className="mx-auto mt-1 max-w-md text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">
          প্রথমে রুটিন ম্যানেজার থেকে একটি প্ল্যান প্রকাশ করুন। প্রকাশিত রুটিন ছাড়া অটোমেশন কিছু বানাবে না।
        </p>
      </div>
    );
  }

  const audit = data.audit;
  const coverage = data.coverage;
  const actionable = audit?.missing.filter((row) => !row.stale) ?? [];
  const staleDays = audit?.missing.filter((row) => row.stale) ?? [];

  return (
    <div className="space-y-3">
      {/* ---------------------------------------------------------------- */}
      {/* Today's focus — the routine joined to real accuracy               */}
      {/* ---------------------------------------------------------------- */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2.5">
          <div className="min-w-0">
            <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">আজ যা পড়তে হবে</h2>
            <p className="text-[0.6875rem] text-[var(--text-muted)]">
              রুটিনের ব্লক আর শিক্ষার্থীদের পরীক্ষার ফল মিলিয়ে তৈরি সিদ্ধান্ত।
            </p>
          </div>
          <Badge tone="neutral">{data.today}</Badge>
        </div>
        <div className="space-y-2 p-3">
          {data.focus.length === 0 ? (
            <p className="py-3 text-center text-[0.6875rem] text-[var(--text-muted)]">
              আজকের জন্য রুটিনে কোনো ব্লক নেই।
            </p>
          ) : (
            data.focus.map((line, index) => (
              <div key={`${line.slot}-${index}`} className={cn("rounded-xl border px-3 py-2", TONE_CLASS[line.tone])}>
                <div className="flex items-baseline gap-2">
                  <span className="shrink-0 rounded-md bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[0.625rem] font-bold text-[var(--text-muted)]">
                    {line.slot}
                  </span>
                  <p className="min-w-0 text-[0.75rem] font-semibold leading-snug text-[var(--text)]">{line.headline}</p>
                </div>
                <p className="mt-1 text-[0.6875rem] leading-relaxed text-[var(--text-muted)]">{line.detail}</p>
              </div>
            ))
          )}
        </div>
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* Coverage                                                          */}
      {/* ---------------------------------------------------------------- */}
      <section className="grid gap-2 sm:grid-cols-4">
        <Stat
          label="রুটিনের দিন"
          value={coverage?.days ?? 0}
          icon={<CalendarClock className="size-3.5" aria-hidden />}
          tone="neutral"
        />
        <Stat
          label="পরীক্ষা আছে"
          value={coverage?.covered ?? 0}
          icon={<CalendarCheck2 className="size-3.5" aria-hidden />}
          tone="success"
        />
        <Stat
          label="পরীক্ষা নেই"
          value={actionable.length}
          icon={<AlertTriangle className="size-3.5" aria-hidden />}
          tone={actionable.length > 0 ? "danger" : "success"}
        />
        <Stat
          label="বন্ধ হওয়া দরকার"
          value={audit?.lifecycle.length ?? 0}
          icon={<CheckCircle2 className="size-3.5" aria-hidden />}
          tone={(audit?.lifecycle.length ?? 0) > 0 ? "warning" : "success"}
        />
      </section>

      {/* ---------------------------------------------------------------- */}
      {/* The two actions                                                   */}
      {/* ---------------------------------------------------------------- */}
      <section className="rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2.5">
          <div className="min-w-0">
            <h2 className="text-[0.8125rem] font-bold text-[var(--text)]">যা করা দরকার</h2>
            <p className="text-[0.6875rem] text-[var(--text-muted)]">
              {data.plan.title_bn} · {toBn(coverage?.covered ?? 0)}/{toBn(coverage?.days ?? 0)} দিনে পরীক্ষা আছে
            </p>
          </div>
          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => void load()} disabled={busy !== null}>
            <RefreshCw className="size-3" aria-hidden />
          </Button>
        </div>

        <div className="space-y-2 p-3">
          {actionable.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-500/30 dark:bg-amber-500/10">
              <div className="min-w-0">
                <p className="text-[0.75rem] font-semibold text-[var(--text)]">
                  {toBn(actionable.length)}টি দিনের পরীক্ষা এখনো তৈরি হয়নি
                </p>
                <p className="text-[0.6875rem] text-[var(--text-muted)]">
                  প্রথম {toBn(Math.min(actionable.slice(0, 3).length, 3))}টি:{" "}
                  {actionable.slice(0, 3).map((row) => row.date).join(", ")}
                  {actionable.length > 3 ? " …" : ""}
                </p>
              </div>
              <Button
                size="sm"
                onClick={() => void act("refill")}
                loading={busy === "refill"}
                disabled={busy !== null}
              >
                <Sparkles className="size-3.5" aria-hidden />
                পরীক্ষা তৈরি করুন
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2 rounded-xl border border-mint-200 bg-mint-50 px-3 py-2 dark:border-mint-600/30 dark:bg-mint-600/10">
              <CheckCircle2 className="size-4 shrink-0 text-mint-600 dark:text-mint-400" aria-hidden />
              <p className="text-[0.6875rem] font-medium text-[var(--text)]">
                রুটিনের প্রতিটি দিনে পরীক্ষা আছে — কিছু তৈরি করার দরকার নেই।
              </p>
            </div>
          )}

          {(audit?.lifecycle.length ?? 0) > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-muted)] px-3 py-2">
              <div className="min-w-0">
                <p className="text-[0.75rem] font-semibold text-[var(--text)]">
                  {toBn(audit?.lifecycle.length ?? 0)}টি পরীক্ষার সময় পেরিয়েছে, কিন্তু এখনো সক্রিয় দেখাচ্ছে
                </p>
                <p className="text-[0.6875rem] text-[var(--text-muted)]">
                  বন্ধ না করলে ছাত্ররা পুরোনো পরীক্ষা লিস্টে দেখবে।
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void act("lifecycle")}
                loading={busy === "lifecycle"}
                disabled={busy !== null}
              >
                <CheckCircle2 className="size-3.5" aria-hidden />
                বন্ধ করুন
              </Button>
            </div>
          ) : null}

          {staleDays.length > 0 ? (
            <p className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-[0.625rem] leading-relaxed text-[var(--text-subtle)]">
              {toBn(staleDays.length)}টি দিন ইতিমধ্যে পার হয়ে গেছে — সেগুলোর পরীক্ষা আর তৈরি হবে না, শুধু রেকর্ডে বাকি
              হিসেবে থাকবে।
            </p>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function Stat({
  label,
  value,
  icon,
  tone,
}: {
  label: string;
  value: number;
  icon: React.ReactNode;
  tone: "neutral" | "success" | "danger" | "warning";
}) {
  const toneClass = {
    neutral: "text-[var(--text-muted)]",
    success: "text-mint-600 dark:text-mint-400",
    danger: "text-red-600 dark:text-red-400",
    warning: "text-amber-600 dark:text-amber-400",
  }[tone];
  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
      <div className={cn("flex items-center gap-1.5", toneClass)}>
        {icon}
        <span className="text-[0.625rem] font-semibold">{label}</span>
      </div>
      <p className="mt-1 text-[1.25rem] font-bold leading-none text-[var(--text)]">{toBn(value)}</p>
    </div>
  );
}
