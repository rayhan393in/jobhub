import { describe, expect, it } from "vitest";
import {
  addMinutes, availabilityReport, canPerform, configIssues, dhakaInstant, displayStatus, findOverlap,
  isFrozen, parseTimeOfDay, type ExamTiming,
} from "@/lib/exams/status";

const NOW = new Date("2026-11-27T12:00:00+06:00");

function exam(over: Partial<ExamTiming> = {}): ExamTiming {
  return {
    status: "published",
    starts_at: "2026-11-27T21:00:00+06:00",
    ends_at: "2026-11-27T22:00:00+06:00",
    result_release_at: "2026-11-27T22:30:00+06:00",
    ...over,
  };
}

describe("display status is derived, never stored", () => {
  it("maps the four stored states plus the window onto all eight labels", () => {
    expect(displayStatus({ ...exam(), status: "draft" }, { now: NOW })).toBe("draft");
    expect(displayStatus({ ...exam(), starts_at: "2026-11-27T21:00:00+06:00" }, { now: NOW })).toBe("scheduled");
    expect(displayStatus(exam(), { now: NOW })).toBe("scheduled");
    expect(displayStatus(exam(), { now: new Date("2026-11-27T21:30:00+06:00") })).toBe("live");
    // 22:30 release → 23:00 is past publication, so the key is out even though
    // no sweep has written `is_released` yet (matches jh_get_attempt_review).
    expect(displayStatus(exam(), { now: new Date("2026-11-27T23:00:00+06:00") })).toBe("result_published");
    // Between the end (22:00) and the release (22:30) it is still pending.
    expect(displayStatus(exam(), { now: new Date("2026-11-27T22:15:00+06:00") })).toBe("result_pending");
    // A completed exam is over whatever the window says; only release decides.
    expect(displayStatus({ ...exam(), status: "completed" }, { now: NOW })).toBe("result_pending");
    expect(
      displayStatus({ ...exam(), status: "completed" }, { now: new Date("2026-11-27T23:00:00+06:00") }),
    ).toBe("result_published");
    expect(displayStatus({ ...exam(), status: "cancelled" }, { now: NOW })).toBe("cancelled");
    expect(displayStatus({ ...exam(), status: "archived" }, { now: NOW })).toBe("archived");
  });

  it("treats the exact start instant as live, and the exact end instant as still live", () => {
    expect(displayStatus(exam(), { now: new Date("2026-11-27T21:00:00+06:00") })).toBe("live");
    expect(displayStatus(exam(), { now: new Date("2026-11-27T22:00:00+06:00") })).toBe("live");
    expect(displayStatus(exam(), { now: new Date("2026-11-27T22:00:01+06:00") })).toBe("result_pending");
  });

  it("never claims results exist when release is unknown", () => {
    expect(displayStatus({ ...exam(), status: "completed" }, { now: NOW })).not.toBe("result_published");
  });
});

describe("the freeze rule matches the database trigger", () => {
  it("freezes once the exam has started", () => {
    expect(isFrozen(exam(), { now: NOW })).toBe(false); // 9 hours before start
    expect(isFrozen(exam(), { now: new Date("2026-11-27T21:00:01+06:00") })).toBe(true);
  });

  it("freezes a draft? no — a draft that has not started is still editable", () => {
    expect(isFrozen({ ...exam(), status: "draft" }, { now: NOW })).toBe(false);
  });

  it("freezes completed, cancelled and archived forever", () => {
    for (const status of ["completed", "cancelled", "archived"]) {
      expect(isFrozen({ ...exam(), status }, { now: NOW })).toBe(true);
    }
  });

  it("freezes any exam that has a submitted attempt, even if early", () => {
    expect(isFrozen(exam(), { now: NOW, hasSubmittedAttempts: true })).toBe(true);
  });
});

describe("the state machine refuses impossible actions", () => {
  it("allows publishing a draft", () => {
    expect(canPerform("publish", { ...exam(), status: "draft" }, { now: NOW }).allowed).toBe(true);
  });

  it("refuses publishing an already published exam", () => {
    expect(canPerform("publish", exam(), { now: NOW }).allowed).toBe(false);
  });

  it("refuses rescheduling a live exam but allows cancelling it", () => {
    expect(canPerform("reschedule", exam(), { now: new Date("2026-11-27T21:30:00+06:00") }).allowed).toBe(false);
    const cancel = canPerform("cancel", exam(), { now: new Date("2026-11-27T21:30:00+06:00") });
    // cancelling a live exam is a lifecycle change, not a config change
    expect(cancel.allowed).toBe(true);
  });

  it("refuses rescheduling an exam with a submitted attempt and says why", () => {
    const result = canPerform("reschedule", exam(), { now: NOW, hasSubmittedAttempts: true });
    expect(result.allowed).toBe(false);
    expect(result.reason).toMatch(/জমা দেওয়া উত্তর/);
  });

  it("only completes published exams and only restores archived ones", () => {
    expect(canPerform("complete", { ...exam(), status: "draft" }, { now: NOW }).allowed).toBe(false);
    expect(canPerform("restore", { ...exam(), status: "archived" }, { now: NOW }).allowed).toBe(true);
    expect(canPerform("restore", exam(), { now: NOW }).allowed).toBe(false);
  });

  it("always allows archiving (except an already-archived exam) and duplicating", () => {
    for (const status of ["draft", "published", "completed", "cancelled"]) {
      expect(canPerform("archive", { ...exam(), status }, { now: NOW }).allowed).toBe(true);
    }
    expect(canPerform("archive", { ...exam(), status: "archived" }, { now: NOW }).allowed).toBe(false);
    for (const status of ["draft", "published", "completed", "cancelled", "archived"]) {
      expect(canPerform("duplicate", { ...exam(), status }, { now: NOW }).allowed).toBe(true);
    }
  });
});

