/**
 * The exam lifecycle, expressed once.
 *
 * The database stores only FOUR real states — draft, published, cancelled,
 * completed — plus archived (added by 20261222000000_exam_management.sql).
 * "Scheduled", "Live", "Result Pending" and "Result Published" are NOT stored:
 * they are derived from `published` + the exam window + whether results have
 * been released.
 *
 * That is deliberate. Storing them would need a cron to move rows between
 * states, and a row stuck in the wrong state would break student queries, RLS
 * and analytics at the same time. Deriving them means the answer is always
 * correct at the moment it is asked, and the status shown in the admin table is
 * computed by the same function that gates the actions — so the badge and the
 * button can never disagree.
 */

export type StoredExamStatus = "draft" | "published" | "cancelled" | "completed" | "archived";

/** Everything the UI can show. Only the first five are ever written to the DB. */
export type DisplayExamStatus =
  | "draft"
  | "scheduled"
  | "live"
  | "completed"
  | "result_pending"
  | "result_published"
  | "cancelled"
  | "archived";

export type SyncStatus = "not_linked" | "synced" | "pending_review" | "out_of_sync" | "frozen" | "failed";

export type StatusTone = "neutral" | "brand" | "success" | "warning" | "danger" | "info" | "accent";

export const DISPLAY_STATUS_LABELS: Record<DisplayExamStatus, { bn: string; tone: StatusTone }> = {
  draft: { bn: "ড্রাফট", tone: "neutral" },
  scheduled: { bn: "নির্ধারিত", tone: "info" },
  live: { bn: "লাইভ", tone: "success" },
  completed: { bn: "সম্পন্ন", tone: "brand" },
  result_pending: { bn: "ফলাফল অপেক্ষমাণ", tone: "warning" },
  result_published: { bn: "ফলাফল প্রকাশিত", tone: "accent" },
  cancelled: { bn: "বাতিল", tone: "danger" },
  archived: { bn: "আর্কাইভ", tone: "neutral" },
};

export const SYNC_STATUS_LABELS: Record<SyncStatus, { bn: string; tone: StatusTone }> = {
  not_linked: { bn: "রুটিন-স্বাধীন", tone: "neutral" },
  synced: { bn: "সিঙ্কড", tone: "success" },
  pending_review: { bn: "অনুমোদন অপেক্ষমাণ", tone: "warning" },
  out_of_sync: { bn: "মিলছে না", tone: "danger" },
  frozen: { bn: "ফ্রোজেন", tone: "neutral" },
  failed: { bn: "ব্যর্থ", tone: "danger" },
};

/** The minimum an exam row needs for its status to be derivable. */
export type ExamTiming = {
  status: StoredExamStatus | string;
  starts_at: string;
  ends_at: string;
  result_release_at: string;
};

/**
 * Derives the display status. `released` comes from the exam's results
 * (`is_released`) — when unknown it is treated as not released, which is the
 * conservative answer (it never claims results exist when they might not).
 */
export function displayStatus(exam: ExamTiming, options: { released?: boolean; now?: Date } = {}): DisplayExamStatus {
  const nowDate = options.now ?? new Date();
  const now = nowDate.getTime();
  const starts = new Date(exam.starts_at).getTime();
  const ends = new Date(exam.ends_at).getTime();
  const release = new Date(exam.result_release_at).getTime();
  // Mirrors `jh_get_attempt_review` and `jh_leaderboard`: a publication time
  // that has passed means the result is out, whether or not the persisted
  // `is_released` flag has been swept yet. Without this the admin table read
  // every finished exam as "result pending" forever.
  const released = Boolean(options.released) || (Number.isFinite(release) && now >= release);

  if (exam.status === "archived") return "archived";
  if (exam.status === "cancelled") return "cancelled";
  if (exam.status === "draft") return "draft";
  // `completed` means the exam is over, whatever the window says — the only
  // question left is whether its results are out.
  if (exam.status === "completed") return released ? "result_published" : "result_pending";

  // published — the window wins first. Only a finished exam can have a
  // released result, so `released` must not short-circuit a running one.
  if (now < starts) return "scheduled";
  if (now <= ends) return "live";
  return released ? "result_published" : "result_pending";
}

