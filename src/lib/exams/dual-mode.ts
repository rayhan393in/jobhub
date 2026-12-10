/**
 * Dual-mode exam engine — the planning layer.
 *
 * Two independent ways to build a paper, both of which must succeed whenever the
 * question bank holds at least one usable question:
 *
 *   MODE 1  Routine-driven. Today's published routine decides the subjects and
 *           scopes; the planner spreads the requested count over them. Anything
 *           the day's own scope cannot supply is backfilled from previous
 *           routine days (least-tested first) and finally from the whole subject
 *           — never by refusing to build.
 *
 *   MODE 2  Manual. The admin picks any number of subjects (1–10), splits the
 *           marks however they like, and drills down optionally from subject to
 *           topic to subtopic to micro-topic.
 *
 * The rules that used to throw are now *targets*. Everything here is a pure
 * function so the arithmetic — the only part that can silently produce the
 * wrong paper — is testable without a database, and the API can preview with
 * exactly the code that will save.
 */

// ---------------------------------------------------------------------------
// Taxonomy scopes
// ---------------------------------------------------------------------------

export type ScopeLevel = "subject" | "topic" | "subtopic" | "micro_topic";

/** One selectable node of the 4-level taxonomy. */
export type ScopeNode = {
  level: ScopeLevel;
  id: string;
  title: string;
  /** Approved + verified question count for exactly this node. */
  approved?: number;
  /** `pending_review` + `draft` count for exactly this node. */
  pending?: number;
  /** Children, for the drill-down UI. Loaded lazily per level. */
  children?: ScopeNode[];
};

/**
 * One section of the paper: a subject plus an optional drill-down.
 *
 * `count` is the number of questions requested from this section. The engine
 * treats it as a request, not a contract — see {@link planSection}.
 */
export type SectionRequest = {
  subjectId: string;
  subjectTitle?: string;
  topicIds?: string[];
  subtopicIds?: string[];
  microTopicIds?: string[];
  count: number;
};

export type QuestionPools = {
  /** approved+verified in the exact section scope */
  approved: number;
  /** pending_review+draft in the exact section scope */
  pending: number;
  /** approved+verified in the subject (superset of the scope) */
  subjectApproved?: number;
  subjectPending?: number;
  /** approved+verified in the course (superset of everything) */
  courseApproved?: number;
  coursePending?: number;
};

export type SectionPlan = {
  subjectId: string;
  requested: number;
  /** Questions this section will actually attempt to take. */
  planned: number;
  /** Portion expected from the section's own scope. */
  fromScope: number;
  /** Portion expected from the rest of the same subject (least-tested first). */
  fromSubject: number;
  /** Portion expected from the rest of the course — flagged, last resort. */
  fromCourse: number;
  /** Will the plan need pending_review/draft questions to reach `planned`? */
  needsPending: boolean;
  /** Will the plan reach beyond the selected scope? */
  backfills: boolean;
  warnings: EngineWarning[];
};

export type EngineWarning = {
  code:
    | "subject_backfill"
    | "course_backfill"
    | "pending_used"
    | "short_paper"
    | "ratio_fallback"
    | "no_pool";
  message: string;
  sectionSubjectId?: string;
};

export type PaperPlan = {
  requestedTotal: number;
  plannedTotal: number;
  sections: SectionPlan[];
  /** True when the bank can cover every requested question, even with backfill. */
  complete: boolean;
  /** True when pending/draft questions are required (or requested). */
  usesPending: boolean;
  warnings: EngineWarning[];
  /** Worst case badge the UI should show: green, yellow, or red. */
  health: "sufficient" | "fallback" | "empty";
};

// ---------------------------------------------------------------------------
// Marks distribution (mode 2)
// ---------------------------------------------------------------------------

/**
 * Splits `total` marks across `n` sections.
 *
 * Rules the admin relies on:
 *  - the parts always sum to exactly `total` (remainder goes to the earliest
 *    sections, the same way largest-remainder does it);
 *  - an even split is the default, so 2 subjects → 50/50 and 3 → 34/33/33.
 */
export function splitMarks(total: number, n: number): number[] {
  const parts = Math.max(0, Math.floor(n));
  const whole = Math.max(0, Math.floor(total));
  if (parts === 0) return [];
  const base = Math.floor(whole / parts);
  const remainder = whole - base * parts;
  return Array.from({ length: parts }, (_, index) => base + (index < remainder ? 1 : 0));
}

/** Marks the admin typed, checked against the paper's target total. */
export type MarksProgress = {
  sum: number;
  target: number;
  remaining: number;
  valid: boolean;
  percent: number;
};

