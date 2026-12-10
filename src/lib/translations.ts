/**
 * Title translation pipeline — shared types and pure helpers.
 *
 * No `server-only` import: the admin UI and the unit tests both need these.
 * Database access lives in the route handlers under `src/app/api/admin/translations`
 * and in `src/lib/translation-queries.ts`.
 */

export type TranslationLevel = "topic" | "subtopic" | "micro_topic";

export type TranslationStatus = "pending" | "approved" | "rejected" | "applied" | "reverted";

export const LEVEL_LABELS_BN: Record<TranslationLevel, string> = {
  topic: "টপিক",
  subtopic: "সাবটপিক",
  micro_topic: "মাইক্রো টপিক",
};

/** A queued draft, as the reviewer screen receives it. */
export type TranslationDraft = {
  id: string;
  entity_level: TranslationLevel;
  entity_id: string;
  subject_label_bn: string;
  topic_label_bn: string;
  title_bn: string;
  source_title_en: string;
  proposed_en: string;
  draft_reason: "bangla" | "improve";
  status: TranslationStatus;
  model: string | null;
  batch_id: string | null;
  note: string | null;
  created_at: string;
};

/** One row of `jh_count_missing_translations()`. */
export type TranslationCoverage = {
  entity_level: TranslationLevel;
  total_rows: number;
  missing_rows: number;
  queued_rows: number;
};

/**
 * Bengali codepoints U+0980–U+09FF.
 *
 * Deliberately the same range the database predicate uses
 * (`jh_title_needs_translation`), so the client can never disagree with the
 * server about whether a title is still Bangla.
 */
const BANGLA_RANGE = /[\u0980-\u09FF]/;

/** True when a `title_en` still holds Bangla and therefore needs a draft. */
export function needsTranslation(title: string | null | undefined): boolean {
  if (!title) return false;
  return BANGLA_RANGE.test(title);
}

/**
 * Why a given title is in scope.
 *
 * The Bangla copy is the common case. A title can also be *English but wrong*
 * (transliterated jargon, or an awkward machine rendering), which the reviewer
 * can request explicitly — those enter the queue with `reason = 'improve'`.
 */
export function draftReasonFor(titleEn: string, requested?: "bangla" | "improve"): "bangla" | "improve" {
  if (requested === "improve") return "improve";
  return needsTranslation(titleEn) ? "bangla" : "improve";
}

/**
 * A batch is the unit a single Gemini call returns. 40 keeps the prompt small
 * enough that the model does not start dropping or reordering rows (observed
 * truncation above ~60 terms), and keeps one failed call from wasting much work.
 */
export const TRANSLATION_BATCH_SIZE = 40;

/** Rows larger than this in the queue make the review screen unreadable anyway. */
export const MAX_PENDING_FETCH = 500;

// ---------------------------------------------------------------------------
// Prompt construction
// ---------------------------------------------------------------------------

export type PromptTerm = { key: string; title_bn: string; title_en: string; context: string };

/**
 * The instruction block.
 *
 * Two rules do the heavy lifting and both came out of inspecting the data:
 *
 *  - Most "untranslated" rows are single-word Sanskrit or technical terms
 *    (সন্ধি, সমাস, Blockchain). Machine-translating those produces wording no
 *    Bangladeshi examinee has ever seen. The rule is therefore "standard English
 *    term used in Bangladeshi competitive-exam material", which for সন্ধি is
 *    "Sandhi", not "Euphonic Combination".
 *
 *  - Bengali proper nouns and exam-body names keep their established English
 *    form (জাতীয় বিশ্ববিদ্যালয় → National University), never a phonetic guess.
 */
export const TRANSLATION_SYSTEM_PROMPT = [
  "You are a bilingual terminology editor for Bangladesh competitive-exam (BCS, bank, NTRCA, primary) study material.",
  "Input is JSON: an array of objects with key, title_bn, title_en and context.",
  "Produce English titles for the Bangla academic terms.",
  "",
  "Rules:",
  "1. Use the standard English term that appears in Bangladeshi competitive-exam books and BCS syllabi.",
  "2. Never translate proper nouns, exam names or institution names phonetically — use their established English name (জাতীয় বিশ্ববিদ্যালয় → National University, বাংলাদেশ ব্যাংক → Bangladesh Bank).",
  "3. Sanskrit/Hindi/Sanskrit-derived grammar terms use their conventional transliterated English form: সন্ধি → Sandhi, সমাস → Compound Word, কারক → Case, বিভক্তি → Inflection, প্রত্যয় → Suffix.",
  "4. Preserve acronyms and technical names verbatim: ICT, UNIX, Mesh, Blockchain, TCP/IP.",
  "5. Title Case for titles of three words or fewer; sentence case is acceptable for longer ones.",
  "6. No trailing period. No Bangla characters in the output. No parentheses unless the Bangla had them.",
  "7. If title_en is already correct English, return it unchanged.",
  "",
  'Reply with JSON only: {"items":[{"key":"...","title_en":"..."}]} — same keys as the input, same order, no extra fields.',
].join("\n");

/** Builds the user message for one batch. */
export function buildTranslationPrompt(terms: PromptTerm[]): string {
  return JSON.stringify(terms.map(({ key, title_bn, title_en, context }) => ({ key, title_bn, title_en, context })));
}

/**
 * Parses Gemini's reply into a key → translation map.
 *
 * Tolerates the two shapes the model actually returns in practice: a bare
 * `{items:[...]}` object, and a bare array. Anything else is rejected so the
 * caller can surface "AI reply could not be parsed" instead of silently
 * creating empty drafts.
 */
export function parseTranslationReply(raw: string): Map<string, string> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/, "")
    .trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }

  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { items?: unknown }).items)
      ? (parsed as { items: unknown[] }).items
      : null;
  if (!list) return null;

  const out = new Map<string, string>();
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const key = typeof row.key === "string" ? row.key.trim() : "";
    const title = typeof row.title_en === "string" ? row.title_en.replace(/\s+/g, " ").trim() : "";
    if (!key || !title) continue;
    // A reply that still contains Bangla is a failed translation, not a draft.
    if (BANGLA_RANGE.test(title)) continue;
    out.set(key, title);
  }
  return out;
}
