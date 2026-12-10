/**
 * "Today the routine says study X — and your exam says X is your weakest."
 *
 * The two systems already hold the same taxonomy, but nothing connected them:
 * the routine knew which topic to study today, and the exam knew how well that
 * topic went. This module joins the two into one line the admin can act on.
 *
 * Pure, like `./routine-audit`: callers pass real rows in.
 */

export type FocusBlock = {
  /** The routine slot ("P1", "P2", …) or the raw label when there is no priority. */
  slot: string;
  subject_id: string | null;
  subject_label: string;
  topic_ids: string[];
  topic_labels: string[];
  minutes: number;
};

export type TopicAccuracy = {
  topic_id: string;
  topic_label: string;
  attempted: number;
  correct: number;
  /** 0–1, already rounded by the caller if it wants; we re-check anyway. */
  accuracy: number;
};

export type FocusLine = {
  slot: string;
  headline: string;
  detail: string;
  tone: "danger" | "warning" | "success" | "neutral";
  /** Which topic the advice is about, when it names one. */
  topic_id: string | null;
};

/**
 * One line per block, ordered P1 → P4 so the reader sees the day in the order
 * it is meant to be studied.
 *
 * The advice is deliberately concrete: "Sandhi is 32% right in 18 attempts —
 * give this block 20 more minutes" beats "your preparation needs work".
 */
export function todayFocus(blocks: FocusBlock[], accuracy: TopicAccuracy[]): FocusLine[] {
  const byTopic = new Map(accuracy.map((row) => [row.topic_id, row]));
  // Only topics with enough answers may drive advice; a single wrong answer is
  // not evidence of weakness.
  const usable = (row: TopicAccuracy | undefined): row is TopicAccuracy =>
    Boolean(row && row.attempted >= 5);

  const rank = (slot: string) => {
    const match = /^P([1-4])$/.exec(slot.trim().toUpperCase());
    return match ? Number(match[1]) : 99;
  };

  const ordered = [...blocks].sort((a, b) => {
    const byRank = rank(a.slot) - rank(b.slot);
    if (byRank !== 0) return byRank;
    return a.slot.localeCompare(b.slot, "bn");
  });

  const lines: FocusLine[] = [];
  for (const block of ordered) {
    const labels = block.topic_labels.length > 0 ? block.topic_labels : [block.subject_label];

    // The weakest topic in this block that has real evidence.
    let weakest: TopicAccuracy | null = null;
    for (const id of block.topic_ids) {
      const row = byTopic.get(id);
      if (!usable(row)) continue;
      if (!weakest || row.accuracy < weakest.accuracy) weakest = row;
    }

    // The strongest too — worth saying out loud so the admin knows what to
    // *reduce*, which is the harder decision.
    let strongest: TopicAccuracy | null = null;
    for (const id of block.topic_ids) {
      const row = byTopic.get(id);
      if (!usable(row)) continue;
      if (!strongest || row.accuracy > strongest.accuracy) strongest = row;
    }

    if (weakest && weakest.accuracy < 0.45) {
      lines.push({
        slot: block.slot,
        headline: `${weakest.topic_label} — সবচেয়ে দুর্বল`,
        detail: `${percent(weakest)} সঠিক, ${toBn(weakest.attempted)}টি চেষ্টায়। এই ব্লকে অতিরিক্ত সময় দিন।`,
        tone: "danger",
        topic_id: weakest.topic_id,
      });
      continue;
    }
    if (strongest && strongest.accuracy > 0.8) {
      lines.push({
        slot: block.slot,
        headline: `${strongest.topic_label} — ভালো আয়ত্তে`,
        detail: `${percent(strongest)} সঠিক। এই ব্লকের সময় অন্য দুর্বল টপিকে সরানো যেতে পারে।`,
        tone: "success",
        topic_id: strongest.topic_id,
      });
      continue;
    }
    lines.push({
      slot: block.slot,
      headline: labels.filter(Boolean).join(" · ") || "এই ব্লকে টপিক নির্ধারিত নেই",
      detail:
        block.topic_ids.length === 0
          ? "রুটিনে বিষয় আছে কিন্তু টপিক থানা নেই — তাই এই ব্লকের পরীক্ষা পুরো বিষয় থেকে হবে।"
          : `${toBn(block.minutes)} মিনিট ধরা আছে; এখনো পর্যাপ্ত উত্তর নেই 때문에 কঠিনতা নির্ধারণ হয়নি।`,
      tone: "neutral",
      topic_id: null,
    });
  }
  return lines;
}

function percent(row: TopicAccuracy): string {
  return `${toBn(Math.round(row.accuracy * 100))}%`;
}

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];

function toBn(value: number): string {
  return String(value).replace(/[0-9]/g, (digit) => BN_DIGITS[Number(digit)]);
}

/**
 * The single sentence the dashboard leads with.
 *
 * Returns null when nothing is scheduled — an empty routine deserves silence,
 * not a cheerful "all good", which would hide that no plan is active.
 */
export function focusSummary(lines: FocusLine[]): string | null {
  if (lines.length === 0) return null;
  const weakest = lines.find((line) => line.tone === "danger");
  if (weakest) return `${weakest.headline} — আজ এটাই বেশি সময় পেতে হবে।`;
  const strong = lines.find((line) => line.tone === "success");
  if (strong) return `${strong.headline} — আজ এখানে কম সময় চলে যাবে।`;
  return `${toBn(lines.length)}টি ব্লক নির্ধারিত — সবকটিতে এখনো পর্যাপ্ত উত্তর জমেনি।`;
}
