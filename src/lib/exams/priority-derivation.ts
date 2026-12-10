/**
 * Turning measured past-paper frequency into the P1/P2/P3 badge a student sees.
 *
 * Why this file exists: the syllabus page renders its badges from
 * `subtopics.metadata.priority`, which until now was hand-assigned. The
 * `question_frequency` table holds real per-exam counts, but nothing connected
 * the two — so evidence sat unread while the badges stayed a human guess.
 *
 * The rule this file is built around: a badge is only ever *derived* from data
 * that exists, and a subtopic with no data keeps whatever a human gave it.
 * "No evidence" is never treated as "low" — that would demote every subtopic of
 * a paper set nobody has counted yet.
 *
 * Pure arithmetic, no database and no React, so the rules are unit-tested
 * directly and identically on both sides of the wire.
 */

export type Band = "high" | "medium" | "low" | "none";

/** One subtopic's counted evidence across all papers. */
export type SubtopicEvidence = {
  subtopic_id: string;
  /** Sum of counted questions across every paper. */
  total_questions: number;
  /** How many distinct papers contributed at least one question. */
  paper_count: number;
  /** Most recent exam year that asked about it, when known. */
  last_year?: number | null;
};

export type DerivedPriority = {
  subtopic_id: string;
  band: Band;
  priority: "P1" | "P2" | "P3" | null;
  total_questions: number;
  paper_count: number;
  /** Plain-language justification, safe to show to a student or an admin. */
  reason_bn: string;
};

/**
 * Thresholds, stated as absolutes rather than in-course tertiles.
 *
 * Tertiles would always hand out a fixed share of P1s — including for a course
 * with one thin paper counted. Absolute cut-offs mean a subject whose counts are
 * all tiny yields no P1s at all, which is the honest answer.
 *
 * Calibrated against the printed ৩৫তম–৫০তম matrix (16 papers): a subtopic that
 * appears in most papers with a question or two each lands in P1; one that shows
 * up in a handful of papers is P2; a one-off is P3.
 */
export const MIN_PAPERS_FOR_HIGH = 8;
export const MIN_PAPERS_FOR_MEDIUM = 4;
export const MIN_QUESTIONS_FOR_HIGH = 12;

/** Below this many counted papers a subtopic is left alone entirely. */
export const MIN_PAPERS_FOR_ANY_SIGNAL = 2;

const PRIORITY_FOR_BAND: Record<Band, "P1" | "P2" | "P3" | null> = {
  high: "P1",
  medium: "P2",
  low: "P3",
  none: null,
};

const BAND_BN: Record<Band, string> = {
  high: "প্রায় প্রতি পরীক্ষায়",
  medium: "বারবার",
  low: "মাঝে মাঝে",
  none: "কোনো গণনা নেই",
};

/**
 * Bands one subtopic's evidence.
 *
 * `none` is returned when the evidence cannot support a claim: no counted
 * papers, or so few that the count is noise. Callers must treat `none` as
 * "leave the human-assigned badge as it is", never as "demote".
 */
export function bandFor(evidence: SubtopicEvidence): Band {
  if (evidence.paper_count < MIN_PAPERS_FOR_ANY_SIGNAL) return "none";
  if (evidence.paper_count >= MIN_PAPERS_FOR_HIGH && evidence.total_questions >= MIN_QUESTIONS_FOR_HIGH) {
    return "high";
  }
  if (evidence.paper_count >= MIN_PAPERS_FOR_MEDIUM) return "medium";
  return "low";
}

/**
 * Derives one badge per subtopic, with the evidence spelled out.
 *
 * Ordering is stable (by id) so two runs over the same input produce the same
 * output — the migration that writes these can be replayed safely.
 */
export function derivePriorities(evidence: SubtopicEvidence[]): DerivedPriority[] {
  return [...evidence]
    .sort((a, b) => a.subtopic_id.localeCompare(b.subtopic_id))
    .map((row) => {
      const band = bandFor(row);
      const lastYear = row.last_year ? ` · সর্বশেষ ${row.last_year}` : "";
      return {
        subtopic_id: row.subtopic_id,
        band,
        priority: PRIORITY_FOR_BAND[band],
        total_questions: row.total_questions,
        paper_count: row.paper_count,
        reason_bn:
          band === "none"
            ? `${row.paper_count}টি পরীক্ষায় গণনা — সিদ্ধান্তের জন্য যথেষ্ট নয়, আগের অগ্রাধিকারই থাকবে`
            : `${BAND_BN[band]} এসেছে (${row.paper_count}টি পরীক্ষায় মোট ${row.total_questions}টি প্রশ্ন${lastYear})`,
      };
    });
}

/**
 * What a badge change means for the caption under a topic.
 *
 * The syllabus page prints "31 subtopic · P1: 16 · P2: 15". Recomputing it here
 * keeps that caption true when derived badges replace hand-assigned ones.
 */
export function priorityMix(priorities: Array<"P1" | "P2" | "P3" | null>): string {
  const counts = { P1: 0, P2: 0, P3: 0 };
  for (const p of priorities) if (p) counts[p] += 1;
  const parts = [`${priorities.length} subtopic`, `P1: ${counts.P1}`, `P2: ${counts.P2}`];
  if (counts.P3 > 0) parts.push(`P3: ${counts.P3}`);
  return parts.join(" · ");
}

/**
 * A one-line summary for the admin: how many badges the evidence would move.
 * Shown before anything is written, so a human sees the blast radius first.
 */
export function summarizeChanges(
  derived: DerivedPriority[],
  current: Map<string, "P1" | "P2" | "P3" | null>,
): { wouldChange: number; upgraded: number; downgraded: number; untouched: number } {
  let upgraded = 0;
  let downgraded = 0;
  let untouched = 0;
  const rank = { P1: 1, P2: 2, P3: 3 } as const;
  for (const row of derived) {
    const before = current.get(row.subtopic_id) ?? null;
    if (!row.priority) {
      untouched += 1;
      continue;
    }
    if (before === row.priority) {
      untouched += 1;
      continue;
    }
    if (before === null) {
      upgraded += 1;
      continue;
    }
    if (rank[row.priority] < rank[before]) upgraded += 1;
    else downgraded += 1;
  }
  return { wouldChange: upgraded + downgraded, upgraded, downgraded, untouched };
}
