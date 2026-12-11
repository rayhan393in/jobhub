"use client";

import * as React from "react";
import Link from "next/link";
import { CalendarCheck2, CalendarDays, CheckCircle2 } from "lucide-react";
import { formatNumber } from "@/lib/format";
import {
  normalizeTodayRoutineTasks,
  persistTodayRoutineTaskStatus,
  setRoutineTaskStatus,
  summarizeTodayRoutine,
  type TodayRoutineTask,
  type TodayRoutineStatus,
} from "@/lib/today-routine";

type TodayRoutineProgressContextValue = {
  tasks: TodayRoutineTask[];
  pendingKeys: Set<string>;
  saveError: string | null;
  summary: ReturnType<typeof summarizeTodayRoutine>;
  sourceAvailable: boolean;
  progressAvailable: boolean;
  toggleTask: (key: string) => Promise<void>;
};

const TodayRoutineProgressContext = React.createContext<TodayRoutineProgressContextValue | null>(null);

export function TodayRoutineProgressProvider({
  initialTasks,
  sourceAvailable = true,
  progressAvailable = true,
  children,
}: {
  initialTasks: TodayRoutineTask[];
  sourceAvailable?: boolean;
  progressAvailable?: boolean;
  children: React.ReactNode;
}) {
  const [tasks, setTasks] = React.useState<TodayRoutineTask[]>(() => normalizeTodayRoutineTasks(initialTasks));
  const [pendingKeys, setPendingKeys] = React.useState<Set<string>>(() => new Set());
  const pendingRef = React.useRef<Set<string>>(new Set());
  const [saveError, setSaveError] = React.useState<string | null>(null);

  const toggleTask = React.useCallback(
    async (key: string) => {
      if (!progressAvailable || pendingRef.current.has(key)) return;
      const task = tasks.find((candidate) => candidate.key === key);
      if (!task || task.status === "unknown") return;

      const previousStatus = task.status;
      const nextStatus: TodayRoutineStatus = previousStatus === "done" ? "pending" : "done";
      pendingRef.current.add(key);
      setPendingKeys(new Set(pendingRef.current));
      setSaveError(null);
      setTasks((current) => setRoutineTaskStatus(current, key, nextStatus));

      try {
        await persistTodayRoutineTaskStatus(task, nextStatus);
      } catch (error) {
        // A failed write cannot remain visible as saved: restore the previous
        // state for this exact assigned unit; other simultaneous writes survive.
        setTasks((current) => setRoutineTaskStatus(current, key, previousStatus));
        setSaveError(
          error instanceof Error && error.message
            ? error.message
            : "অগ্রগতি সংরক্ষণ হয়নি — ইন্টারনেট দেখে আবার চেষ্টা করুন।",
        );
      } finally {
        pendingRef.current.delete(key);
        setPendingKeys(new Set(pendingRef.current));
      }
    },
    [tasks, progressAvailable],
  );

  const summary = React.useMemo(() => summarizeTodayRoutine(tasks, progressAvailable), [tasks, progressAvailable]);
  const value = React.useMemo(
    () => ({ tasks, pendingKeys, saveError, summary, sourceAvailable, progressAvailable, toggleTask }),
    [tasks, pendingKeys, saveError, summary, sourceAvailable, progressAvailable, toggleTask],
  );

  return <TodayRoutineProgressContext.Provider value={value}>{children}</TodayRoutineProgressContext.Provider>;
}

export function useTodayRoutineProgress(): TodayRoutineProgressContextValue {
  const context = React.useContext(TodayRoutineProgressContext);
  if (!context) throw new Error("TodayRoutineProgressProvider is missing");
  return context;
}

