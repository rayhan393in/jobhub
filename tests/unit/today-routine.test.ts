import { describe, expect, it } from "vitest";
import {
  normalizeTodayRoutineTasks,
  persistTodayRoutineTaskStatus,
  routineSlotRank,
  routineUnitKey,
  setRoutineTaskStatus,
  summarizeRoutineGroup,
  summarizeTodayRoutine,
  type TodayRoutineTask,
} from "@/lib/today-routine";

function task(overrides: Partial<TodayRoutineTask> = {}): TodayRoutineTask {
  const base: TodayRoutineTask = {
    key: "",
    assignmentId: "assignment-1",
    courseId: "course-a",
    courseSlug: "bcs",
    courseTitleBn: "বিসিএস",
    courseOrder: 0,
    date: "2026-11-26",
    routineId: "routine-1",
    routineTitleBn: "দিন ১",
    slotLabel: "P1 Main · সকাল",
    taskKind: "study",
    subjectId: "subject-a",
    subjectTitleBn: "বাংলা",
    subjectOrder: 0,
    topicId: "topic-a",
    topicTitleBn: "ব্যাকরণ",
    topicOrder: 0,
    subtopicId: "subtopic-a",
    subtopicTitleBn: "ধ্বনি ও বর্ণ",
    subtopicOrder: 0,
    minutes: 30,
    objectiveBn: null,
    status: "pending",
  };
  const merged = { ...base, ...overrides };
  return { ...merged, key: routineUnitKey(merged) };
}

describe("assigned routine unit identity and progress", () => {
  it("shows no percentage for an empty assignment", () => {
    expect(summarizeTodayRoutine([])).toEqual({ done: 0, total: 0, percentage: null, available: true });
  });

  it("calculates partial and full progress from assigned units only", () => {
    const units = [task({ subtopicId: "st-1" }), task({ subtopicId: "st-2" }), task({ subtopicId: "st-3" })];
    expect(summarizeTodayRoutine(units.map((unit, index) => ({ ...unit, status: index === 0 ? "done" : "pending" }))))
      .toEqual({ done: 1, total: 3, percentage: 33, available: true });
    expect(summarizeTodayRoutine(units.map((unit) => ({ ...unit, status: "done" }))))
      .toEqual({ done: 3, total: 3, percentage: 100, available: true });
  });

  it("does not invent zero completion when the progress read is unavailable", () => {
    expect(summarizeTodayRoutine([task({ status: "unknown" })], false))
      .toEqual({ done: null, total: 1, percentage: null, available: false });
  });

  it("keeps a topic with no subtopics as its own assigned unit", () => {
    const first = task({ topicId: "topic-only-a", topicTitleBn: "একক টপিক", subtopicId: null, subtopicTitleBn: null, subtopicOrder: null });
    const second = task({ topicId: "topic-only-b", topicTitleBn: "আরেকটি একক টপিক", subtopicId: null, subtopicTitleBn: null, subtopicOrder: null });
    const normalized = normalizeTodayRoutineTasks([first, second]);

    expect(normalized).toHaveLength(2);
    expect(normalized.map((unit) => unit.key)).toContain(routineUnitKey({
      courseId: first.courseId,
      date: first.date,
      topicId: first.topicId,
      subtopicId: null,
    }));
    expect(summarizeTodayRoutine(normalized).total).toBe(2);
  });

  it("deduplicates duplicate assignments before counting or rendering", () => {
    const first = task({ assignmentId: "assignment-first", status: "pending" });
    const duplicate = task({ assignmentId: "assignment-duplicate", status: "done", slotLabel: "P2 Second · সকাল" });
    const distinct = task({ assignmentId: "assignment-other", subtopicId: "subtopic-b", subtopicTitleBn: "স্বরধ্বনি" });

    const normalized = normalizeTodayRoutineTasks([first, duplicate, distinct]);
    expect(normalized).toHaveLength(2);
    expect(normalized.filter((unit) => unit.status === "done")).toHaveLength(1);
    expect(summarizeTodayRoutine([first, duplicate, distinct])).toEqual({ done: 1, total: 2, percentage: 50, available: true });
  });

  it("keeps historical dates and separate courses out of one another's denominator", () => {
    const sameTaxonomy = task({ subtopicId: "shared-subtopic" });
    const anotherCourse = task({ courseId: "course-b", courseTitleBn: "পেট্রোবাংলা", subtopicId: "shared-subtopic" });
    const historical = task({ date: "2026-11-25", subtopicId: "shared-subtopic" });
    expect(summarizeTodayRoutine([sameTaxonomy, anotherCourse, historical]).total).toBe(3);
    expect(routineUnitKey(sameTaxonomy)).not.toBe(routineUnitKey(anotherCourse));
    expect(routineUnitKey(sameTaxonomy)).not.toBe(routineUnitKey(historical));
  });

  it("computes group percentages from task counts, not an average of percentages", () => {
    const oneTaskTopic = [task({ subtopicId: "only", status: "done" })];
    const threeTaskTopic = [
      task({ subtopicId: "one", status: "done" }),
      task({ subtopicId: "two", status: "pending" }),
      task({ subtopicId: "three", status: "pending" }),
    ];
    expect(summarizeRoutineGroup(oneTaskTopic).percentage).toBe(100);
    expect(summarizeRoutineGroup(threeTaskTopic).percentage).toBe(33);
    expect(summarizeRoutineGroup([...oneTaskTopic, ...threeTaskTopic])).toEqual({ done: 2, total: 4, percentage: 50, available: true });
  });

  it("preserves the plan's P1, P2, then P3/P4 order", () => {
    expect(["P3/P4 Third · evening", "P2 Second · noon", "P1 Main · morning"]
      .sort((a, b) => routineSlotRank(a) - routineSlotRank(b)))
      .toEqual(["P1 Main · morning", "P2 Second · noon", "P3/P4 Third · evening"]);
  });

  it("rolls an optimistic completion back when Supabase returns a failed write", async () => {
    const initial = [task({ status: "pending" })];
    const optimistic = setRoutineTaskStatus(initial, initial[0].key, "done");
    expect(summarizeTodayRoutine(optimistic).percentage).toBe(100);

    const request: typeof fetch = async () => new Response(JSON.stringify({ error: "write denied" }), { status: 500 });
    await expect(persistTodayRoutineTaskStatus(initial[0], "done", request)).rejects.toThrow("write denied");
    const rolledBack = setRoutineTaskStatus(optimistic, initial[0].key, "pending");
    expect(rolledBack[0].status).toBe("pending");
    expect(summarizeTodayRoutine(rolledBack)).toEqual({ done: 0, total: 1, percentage: 0, available: true });
  });
});
