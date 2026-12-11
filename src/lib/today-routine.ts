/**
 * The dashboard's assigned routine unit is one first-study assignment for a
 * distinct topic/subtopic on one course and one Dhaka-local day. Keeping the
 * identity and denominator helpers pure lets the hero, checklist, and tests
 * share exactly the same calculation.
 */
export type TodayRoutineStatus = "pending" | "done";
export type TodayRoutineRecordStatus = TodayRoutineStatus | "unknown";

export type TodayRoutineTask = {
  key: string;
  assignmentId: string;
  courseId: string;
  courseSlug: string | null;
  courseTitleBn: string;
  courseOrder: number;
  date: string;
  routineId: string;
  routineTitleBn: string;
  slotLabel: string | null;
  taskKind: string;
  subjectId: string;
  subjectTitleBn: string;
  subjectOrder: number;
  topicId: string;
  topicTitleBn: string;
  topicOrder: number;
  /** Null only for a real topic-level assignment to a topic with no subtopics. */
  subtopicId: string | null;
  subtopicTitleBn: string | null;
  subtopicOrder: number | null;
  minutes: number;
  objectiveBn: string | null;
  status: TodayRoutineRecordStatus;
};

export type RoutineProgressSummary = {
  /** Null when the saved progress query failed; zero is never fabricated. */
  done: number | null;
  total: number;
  /** Null for an empty assignment or unavailable saved progress. */
  percentage: number | null;
  available: boolean;
};

export type RoutineUnitIdentity = Pick<
  TodayRoutineTask,
  "courseId" | "date" | "topicId" | "subtopicId"
>;

/**
 * The same taxonomy unit can exist in separate courses and on historical days;
 * both course and date are therefore part of its identity. Topic-only units use
 * the topic ID as their leaf and cannot collide with a real subtopic ID.
 */
export function routineUnitKey(unit: RoutineUnitIdentity): string {
  const leaf = unit.subtopicId ? `subtopic:${unit.subtopicId}` : `topic:${unit.topicId}`;
  return `${unit.courseId}:${unit.date}:${unit.topicId}:${leaf}`;
}

/** P1/P2/P3(P4) are kept in the plan's actual study order. */
export function routineSlotRank(slotLabel: string | null | undefined): number {
  if (slotLabel?.startsWith("P1 Main")) return 0;
  if (slotLabel?.startsWith("P2 Second")) return 1;
  if (slotLabel?.startsWith("P3/P4 Third")) return 2;
  return 3;
}

function compareTasks(a: TodayRoutineTask, b: TodayRoutineTask): number {
  return (
    a.courseOrder - b.courseOrder ||
    a.subjectOrder - b.subjectOrder ||
    routineSlotRank(a.slotLabel) - routineSlotRank(b.slotLabel) ||
    a.topicOrder - b.topicOrder ||
    (a.subtopicOrder ?? Number.MAX_SAFE_INTEGER) - (b.subtopicOrder ?? Number.MAX_SAFE_INTEGER) ||
    a.key.localeCompare(b.key)
  );
}

/**
 * Defensively collapse duplicate assignment rows before they can affect the
 * visible list or denominator. A completed record wins if duplicate legacy
 * rows disagree; the first syllabus/slot-ordered row supplies the display data.
 */
export function normalizeTodayRoutineTasks(tasks: TodayRoutineTask[]): TodayRoutineTask[] {
  const distinct = new Map<string, TodayRoutineTask>();
  for (const task of [...tasks].sort(compareTasks)) {
    const key = routineUnitKey(task);
    const existing = distinct.get(key);
    if (!existing) {
      distinct.set(key, { ...task, key });
    } else if (task.status === "done" && existing.status !== "done") {
      distinct.set(key, { ...existing, status: "done" });
    }
  }
  return [...distinct.values()];
}

/**
 * Progress is always calculated from distinct assigned units, never routine
 * rows, syllabus totals, or an average of topic/subject percentages.
 */
export function summarizeTodayRoutine(
  tasks: TodayRoutineTask[],
  available = true,
): RoutineProgressSummary {
  const distinct = normalizeTodayRoutineTasks(tasks);
  const total = distinct.length;
  if (!available) return { done: null, total, percentage: null, available: false };
  const done = distinct.filter((task) => task.status === "done").length;
  return {
    done,
    total,
    percentage: total === 0 ? null : Math.round((done / total) * 100),
    available: true,
  };
}

/** Child counters used for both topic and subject progress labels. */
export function summarizeRoutineGroup(
  tasks: TodayRoutineTask[],
  available = true,
): RoutineProgressSummary {
  return summarizeTodayRoutine(tasks, available);
}

/** Immutable helper shared by the optimistic UI and rollback tests. */
export function setRoutineTaskStatus(
  tasks: TodayRoutineTask[],
  key: string,
  status: TodayRoutineStatus,
): TodayRoutineTask[] {
  return tasks.map((task) => (task.key === key ? { ...task, status } : task));
}

/** Persist one explicit unit tick; the caller owns optimistic state/rollback. */
export async function persistTodayRoutineTaskStatus(
  task: TodayRoutineTask,
  status: TodayRoutineStatus,
  request: typeof fetch = fetch,
): Promise<void> {
  const response = await request("/api/routines/progress", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      courseId: task.courseId,
      routineId: task.routineId,
      assignmentId: task.assignmentId,
      subjectId: task.subjectId,
      topicId: task.topicId,
      subtopicId: task.subtopicId,
      date: task.date,
      status,
      minutesSpent: status === "done" ? task.minutes : 0,
    }),
  });
  const payload = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (!response.ok) {
    throw new Error(typeof payload?.error === "string" ? payload.error : "অগ্রগতি সংরক্ষণ করা যায়নি।");
  }
}
