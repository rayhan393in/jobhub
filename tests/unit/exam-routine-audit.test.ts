import { describe, expect, it } from "vitest";
import {
  auditRoutine,
  dayAge,
  dhakaToday,
  difficultyForTopics,
  examTitleFor,
  lifecycleFor,
  toBn,
  toBnDate,
  type ExistingExam,
  type PlanSnapshot,
  type RoutineDay,
} from "@/lib/exams/routine-audit";

/**
 * These tests encode the two failures the live data showed:
 *   1. a published routine with zero exams produced no report at all;
 *   2. ninety exams whose window had closed stayed `published` forever.
 * Both are regressions waiting to happen, so they are pinned here.
 */

const NOW = new Date("2026-12-10T12:00:00Z"); // 18:00 Dhaka

const livePlan: PlanSnapshot = {
  id: "plan-1",
  title_bn: "BCS প্রিলিমিনারি ৯০ দিনের P1 রুটিন",
  status: "published",
  start_date: "2026-12-07",
  end_date: "2027-03-06",
};

function exam(overrides: Partial<ExistingExam> & { id: string; routine_date: string }): ExistingExam {
  return {
    status: "published",
    starts_at: `${overrides.routine_date}T15:00:00Z`,
    ends_at: `${overrides.routine_date}T16:30:00Z`,
    result_release_at: `${overrides.routine_date}T17:00:00Z`,
    has_submitted_attempts: false,
    ...overrides,
  };
}

function day(date: string, sessions = 3): RoutineDay {
  return { date, sessions, slots: ["P1", "P2", "P3"] };
}

describe("dhakaToday", () => {
  it("uses the +06:00 date, not UTC's", () => {
    // 20:00 UTC on the 9th is already 02:00 on the 10th in Dhaka.
    expect(dhakaToday(new Date("2026-12-09T20:00:00Z"))).toBe("2026-12-10");
    expect(dhakaToday(new Date("2026-12-09T17:00:00Z"))).toBe("2026-12-09");
  });
});

describe("dayAge", () => {
  it("counts forward and backward", () => {
    expect(dayAge("2026-12-10", "2026-12-10")).toBe(0);
    expect(dayAge("2026-12-10", "2026-12-12")).toBe(2);
    expect(dayAge("2026-12-10", "2026-12-08")).toBe(-2);
  });
});

describe("lifecycleFor", () => {
  it("leaves a future published exam alone", () => {
    expect(lifecycleFor(exam({ id: "a", routine_date: "2026-12-20" }), NOW)).toBeNull();
  });

  it("completes a published exam whose result window has closed", () => {
    const action = lifecycleFor(exam({ id: "a", routine_date: "2026-12-01" }), NOW);
    expect(action?.kind).toBe("complete");
    expect(action?.examId).toBe("a");
  });

  it("completes even when students answered — the paper and results are kept", () => {
    const action = lifecycleFor(
      exam({ id: "a", routine_date: "2026-12-01", has_submitted_attempts: true }),
      NOW,
    );
    expect(action?.kind).toBe("complete");
  });

  it("never touches drafts", () => {
    // A draft nobody published is the admin's work in progress.
    expect(lifecycleFor(exam({ id: "a", routine_date: "2026-12-01", status: "draft" }), NOW)).toBeNull();
  });

  it("never reopens a cancelled exam", () => {
    expect(lifecycleFor(exam({ id: "a", routine_date: "2026-12-01", status: "cancelled" }), NOW)).toBeNull();
  });

  it("treats an unparseable release time as not-yet-over", () => {
    const broken = exam({ id: "a", routine_date: "2026-12-01", result_release_at: "garbage" });
    expect(lifecycleFor(broken, NOW)).toBeNull();
  });
});