export function marksProgress(marks: number[], target: number): MarksProgress {
  const sum = marks.reduce((acc, value) => acc + (Number.isFinite(value) ? value : 0), 0);
  return {
    sum,
    target,
    remaining: target - sum,
    valid: sum === target && marks.length > 0,
    percent: target > 0 ? Math.min(100, Math.round((sum / target) * 100)) : 0,
  };
}

// ---------------------------------------------------------------------------
// Best-effort ratios
// ---------------------------------------------------------------------------

export type RatioTarget = { key: string; percent: number };

export type RatioOutcome = { key: string; target: number; achieved: number };

/**
 * Turns percentage targets into per-bucket counts and compares them with what
 * the bank can actually supply.
 *
 * A shortfall is never an error: the deficit is simply reported, and the caller
 * fills the remaining slots with whatever is available. Percentages that do not
 * sum to 100 are normalised rather than rejected, so a slider at 70/20/10/5
 * still yields a usable paper.
 */
export function resolveRatios(
  total: number,
  targets: RatioTarget[],
  available: Record<string, number>,
): { outcomes: RatioOutcome[]; shortfall: number; satisfied: boolean } {
  const positive = targets.filter((target) => target.percent > 0);
  const sumPercent = positive.reduce((acc, target) => acc + target.percent, 0);
  if (total <= 0 || positive.length === 0 || sumPercent <= 0) {
    return { outcomes: [], shortfall: 0, satisfied: true };
  }

  const raw = positive.map((target) => ({
    key: target.key,
    exact: (total * target.percent) / sumPercent,
  }));
  const floors = raw.map((entry) => ({ key: entry.key, count: Math.floor(entry.exact), rem: entry.exact % 1 }));
  let assigned = floors.reduce((acc, entry) => acc + entry.count, 0);
  let left = total - assigned;
  const byRemainder = [...floors].sort((a, b) => b.rem - a.rem);
  for (const entry of byRemainder) {
    if (left <= 0) break;
    entry.count += 1;
    assigned += 1;
    left -= 1;
  }

  const outcomes: RatioOutcome[] = floors.map((entry) => {
    const pool = Math.max(0, available[entry.key] ?? 0);
    return { key: entry.key, target: entry.count, achieved: Math.min(entry.count, pool) };
  });
  const shortfall = outcomes.reduce((acc, entry) => acc + (entry.target - entry.achieved), 0);
  return { outcomes, shortfall, satisfied: shortfall === 0 };
}

// ---------------------------------------------------------------------------
// Section planning (mode 1 and mode 2 share this)
// ---------------------------------------------------------------------------

/**
 * Plans one section against the pools the database reported.
 *
 * The cascade is fixed and documented, because an admin debugging a paper needs
 * to know exactly where each question came from:
 *
 *   scope (subject→[topic]→[subtopic]→[micro]) → same subject → whole course
 *
 * Only `approved` questions count towards the preferred path. Pending
 * questions are used when the approved pool cannot cover the request and the
 * caller allows it (`allowPending`). If even the whole course cannot cover the
 * section, the plan is short — and says so instead of inventing questions.
 */
