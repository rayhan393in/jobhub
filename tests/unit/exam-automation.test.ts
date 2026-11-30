import { describe, expect, it } from "vitest";
import {
  computeCoverage, decideForChange, detectIssues, findLinkedExam, planSync, resolveRule, wantsExamForDay,
  type DetectedChange, type GenerationRule, type LinkedExam,
} from "@/lib/exams/automation";

const NOW = new Date("2026-11-27T12:00:00+06:00");
const COURSE = "course-bcs";

function rule(over: Partial<GenerationRule> = {}): GenerationRule {
  return {
    id: "rule-1",
    course_id: COURSE,
    plan_id: null,
    name_bn: "ডিফল্ট",
    generation_policy: "one_per_day",
    selected_days: [],
    weekdays: [],
    question_count: 100,
    pyq_count: 60,
    practice_count: 40,
    duration_minutes: 60,
    published_sync: "approval",
    follow_date_changes: false,
    is_enabled: true,
    ...over,
  };
}

function exam(over: Partial<LinkedExam> = {}): LinkedExam {
  return {
    id: "exam-1",
    course_id: COURSE,
    title_bn: "দৈনিক MCQ",
    status: "draft",
    sync_status: "synced",
    source_plan_id: "plan-1",
    source_routine_day: "2026-12-05",
    routine_id: null,
    config_version: 2,
    duration_minutes: 60,
    has_submitted_attempts: false,
    starts_at: "2026-12-05T21:00:00+06:00",
    ends_at: "2026-12-05T22:00:00+06:00",
    result_release_at: "2026-12-05T22:30:00+06:00",
    ...over,
  };
}

function change(over: Partial<DetectedChange> = {}): DetectedChange {
  return {
    id: "log-1",
    course_id: COURSE,
    plan_id: "plan-1",
    routine_id: "routine-1",
    routine_date: "2026-12-05",
    change_type: "topic_changed",
    status: "detected",
    detail_bn: "",
    details: {},
    ...over,
  };
}

describe("rule resolution", () => {
  it("prefers a plan rule over the course default", () => {
    const rules = [rule({ id: "default" }), rule({ id: "plan", plan_id: "plan-1", published_sync: "auto" })];
    expect(resolveRule(rules, COURSE, "plan-1")?.id).toBe("plan");
  });

  it("falls back to the course default for a plan without its own rule", () => {
    const rules = [rule({ id: "default" }), rule({ id: "plan", plan_id: "plan-2" })];
    expect(resolveRule(rules, COURSE, "plan-1")?.id).toBe("default");
  });

  it("ignores disabled rules entirely — they do not fall back to the default", () => {
    const rules = [rule({ id: "default" }), rule({ id: "plan", plan_id: "plan-1", is_enabled: false })];
    expect(resolveRule(rules, COURSE, "plan-1")?.id).toBe("default");
    const onlyDisabled = [rule({ id: "plan", plan_id: "plan-1", is_enabled: false })];
    expect(resolveRule(onlyDisabled, COURSE, "plan-1")).toBeNull();
  });

  it("never returns another course's rule", () => {
    expect(resolveRule([rule({ course_id: "other" })], COURSE, "plan-1")).toBeNull();
  });
});

describe("which days get an exam", () => {
  it("one_per_day covers every day", () => {
    expect(wantsExamForDay(rule({ generation_policy: "one_per_day" }), 1, 1)).toBe(true);
    expect(wantsExamForDay(rule({ generation_policy: "one_per_day" }), 90, 6)).toBe(true);
  });

  it("manual / none / topic_based generate nothing on their own", () => {
    for (const policy of ["manual", "none", "topic_based"] as const) {
      expect(wantsExamForDay(rule({ generation_policy: policy }), 5, 3)).toBe(false);
    }
  });

  it("selected_days matches exact plan day numbers only", () => {
    const r = rule({ generation_policy: "selected_days", selected_days: [7, 14, 21] });
    expect(wantsExamForDay(r, 7, 1)).toBe(true);
    expect(wantsExamForDay(r, 8, 2)).toBe(false);
    expect(wantsExamForDay(r, null, 1)).toBe(false);
  });

  it("weekly matches ISO weekday numbers only", () => {
    const r = rule({ generation_policy: "weekly", weekdays: [5] }); // Friday
    expect(wantsExamForDay(r, 5, 5)).toBe(true);
    expect(wantsExamForDay(r, 6, 6)).toBe(false);
    expect(wantsExamForDay(rule({ generation_policy: "weekly", weekdays: [] }), 5, 5)).toBe(false);
  });
});

