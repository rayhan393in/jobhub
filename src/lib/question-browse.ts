/**
 * Counting questions per subject / topic / subtopic — and the one arithmetic
 * that must never disagree with the table underneath it.
 *
 * The browse page renders a tree of collapsible sections, each claiming "N
 * প্রশ্ন". That number is the filter the section applies, so if a section says
 * 132 and its expanded list holds 118, the admin has been lied to twice. This
 * file is pure so the arithmetic can be tested without a database.
 *
 * Shape of the data: one counted row per (subject, topic, subtopic) triple,
 * read with a single grouped query. A question with no topic contributes to its
 * subject only; one with a topic but no subtopic contributes to its subject and
 * topic. Nothing is counted twice because the triple is unique per question.
 */

export type CountRow = {
  subject_id: string | null;
  topic_id: string | null;
  subtopic_id: string | null;
  count: number;
};

export type SubjectCount = {
  subject_id: string | null;
  total: number;
  topics: Map<string, TopicCount>;
  /** Questions directly on the subject with no topic at all. */
  untopiced: number;
};

export type TopicCount = {
  topic_id: string;
  total: number;
  subtopics: Map<string, number>;
  /** Questions on the topic with no subtopic. */
  untopiced: number;
};

export type CountTree = {
  bySubject: Map<string | null, SubjectCount>;
  /** Every question counted once, whatever its depth. */
  grandTotal: number;
};

/**
 * Folds the grouped rows into a tree.
 *
 * `subject_id === null` is a real bucket, not an error: 678 BCS questions carry
 * no topic, and some carry no subject. Dropping them would make the headline
 * total smaller than the table it labels.
 */
export function buildCountTree(rows: CountRow[]): CountTree {
  const bySubject = new Map<string | null, SubjectCount>();
  let grandTotal = 0;

  for (const row of rows) {
    const count = Number(row.count) || 0;
    if (count <= 0) continue;
    grandTotal += count;

    let subject = bySubject.get(row.subject_id);
    if (!subject) {
      subject = { subject_id: row.subject_id, total: 0, topics: new Map(), untopiced: 0 };
      bySubject.set(row.subject_id, subject);
    }
    subject.total += count;

    if (!row.topic_id) {
      subject.untopiced += count;
      continue;
    }

    let topic = subject.topics.get(row.topic_id);
    if (!topic) {
      topic = { topic_id: row.topic_id, total: 0, subtopics: new Map(), untopiced: 0 };
      subject.topics.set(row.topic_id, topic);
    }
    topic.total += count;

    if (!row.subtopic_id) {
      topic.untopiced += count;
      continue;
    }
    topic.subtopics.set(row.subtopic_id, (topic.subtopics.get(row.subtopic_id) ?? 0) + count);
  }

  return { bySubject, grandTotal };
}

/**
 * The arithmetic a subtopic section promises: its own questions plus every
 * topic and subject it rolls up into. Used by the page's own sanity check.
 */
export function totalsAgree(tree: CountTree): boolean {
  let subjectTotal = 0;
  for (const subject of tree.bySubject.values()) {
    let topicTotal = subject.untopiced;
    for (const topic of subject.topics.values()) {
      let subtopicTotal = topic.untopiced;
      for (const count of topic.subtopics.values()) subtopicTotal += count;
      if (subtopicTotal !== topic.total) return false;
      topicTotal += topic.total;
    }
    if (topicTotal !== subject.total) return false;
    subjectTotal += subject.total;
  }
  return subjectTotal === tree.grandTotal;
}

/**
 * How many questions one browse page may hold.
 *
 * A topic can carry 1,300+ questions and PostgREST stops at 1,000 rows per
 * request, so "show everything at once" is not an option that silently works —
 * it silently truncates. The page therefore asks for a bounded window and says
 * so out loud when the real count is larger.
 */
export const BROWSE_PAGE_SIZE = 50;
export const BROWSE_MAX_PAGE = 20;

/** "১২৩৫ → ১,২৩৫" with the grouping a reader expects. */
export function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}