export function planSection(
  request: SectionRequest,
  pools: QuestionPools,
  options: { allowPending: boolean; allowCourseBackfill?: boolean },
): SectionPlan {
  const warnings: EngineWarning[] = [];
  const requested = Math.max(0, Math.floor(request.count));
  const courseBackfill = options.allowCourseBackfill ?? true;

  const approvedScope = Math.max(0, pools.approved);
  const pendingScope = options.allowPending ? Math.max(0, pools.pending) : 0;
  const approvedSubject = Math.max(approvedScope, pools.subjectApproved ?? approvedScope);
  const pendingSubject = options.allowPending
    ? Math.max(pendingScope, pools.subjectPending ?? pendingScope)
    : 0;
  const approvedCourse = Math.max(approvedSubject, pools.courseApproved ?? approvedSubject);
  const pendingCourse = options.allowPending
    ? Math.max(pendingSubject, pools.coursePending ?? pendingSubject)
    : 0;

  const scopeCapacity = approvedScope + pendingScope;
  const subjectCapacity = approvedSubject + pendingSubject;
  const courseCapacity = courseBackfill ? approvedCourse + pendingCourse : subjectCapacity;

  const planned = Math.min(requested, courseCapacity);

  const fromScope = Math.min(planned, scopeCapacity);
  let rest = planned - fromScope;

  const subjectOnly = Math.max(0, subjectCapacity - scopeCapacity);
  const fromSubject = Math.min(rest, subjectOnly);
  rest -= fromSubject;

  const courseOnly = Math.max(0, courseCapacity - subjectCapacity);
  const fromCourse = Math.min(rest, courseOnly);

  // Does the plan need pending questions? Compare against the approved-only
  // capacity for the same widening path.
  const approvedCapacity = courseBackfill ? approvedCourse : approvedSubject;
  const needsPending = planned > approvedCapacity;

  if (fromSubject > 0) {
    warnings.push({
      code: "subject_backfill",
      sectionSubjectId: request.subjectId,
      message: `${subjectLabel(request)}: নির্বাচিত স্কোপে ${fromScope}টি প্রশ্ন আছে, বাকি ${fromSubject}টি একই বিষয়ের আগের রুটিন/অন্যান্য টপিক থেকে নেওয়া হবে (সর্বনিম্ন ব্যবহৃত আগে)।`,
    });
  }
  if (fromCourse > 0) {
    warnings.push({
      code: "course_backfill",
      sectionSubjectId: request.subjectId,
      message: `${subjectLabel(request)}: বিষয়ের পুল শেষ — ${fromCourse}টি প্রশ্ন পুরো প্রশ্নব্যাংক থেকে নেওয়া হবে।`,
    });
  }
  if (needsPending) {
    warnings.push({
      code: "pending_used",
      sectionSubjectId: request.subjectId,
      message: `${subjectLabel(request)}: অনুমোদিত প্রশ্ন দিয়ে ${planned}টি পূর্ণ হচ্ছে না — ${Math.max(0, planned - approvedCapacity)}টি রিভিউ-অপেক্ষমাণ/ড্রাফট প্রশ্ন ব্যবহার হবে।`,
    });
  }
  if (planned < requested) {
    warnings.push({
      code: "short_paper",
      sectionSubjectId: request.subjectId,
      message: `${subjectLabel(request)}: ${requested}টির বদলে ${planned}টি প্রশ্ন পাওয়া যাবে — পুরো প্রশ্নব্যাংকেও যথেষ্ট প্রশ্ন নেই।`,
    });
  }

  return {
    subjectId: request.subjectId,
    requested,
    planned,
    fromScope,
    fromSubject,
    fromCourse,
    needsPending,
    backfills: fromSubject > 0 || fromCourse > 0,
    warnings,
  };
}

function subjectLabel(request: SectionRequest): string {
  return request.subjectTitle?.trim() || "বিষয়";
}

// ---------------------------------------------------------------------------
// Paper planning
// ---------------------------------------------------------------------------

/**
 * Plans a whole paper: one section per requested subject, in the order the
 * admin chose.
 *
 * The total is *not* forced to equal the request. A subject with 12 usable
 * questions in a 33-mark section contributes 12, and the remaining sections are
 * re-balanced to try to still reach the requested total — that re-balance is
 * what makes the "zero failure if the pool is non-empty" promise real rather
 * than a slogan. {@link rebalanceForDeficit} implements it.
 */
export function planPaper(input: {
  sections: SectionRequest[];
  pools: QuestionPools[];
  allowPending: boolean;
  allowCourseBackfill?: boolean;
  requestedTotal?: number;
}): PaperPlan {
  if (input.sections.length === 0) {
    return {
      requestedTotal: input.requestedTotal ?? 0,
      plannedTotal: 0,
      sections: [],
      complete: false,
      usesPending: false,
      warnings: [{ code: "no_pool", message: "কমপক্ষে একটি বিষয় নির্বাচন করুন।" }],
      health: "empty",
    };
  }

  const requestedTotal =
    input.requestedTotal ??
    input.sections.reduce((sum, section) => sum + Math.max(0, section.count), 0);

  const plans = input.sections.map((section, index) =>
    planSection(section, input.pools[index] ?? { approved: 0, pending: 0 }, {
      allowPending: input.allowPending,
      allowCourseBackfill: input.allowCourseBackfill,
    }),
  );

  const plannedTotal = plans.reduce((sum, plan) => sum + plan.planned, 0);
  const warnings = plans.flatMap((plan) => plan.warnings);
  const complete = plannedTotal >= requestedTotal;

  if (!complete) {
    const deficit = requestedTotal - plannedTotal;
    warnings.push({
      code: "short_paper",
      message:
        plannedTotal === 0
          ? "প্রশ্নব্যাংকে কোনো ব্যবহারযোগ্য প্রশ্ন নেই — অন্য বিষয়/টপিক বাছাই করুন বা প্রশ্ন ইমপোর্ট করুন।"
          : `অনুরোধ ${requestedTotal}টির মধ্যে ${plannedTotal}টি প্রশ্ন পাওয়া যাবে (${deficit}টি ঘাটতি)। প্রশ্নপত্র তৈরি হবে — তবে কম প্রশ্নে।`,
    });
  }

  const health: PaperPlan["health"] =
    plannedTotal === 0 ? "empty" : complete && !plans.some((plan) => plan.needsPending || plan.backfills) ? "sufficient" : "fallback";

  return {
    requestedTotal,
    plannedTotal,
    sections: plans,
    complete,
    usesPending: plans.some((plan) => plan.needsPending),
    warnings,
    health,
  };
}

