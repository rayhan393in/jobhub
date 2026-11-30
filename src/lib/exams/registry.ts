/**
 * The parts of the Live Exam registry that are easy to get wrong.
 *
 * Selection is the risky one: a "select all" that quietly includes an exam that
 * cannot be published turns a helpful bulk action into a half-done mess. These
 * helpers keep that decision in one place, separate from the markup, so it can
 * be tested without a browser.
 */

export type PublishableExam = {
  id: string;
  title_bn: string;
  status: string;
  display_status: string;
  has_attempts: boolean;
};

/** Only a stored draft can be published — everything else is already decided. */
export function isPublishable(exam: Pick<PublishableExam, "status">): boolean {
  return exam.status === "draft";
}

/**
 * The ids a bulk publish should send: drafts only, de-duplicated, and in the
 * order they appear on screen (the SQL orders by start time anyway).
 */
export function publishableIds<T extends PublishableExam>(exams: T[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const exam of exams) {
    if (!isPublishable(exam) || seen.has(exam.id)) continue;
    seen.add(exam.id);
    ids.push(exam.id);
  }
  return ids;
}

export type SelectionState = "none" | "some" | "all";

/** Toggle state for the header checkbox, computed from what is actually shown. */
export function selectionState(selected: ReadonlySet<string>, shown: PublishableExam[]): SelectionState {
  const candidates = publishableIds(shown);
  if (candidates.length === 0) return "none";
  const chosen = candidates.filter((id) => selected.has(id)).length;
  if (chosen === 0) return "none";
  return chosen === candidates.length ? "all" : "some";
}

/** Adds every shown draft, or removes them all when they are already chosen. */
export function toggleAll(selected: ReadonlySet<string>, shown: PublishableExam[]): Set<string> {
  const next = new Set(selected);
  const candidates = publishableIds(shown);
  if (selectionState(selected, shown) === "all") {
    for (const id of candidates) next.delete(id);
  } else {
    for (const id of candidates) next.add(id);
  }
  return next;
}

export function toggleOne(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export type BulkSummary = {
  published: number;
  failed: number;
  already: number;
  /** Published earlier by a status flip that never built a paper — now fixed. */
  repaired?: number;
  results: { id: string; published: boolean; already?: boolean; repaired?: boolean; error?: string }[];
};

/**
 * One sentence after a bulk publish, naming what went wrong.
 *
 * A count alone ("৮৮ সফল") hides the two exams the admin still has to fix, so
 * failures are named by title. Long lists are truncated because the notice bar
 * is one line — the full list is in the audit log.
 */
export function summarizeBulk(
  summary: BulkSummary,
  titleOf: (id: string) => string,
  limit = 3,
): { tone: "success" | "warning"; message: string } {
  const parts: string[] = [];
  if (summary.published > 0) parts.push(`${summary.published}টি পরীক্ষা প্রকাশিত হয়েছে`);
  if (summary.repaired && summary.repaired > 0) {
    parts.push(`${summary.repaired}টির প্রশ্নপত্র নতুন করে তৈরি হয়েছে`);
  }
  if (summary.already > 0) parts.push(`${summary.already}টি আগেই প্রকাশিত ছিল`);

  const problems = summary.results.filter((row) => !row.published && !row.already);
  if (problems.length === 0) {
    return { tone: "success", message: parts.join(" · ") || "প্রকাশ করার মতো ড্রাফট ছিল না।" };
  }

  const named = problems.slice(0, limit).map((row) => titleOf(row.id));
  const rest = problems.length - named.length;
  const detail = rest > 0 ? `${named.join("; ")} এবং আরও ${rest}টি` : named.join("; ");
  return {
    tone: "warning",
    message: `${parts.join(" · ")}${parts.length ? " — " : ""}${problems.length}টি প্রকাশ করা যায়নি: ${detail}`,
  };
}

/** How far a published-but-not-started exam may still be changed, in words. */
export function editability(exam: {
  status: string;
  starts_at: string;
  has_attempts: boolean;
  now?: Date;
}): { editable: boolean; reason?: string } {
  const now = (exam.now ?? new Date()).getTime();
  if (["cancelled", "archived"].includes(exam.status)) {
    return { editable: false, reason: "বাতিল বা আর্কাইভ করা পরীক্ষা সম্পাদনা করা যায় না।" };
  }
  if (exam.status === "completed") {
    return { editable: false, reason: "সম্পন্ন পরীক্ষা সম্পাদনা করা যায় না।" };
  }
  if (exam.has_attempts) {
    return { editable: false, reason: "শিক্ষার্থীর জমা দেওয়া উত্তর আছে — কনফিগ আর বদলানো যাবে না।" };
  }
  if (exam.status === "published" && now >= new Date(exam.starts_at).getTime()) {
    return { editable: false, reason: "পরীক্ষা শুরু হয়ে গেছে — এখন আর বদলানো যাবে না।" };
  }
  return { editable: true };
}

/** Marks: the paper is worth questionCount × positiveMarks, always. */
export function deriveTotalMarks(questionCount: number, positiveMarks: number): number {
  return Math.round(questionCount * positiveMarks * 100) / 100;
}
