import { describe, expect, it } from "vitest";
import {
  distributeAcrossScopes,
  marksProgress,
  planPaper,
  planSection,
  poolBadge,
  rebalanceForDeficit,
  resolveRatios,
  routineScopes,
  splitMarks,
  type SectionRequest,
} from "@/lib/exams/dual-mode";

/**
 * The dual-mode engine's promise is narrow and testable: a paper that can be
 * built is always built, the numbers it reports are the numbers the database
 * will use, and a shortfall is data — never an exception.
 */

const section = (count: number, extra: Partial<SectionRequest> = {}): SectionRequest => ({
  subjectId: "00000000-0000-4000-8000-000000000001",
  count,
  ...extra,
});

describe("splitMarks", () => {
  it("splits evenly and hands the remainder to the earliest sections", () => {
    expect(splitMarks(100, 1)).toEqual([100]);
    expect(splitMarks(100, 2)).toEqual([50, 50]);
    expect(splitMarks(100, 3)).toEqual([34, 33, 33]);
    expect(splitMarks(100, 10)).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10, 10]);
  });

  it("always sums to the total", () => {
    for (let n = 1; n <= 10; n += 1) {
      const parts = splitMarks(100, n);
      expect(parts.reduce((sum, value) => sum + value, 0)).toBe(100);
      expect(parts).toHaveLength(n);
    }
  });

  it("survives a silly total/square count", () => {
    expect(splitMarks(7, 10)).toHaveLength(10);
    expect(splitMarks(7, 10).reduce((sum, value) => sum + value, 0)).toBe(7);
    expect(splitMarks(100, 0)).toEqual([]);
  });
});

describe("marksProgress", () => {
  it("is valid only when the parts sum to the target", () => {
    expect(marksProgress([50, 50], 100)).toMatchObject({ sum: 100, valid: true, percent: 100 });
    expect(marksProgress([40, 30], 100)).toMatchObject({ sum: 70, valid: false, remaining: 30 });
    expect(marksProgress([60, 60], 100)).toMatchObject({ sum: 120, valid: false, remaining: -20 });
  });

  it("clamps the progress bar at 100%", () => {
    expect(marksProgress([80, 80], 100).percent).toBe(100);
  });
});

describe("resolveRatios", () => {
  it("turns percentages into counts that sum to the total", () => {
    const out = resolveRatios(
      100,
      [
        { key: "hard", percent: 70 },
        { key: "easy", percent: 30 },
      ],
      { hard: 500, easy: 500 },
    );
    expect(out.satisfied).toBe(true);
    expect(out.outcomes.reduce((sum, entry) => sum + entry.target, 0)).toBe(100);
    expect(out.outcomes[0].target).toBe(70);
    expect(out.outcomes[1].target).toBe(30);
  });

  it("reports an unsatisfiable ratio instead of throwing", () => {
    const out = resolveRatios(
      100,
      [
        { key: "hard", percent: 70 },
        { key: "easy", percent: 30 },
      ],
      { hard: 12, easy: 0 },
    );
    expect(out.satisfied).toBe(false);
    expect(out.shortfall).toBe(88);
    expect(out.outcomes[0].achieved).toBe(12);
  });

  it("normalises percentages that do not add up to 100", () => {
    const out = resolveRatios(
      100,
      [
        { key: "hard", percent: 50 },
        { key: "easy", percent: 25 },
      ],
      { hard: 100, easy: 100 },
    );
    expect(out.outcomes.map((entry) => entry.target)).toEqual([67, 33]);
  });
});

