/**
 * Routine plan shapes shared by the admin builder, the import wizard and the
 * API. Kept dependency-free (same convention as `src/lib/routines/parse.ts`)
 * so a browser preview and the server validation can never disagree.
 *
 * Two rules drive everything here:
 *
 *   1. Nothing is invented. A session's priority is READ FROM its slot label
 *      ("P1 Main · ২ ঘণ্টা"), and a plan's day number is derived from its start
 *      date. Neither is stored a second time, so neither can drift.
 *   2. Courses that don't use P1/P2/P3 labels (petrobangla uses "সকাল ৯:১৫–
 *      ১১:০০") must not be forced into that vocabulary — a slot that doesn't
 *      parse as a priority simply has no priority, and the UI shows the label.
 */

export type RoutinePlanStatus = "draft" | "published" | "archived";

export type RoutinePlan = {
  id: string;
  course_id: string;
  title_bn: string;
  title_en: string;
  description_bn: string | null;
  duration_days: number;
  start_date: string | null;
  end_date: string | null;
  target_bn: string | null;
  level: "beginner" | "standard" | "advanced" | "revision";
  status: RoutinePlanStatus;
  created_at: string;
  updated_at: string;
  published_at: string | null;
};

/** A study session — one `routines` row, trimmed to what the builder needs. */
export type PlanSession = {
  id: string;
  plan_id: string | null;
  course_id: string;
  routine_date: string;
  slot_label: string | null;
  title_bn: string;
  subject_id: string | null;
  topic_id: string | null;
  subtopic_id: string | null;
  topic_ids: string[];
  subtopic_ids: string[];
  minutes: number;
  task_kind: string | null;
  status: string;
  focus_note_bn: string | null;
  subject_title_bn?: string | null;
  topic_title_bn?: string | null;
  subtopic_title_bn?: string | null;
};

export const LEVEL_LABELS: Record<RoutinePlan["level"], string> = {
  beginner: "প্রাথমিক",
  standard: "স্ট্যান্ডার্ড",
  advanced: "উন্নত",
  revision: "রিভিশন",
};

export const PLAN_STATUS_LABELS: Record<RoutinePlanStatus, string> = {
  draft: "ড্রাফট",
  published: "প্রকাশিত",
  archived: "আর্কাইভড",
};

export const MODE_LABELS: Record<string, string> = {
  create: "নতুন প্ল্যান তৈরি",
  append: "দিন যোগ করুন",
  update: "মিলে যাওয়া সেশন হালনাগাদ",
  replace: "পুরো প্ল্যান প্রতিস্থাপন",
};

/** "P1 Main · ২ ঘণ্টা" → "P1"; "বিকাল ৩:৩০–৫:৩০" → null. */
export function priorityFromSlot(slotLabel: string | null | undefined): string | null {
  if (!slotLabel) return null;
  const match = /(?:^|[^A-Za-z0-9])(P[1-4])(?![0-9])/i.exec(slotLabel);
  return match ? match[1].toUpperCase() : null;
}

/** Whole days between two ISO dates, both counted as calendar days (Dhaka-safe). */
export function planDayNumber(startDate: string | null, date: string): number | null {
  if (!startDate) return null;
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const day = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(day)) return null;
  return Math.floor((day - start) / 86_400_000) + 1;
}

export type PlanDay = {
  date: string;
  dayNumber: number | null;
  sessions: PlanSession[];
  totalMinutes: number;
};

/**
 * Groups sessions into days, ordered by date then by the session's own order.
 * Days are the unit the admin edits, so this is the only place that decides
 * what a "day" is — the builder, the KPI cards and the student preview all use
 * the result instead of re-deriving it.
 */
export function groupSessionsByDay(sessions: PlanSession[], startDate: string | null): PlanDay[] {
  const byDate = new Map<string, PlanSession[]>();
  for (const session of sessions) {
    const list = byDate.get(session.routine_date);
    if (list) list.push(session);
    else byDate.set(session.routine_date, [session]);
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, list]) => ({
      date,
      dayNumber: planDayNumber(startDate, date),
      sessions: sortSessions(list),
      totalMinutes: list.reduce((sum, session) => sum + session.minutes, 0),
    }));
}

/**
 * Orders a day's sessions the way the routine is meant to be studied: P1 → P4,
 * then anything without a priority, then by slot label / creation order. This
 * is display order only — `routines` has no sequence column and adding one
 * would duplicate the ordering the labels already encode.
 */
export function sortSessions(sessions: PlanSession[]): PlanSession[] {
  const rank = (session: PlanSession) => {
    const priority = priorityFromSlot(session.slot_label);
    return priority ? Number(priority.slice(1)) : 99;
  };
  return [...sessions].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    return (a.slot_label ?? "").localeCompare(b.slot_label ?? "", "bn");
  });
}

