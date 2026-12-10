import { describe, expect, it } from "vitest";
import {
  bandFor,
  derivePriorities,
  priorityMix,
  summarizeChanges,
  MIN_PAPERS_FOR_HIGH,
  MIN_PAPERS_FOR_MEDIUM,
  MIN_QUESTIONS_FOR_HIGH,
  type SubtopicEvidence,
} from "@/lib/exams/priority-derivation";

/**
 * Evidence → badge rules.
 *
 * The invariant that matters most: a subtopic with too little evidence is
 * `none`, and `none` must never become a badge. Treating "we haven't counted
 * this" as "unimportant" would silently demote most of the syllabus the first
 * time only a couple of papers are entered.
 */

const ev = (over: Partial<SubtopicEvidence> = {}): SubtopicEvidence => ({
  subtopic_id: over.subtopic_id ?? "00000000-0000-0000-0000-000000000001",
  total_questions: over.total_questions ?? 0,
  paper_count: over.paper_count ?? 0,
  last_year: over.last_year ?? null,
});

describe("bandFor", () => {
  it("refuses to judge on one paper or none", () => {
    expect(bandFor(ev({ paper_count: 0, total_questions: 0 }))).toBe("none");
    expect(bandFor(ev({ paper_count: 1, total_questions: 40 }))).toBe("none");
  });

  it("calls a near-every-paper subtopic high", () => {
    expect(
      bandFor(ev({ paper_count: MIN_PAPERS_FOR_HIGH, total_questions: MIN_QUESTIONS_FOR_HIGH })),
    ).toBe("high");
    // Appearing in many papers but only once each still clears the bar.
    expect(bandFor(ev({ paper_count: 16, total_questions: 16 }))).toBe("high");
  });

  it("does not call a frequent-but-thin subtopic high", () => {
    // 8 papers but only 11 questions total: just under the volume floor.
    expect(bandFor(ev({ paper_count: 8, total_questions: 11 }))).toBe("medium");
  });

  it("separates medium from low on paper count", () => {
    expect(bandFor(ev({ paper_count: MIN_PAPERS_FOR_MEDIUM, total_questions: 6 }))).toBe("medium");
    expect(bandFor(ev({ paper_count: MIN_PAPERS_FOR_MEDIUM - 1, total_questions: 20 }))).toBe("low");
  });
});

describe("derivePriorities", () => {
  it("maps bands to P1/P2/P3 and leaves 'none' without a priority", () => {
    const out = derivePriorities([
      ev({ subtopic_id: "a", paper_count: 12, total_questions: 20 }),
      ev({ subtopic_id: "b", paper_count: 5, total_questions: 6 }),
      ev({ subtopic_id: "c", paper_count: 3, total_questions: 3 }),
      ev({ subtopic_id: "d", paper_count: 1, total_questions: 9 }),
    ]);
    const byId = new Map(out.map((row) => [row.subtopic_id, row]));
    expect(byId.get("a")!.priority).toBe("P1");
    expect(byId.get("b")!.priority).toBe("P2");
    expect(byId.get("c")!.priority).toBe("P3");
    expect(byId.get("d")!.priority).toBeNull();
    expect(byId.get("d")!.band).toBe("none");
  });

  it("is stable across runs so a migration can be replayed", () => {
    const input = [
      ev({ subtopic_id: "b", paper_count: 9, total_questions: 14 }),
      ev({ subtopic_id: "a", paper_count: 2, total_questions: 2 }),
    ];
    expect(derivePriorities(input)).toEqual(derivePriorities([...input].reverse()));
  });

  it("states the evidence in the reason, so a badge can be defended", () => {
    const [row] = derivePriorities([ev({ paper_count: 9, total_questions: 14, last_year: 2023 })]);
    expect(row.reason_bn).toContain("9");
    expect(row.reason_bn).toContain("14");
    expect(row.reason_bn).toContain("2023");
  });

  it("says plainly when there was no signal rather than implying low", () => {
    const [row] = derivePriorities([ev({ paper_count: 1, total_questions: 30 })]);
    expect(row.reason_bn).toContain("যথেষ্ট নয়");
    expect(row.reason_bn).toContain("আগের অগ্রাধিকারই থাকবে");
  });
});

describe("priorityMix", () => {
  it("matches the caption the syllabus page prints", () => {
    const mix = priorityMix(["P1", "P1", "P2", "P3", null]);
    expect(mix).toBe("5 subtopic · P1: 2 · P2: 1 · P3: 1");
  });

  it("omits P3 when there is none, as the existing captions do", () => {
    expect(priorityMix(["P1", "P2", "P2"])).toBe("3 subtopic · P1: 1 · P2: 2");
  });

  it("counts unbadged rows in the total but in no bucket", () => {
    expect(priorityMix([null, null])).toBe("2 subtopic · P1: 0 · P2: 0");
  });
});

describe("summarizeChanges", () => {
  const derived = derivePriorities([
    ev({ subtopic_id: "up", paper_count: 14, total_questions: 30 }),     // P1
    ev({ subtopic_id: "down", paper_count: 2, total_questions: 2 }),     // P3
    ev({ subtopic_id: "same", paper_count: 14, total_questions: 30 }),   // P1
    ev({ subtopic_id: "noise", paper_count: 1, total_questions: 99 }),   // none
  ]);

  it("counts upgrades, downgrades and untouched rows", () => {
    const current = new Map<"up" | "down" | "same" | "noise", "P1" | "P2" | "P3" | null>([
      ["up", "P2"],
      ["down", "P1"],
      ["same", "P1"],
      ["noise", "P1"],
    ]);
    const summary = summarizeChanges(derived, current as never);
    expect(summary.upgraded).toBe(1);
    expect(summary.downgraded).toBe(1);
    expect(summary.wouldChange).toBe(2);
    // "same" is unchanged and "noise" has no evidence — neither may be counted.
    expect(summary.untouched).toBe(2);
  });

  it("counts a previously unbadged subtopic as an upgrade", () => {
    const summary = summarizeChanges(derived, new Map());
    // up, down and same all had no badge before, so all three are "new"
    // badges rather than moves between existing ones. The noise row has no
    // derived priority and must not be counted either way.
    expect(summary.upgraded).toBe(3);
    expect(summary.downgraded).toBe(0);
    expect(summary.untouched).toBe(1);
  });
});