describe("planSection", () => {
  it("uses the scope first and never asks for more than the scope holds", () => {
    const plan = planSection(section(40), { approved: 25, pending: 0, subjectApproved: 25 }, { allowPending: true });
    expect(plan.planned).toBe(25);
    expect(plan.fromScope).toBe(25);
    expect(plan.fromSubject).toBe(0);
    expect(plan.warnings.some((warning) => warning.code === "short_paper")).toBe(true);
  });

  it("backfills from the same subject before widening to the course", () => {
    const plan = planSection(
      section(40),
      { approved: 10, pending: 0, subjectApproved: 55, subjectPending: 0, courseApproved: 900, coursePending: 0 },
      { allowPending: true },
    );
    expect(plan.planned).toBe(40);
    expect(plan.fromScope).toBe(10);
    expect(plan.fromSubject).toBe(30);
    expect(plan.fromCourse).toBe(0);
    expect(plan.backfills).toBe(true);
  });

  it("uses pending questions only when approved ones run out", () => {
    const plan = planSection(
      section(30),
      { approved: 20, pending: 40, subjectApproved: 20, subjectPending: 40 },
      { allowPending: true },
    );
    expect(plan.planned).toBe(30);
    expect(plan.needsPending).toBe(true);
    expect(plan.warnings.some((warning) => warning.code === "pending_used")).toBe(true);
  });

  it("ignores pending questions entirely when the admin turns them off", () => {
    const plan = planSection(
      section(30),
      { approved: 20, pending: 40, subjectApproved: 20, subjectPending: 40 },
      { allowPending: false },
    );
    expect(plan.planned).toBe(20);
    expect(plan.needsPending).toBe(false);
    expect(plan.warnings.some((warning) => warning.code === "pending_used")).toBe(false);
  });

  it("falls back to the whole course as the last resort, and says so", () => {
    const plan = planSection(
      section(50),
      { approved: 0, pending: 0, subjectApproved: 0, subjectPending: 0, courseApproved: 80, coursePending: 0 },
      { allowPending: true },
    );
    expect(plan.planned).toBe(50);
    expect(plan.fromCourse).toBe(50);
    expect(plan.warnings.some((warning) => warning.code === "course_backfill")).toBe(true);
  });

  it("returns zero — not an error — for an empty bank", () => {
    const plan = planSection(section(10), { approved: 0, pending: 0 }, { allowPending: true });
    expect(plan.planned).toBe(0);
    expect(plan.warnings.some((warning) => warning.code === "short_paper")).toBe(true);
  });
});

describe("planPaper", () => {
  it("is green only when every section is fully satisfied from its own scope", () => {
    const plan = planPaper({
      sections: [section(50), { ...section(50), subjectId: "00000000-0000-4000-8000-000000000002" }],
      pools: [
        { approved: 60, pending: 0 },
        { approved: 60, pending: 0 },
      ],
      allowPending: true,
    });
    expect(plan.health).toBe("sufficient");
    expect(plan.complete).toBe(true);
    expect(plan.usesPending).toBe(false);
  });

  it("is yellow when fallback is needed but the paper is still complete", () => {
    const plan = planPaper({
      sections: [section(100)],
      pools: [{ approved: 40, pending: 200, subjectApproved: 40, subjectPending: 200 }],
      allowPending: true,
    });
    expect(plan.health).toBe("fallback");
    expect(plan.complete).toBe(true);
    expect(plan.usesPending).toBe(true);
  });

  it("is red only when nothing at all can be drawn", () => {
    const plan = planPaper({
      sections: [section(100)],
      pools: [{ approved: 0, pending: 0 }],
      allowPending: true,
    });
    expect(plan.health).toBe("empty");
    expect(plan.plannedTotal).toBe(0);
  });

  it("builds a paper whenever the bank holds anything", () => {
    const plan = planPaper({
      sections: [section(100)],
      pools: [{ approved: 3, pending: 0 }],
      allowPending: true,
    });
    expect(plan.plannedTotal).toBe(3);
    expect(plan.complete).toBe(false);
    expect(plan.warnings.length).toBeGreaterThan(0);
  });

  it("treats one subject exactly like ten — no minimum subject count", () => {
    const single = planPaper({
      sections: [section(100)],
      pools: [{ approved: 200, pending: 0 }],
      allowPending: true,
    });
    expect(single.complete).toBe(true);

    const ten = planPaper({
      sections: Array.from({ length: 10 }, (_, index) => ({
        ...section(10),
        subjectId: `00000000-0000-4000-8000-00000000001${index}`,
      })),
      pools: Array.from({ length: 10 }, () => ({ approved: 10, pending: 0 })),
      allowPending: true,
    });
    expect(ten.complete).toBe(true);
    expect(ten.sections).toHaveLength(10);
  });
});

describe("rebalanceForDeficit", () => {
  it("moves unplaceable marks to sections that still have room", () => {
    const balanced = rebalanceForDeficit([section(50), { ...section(50), subjectId: "s2" }], [10, 200]);
    expect(balanced.map((entry) => entry.count)).toEqual([10, 90]);
  });

  it("never invents capacity", () => {
    const balanced = rebalanceForDeficit([section(100)], [4]);
    expect(balanced[0].count).toBe(4);
  });

  it("leaves a feasible split untouched", () => {
    const balanced = rebalanceForDeficit([section(40), { ...section(60), subjectId: "s2" }], [40, 60]);
    expect(balanced.map((entry) => entry.count)).toEqual([40, 60]);
  });
});