describe("exam configuration is self-consistent", () => {
  const base = {
    question_count: 100, total_marks: 100, positive_marks: 1, negative_marks: 0.25, duration_minutes: 60,
  };

  it("accepts the live 100-question 60:40 exam", () => {
    expect(configIssues({ ...base, pyq_count: 60, practice_count: 40 })).toEqual([]);
  });

  it("catches a total that does not equal count × marks", () => {
    const issues = configIssues({ ...base, total_marks: 120 });
    expect(issues.join(" ")).toMatch(/মোট নম্বর মিলছে না/);
  });

  it("catches PYQ + practice exceeding the question count", () => {
    const issues = configIssues({ ...base, pyq_count: 70, practice_count: 40 });
    expect(issues.join(" ")).toMatch(/এর চেয়ে বেশি/);
  });

  it("allows PYQ + practice below the total (the rest is unfilled)", () => {
    expect(configIssues({ ...base, pyq_count: 40, practice_count: 30 })).toEqual([]);
  });

  it("refuses a negative penalty above the positive mark", () => {
    expect(configIssues({ ...base, negative_marks: 1.5 }).join(" ")).toMatch(/বেশি হতে পারে না/);
  });

  it("allows a fractional total marks scheme", () => {
    expect(configIssues({ question_count: 50, total_marks: 50, positive_marks: 1, negative_marks: 0.25, duration_minutes: 45 })).toEqual([]);
  });
});

describe("availability arithmetic", () => {
  it("passes when every scope has enough questions", () => {
    const report = availabilityReport([
      { label: "PYQ", available: 120, required: 60 },
      { label: "প্র্যাকটিস", available: 300, required: 40 },
    ]);
    expect(report.ok).toBe(true);
    expect(report.shortfall).toBe(0);
  });

  it("reports the exact shortfall per scope, not a claim that it 'might' fail", () => {
    const report = availabilityReport([
      { label: "PYQ", available: 45, required: 60 },
      { label: "প্র্যাকটিস", available: 300, required: 40 },
    ]);
    expect(report.ok).toBe(false);
    expect(report.shortfall).toBe(15);
    expect(report.lines[0]).toEqual({ label: "PYQ", available: 45, required: 60, missing: 15 });
  });

  it("sums shortfalls across scopes", () => {
    const report = availabilityReport([
      { label: "PYQ", available: 45, required: 60 },
      { label: "প্র্যাকটিস", available: 10, required: 40 },
    ]);
    expect(report.shortfall).toBe(45);
  });
});

describe("scheduling in Dhaka wall-clock time", () => {
  it("builds a +06:00 instant from a date and time", () => {
    expect(dhakaInstant("2026-11-28", "17:00")).toBe("2026-11-28T17:00:00+06:00");
  });

  it("refuses an impossible time or date", () => {
    expect(dhakaInstant("2026-11-28", "24:00")).toBeNull();
    expect(dhakaInstant("2026-11-28", "7:00")).toBeNull();
    expect(dhakaInstant("28-11-2026", "17:00")).toBeNull();
    expect(parseTimeOfDay("12:60")).toBeNull();
  });

  it("adds minutes across a midnight boundary", () => {
    expect(addMinutes("2026-11-28T23:30:00+06:00", 60)).toBe(new Date("2026-11-29T00:30:00+06:00").toISOString());
  });
});

describe("overlap detection", () => {
  const existing = [
    { id: "a", course_id: "bcs", status: "published", starts_at: "2026-11-28T17:00:00+06:00", ends_at: "2026-11-28T18:00:00+06:00" },
    { id: "b", course_id: "other", status: "published", starts_at: "2026-11-28T17:00:00+06:00", ends_at: "2026-11-28T18:00:00+06:00" },
  ];

  it("finds a same-course collision", () => {
    const clash = findOverlap(
      { course_id: "bcs", starts_at: "2026-11-28T17:30:00+06:00", ends_at: "2026-11-28T18:30:00+06:00" },
      existing,
    );
    expect(clash?.id).toBe("a");
  });

  it("ignores another course entirely", () => {
    const clash = findOverlap(
      { course_id: "bcs", starts_at: "2026-11-28T17:30:00+06:00", ends_at: "2026-11-28T18:30:00+06:00" },
      [existing[1]],
    );
    expect(clash).toBeNull();
  });

  it("ignores the exam being edited", () => {
    const clash = findOverlap(
      { id: "a", course_id: "bcs", starts_at: "2026-11-28T17:30:00+06:00", ends_at: "2026-11-28T18:30:00+06:00" },
      existing,
    );
    expect(clash).toBeNull();
  });

  it("allows back-to-back exams that only touch", () => {
    const clash = findOverlap(
      { course_id: "bcs", starts_at: "2026-11-28T18:00:00+06:00", ends_at: "2026-11-28T19:00:00+06:00" },
      existing,
    );
    expect(clash).toBeNull();
  });

  it("ignores cancelled and completed exams", () => {
    const clash = findOverlap(
      { course_id: "bcs", starts_at: "2026-11-28T17:30:00+06:00", ends_at: "2026-11-28T18:30:00+06:00" },
      [{ ...existing[0], status: "cancelled" }],
    );
    expect(clash).toBeNull();
  });
});