/** The hero reads the same live status and exact assigned-unit denominator as the routine list. */
export function TodayRoutineHeroProgress() {
  const { summary, sourceAvailable, progressAvailable } = useTodayRoutineProgress();

  const message = !sourceAvailable
    ? "আজকের রুটিনের তথ্য লোড করা যায়নি"
    : summary.total === 0
      ? "রুটিন নির্ধারিত হয়নি"
      : "সংরক্ষিত অগ্রগতি লোড করা যায়নি";
  if (!sourceAvailable || summary.total === 0) {
    return (
      <div className="flex min-h-28 w-full items-center gap-3 rounded-[1.4rem] border border-white/15 bg-gradient-to-br from-white/[0.14] via-white/[0.08] to-white/[0.04] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] backdrop-blur-xl xl:min-h-full xl:flex-col xl:justify-center xl:gap-4 xl:px-5 xl:py-6 xl:text-center">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-amber-200/15 text-amber-100 ring-1 ring-white/10 shadow-inner xl:size-14">
          <CalendarDays className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 xl:w-full">
          <p className="text-[0.75rem] font-bold text-white">আজকের রুটিন</p>
          <p className="mt-1 break-words text-[0.875rem] font-bold leading-snug text-violet-100 xl:text-balance">{message}</p>
          <Link href="/routines" className="mt-2 inline-flex min-h-8 items-center rounded-full border border-white/15 bg-white/[0.08] px-3 text-[0.6875rem] font-bold text-white underline-offset-2 transition hover:bg-white/[0.16] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200">
            রুটিন দেখুন →
          </Link>
        </div>
      </div>
    );
  }

  if (!progressAvailable || summary.done === null || summary.percentage === null) {
    return (
      <div className="flex min-h-28 w-full items-center gap-3 rounded-[1.4rem] border border-white/15 bg-gradient-to-br from-white/[0.14] via-white/[0.08] to-white/[0.04] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] backdrop-blur-xl xl:min-h-full xl:flex-col xl:justify-center xl:gap-4 xl:px-5 xl:py-6 xl:text-center">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-amber-200/15 text-amber-100 ring-1 ring-white/10 shadow-inner xl:size-14">
          <CalendarDays className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 xl:w-full">
          <p className="text-[0.75rem] font-bold text-white">আজকের রুটিন</p>
          <p className="mt-1 break-words text-[0.875rem] font-bold leading-snug text-violet-100 xl:text-balance">{message}</p>
          <p className="mt-1 text-[0.6875rem] text-violet-200">{formatNumber(summary.total)}টি নির্ধারিত ইউনিট</p>
        </div>
      </div>
    );
  }

  const percentage = summary.percentage;
  const done = summary.done;
  return (
    <div className="relative flex w-full items-center gap-3 rounded-[1.4rem] border border-white/15 bg-gradient-to-br from-white/[0.15] via-white/[0.08] to-white/[0.045] p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_18px_38px_-24px_rgba(0,0,0,0.8)] backdrop-blur-xl xl:min-h-full xl:flex-col xl:justify-center xl:gap-4 xl:p-5">
      <div
        className="relative flex size-24 shrink-0 items-center justify-center rounded-full p-[4px] shadow-[0_0_28px_-12px_rgba(134,239,172,0.8)] sm:size-28"
        style={{
          background: `conic-gradient(#86efac ${percentage * 3.6}deg, rgba(255,255,255,0.16) 0deg)`,
        }}
        role="img"
        aria-label={`আজকের নির্ধারিত রুটিনের ${formatNumber(percentage)} শতাংশ সম্পন্ন`}
      >
        <div className="absolute inset-[7%] flex flex-col items-center justify-center rounded-full border border-white/10 bg-gradient-to-br from-[#281c61] to-[#352875] shadow-[inset_0_2px_8px_rgba(0,0,0,0.25)]">
          <span className="text-[1.5rem] font-extrabold tabular-nums leading-none text-white">
            {formatNumber(percentage)}%
          </span>
          <span className="mt-1 text-[0.5625rem] font-semibold text-violet-200">আজকের অগ্রগতি</span>
        </div>
      </div>
      <div className="min-w-0 flex-1 xl:w-full xl:flex-none xl:text-center">
        <p className="flex items-center gap-1.5 text-[0.8125rem] font-bold text-white xl:justify-center">
          <CalendarCheck2 className="size-4 shrink-0 text-emerald-300" aria-hidden />
          নির্ধারিত ইউনিট
        </p>
        <p className="mt-1 text-[0.75rem] font-semibold text-violet-100">
          {formatNumber(done)} / {formatNumber(summary.total)} সম্পন্ন
        </p>
        <Link href="#today-routine" className="mt-2 inline-flex min-h-8 items-center rounded-full border border-white/15 bg-white/[0.08] px-3 text-[0.6875rem] font-bold text-white underline-offset-2 transition hover:bg-white/[0.16] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200">
          রুটিনে যান →
        </Link>
      </div>
      {done === summary.total ? <CheckCircle2 className="absolute right-3 top-3 hidden size-5 shrink-0 text-emerald-300 sm:block xl:right-4 xl:top-4" aria-hidden /> : null}
    </div>
  );
}