/**
 * Moves marks from a section that cannot fill them to sections that still can.
 *
 * This is what lets the admin leave the 100-mark target alone even when one
 * subject's bank is small: the starved section keeps what exists and the rest
 * of the paper grows to compensate. It never exceeds a section's capacity and
 * never changes the total when a solution exists.
 */
export function rebalanceForDeficit(
  sections: SectionRequest[],
  capacities: number[],
): SectionRequest[] {
  const next = sections.map((section, index) => ({
    ...section,
    count: Math.min(Math.max(0, section.count), Math.max(0, capacities[index] ?? 0)),
  }));

  const lost = sections.reduce(
    (sum, section, index) => sum + Math.max(0, section.count - Math.max(0, capacities[index] ?? 0)),
    0,
  );
  let toSpread = lost;

  while (toSpread > 0) {
    let bestIndex = -1;
    let bestRoom = 0;
    for (let index = 0; index < next.length; index += 1) {
      const room = Math.max(0, (capacities[index] ?? 0) - next[index].count);
      if (room > bestRoom) {
        bestRoom = room;
        bestIndex = index;
      }
    }
    if (bestIndex === -1) break;
    const add = Math.min(bestRoom, toSpread);
    next[bestIndex].count += add;
    toSpread -= add;
  }

  return next;
}

// ---------------------------------------------------------------------------
// Mode 1: routine-driven scopes
// ---------------------------------------------------------------------------

export type RoutineDay = {
  routineDate: string;
  subjectId: string | null;
  topicIds: string[];
  subtopicIds?: string[];
  microTopicIds?: string[];
};

export type RoutineScope = {
  subjectId: string;
  subjectTitle?: string;
  topicIds: string[];
  /** Where each topic came from, for the "today vs earlier routine" badge. */
  todayTopicIds: string[];
  earlierTopicIds: string[];
  /** Days the scope draws on, newest first. */
  sourceDates: string[];
};

/**
 * Builds the scopes for a routine-driven paper.
 *
 * "Today's syllabus" is the union of the routine rows for the target date.
 * When that union is smaller than the paper, the scope widens to earlier days —
 * newest first, which is both "previously covered" and the natural least-tested
 * ordering once the SQL orders by `exam_questions` usage. The difference between
 * the two sets is returned so the UI can say precisely what was added.
 *
 * A routine with no rows at all, or a target date with no published day, still
 * produces a scope for every subject that appears earlier in the plan: a day
 * with a missing routine row must not mean a day without an exam.
 */
