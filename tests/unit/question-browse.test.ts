import { describe, expect, it } from "vitest";
import { buildCountTree, formatCount, totalsAgree, type CountRow } from "@/lib/question-browse";

/**
 * The browse page promises a number on every section header. That number is the
 * filter the section applies, so these tests exist to make sure the tree can
 * never claim more or fewer questions than the table underneath it.
 */

function row(partial: Partial<CountRow> & { count: number }): CountRow {
  return {
    subject_id: "s1",
    topic_id: "t1",
    subtopic_id: "st1",
    ...partial,
  };
}

describe("buildCountTree", () => {
  it("sums a subtopic up into its topic and subject", () => {
    const tree = buildCountTree([
      row({ count: 10, subtopic_id: "st1" }),
      row({ count: 5, subtopic_id: "st2" }),
    ]);
    const subject = tree.bySubject.get("s1");
    expect(subject?.total).toBe(15);
    expect(subject?.topics.get("t1")?.total).toBe(15);
    expect(subject?.topics.get("t1")?.subtopics.get("st1")).toBe(10);
    expect(tree.grandTotal).toBe(15);
  });

  it("counts questions with no topic against the subject only", () => {
    // 678 BCS questions are exactly this shape.
    const tree = buildCountTree([row({ count: 678, topic_id: null, subtopic_id: null })]);
    const subject = tree.bySubject.get("s1");
    expect(subject?.total).toBe(678);
    expect(subject?.untopiced).toBe(678);
    expect(subject?.topics.size).toBe(0);
  });

  it("counts questions with a topic but no subtopic against the topic", () => {
    const tree = buildCountTree([row({ count: 12, subtopic_id: null })]);
    const topic = tree.bySubject.get("s1")?.topics.get("t1");
    expect(topic?.total).toBe(12);
    expect(topic?.untopiced).toBe(12);
    expect(topic?.subtopics.size).toBe(0);
  });

  it("keeps a null subject as its own bucket instead of dropping it", () => {
    const tree = buildCountTree([row({ count: 7, subject_id: null, topic_id: null, subtopic_id: null })]);
    expect(tree.bySubject.get(null)?.total).toBe(7);
    expect(tree.grandTotal).toBe(7);
  });

  it("ignores zero and negative counts so an empty bucket adds no noise", () => {
    const tree = buildCountTree([row({ count: 0 }), row({ count: -3 })]);
    expect(tree.grandTotal).toBe(0);
    expect(tree.bySubject.size).toBe(0);
  });

  it("keeps two subjects that share a topic-shaped id apart", () => {
    const tree = buildCountTree([
      row({ count: 4, subject_id: "s1" }),
      row({ count: 6, subject_id: "s2" }),
    ]);
    expect(tree.bySubject.get("s1")?.total).toBe(4);
    expect(tree.bySubject.get("s2")?.total).toBe(6);
    expect(tree.grandTotal).toBe(10);
  });

  it("counts a question exactly once even when it repeats across levels", () => {
    // The SQL groups by the triple, so a question appears in exactly one row.
    // This test pins the contract the SQL has to honour.
    const tree = buildCountTree([row({ count: 100 })]);
    expect(tree.grandTotal).toBe(100);
    expect(tree.bySubject.get("s1")?.total).toBe(100);
    expect(tree.bySubject.get("s1")?.topics.get("t1")?.total).toBe(100);
  });
});

describe("totalsAgree", () => {
  it("accepts a tree whose children add up", () => {
    const tree = buildCountTree([
      row({ count: 10, subtopic_id: "st1" }),
      row({ count: 6, subtopic_id: null }),
      row({ count: 3, topic_id: null, subtopic_id: null }),
    ]);
    expect(totalsAgree(tree)).toBe(true);
  });

  it("rejects a tree built from inconsistent rows", () => {
    // A hand-built tree where a topic claims more than its children hold. The
    // real builder cannot produce this, which is the point: the check exists to
    // catch a future edit that breaks the invariant.
    const tree = buildCountTree([row({ count: 10 })]);
    const topic = tree.bySubject.get("s1")?.topics.get("t1");
    if (topic) topic.total += 5;
    expect(totalsAgree(tree)).toBe(false);
  });
});

describe("formatCount", () => {
  it("groups thousands the way the UI prints them", () => {
    expect(formatCount(13123)).toBe("13,123");
    expect(formatCount(50)).toBe("50");
    expect(formatCount(0)).toBe("0");
  });
});
