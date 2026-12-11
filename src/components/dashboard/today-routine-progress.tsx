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
      <div className="flex min-h-28 w-full items-center gap-3 rounded-2xl border border-white/20 bg-white/[0.08] p-4 backdrop-blur-sm xl:w-64 xl:flex-none 2xl:w-[18rem]">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white/10 text-violet-100">
          <CalendarDays className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-[0.75rem] font-bold text-white">আজকের রুটিন</p>
          <p className="mt-1 break-words text-[0.875rem] font-bold leading-snug text-violet-100">{message}</p>
          <Link href="/routines" className="mt-1 inline-flex text-[0.6875rem] font-semibold text-white underline-offset-2 hover:underline">
            রুটিন দেখুন →
          </Link>
        </div>
      </div>
    );
  }

  if (!progressAvailable || summary.done === null || summary.percentage === null) {
    return (
      <div className="flex min-h-28 w-full items-center gap-3 rounded-2xl border border-white/20 bg-white/[0.08] p-4 backdrop-blur-sm xl:w-64 xl:flex-none 2xl:w-[18rem]">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white/10 text-violet-100">
          <CalendarDays className="size-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-[0.75rem] font-bold text-white">আজকের রুটিন</p>
          <p className="mt-1 break-words text-[0.875rem] font-bold leading-snug text-violet-100">{message}</p>
          <p className="mt-0.5 text-[0.6875rem] text-violet-200">{formatNumber(summary.total)}টি নির্ধারিত ইউনিট</p>
        </div>
      </div>
    );
  }

  const percentage = summary.percentage;
  const done = summary.done;
  return (
    <div className="flex w-full items-center gap-3 rounded-2xl border border-white/20 bg-white/[0.08] p-3 backdrop-blur-sm xl:w-auto">
      <div
        className="relative flex size-24 shrink-0 items-center justify-center rounded-full sm:size-28"
        style={{
          background: `conic-gradient(#4ade80 ${percentage * 3.6}deg, rgba(255,255,255,0.16) 0deg)`,
        }}
        role="img"
        aria-label={`আজকের নির্ধারিত রুটিনের ${formatNumber(percentage)} শতাংশ সম্পন্ন`}
      >
        <div className="absolute inset-[10%] flex flex-col items-center justify-center rounded-full bg-[#312370]">
          <span className="text-[1.5rem] font-extrabold tabular-nums leading-none text-white">
            {formatNumber(percentage)}%
          </span>
          <span className="mt-1 text-[0.5625rem] font-semibold text-violet-200">আজকের অগ্রগতি</span>
        </div>
      </div>
      <div className="min-w-0 flex-1 xl:w-36 xl:flex-none">
        <p className="flex items-center gap-1.5 text-[0.8125rem] font-bold text-white">
          <CalendarCheck2 className="size-4 shrink-0 text-emerald-300" aria-hidden />
          নির্ধারিত ইউনিট
        </p>
        <p className="mt-1 text-[0.75rem] font-semibold text-violet-100">
          {formatNumber(done)} / {formatNumber(summary.total)} সম্পন্ন
        </p>
        <Link href="#today-routine" className="mt-2 inline-flex text-[0.6875rem] font-bold text-white underline-offset-2 hover:underline">
          রুটিনে যান →
        </Link>
      </div>
      {done === summary.total ? <CheckCircle2 className="hidden size-5 shrink-0 text-emerald-300 sm:block" aria-hidden /> : null}
    </div>
  );
}