describe("finding the linked exam", () => {
  it("prefers an exam pointing at the exact routines row", () => {
    const exams = [
      exam({ id: "by-day", routine_id: null }),
      exam({ id: "by-routine", routine_id: "routine-1" }),
    ];
    expect(findLinkedExam(change(), exams)?.id).toBe("by-routine");
  });

  it("falls back to plan + routine day", () => {
    expect(findLinkedExam(change({ routine_id: null }), [exam()])?.id).toBe("exam-1");
  });

  it("never returns an exam from another course", () => {
    expect(findLinkedExam(change(), [exam({ course_id: "other" })])).toBeNull();
  });

  it("returns null when the day or plan does not match", () => {
    expect(findLinkedExam(change({ plan_id: null }), [exam()])).toBeNull();
    expect(findLinkedExam(change({ routine_date: "2026-12-09" }), [exam()])).toBeNull();
  });

  it("ignores an archived exam", () => {
    expect(findLinkedExam(change({ routine_id: null }), [exam({ status: "archived" })])).toBeNull();
  });
});

describe("the brief's scenario 7: edit an upcoming routine topic", () => {
  it("does NOT rewrite a published exam's questions — it asks for revalidation", () => {
    const outcome = decideForChange(
      change({ change_type: "topic_changed" }),
      rule({ published_sync: "auto" }),
      exam({ status: "published", starts_at: "2026-12-05T21:00:00+06:00" }),
      { now: NOW },
    );
    expect(outcome.actions).toHaveLength(1);
    expect(outcome.actions[0].kind).toBe("mark_pending");
    expect(outcome.summary[0].reason).toMatch(/স্বয়ংক্রিয়ভাবে বদলানো হয় না/);
  });

  it("also asks for review when the exam is only a draft", () => {
    const outcome = decideForChange(change(), rule(), exam({ status: "draft" }), { now: NOW });
    expect(outcome.actions[0].kind).toBe("mark_pending");
  });
});

describe("scenario 8: a routine date change", () => {
  const moved = change({ change_type: "date_changed", routine_date: "2026-12-08" });

  it("shifts the exam by the same number of days when the rule follows dates", () => {
    const outcome = decideForChange(
      moved,
      rule({ follow_date_changes: true, published_sync: "auto" }),
      exam({ status: "draft" }),
      { now: NOW, previousRoutineDate: "2026-12-05" },
    );
    const action = outcome.actions[0];
    expect(action.kind).toBe("reschedule");
    if (action.kind === "reschedule") expect(action.payload.deltaDays).toBe(3);
  });

  it("shifts backwards when the routine moved earlier", () => {
    const outcome = decideForChange(
      change({ change_type: "date_changed", routine_date: "2026-12-01" }),
      rule({ follow_date_changes: true }),
      exam({ status: "draft" }),
      { now: NOW, previousRoutineDate: "2026-12-05" },
    );
    const action = outcome.actions[0];
    expect(action.kind).toBe("reschedule");
    if (action.kind === "reschedule") expect(action.payload.deltaDays).toBe(-4);
  });

  it("leaves the exam alone when the rule does not follow dates", () => {
    const outcome = decideForChange(
      moved,
      rule({ follow_date_changes: false }),
      exam({ status: "draft" }),
      { now: NOW, previousRoutineDate: "2026-12-05" },
    );
    expect(outcome.actions[0].kind).toBe("mark_synced");
    expect(outcome.summary[0].decision).toBe("অপরিবর্তিত");
  });

  it("respects the published policy: auto moves it, approval waits", () => {
    const base = { now: NOW, previousRoutineDate: "2026-12-05" };
    const auto = decideForChange(moved, rule({ follow_date_changes: true, published_sync: "auto" }), exam({ status: "published" }), base);
    expect(auto.actions[0].kind).toBe("reschedule");

    const approval = decideForChange(moved, rule({ follow_date_changes: true, published_sync: "approval" }), exam({ status: "published" }), base);
    expect(approval.actions[0].kind).toBe("mark_pending");

    const never = decideForChange(moved, rule({ follow_date_changes: true, published_sync: "never" }), exam({ status: "published" }), base);
    expect(never.actions[0].kind).toBe("mark_pending");
    expect(never.summary[0].reason).toMatch(/কখনো না/);
  });

  it("asks for a human when the previous date is unknown", () => {
    const outcome = decideForChange(moved, rule({ follow_date_changes: true }), exam(), { now: NOW });
    expect(outcome.actions[0].kind).toBe("mark_pending");
  });
});

