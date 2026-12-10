import { describe, expect, it } from "vitest";
import { livePriorityMix } from "@/lib/syllabus-priority-mix";

type P = "P1" | "P2" | "P3" | null;

/** Builds the minimal shape the caption needs. */
const subs = (...priorities: P[]) => priorities.map((priority) => ({ priority }));

describe("topic caption is derived from the subtopics it labels", () => {
  it("counts the tree it renders, not a stored snapshot", () => {
    // Live tree: 22 active subtopics. Stored caption still claimed 19 because
    // three rows were added under the topic without rewriting the parent.
    const stored = "19 subtopic · P1: 13 · P2: 6";
    expect(livePriorityMix(subs(...Array(13).fill("P1"), ...Array(9).fill("P2")), stored)).toBe(
      "22 subtopic · P1: 13 · P2: 9",
    );
  });

  it("keeps the database's caption shape", () => {
    expect(livePriorityMix(subs("P1", "P1", "P2"), null)).toBe("3 subtopic · P1: 2 · P2: 1");
    expect(livePriorityMix(subs("P1", "P2", "P3"), null)).toBe("3 subtopic · P1: 1 · P2: 1 · P3: 1");
  });

  it("omits a band that has no subtopics", () => {
    expect(livePriorityMix(subs("P1", "P1"), null)).toBe("2 subtopic · P1: 2");
    expect(livePriorityMix(subs("P3"), null)).toBe("1 subtopic · P3: 1");
  });

  it("still reports the total when no subtopic carries a badge", () => {
    // Ungraded rows are real rows: the count must include them, and dropping
    // the P1/P2/P3 parts is honest rather than printing "P1: 0".
    expect(livePriorityMix(subs(null, null, null), null)).toBe("3 subtopic");
  });

  it("falls back to the stored caption only when there are no children", () => {
    // A retired topic renders no subtopic list; deriving would claim "0
    // subtopic" for a topic that the exam tree still points at.
    expect(livePriorityMix([], "7 subtopic · P1: 3 · P2: 4")).toBe("7 subtopic · P1: 3 · P2: 4");
    expect(livePriorityMix([], null)).toBeNull();
  });

  it("cannot disagree with the list it sits above", () => {
    const tree = subs("P1", null, "P2", "P3", null);
    const mix = livePriorityMix(tree, "99 subtopic · P1: 99");
    expect(mix).toBe("5 subtopic · P1: 1 · P2: 1 · P3: 1");
    // The total in the caption is exactly the number of rows rendered.
    expect(Number((mix ?? "").split(" ")[0])).toBe(tree.length);
  });
});