export type PlanStats = {
  dayCount: number;
  sessionCount: number;
  totalMinutes: number;
  publishedDays: number;
  draftDays: number;
  archivedDays: number;
  firstDate: string | null;
  lastDate: string | null;
  /** Declared duration vs. the days that actually have sessions. */
  durationGap: number | null;
};

/**
 * KPI numbers for the overview. Every value comes from the sessions that were
 * actually loaded — there is no placeholder and no rounding-up of a short plan.
 */
export function planStats(sessions: PlanSession[], plan?: Pick<RoutinePlan, "duration_days"> | null): PlanStats {
  const days = groupSessionsByDay(sessions, null);
  const byStatus = (status: string) =>
    days.filter((day) => day.sessions.every((session) => session.status === status)).length;
  return {
    dayCount: days.length,
    sessionCount: sessions.length,
    totalMinutes: sessions.reduce((sum, session) => sum + session.minutes, 0),
    publishedDays: byStatus("published"),
    draftDays: byStatus("draft"),
    archivedDays: byStatus("archived") + byStatus("cancelled"),
    firstDate: days[0]?.date ?? null,
    lastDate: days.at(-1)?.date ?? null,
    durationGap: plan ? plan.duration_days - days.length : null,
  };
}

/** "৩ ঘণ্টা ৪৫ মিনিট" — the routine's own unit, used on every surface. */
export function formatMinutes(minutes: number): string {
  if (minutes <= 0) return "০ মিনিট";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const bn = (value: number) => value.toLocaleString("bn-BD", { useGrouping: false });
  if (hours === 0) return `${bn(rest)} মিনিট`;
  if (rest === 0) return `${bn(hours)} ঘণ্টা`;
  return `${bn(hours)} ঘণ্টা ${bn(rest)} মিনিট`;
}

/**
 * Pre-publish gate. Mirrors what the API enforces before flipping a plan to
 * `published`, so the admin sees the same verdict the server will give.
 * Returns an empty array when the plan is safe to publish.
 */
export function publishBlockers(input: {
  sessions: PlanSession[];
  planStartDate: string | null;
  courseSubjectIds: string[];
}): string[] {
  const blockers: string[] = [];
  const { sessions, planStartDate, courseSubjectIds } = input;

  if (sessions.length === 0) {
    blockers.push("প্ল্যানে কোনো সেশন নেই — প্রকাশ করার আগে অন্তত একটি দিন যোগ করুন।");
    return blockers;
  }

  const allowed = new Set(courseSubjectIds);
  const foreign = sessions.filter((session) => session.subject_id && !allowed.has(session.subject_id));
  if (foreign.length > 0) {
    blockers.push(
      `${foreign.length}টি সেশনের বিষয় এই কোর্সের নয় — বিষয়/টপিক কোর্স-মালিকানা যাচাই করুন।`,
    );
  }

  if (!planStartDate) {
    blockers.push("প্ল্যানের শুরুর তারিখ নেই — দিন নম্বর ও ছাত্র-ভিউ ঠিক করতে তারিখ দিন।");
  } else {
    const dates = [...new Set(sessions.map((session) => session.routine_date))].sort();
    const invalid = dates.filter((date) => Number.isNaN(Date.parse(`${date}T00:00:00Z`)));
    if (invalid.length > 0) blockers.push(`${invalid.length}টি দিনের তারিখ অবৈধ।`);
    if (dates[0] && dates[0] < planStartDate) {
      blockers.push(`প্রথম সেশনের তারিখ (${dates[0]}) শুরুর তারিখের (${planStartDate}) আগে।`);
    }
  }

  const withoutSubject = sessions.filter((session) => !session.subject_id).length;
  if (withoutSubject > 0) {
    blockers.push(`${withoutSubject}টি সেশনে বিষয় নেই — শুধু বিষয়বিহীন কার্যক্রম (মডেল টেস্ট, রিভিশন) রাখা যায়।`);
  }

  // Same subject twice in the same slot of the same day is the one duplication
  // the DB index forbids; catching it here gives the admin a readable reason
  // instead of a constraint error.
  const seen = new Set<string>();
  let duplicates = 0;
  for (const session of sessions) {
    const key = [session.routine_date, session.subject_id ?? "-", session.topic_id ?? "-", session.slot_label ?? "-"].join("|");
    if (seen.has(key)) duplicates += 1;
    else seen.add(key);
  }
  if (duplicates > 0) blockers.push(`${duplicates}টি সেশন একই দিনের একই স্লটে পুনরাবৃত্ত — ডুপ্লিকেট সরান।`);

  return blockers;
}