describe("scenario 9: delete a routine day", () => {
  it("cancels the linked draft exam", () => {
    const outcome = decideForChange(change({ change_type: "day_deleted" }), rule(), exam({ status: "draft" }), { now: NOW });
    expect(outcome.actions[0].kind).toBe("cancel_exam");
  });

  it("waits for approval on a published exam", () => {
    const outcome = decideForChange(
      change({ change_type: "day_deleted" }),
      rule({ published_sync: "approval" }),
      exam({ status: "published" }),
      { now: NOW },
    );
    expect(outcome.actions[0].kind).toBe("mark_pending");
  });
});

describe("scenarios 10–12: a started or completed exam is never touched", () => {
  const started = exam({
    status: "published",
    starts_at: "2026-11-27T11:00:00+06:00",
    ends_at: "2026-11-27T12:30:00+06:00",
  });

  it("freezes a live exam even when the rule says auto", () => {
    const outcome = decideForChange(
      change({ change_type: "date_changed", routine_date: "2026-12-08" }),
      rule({ follow_date_changes: true, published_sync: "auto" }),
      started,
      { now: NOW, previousRoutineDate: "2026-12-05" },
    );
    expect(outcome.actions[0].kind).toBe("mark_frozen");
  });

  it("freezes a completed exam", () => {
    const outcome = decideForChange(
      change({ change_type: "day_deleted" }),
      rule(),
      exam({ status: "completed" }),
      { now: NOW },
    );
    expect(outcome.actions[0].kind).toBe("mark_frozen");
  });

  it("freezes any exam a student has already submitted", () => {
    const outcome = decideForChange(
      change({ change_type: "day_deleted" }),
      rule(),
      exam({ status: "draft", has_submitted_attempts: true }),
      { now: NOW },
    );
    expect(outcome.actions[0].kind).toBe("mark_frozen");
  });
});

describe("scenario 3: generating for a new routine day", () => {
  it("creates a draft when the rule asks for one", () => {
    const outcome = decideForChange(
      change({ change_type: "day_created", routine_id: null, details: { day_number: 9, weekday: 3 } }),
      rule({ generation_policy: "one_per_day" }),
      null,
      { now: NOW },
    );
    expect(outcome.actions[0].kind).toBe("create_draft");
    if (outcome.actions[0].kind === "create_draft") {
      expect(outcome.actions[0].payload).toMatchObject({ pyqCount: 60, practiceCount: 40, questionCount: 100 });
      // The planner must NOT invent a clock time: the routine knows the day and
      // the applier derives 21:00 Asia/Dhaka from it. Sending a guess here is
      // what made a "create" action unfillable before — an empty startsAt
      // aborted the whole sync transaction.
      expect(outcome.actions[0].payload).not.toHaveProperty("startsAt");
      expect(outcome.actions[0].payload).not.toHaveProperty("endsAt");
      expect(outcome.actions[0].payload).not.toHaveProperty("resultReleaseAt");
    }
  });

  it("creates nothing when the policy is manual, and closes the log row", () => {
    const outcome = decideForChange(
      change({ change_type: "day_created", details: { day_number: 9, weekday: 3 } }),
      rule({ generation_policy: "manual" }),
      null,
      { now: NOW },
    );
    // No exam is created — but the detection must not stay 'detected' forever,
    // or the dashboard would show a pending item nobody can ever clear.
    expect(outcome.actions).toHaveLength(1);
    expect(outcome.actions[0].kind).toBe("mark_synced");
  });

  it("skips a day the selected_days rule does not cover", () => {
    const outcome = decideForChange(
      change({ change_type: "day_created", details: { day_number: 9, weekday: 3 } }),
      rule({ generation_policy: "selected_days", selected_days: [7] }),
      null,
      { now: NOW },
    );
    expect(outcome.actions[0].kind).toBe("mark_synced");
  });

  it("does not create a second exam for a day that already has one", () => {
    const outcome = decideForChange(change({ change_type: "day_created" }), rule(), exam({ status: "draft" }), { now: NOW });
    expect(outcome.actions[0].kind).toBe("mark_synced");
  });
});