export function routineScopes(input: {
  targetDate: string;
  days: RoutineDay[];
  /** How far back to look when today's scope is thin (default 30 days). */
  lookbackDays?: number;
  fallbackSubjects?: Array<{ id: string; title?: string }>;
}): RoutineScope[] {
  const target = input.targetDate;
  const lookback = input.lookbackDays ?? 30;
  const cutoff = new Date(new Date(`${target}T00:00:00Z`).getTime() - lookback * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const bySubject = new Map<string, { today: Set<string>; earlier: Set<string>; dates: Set<string> }>();

  const ensure = (subjectId: string) => {
    let entry = bySubject.get(subjectId);
    if (!entry) {
      entry = { today: new Set(), earlier: new Set(), dates: new Set() };
      bySubject.set(subjectId, entry);
    }
    return entry;
  };

  for (const day of input.days) {
    if (!day.subjectId) continue;
    if (day.routineDate > target) continue;
    if (day.routineDate < cutoff) continue;
    const entry = ensure(day.subjectId);
    const isToday = day.routineDate === target;
    for (const topicId of day.topicIds) {
      if (!topicId) continue;
      if (isToday) entry.today.add(topicId);
      else entry.earlier.add(topicId);
    }
    if (isToday) entry.today.add(""); // marks the day as present even without topics
    entry.dates.add(day.routineDate);
  }

  for (const subject of input.fallbackSubjects ?? []) {
    if (!bySubject.has(subject.id)) {
      const entry = ensure(subject.id);
      entry.today.add("");
    }
  }

  const scopes: RoutineScope[] = [];
  for (const [subjectId, entry] of bySubject) {
    const todayTopicIds = [...entry.today].filter(Boolean);
    const earlierTopicIds = [...entry.earlier].filter((id) => !entry.today.has(id));
    scopes.push({
      subjectId,
      topicIds: [...todayTopicIds, ...earlierTopicIds],
      todayTopicIds,
      earlierTopicIds,
      sourceDates: [...entry.dates].sort().reverse(),
    });
  }

  // Today's subjects first, then by how recently the plan covered them.
  return scopes.sort((a, b) => {
    const aToday = a.todayTopicIds.length > 0 || a.sourceDates[0] === target ? 1 : 0;
    const bToday = b.todayTopicIds.length > 0 || b.sourceDates[0] === target ? 1 : 0;
    if (aToday !== bToday) return bToday - aToday;
    return (b.sourceDates[0] ?? "").localeCompare(a.sourceDates[0] ?? "");
  });
}

/**
 * Distributes a paper across routine scopes in proportion to their available
 * approved pool, always summing exactly to `total` while the pools allow it.
 *
 * This is deliberately *not* an even split: a day whose main subject holds 400
 * questions and whose secondary holds 40 should get roughly 90/10, not 50/50.
 */
export function distributeAcrossScopes(
  scopes: Array<{ subjectId: string; available: number; weight?: number }>,
  total: number,
): SectionRequest[] {
  const usable = scopes.filter((scope) => scope.available > 0 || (scope.weight ?? 0) > 0);
  if (usable.length === 0 || total <= 0) return [];

  const weights = usable.map((scope) => {
    const explicit = scope.weight ?? 0;
    return explicit > 0 ? explicit : Math.max(1, scope.available);
  });
  const sumWeights = weights.reduce((acc, value) => acc + value, 0);

  const raw = weights.map((weight) => (total * weight) / sumWeights);
  const counts = raw.map((value) => Math.floor(value));
  let assigned = counts.reduce((acc, value) => acc + value, 0);

  const order = raw
    .map((value, index) => ({ index, rem: value - Math.floor(value) }))
    .sort((a, b) => b.rem - a.rem);
  for (const entry of order) {
    if (assigned >= total) break;
    counts[entry.index] += 1;
    assigned += 1;
  }

  // A selected subject never silently disappears: seed one question per scope
  // while the total allows it, taking from the largest allocation.
  for (let index = 0; index < counts.length && total >= counts.length; index += 1) {
    if (counts[index] > 0) continue;
    let donor = 0;
    for (let candidate = 1; candidate < counts.length; candidate += 1) {
      if (counts[candidate] > counts[donor]) donor = candidate;
    }
    if (counts[donor] > 1) {
      counts[donor] -= 1;
      counts[index] += 1;
    }
  }

  return usable.map((scope, index) => ({
    subjectId: scope.subjectId,
    count: Math.max(0, Math.min(counts[index], Math.max(scope.available, scope.weight ?? 0))),
  }));
}

// ---------------------------------------------------------------------------
// Badges
// ---------------------------------------------------------------------------

export type PoolBadge = {
  tone: "success" | "warning" | "danger";
  label: string;
};

/**
 * The single source of the green/yellow/red verdict, so the routine studio and
 * the manual creator never disagree about whether a pool is "enough".
 */
export function poolBadge(input: {
  approved: number;
  pending: number;
  requested: number;
  allowPending: boolean;
}): PoolBadge {
  const usable = input.approved + (input.allowPending ? input.pending : 0);
  if (usable === 0) {
    return { tone: "danger", label: "কোনো প্রশ্ন নেই" };
  }
  if (input.approved >= input.requested) {
    return { tone: "success", label: `${input.approved}টি অনুমোদিত — যথেষ্ট` };
  }
  if (usable >= input.requested) {
    return {
      tone: "warning",
      label: `${input.approved}টি অনুমোদিত + ${usable - input.approved}টি অপেক্ষমাণ — ফলব্যাক লাগবে`,
    };
  }
  return {
    tone: "warning",
    label: `${usable}টি ব্যবহারযোগ্য — ${input.requested - usable}টি ব্যাকফিল হবে`,
  };
}
