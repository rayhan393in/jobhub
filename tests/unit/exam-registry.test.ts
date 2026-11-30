import { describe, expect, it } from "vitest";
import {
  deriveTotalMarks,
  editability,
  isPublishable,
  publishableIds,
  selectionState,
  summarizeBulk,
  toggleAll,
  toggleOne,
} from "@/lib/exams/registry";

/**
 * The bulk-publish selection rules.
 *
 * The UI must never promise to publish something the database will refuse, and
 * the notice after a batch must name what failed instead of hiding it behind a
 * success count.
 */

const exam = (id: string, overrides: Partial<{ status: string; display_status: string; has_attempts: boolean }> = {}) => ({
  id,
  title_bn: `পরীক্ষা ${id}`,
  status: "draft",
  display_status: "draft",
  has_attempts: false,
  ...overrides,
});

describe("publishableIds", () => {
  it("only ever returns stored drafts", () => {
    const exams = [
      exam("a"),
      exam("b", { status: "published", display_status: "scheduled" }),
      exam("c", { status: "cancelled" }),
      exam("d"),
    ];
    expect(publishableIds(exams)).toEqual(["a", "d"]);
    expect(isPublishable({ status: "published" })).toBe(false);
    expect(isPublishable({ status: "draft" })).toBe(true);
  });

  it("de-duplicates", () => {
    expect(publishableIds([exam("a"), exam("a")])).toEqual(["a"]);
  });
});

describe("selectionState / toggleAll", () => {
  const draft = exam("a");
  const other = exam("b");

  it("reports none, some and all", () => {
    expect(selectionState(new Set(), [draft, other])).toBe("none");
    expect(selectionState(new Set(["a"]), [draft, other])).toBe("some");
    expect(selectionState(new Set(["a", "b"]), [draft, other])).toBe("all");
  });

  it("ignores published rows entirely, so 'all' means 'all drafts'", () => {
    const published = exam("p", { status: "published" });
    expect(selectionState(new Set(["a"]), [draft, published])).toBe("all");
  });

  it("says none when nothing on screen is a draft", () => {
    expect(selectionState(new Set(), [exam("p", { status: "published" })])).toBe("none");
  });

  it("selects every shown draft, then clears them again", () => {
    const published = exam("p", { status: "published" });
    const first = toggleAll(new Set(), [draft, other, published]);
    expect([...first].sort()).toEqual(["a", "b"]);
    const cleared = toggleAll(first, [draft, other, published]);
    expect(cleared.size).toBe(0);
  });

  it("toggles one id without disturbing the rest", () => {
    expect([...toggleOne(new Set(["a"]), "b")].sort()).toEqual(["a", "b"]);
    expect([...toggleOne(new Set(["a"]), "a")]).toEqual([]);
  });
});

describe("summarizeBulk", () => {
  const titleOf = (id: string) => `পরীক্ষা ${id}`;

  it("is a success when everything published", () => {
    const result = summarizeBulk(
      { published: 3, failed: 0, already: 1, results: [] },
      titleOf,
    );
    expect(result.tone).toBe("success");
    expect(result.message).toContain("3টি পরীক্ষা প্রকাশিত হয়েছে");
    expect(result.message).toContain("1টি আগেই প্রকাশিত ছিল");
  });

  it("names the failures instead of only counting them", () => {
    const result = summarizeBulk(
      {
        published: 2,
        failed: 2,
        already: 0,
        results: [
          { id: "a", published: true },
          { id: "b", published: true },
          { id: "c", published: false, error: "প্রশ্ন কম" },
          { id: "d", published: false, error: "প্রশ্ন কম" },
        ],
      },
      titleOf,
    );
    expect(result.tone).toBe("warning");
    expect(result.message).toContain("পরীক্ষা c");
    expect(result.message).toContain("পরীক্ষা d");
    expect(result.message).toContain("2টি প্রকাশ করা যায়নি");
  });

  it("truncates a long list but says how many are left", () => {
    const results = Array.from({ length: 6 }, (_, index) => ({
      id: `x${index}`,
      published: false,
    }));
    const result = summarizeBulk({ published: 0, failed: 6, already: 0, results }, titleOf, 2);
    expect(result.message).toContain("আরও 4টি");
  });

  it("mentions repaired exams separately from freshly published ones", () => {
    const result = summarizeBulk(
      { published: 4, failed: 0, already: 0, repaired: 4, results: [] },
      titleOf,
    );
    expect(result.tone).toBe("success");
    expect(result.message).toContain("প্রশ্নপত্র নতুন করে তৈরি");
  });

  it("says so plainly when there was nothing to publish", () => {
    const result = summarizeBulk({ published: 0, failed: 0, already: 2, results: [] }, titleOf);
    expect(result.tone).toBe("success");
    expect(result.message).toContain("2টি আগেই প্রকাশিত ছিল");
  });
});

describe("editability", () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 86_400_000).toISOString();

  it("allows a draft", () => {
    expect(editability({ status: "draft", starts_at: future, has_attempts: false })).toEqual({ editable: true });
  });

  it("allows a published exam whose window has not opened", () => {
    expect(editability({ status: "published", starts_at: future, has_attempts: false }).editable).toBe(true);
  });

  it("refuses a published exam that has started", () => {
    const result = editability({ status: "published", starts_at: past, has_attempts: false });
    expect(result.editable).toBe(false);
    expect(result.reason).toContain("শুরু");
  });

  it("refuses as soon as anybody has answered, even before the window", () => {
    const result = editability({ status: "published", starts_at: future, has_attempts: true });
    expect(result.editable).toBe(false);
    expect(result.reason).toContain("উত্তর");
  });

  it("refuses completed, cancelled and archived exams", () => {
    for (const status of ["completed", "cancelled", "archived"]) {
      expect(editability({ status, starts_at: future, has_attempts: false }).editable).toBe(false);
    }
  });
});

describe("deriveTotalMarks", () => {
  it("is questions × positive marks, rounded to two decimals", () => {
    expect(deriveTotalMarks(100, 1)).toBe(100);
    expect(deriveTotalMarks(20, 2)).toBe(40);
    expect(deriveTotalMarks(3, 0.333)).toBe(1);
    expect(deriveTotalMarks(7, 1.25)).toBe(8.75);
  });
});