/**
 * Is the exam's configuration frozen? Mirrors `jh_guard_exam_freeze()` exactly;
 * the DB remains the authority — this only lets the UI disable a control before
 * the admin clicks it.
 */
export function isFrozen(exam: ExamTiming, options: { hasSubmittedAttempts?: boolean; now?: Date } = {}): boolean {
  if (options.hasSubmittedAttempts) return true;
  if (["completed", "cancelled", "archived"].includes(exam.status)) return true;
  if (exam.status === "published" && (options.now ?? new Date()).getTime() >= new Date(exam.starts_at).getTime()) {
    return true;
  }
  return false;
}

/**
 * Allowed transitions of the state machine. Anything not listed here is refused
 * by the API before it reaches the database.
 *
 *   draft ──publish──▶ published ──(time)──▶ completed ──▶ archived
 *     │                    │
 *     └──cancel────────────┴──cancel──▶ cancelled ──▶ archived
 */
export type ExamAction = "publish" | "reschedule" | "cancel" | "complete" | "archive" | "restore" | "duplicate";

const TRANSITIONS: Record<ExamAction, StoredExamStatus[]> = {
  publish: ["draft"],
  reschedule: ["draft", "published"],
  cancel: ["draft", "published"],
  complete: ["published"],
  archive: ["draft", "published", "completed", "cancelled"],
  restore: ["archived"],
  duplicate: ["draft", "published", "completed", "cancelled", "archived"],
};

export function canPerform(
  action: ExamAction,
  exam: ExamTiming,
  options: { hasSubmittedAttempts?: boolean; now?: Date } = {},
): { allowed: boolean; reason?: string } {
  const stored = exam.status as StoredExamStatus;
  if (!TRANSITIONS[action].includes(stored)) {
    return { allowed: false, reason: `${DISPLAY_STATUS_LABELS[displayStatus(exam, options)].bn} অবস্থায় এই কাজ সম্ভব নয়।` };
  }
  const frozen = isFrozen(exam, options);
  if (frozen && (action === "publish" || action === "reschedule")) {
    return {
      allowed: false,
      reason: isFrozen(exam, { ...options, hasSubmittedAttempts: false })
        ? "পরীক্ষা শুরু হয়ে গেছে বা সম্পন্ন — সময় বা কনফিগ আর বদলানো যাবে না।"
        : "শিক্ষার্থীর জমা দেওয়া উত্তর আছে — কনফিগ আর বদলানো যাবে না।",
    };
  }
  return { allowed: true };
}

// ---------------------------------------------------------------------------
// Marks and question-count validation
// ---------------------------------------------------------------------------

export type ExamConfig = {
  question_count: number;
  total_marks: number;
  positive_marks: number;
  negative_marks: number;
  duration_minutes: number;
  pyq_count?: number;
  practice_count?: number;
};

/**
 * Validates an exam's own numbers before it can be published. These are all
 * self-consistency checks (no DB needed), and each returns a sentence an admin
 * can act on rather than a field name.
 */
