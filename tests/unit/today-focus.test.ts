import { describe, expect, it } from "vitest";
import { focusSummary, todayFocus, type FocusBlock, type TopicAccuracy } from "@/lib/exams/today-focus";

/**
 * The routine says what to study; the exam says how it went. These tests pin the
 * join between them, including the case that matters most: a weak topic with
 * almost no data must NOT be reported as a weakness.
 */

function block(overrides: Partial<FocusBlock> = {}): FocusBlock {
  return {
    slot: "P1",
    subject_id: "s1",
    subject_label: "বাংলা",
    topic_ids: ["t1"],
    topic_labels: ["সন্ধি"],
    minutes: 120,
    ...overrides,
  };
}

function accuracy(overrides: Partial<TopicAccuracy> & { topic_id: string }): TopicAccuracy {
  return {
    topic_label: "সন্ধি",
    attempted: 20,
    correct: 14,
    accuracy: 0.7,
    ...overrides,
  };
}

describe("todayFocus", () => {
  it("orders blocks P1 → P4 regardless of input order", () => {
    const lines = todayFocus(
      [
        block({ slot: "P3", topic_ids: ["t3"], topic_labels: ["তৃতীয়"] }),
        block({ slot: "P1", topic_ids: ["t1"], topic_labels: ["প্রথম"] }),
      ],
      [],
    );
    expect(lines.map((line) => line.slot)).toEqual(["P1", "P3"]);
  });

  it("orders non-priority blocks last but keeps them", () => {
    const lines = todayFocus(
      [
        block({ slot: "সকাল ৯:১৫", topic_ids: [], topic_labels: [] }),
        block({ slot: "P1", topic_ids: ["t1"], topic_labels: ["প্রথম"] }),
      ],
      [],
    );
    expect(lines[0].slot).toBe("P1");
    expect(lines[1].slot).toBe("সকাল ৯:১৫");
  });

  it("flags a weak topic with enough evidence as danger", () => {
    const lines = todayFocus([block()], [accuracy({ topic_id: "t1", attempted: 18, correct: 6, accuracy: 0.33 })]);
    expect(lines[0].tone).toBe("danger");
    expect(lines[0].topic_id).toBe("t1");
    expect(lines[0].detail).toContain("৩৩%");
    expect(lines[0].detail).toContain("১৮টি");
  });

  it("does NOT flag a weak topic with too little evidence", () => {
    const lines = todayFocus([block()], [accuracy({ topic_id: "t1", attempted: 2, correct: 0, accuracy: 0 })]);
    expect(lines[0].tone).toBe("neutral");
    expect(lines[0].topic_id).toBeNull();
  });

  it("flags a strong topic so the admin knows what to reduce", () => {
    const lines = todayFocus([block()], [accuracy({ topic_id: "t1", attempted: 30, correct: 27, accuracy: 0.9 })]);
    expect(lines[0].tone).toBe("success");
  });

  it("picks the weakest topic in a multi-topic block", () => {
    const lines = todayFocus(
      [
        block({
          slot: "P2",
          topic_ids: ["t1", "t2"],
          topic_labels: ["শক্ত", "দুর্বল"],
        }),
      ],
      [
        accuracy({ topic_id: "t1", topic_label: "শক্ত", attempted: 20, correct: 18, accuracy: 0.9 }),
        accuracy({ topic_id: "t2", topic_label: "দুর্বল", attempted: 20, correct: 6, accuracy: 0.3 }),
      ],
    );
    expect(lines[0].headline).toContain("দুর্বল");
    expect(lines[0].tone).toBe("danger");
  });

  it("says the paper will be subject-wide when the routine names no topic", () => {
    const lines = todayFocus(
      [block({ topic_ids: [], topic_labels: [], subject_label: "বাংলাদেশ বিষয়াবলি" })],
      [],
    );
    expect(lines[0].headline).toBe("বাংলাদেশ বিষয়াবলি");
    expect(lines[0].detail).toContain("পুরো বিষয়");
  });

  it("falls back to the subject label when a topic has no label", () => {
    const lines = todayFocus([block({ topic_labels: [] })], []);
    expect(lines[0].headline).toBe("বাংলা");
  });

  it("handles a day with no blocks", () => {
    expect(todayFocus([], [])).toEqual([]);
  });
});

describe("focusSummary", () => {
  it("returns null for an empty routine rather than a cheerful 'all good'", () => {
    expect(focusSummary([])).toBeNull();
  });

  it("leads with the weakest block", () => {
    const lines = todayFocus(
      [
        block({ slot: "P1", topic_ids: ["t1"], topic_labels: ["সন্ধি"] }),
        block({ slot: "P2", topic_ids: ["t2"], topic_labels: ["শব্দগঠন"] }),
      ],
      [
        accuracy({ topic_id: "t1", topic_label: "সন্ধি", attempted: 20, correct: 16, accuracy: 0.8 }),
        accuracy({ topic_id: "t2", topic_label: "শব্দগঠন", attempted: 20, correct: 4, accuracy: 0.2 }),
      ],
    );
    expect(focusSummary(lines)).toContain("শব্দগঠন");
  });

  it("congratulates when everything is strong", () => {
    const lines = todayFocus(
      [block({ topic_ids: ["t1"], topic_labels: ["সন্ধি"] })],
      [accuracy({ topic_id: "t1", attempted: 30, correct: 28, accuracy: 0.93 })],
    );
    expect(focusSummary(lines)).toContain("কম সময়");
  });

  it("explains the neutral case instead of pretending there is a signal", () => {
    const lines = todayFocus([block()], []);
    expect(focusSummary(lines)).toContain("পর্যাপ্ত উত্তর জমেনি");
  });
});