describe("routineScopes", () => {
  const DAYS = [
    { routineDate: "2026-12-09", subjectId: "A", topicIds: ["t1"] },
    { routineDate: "2026-12-08", subjectId: "A", topicIds: ["t2"] },
    { routineDate: "2026-12-10", subjectId: "B", topicIds: ["t3"] },
  ];

  it("puts today's subjects first", () => {
    const scopes = routineScopes({ targetDate: "2026-12-10", days: DAYS });
    expect(scopes[0].subjectId).toBe("B");
    expect(scopes[0].todayTopicIds).toEqual(["t3"]);
  });

  it("keeps earlier topics available as backfill, and labels them", () => {
    const scopes = routineScopes({ targetDate: "2026-12-10", days: DAYS });
    const a = scopes.find((scope) => scope.subjectId === "A");
    expect(a?.todayTopicIds).toEqual([]);
    expect(a?.earlierTopicIds).toEqual(["t1", "t2"]);
    expect(a?.topicIds).toEqual(["t1", "t2"]);
  });

  it("ignores future days", () => {
    const scopes = routineScopes({
      targetDate: "2026-12-08",
      days: [...DAYS, { routineDate: "2026-12-20", subjectId: "C", topicIds: ["t9"] }],
    });
    expect(scopes.some((scope) => scope.subjectId === "C")).toBe(false);
  });

  it("ignores days older than the lookback window", () => {
    const scopes = routineScopes({
      targetDate: "2026-12-10",
      days: [{ routineDate: "2026-01-01", subjectId: "Z", topicIds: ["old"] }],
      lookbackDays: 30,
    });
    expect(scopes).toHaveLength(0);
  });

  it("covers subjects that the fallback list names even with no routine row", () => {
    const scopes = routineScopes({
      targetDate: "2026-12-10",
      days: [],
      fallbackSubjects: [{ id: "F" }],
    });
    expect(scopes.map((scope) => scope.subjectId)).toContain("F");
  });
});

describe("distributeAcrossScopes", () => {
  it("weights by pool, not by count of subjects", () => {
    const sections = distributeAcrossScopes(
      [
        { subjectId: "big", available: 300 },
        { subjectId: "small", available: 100 },
      ],
      40,
    );
    expect(sections).toEqual([
      { subjectId: "big", count: 30 },
      { subjectId: "small", count: 10 },
    ]);
  });

  it("never assigns more than a subject holds", () => {
    const sections = distributeAcrossScopes(
      [
        { subjectId: "a", available: 5 },
        { subjectId: "b", available: 500 },
      ],
      100,
    );
    const a = sections.find((entry) => entry.subjectId === "a");
    expect(a?.count).toBeLessThanOrEqual(5);
  });

  it("keeps a structurally scheduled subject in the paper", () => {
    const sections = distributeAcrossScopes(
      [
        { subjectId: "main", available: 400 },
        { subjectId: "side", available: 0, weight: 1 },
      ],
      100,
    );
    expect(sections.find((entry) => entry.subjectId === "side")?.count).toBeGreaterThanOrEqual(1);
    expect(sections.reduce((sum, entry) => sum + entry.count, 0)).toBe(100);
  });

  it("returns nothing for an empty scope list", () => {
    expect(distributeAcrossScopes([], 100)).toEqual([]);
  });
});

describe("poolBadge", () => {
  it("is green when approved questions cover the request", () => {
    expect(poolBadge({ approved: 120, pending: 0, requested: 100, allowPending: true }).tone).toBe("success");
  });

  it("is yellow when it needs pending or backfill", () => {
    const badge = poolBadge({ approved: 40, pending: 100, requested: 100, allowPending: true });
    expect(badge.tone).toBe("warning");
    expect(badge.label).toContain("40");
    expect(poolBadge({ approved: 200, pending: 0, requested: 100, allowPending: false }).tone).toBe("success");
  });

  it("drops pending from the maths when the toggle is off", () => {
    const badge = poolBadge({ approved: 10, pending: 500, requested: 100, allowPending: false });
    expect(badge.tone).toBe("warning");
    expect(badge.label).not.toContain("অপেক্ষমাণ");
  });

  it("is red only with an empty pool", () => {
    expect(poolBadge({ approved: 0, pending: 0, requested: 100, allowPending: true }).tone).toBe("danger");
  });
});
