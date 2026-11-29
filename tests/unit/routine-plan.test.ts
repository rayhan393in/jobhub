import { describe, expect, it } from "vitest";
import {
  formatMinutes, groupSessionsByDay, planDayNumber, planStats, priorityFromSlot,
  publishBlockers, sortSessions, type PlanSession,
} from "@/lib/routines/plan";

const session = (over: Partial<PlanSession> = {}): PlanSession => ({
  id: over.id ?? crypto.randomUUID(),
  plan_id: "plan-1",
  course_id: "course-1",
  routine_date: "2026-12-01",
  slot_label: "P1 Main · ২ ঘণ্টা",
  title_bn: "সেশন",
  subject_id: "s1",
  topic_id: "t1",
  subtopic_id: null,
  topic_ids: [],
  subtopic_ids: [],
  minutes: 120,
  task_kind: "study",
  status: "draft",
  focus_note_bn: null,
  ...over,
});

describe("priority is read from the slot label, never invented", () => {
  it("extracts P1–P4 from the real production labels", () => {
    expect(priorityFromSlot("P1 Main · ২ ঘণ্টা")).toBe("P1");
    expect(priorityFromSlot("P2 Second · ১ ঘণ্টা")).toBe("P2");
    expect(priorityFromSlot("P3/P4 Third · ৪৫ মিনিট")).toBe("P3");
    expect(priorityFromSlot("P4 Fourth")).toBe("P4");
  });

  it("returns null for courses that do not use priorities (petrobangla)", () => {
    expect(priorityFromSlot("বিকাল ৩:৩০–৫:৩০")).toBeNull();
    expect(priorityFromSlot("সকাল ৯:১৫–১১:০০")).toBeNull();
    expect(priorityFromSlot(null)).toBeNull();
    // P10 must not be mistaken for P1.
    expect(priorityFromSlot("P10 advanced")).toBeNull();
  });
});

describe("day numbering", () => {
  it("counts inclusive calendar days from the plan start", () => {
    expect(planDayNumber("2026-11-28", "2026-11-28")).toBe(1);
    expect(planDayNumber("2026-11-28", "2026-12-01")).toBe(4);
    expect(planDayNumber("2026-11-28", "2027-02-25")).toBe(90);
  });

  it("has no day number when the plan has no start date", () => {
    expect(planDayNumber(null, "2026-12-01")).toBeNull();
  });
});

describe("grouping and ordering", () => {
  const sessions = [
    session({ routine_date: "2026-12-02", slot_label: "P2 Second · ১ ঘণ্টা", minutes: 60, id: "b" }),
    session({ routine_date: "2026-12-01", slot_label: "P3/P4 Third · ৪৫ মিনিট", minutes: 45, id: "c" }),
    session({ routine_date: "2026-12-01", slot_label: "P1 Main · ২ ঘণ্টা", minutes: 120, id: "a" }),
  ];

  it("orders days by date and each day's sessions P1 → P4", () => {
    const days = groupSessionsByDay(sessions, "2026-12-01");
    expect(days.map((day) => day.date)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(days[0].sessions.map((row) => row.id)).toEqual(["a", "c"]);
    expect(days[0].dayNumber).toBe(1);
    expect(days[1].dayNumber).toBe(2);
  });

  it("sums each day's minutes and never the plan's", () => {
    const days = groupSessionsByDay(sessions, "2026-12-01");
    expect(days[0].totalMinutes).toBe(165); // 120 + 45
    expect(days[1].totalMinutes).toBe(60);
  });

  it("keeps label order for sessions without a priority", () => {
    const unsorted = [
      session({ slot_label: "রাত ৮:৩০–১০:০০" }),
      session({ slot_label: "সকাল ৭:০০–৯:০০" }),
    ];
    expect(sortSessions(unsorted)[0].slot_label).toBe("রাত ৮:৩০–১০:০০");
  });
});

describe("plan stats come from the rows, not from the declared duration", () => {
  it("counts days, sessions, minutes and statuses", () => {
    const stats = planStats(
      [
        session({ routine_date: "2026-12-01", status: "published", minutes: 120 }),
        session({ routine_date: "2026-12-01", status: "published", minutes: 60 }),
        session({ routine_date: "2026-12-02", status: "draft", minutes: 45 }),
      ],
      { duration_days: 30 },
    );
    expect(stats.dayCount).toBe(2);
    expect(stats.sessionCount).toBe(3);
    expect(stats.totalMinutes).toBe(225);
    expect(stats.publishedDays).toBe(1);
    expect(stats.draftDays).toBe(1);
    expect(stats.durationGap).toBe(28); // declared 30 · actual 2
  });

  it("reports a missing gap when no plan is given", () => {
    expect(planStats([]).durationGap).toBeNull();
  });
});

describe("formatMinutes speaks the routine's own unit", () => {
  it("renders ৩ ঘণ্টা ৪৫ মিনিট style text", () => {
    expect(formatMinutes(225)).toBe("৩ ঘণ্টা ৪৫ মিনিট");
    expect(formatMinutes(120)).toBe("২ ঘণ্টা");
    expect(formatMinutes(45)).toBe("৪৫ মিনিট");
    expect(formatMinutes(0)).toBe("০ মিনিট");
  });
});

describe("publish gate", () => {
  const course = { courseSubjectIds: ["s1", "s2"], planStartDate: "2026-12-01" };

  it("passes a clean plan", () => {
    expect(publishBlockers({ ...course, sessions: [session()] })).toEqual([]);
  });

  it("blocks an empty plan", () => {
    expect(publishBlockers({ ...course, sessions: [] })[0]).toMatch(/কোনো সেশন নেই/);
  });

  it("blocks a subject that belongs to another course", () => {
    const blockers = publishBlockers({ ...course, sessions: [session({ subject_id: "other" })] });
    expect(blockers.join(" ")).toMatch(/এই কোর্সের নয়/);
  });

  it("blocks a plan with no start date (day numbers would be meaningless)", () => {
    const blockers = publishBlockers({ ...course, planStartDate: null, sessions: [session()] });
    expect(blockers.join(" ")).toMatch(/শুরুর তারিখ নেই/);
  });

  it("blocks sessions dated before the plan starts", () => {
    const blockers = publishBlockers({ ...course, sessions: [session({ routine_date: "2026-11-01" })] });
    expect(blockers.join(" ")).toMatch(/আগে/);
  });

  it("blocks the duplicate the DB index would reject, with a readable reason", () => {
    const duplicate = session({ id: "x" });
    const blockers = publishBlockers({ ...course, sessions: [duplicate, { ...duplicate, id: "y" }] });
    expect(blockers.join(" ")).toMatch(/পুনরাবৃত্ত/);
  });

  it("blocks subject-less sessions that are not course activities", () => {
    const blockers = publishBlockers({ ...course, sessions: [session({ subject_id: null })] });
    expect(blockers.join(" ")).toMatch(/বিষয় নেই/);
  });
});
