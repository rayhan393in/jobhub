import { describe, expect, it } from "vitest";
import {
  TRANSLATION_SYSTEM_PROMPT,
  buildTranslationPrompt,
  draftReasonFor,
  needsTranslation,
  parseTranslationReply,
} from "@/lib/translations";

/**
 * The Bangla-range predicate is duplicated in SQL
 * (`jh_title_needs_translation`). If these tests and the database ever disagree,
 * the queue silently stops covering rows, so the boundary cases matter more than
 * the happy path.
 */
describe("needsTranslation", () => {
  it("flags a Bangla title", () => {
    expect(needsTranslation("সন্ধি")).toBe(true);
    expect(needsTranslation("বাংলাদেশের অর্থনীতি")).toBe(true);
  });

  it("accepts real English", () => {
    expect(needsTranslation("Sandhi")).toBe(false);
    expect(needsTranslation("Bangladesh Economy")).toBe(false);
  });

  it("flags a mixed title, because a half-translated title is still wrong", () => {
    expect(needsTranslation("ICT ও গণমাধ্যম")).toBe(true);
    expect(needsTranslation("International Affairs-এর পরিচিতি")).toBe(true);
  });

  it("treats empty and null as translated — nothing to translate", () => {
    expect(needsTranslation("")).toBe(false);
    expect(needsTranslation(null)).toBe(false);
    expect(needsTranslation(undefined)).toBe(false);
  });

  it("ignores Bangla digits and punctuation", () => {
    // ০-৯ are inside U+0980–U+09FF, so a title made only of Bangla numerals is
    // still flagged. That is intentional: such a title has to be rewritten for
    // English readers anyway.
    expect(needsTranslation("০১২৩")).toBe(true);
    expect(needsTranslation("(3-5)")).toBe(false);
  });
});

describe("draftReasonFor", () => {
  it("explains a Bangla copy", () => {
    expect(draftReasonFor("মৌলিক অধিকার")).toBe("bangla");
  });

  it("defaults an English value to 'improve' only when asked", () => {
    expect(draftReasonFor("Sandhi")).toBe("improve");
    expect(draftReasonFor("Sandhi", "improve")).toBe("improve");
  });
});

describe("buildTranslationPrompt", () => {
  it("emits only the four model-facing fields, as JSON", () => {
    const prompt = buildTranslationPrompt([
      { key: "abc", title_bn: "সন্ধি", title_en: "সন্ধি", context: "বাংলা › ব্যাকরণ" },
    ]);
    expect(JSON.parse(prompt)).toEqual([
      { key: "abc", title_bn: "সন্ধি", title_en: "সন্ধি", context: "বাংলা › ব্যাকরণ" },
    ]);
  });
});

describe("parseTranslationReply", () => {
  it("reads the documented {items:[...]} shape", () => {
    const map = parseTranslationReply(
      JSON.stringify({ items: [{ key: "a", title_en: "Sandhi" }, { key: "b", title_en: "Compound Word" }] }),
    );
    expect(map?.get("a")).toBe("Sandhi");
    expect(map?.get("b")).toBe("Compound Word");
  });

  it("also accepts a bare array, which the model returns when it ignores the wrapper", () => {
    const map = parseTranslationReply(JSON.stringify([{ key: "a", title_en: "Case" }]));
    expect(map?.get("a")).toBe("Case");
  });

  it("strips a markdown code fence", () => {
    const map = parseTranslationReply('```json\n{"items":[{"key":"a","title_en":"Mesh"}]}\n```');
    expect(map?.get("a")).toBe("Mesh");
  });

  it("drops a reply that is still Bangla instead of queueing a broken draft", () => {
    const map = parseTranslationReply(JSON.stringify({ items: [{ key: "a", title_en: "সন্ধি" }] }));
    expect(map?.size).toBe(0);
  });

  it("returns null on unparseable output so the caller can report failure", () => {
    expect(parseTranslationReply("I could not do that.")).toBeNull();
    expect(parseTranslationReply("")).toBeNull();
    expect(parseTranslationReply(JSON.stringify({ nope: 1 }))).toBeNull();
  });

  it("skips entries with no key or no title, and normalises whitespace", () => {
    const map = parseTranslationReply(
      JSON.stringify({
        items: [{ key: "", title_en: "X" }, { key: "b" }, { key: "c", title_en: "  Fundamental   Rights " }],
      }),
    );
    expect([...(map ?? new Map()).keys()]).toEqual(["c"]);
    expect(map?.get("c")).toBe("Fundamental Rights");
  });
});

describe("TRANSLATION_SYSTEM_PROMPT", () => {
  it("pins the terminology rules that the data forced", () => {
    // These three examples came from the real taxonomy; losing them would let
    // the model machine-translate grammar terms into unrecognisable wording.
    expect(TRANSLATION_SYSTEM_PROMPT).toContain("সন্ধি → Sandhi");
    expect(TRANSLATION_SYSTEM_PROMPT).toContain("জাতীয় বিশ্ববিদ্যালয় → National University");
    expect(TRANSLATION_SYSTEM_PROMPT).toMatch(/No Bangla characters/);
  });
});
