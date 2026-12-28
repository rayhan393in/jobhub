import { describe, expect, it } from "vitest";
import {
  canShowAnswerSheet,
} from "@/lib/exam-sheet-policy";
import { recomputeScore, statusOf, tally } from "@/components/exam/answer-sheet";
import type { ReviewItem } from "@/lib/types";

/**
 * Answer-sheet rules.
 *
 * The sheet shows four states, and two of them are easy to get wrong:
 *  - `lost`: the student picked an option but the server never received it, so
 *    it scored nothing. Calling it "unanswered" denies they answered; calling it
 *    "wrong" blames them for a save failure. This really happened in production
 *    (9 answers on screen, correct 0 / wrong 0, only 3 rows stored).
 *  - `preview`: during the exam `correct_option` is -1 because the browser is
 *    never given the key, so a "wrong" verdict must be impossible to render.
 */

function item(overrides: Partial<ReviewItem> & { position: number }): ReviewItem {
  const position = overrides.position;
  return {
    question_id: `q-${position}`,
    statement: "প্রশ্ন",
    statement_bn: null,
    options: ["ক", "খ", "গ", "ঘ"],
    difficulty: "medium",
    subject_id: null,
    topic_id: null,
    subtopic_id: null,
    source: "test",
    year: null,
    correct_option: 0,
    selected_option: null,
    is_correct: false,
    explanation: "",
    ...overrides,
    position,
  } as ReviewItem;
}

describe("answer sheet statuses", () => {
  it("keeps the four states apart", () => {
    expect(statusOf(item({ position: 1, selected_option: 0, correct_option: 0, is_correct: true }))).toBe("correct");
    expect(statusOf(item({ position: 2, selected_option: 1, correct_option: 0 }))).toBe("wrong");
    expect(statusOf(item({ position: 3, selected_option: null }))).toBe("unanswered");
  });

  it("marks a picked-but-unknown answer as 'lost', never as wrong or unanswered", () => {
    // Preview mode: the key is unknown (-1) but the student did pick option গ.
    const preview = item({ position: 4, selected_option: 2, correct_option: -1 });
    expect(statusOf(preview)).toBe("lost");
    // It must never be reported as a wrong answer, because no verdict exists.
    expect(statusOf(preview)).not.toBe("wrong");
  });

  it("tallies every bucket and only counts known verdicts as answered", () => {
    const items = [
      item({ position: 1, selected_option: 0, correct_option: 0, is_correct: true }),
      item({ position: 2, selected_option: 1, correct_option: 0 }),
      item({ position: 3, selected_option: null }),
      item({ position: 4, selected_option: 3, correct_option: -1 }),
    ];
    const counts = tally(items);
    expect(counts).toEqual({ correct: 1, wrong: 1, unanswered: 1, lost: 1, answered: 2, total: 4 });
  });

  it("recomputes the score the answers visible on screen are worth", () => {
    const items = [
      item({ position: 1, selected_option: 0, correct_option: 0, is_correct: true }),
      item({ position: 2, selected_option: 0, correct_option: 0, is_correct: true }),
      item({ position: 3, selected_option: 2, correct_option: 0 }),
      item({ position: 4, selected_option: null }),
    ];
    expect(recomputeScore(items, { positive: 1, negative: 0.5 })).toBe(1.5);
  });

  it("a lost answer is never worth marks", () => {
    const items = [item({ position: 1, selected_option: 1, correct_option: -1 })];
    expect(recomputeScore(items, { positive: 1, negative: 0.5 })).toBe(0);
  });
});

describe("answer sheet policy", () => {
  it("is on unless the admin turned it off", () => {
    expect(canShowAnswerSheet({})).toBe(true);
    expect(canShowAnswerSheet({ result_policy: {} })).toBe(true);
    expect(canShowAnswerSheet({ result_policy: { answer_sheet_on_submit: true } })).toBe(true);
    expect(canShowAnswerSheet({ result_policy: { answer_sheet_on_submit: false } })).toBe(false);
  });
});