describe("auditRoutine", () => {
  it("reports nothing for an archived plan", () => {
    const archived = { ...livePlan, status: "archived" as const };
    const result = auditRoutine(archived, [day("2026-12-10")], [], { now: NOW });
    expect(result.missing).toEqual([]);
    expect(result.lifecycle).toEqual([]);
  });

  it("reports nothing for a draft plan", () => {
    const draft = { ...livePlan, status: "draft" as const };
    expect(auditRoutine(draft, [day("2026-12-10")], [], { now: NOW }).missing).toEqual([]);
  });

  it("finds routine days with no exam — the failure that produced silence", () => {
    const days = [day("2026-12-10"), day("2026-12-11"), day("2026-12-12")];
    const result = auditRoutine(livePlan, days, [], { now: NOW });
    expect(result.missing.map((row) => row.date)).toEqual([
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
    ]);
    expect(result.futureDays).toBe(3);
  });

  it("does not call a day missing when a cancelled exam still covers it? — it does, because no paper is live", () => {
    const days = [day("2026-12-11")];
    const result = auditRoutine(
      livePlan,
      days,
      [exam({ id: "a", routine_date: "2026-12-11", status: "cancelled" })],
      { now: NOW },
    );
    expect(result.missing).toHaveLength(1);
  });

  it("counts a day with a live exam as healthy", () => {
    const days = [day("2026-12-11")];
    const result = auditRoutine(livePlan, days, [exam({ id: "a", routine_date: "2026-12-11" })], {
      now: NOW,
    });
    expect(result.missing).toEqual([]);
    expect(result.healthy).toBe(1);
  });

  it("ignores an archived exam on a day and proposes a fresh one", () => {
    const result = auditRoutine(
      livePlan,
      [day("2026-12-11")],
      [exam({ id: "a", routine_date: "2026-12-11", status: "archived" })],
      { now: NOW },
    );
    expect(result.missing).toHaveLength(1);
  });

  it("honours the grace window so today is not instantly 'stale'", () => {
    const days = [day("2026-12-09"), day("2026-12-10")];
    const result = auditRoutine(livePlan, days, [], { now: NOW, graceDays: 0 });
    // 2026-12-09 is yesterday: past. Today is still actionable.
    const past = result.missing.filter((row) => row.stale);
    expect(past.map((row) => row.date)).toEqual(["2026-12-09"]);
    expect(result.pastDays).toBe(1);
    expect(result.futureDays).toBe(1);
  });

  it("ignores a routine day that holds no sessions", () => {
    const result = auditRoutine(livePlan, [day("2026-12-11", 0)], [], { now: NOW });
    expect(result.missing).toEqual([]);
  });

  it("prefers the live exam when a date has both a cancelled and a live row", () => {
    const exams = [
      exam({ id: "old", routine_date: "2026-12-11", status: "cancelled" }),
      exam({ id: "live", routine_date: "2026-12-11" }),
    ];
    const result = auditRoutine(livePlan, [day("2026-12-11")], exams, { now: NOW });
    expect(result.missing).toEqual([]);
    expect(result.healthy).toBe(1);
  });

  it("does not emit lifecycle actions twice for one day", () => {
    const exams = [
      exam({ id: "a", routine_date: "2026-12-01" }),
      exam({ id: "b", routine_date: "2026-12-01" }),
    ];
    const result = auditRoutine(livePlan, [], exams, { now: NOW });
    expect(result.lifecycle).toHaveLength(1);
  });

  it("sorts the missing days chronologically so the first batch is the oldest", () => {
    const days = [day("2026-12-15"), day("2026-12-11"), day("2026-12-13")];
    const result = auditRoutine(livePlan, days, [], { now: NOW });
    expect(result.missing.map((row) => row.date)).toEqual([
      "2026-12-11",
      "2026-12-13",
      "2026-12-15",
    ]);
  });
});
describe("examTitleFor", () => {
  it("names the plan, the day number and the date", () => {
    const title = examTitleFor(livePlan, day("2026-12-10"), 4);
    expect(title.title_bn).toContain("BCS প্রিলিমিনারি");
    expect(title.title_bn).toContain("দিন ৪");
    expect(title.title_bn).toContain("১০/১২/২০২৬");
    expect(title.title_bn).toContain("P1 · P2 · P3");
  });

  it("omits the day number when the plan has no start date", () => {
    // The plan's own name contains "দিন", so the assertion must target the
    // "(দিন N)" segment rather than the word itself.
    expect(examTitleFor(livePlan, day("2026-12-10"), null).title_bn).not.toMatch(/\(দিন [০-৯]+\)/);
    expect(examTitleFor(livePlan, day("2026-12-10"), 7).title_bn).toMatch(/\(দিন ৭\)/);
  });

  it("distinguishes two plans on the same date, which the old title did not", () => {
    const other = { ...livePlan, id: "plan-2", title_bn: "ব্যাংক প্রস্তুতি" };
    const a = examTitleFor(livePlan, day("2026-12-10"), 1).title_bn;
    const b = examTitleFor(other, day("2026-12-10"), 1).title_bn;
    expect(a).not.toBe(b);
  });
});

describe("toBn / toBnDate", () => {
  it("renders Bangla digits", () => {
    expect(toBn(90)).toBe("৯০");
    // No zero padding: the date is read, not filed, so "১/১২/২০২৬" is what a
    // Bengali reader expects — matching jh_bn_date() in SQL.
    expect(toBnDate("2026-12-01")).toBe("১/১২/২০২৬");
    expect(toBnDate("2026-01-15")).toBe("১৫/১/২০২৬");
  });
});

describe("difficultyForTopics", () => {
  it("returns medium when there is no evidence", () => {
    expect(difficultyForTopics(["t1"], [])).toBe("medium");
  });

  it("returns easy when the student body scores below 45%", () => {
    const mastery = [{ topic_id: "t1", attempted: 20, correct: 8 }]; // 40%
    expect(difficultyForTopics(["t1"], mastery)).toBe("easy");
  });

  it("returns hard when they score above 75%", () => {
    const mastery = [{ topic_id: "t1", attempted: 20, correct: 18 }]; // 90%
    expect(difficultyForTopics(["t1"], mastery)).toBe("hard");
  });

  it("ignores topics outside the day's scope", () => {
    const mastery = [
      { topic_id: "other", attempted: 100, correct: 5 }, // terrible, but not today's
      { topic_id: "t1", attempted: 20, correct: 15 },
    ];
    expect(difficultyForTopics(["t1"], mastery)).toBe("medium");
  });

  it("ignores topics with fewer than 5 attempts — one student is not a trend", () => {
    const mastery = [{ topic_id: "t1", attempted: 2, correct: 0 }];
    expect(difficultyForTopics(["t1"], mastery)).toBe("medium");
  });

  it("aggregates every in-scope topic", () => {
    const mastery = [
      { topic_id: "t1", attempted: 10, correct: 3 },
      { topic_id: "t2", attempted: 10, correct: 4 }, // combined 35%
    ];
    expect(difficultyForTopics(["t1", "t2"], mastery)).toBe("easy");
  });
});