describe("scenario 15/16: independent exams are untouched", () => {
  it("ignores an exam with no plan link", () => {
    const independent = exam({ source_plan_id: null, routine_id: null });
    expect(findLinkedExam(change(), [independent])).toBeNull();
    const outcome = decideForChange(change({ change_type: "day_deleted" }), rule(), null, { now: NOW });
    expect(outcome.actions).toHaveLength(0);
  });
});

describe("planning a whole batch", () => {
  it("produces one action per change, in order", () => {
    const changes = [
      change({ id: "a", change_type: "day_deleted" }),
      change({ id: "b", change_type: "topic_changed" }),
    ];
    const result = planSync(changes, [rule()], [exam()], { now: NOW });
    expect(result.actions).toHaveLength(2);
    expect(result.actions.map((action) => action.logId)).toEqual(["a", "b"]);
    expect(result.summary).toHaveLength(2);
  });

  it("is a no-op for a course with no rule and no linked exam", () => {
    const result = planSync([change({ course_id: "other" })], [rule()], [exam()], { now: NOW });
    expect(result.actions).toHaveLength(0);
  });
});

describe("coverage and issues", () => {
  it("counts coverage against routine days, capped at 100%", () => {
    const coverage = computeCoverage({
      routineDays: 30,
      exams: [
        { sync_status: "synced", source_plan_id: "plan-1" },
        { sync_status: "pending_review", source_plan_id: "plan-1" },
        { sync_status: "synced", source_plan_id: null }, // independent, ignored
      ],
    });
    expect(coverage.linkedExams).toBe(2);
    expect(coverage.synced).toBe(1);
    expect(coverage.pending).toBe(1);
    expect(coverage.coveragePercent).toBe(3);
  });

  it("reports zero coverage rather than dividing by zero", () => {
    expect(computeCoverage({ routineDays: 0, exams: [] }).coveragePercent).toBe(0);
  });

  it("surfaces a failed sync as a critical issue with an action", () => {
    const issues = detectIssues({
      courseId: COURSE,
      rules: [rule()],
      exams: [exam({ sync_status: "failed" })],
      now: NOW,
    });
    expect(issues.some((issue) => issue.code === "sync_failed" && issue.severity === "critical")).toBe(true);
  });

  it("flags a routine-linked exam that has no automation rule", () => {
    const issues = detectIssues({ courseId: COURSE, rules: [], exams: [exam()], now: NOW });
    expect(issues.some((issue) => issue.code === "no_rule")).toBe(true);
  });

  it("notes a live exam is frozen rather than pretending it can be changed", () => {
    const issues = detectIssues({
      courseId: COURSE,
      rules: [rule()],
      exams: [exam({ status: "published", starts_at: "2026-11-27T11:00:00+06:00", ends_at: "2026-11-27T12:30:00+06:00" })],
      now: NOW,
    });
    expect(issues.some((issue) => issue.code === "live_frozen")).toBe(true);
  });

  it("says nothing when everything is healthy", () => {
    expect(detectIssues({ courseId: COURSE, rules: [rule()], exams: [exam()], now: NOW })).toEqual([]);
  });
});