export function configIssues(config: ExamConfig): string[] {
  const issues: string[] = [];

  if (config.question_count < 1) issues.push("প্রশ্নসংখ্যা কমপক্ষে ১ হতে হবে।");
  if (config.question_count > 200) issues.push("এক পরীক্ষায় ২০০-এর বেশি প্রশ্ন রাখা যায় না।");
  if (config.duration_minutes < 1) issues.push("সময়কাল কমপক্ষে ১ মিনিট হতে হবে।");
  if (config.positive_marks <= 0) issues.push("সঠিক উত্তরের নম্বর শূন্যের বেশি হতে হবে।");
  if (config.negative_marks < 0) issues.push("ভুল উত্তরের নম্বর ঋণাত্মক হতে পারবে না।");

  const expected = round2(config.question_count * config.positive_marks);
  if (Math.abs(expected - round2(config.total_marks)) > 0.001) {
    issues.push(
      `মোট নম্বর মিলছে না: ${config.question_count} প্রশ্ন × ${config.positive_marks} = ${expected}, কিন্তু মোট নম্বর দেওয়া আছে ${config.total_marks}।`,
    );
  }

  if (config.negative_marks > config.positive_marks) {
    issues.push("ভুল উত্তরের নম্বর সঠিক উত্তরের নম্বরের চেয়ে বেশি হতে পারে না।");
  }

  const pyq = config.pyq_count ?? 0;
  const practice = config.practice_count ?? 0;
  if (pyq + practice > config.question_count) {
    issues.push(`PYQ (${pyq}) + প্র্যাকটিস (${practice}) = ${pyq + practice}, যা মোট প্রশ্ন ${config.question_count}-এর চেয়ে বেশি।`);
  }
  return issues;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// ---------------------------------------------------------------------------
// Availability — can this exam actually be built from the bank?
// ---------------------------------------------------------------------------

export type AvailabilityNeed = {
  label: string;
  /** Verified+approved questions in the bank for this scope. */
  available: number;
  required: number;
};

export type AvailabilityReport = {
  ok: boolean;
  /** Total shortfall across scopes, used for a single number in the KPI row. */
  shortfall: number;
  lines: { label: string; available: number; required: number; missing: number }[];
};

/**
 * Compares what an exam asks for against what the question bank holds.
 * The numbers come from `jh_question_availability` / `jh_pyq_availability`;
 * this function only does the arithmetic and the wording.
 */
export function availabilityReport(needs: AvailabilityNeed[]): AvailabilityReport {
  const lines = needs.map((need) => ({
    label: need.label,
    available: need.available,
    required: need.required,
    missing: Math.max(0, need.required - need.available),
  }));
  const shortfall = lines.reduce((total, line) => total + line.missing, 0);
  return { ok: shortfall === 0, shortfall, lines };
}

// ---------------------------------------------------------------------------
// Scheduling helpers (Dhaka wall-clock, stored as +06:00)
// ---------------------------------------------------------------------------

export const DHAKA_OFFSET = "+06:00";

export function parseTimeOfDay(value: string): { hours: number; minutes: number } | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

/** Builds the ISO instant for a Dhaka date + wall-clock time. */
export function dhakaInstant(dateKey: string, timeOfDay: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const time = parseTimeOfDay(timeOfDay);
  if (!time) return null;
  return `${dateKey}T${String(time.hours).padStart(2, "0")}:${String(time.minutes).padStart(2, "0")}:00${DHAKA_OFFSET}`;
}

export function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60_000).toISOString();
}

/**
 * Detects two published/live exams of the same course whose windows overlap —
 * a real risk now that daily (21:00) and weekly exams both exist.
 */
export function findOverlap(
  candidate: { id?: string; course_id: string; starts_at: string; ends_at: string },
  existing: { id: string; course_id: string; starts_at: string; ends_at: string; status: string }[],
): { id: string; starts_at: string } | null {
  const start = new Date(candidate.starts_at).getTime();
  const end = new Date(candidate.ends_at).getTime();
  for (const row of existing) {
    if (row.id === candidate.id) continue;
    if (row.course_id !== candidate.course_id) continue;
    // Only exams that are (or will be) visible to students can collide.
    if (row.status !== "published" && row.status !== "draft") continue;
    const otherStart = new Date(row.starts_at).getTime();
    const otherEnd = new Date(row.ends_at).getTime();
    if (start < otherEnd && otherStart < end) return { id: row.id, starts_at: row.starts_at };
  }
  return null;
}
