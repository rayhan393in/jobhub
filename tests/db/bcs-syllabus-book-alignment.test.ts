import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MIGRATIONS_DIR, actAsService, createDatabase, migrate, rows, scalar } from "./harness";

/**
 * 20270112000000_bcs_syllabus_book_alignment.sql — the printed BCS Preliminary
 * syllabus, audited line by line against the live tree.
 *
 * What the audit concluded, restated as assertions:
 *  - the subject table and its 200 marks were ALREADY exact, so this migration
 *    must not move a single mark, subject or topic;
 *  - the marks splits the book prints (Bangla ভাষা/সাহিত্য, English PART-I/II,
 *    ICT কম্পিউটার/তথ্যপ্রযুক্তি) were already present — so it adds nothing
 *    there either;
 *  - the missing lines were all at subtopic level: English parts of speech and
 *    clause types, ICT peripherals/performance/embedded, the Ethics governance
 *    outcomes, plus a priority for the two unprioritised Bangla rows;
 *  - a subtopic never duplicates a title its subject already has, the public
 *    syllabus caption (priority_mix) stays true, and every new row gets a
 *    first-study assignment so the study-plan publish gate stays green;
 *  - a second run changes nothing.
 */

const TARGET = "20270112000000_bcs_syllabus_book_alignment.sql";

let db: PGlite;
let courseId: string;

/** Applies every migration, then optionally re-runs the alignment file. */
async function boot() {
  db = await createDatabase();
  await migrate(db);
  await actAsService(db);
  courseId = await scalar<string>(db, `select id from public.courses where slug = 'bcs'`);
}

async function shape() {
  const [row] = await rows<{ subjects: number; topics: number; marks: number; subs: number }>(
    db,
    `select
       (select count(*)::int from public.subjects s
         where s.course_id = $1 and s.is_active) as subjects,
       (select count(distinct t.id)::int from public.topics t
          join public.subjects s on s.id = t.subject_id
         where s.course_id = $1 and t.is_active) as topics,
       (select coalesce(sum(s.weight), 0)::int from public.subjects s
         where s.course_id = $1 and s.is_active) as marks,
       (select count(*)::int from public.subtopics st
          join public.topics t on t.id = st.topic_id
          join public.subjects s on s.id = t.subject_id
         where s.course_id = $1 and s.is_active and t.is_active and st.is_active) as subs`,
    [courseId],
  );
  return row;
}

beforeAll(async () => {
  await boot();
}, 300_000);

describe("20270112000000 — BCS syllabus book alignment", () => {
  it("does not move the subject table, the topic count or the 200 marks", async () => {
    const now = await shape();
    // The book's own table: 10 subjects, 200 marks. The 55 topics are the
    // approved Preliminary outline; this migration only fills in below them.
    expect(now.subjects).toBe(10);
    expect(now.topics).toBe(55);
    expect(now.marks).toBe(200);
    expect(now.subs).toBe(531);
  });

  it("lands exactly the 26 lines the printed book has and the tree lacked", async () => {
    const added = await rows<{ subject: string; title: string; priority: string }>(
      db,
      `select s.slug as subject, st.title_bn as title, st.metadata ->> 'priority' as priority
         from public.subtopics st
         join public.topics t on t.id = st.topic_id
         join public.subjects s on s.id = t.subject_id
        where s.course_id = $1
          and st.metadata ->> 'added_by' = 'bcs-syllabus-book-audit'
        order by s.sort_order, t.sort_order, st.sort_order`,
      [courseId],
    );
    expect(added).toHaveLength(26);
    expect(added.map((row) => row.subject)).toEqual([
      ...Array(11).fill("english"),
      ...Array(9).fill("ict"),
      ...Array(6).fill("ethics"),
    ]);

    // Every added row is prioritised and carries its citation into the book.
    const badges = await rows<{ priority: string; ref: string | null }>(
      db,
      `select st.metadata ->> 'priority' as priority, st.metadata ->> 'book_ref' as ref
         from public.subtopics st
         join public.topics t on t.id = st.topic_id
         join public.subjects s on s.id = t.subject_id
        where s.course_id = $1
          and st.metadata ->> 'added_by' = 'bcs-syllabus-book-audit'`,
      [courseId],
    );
    for (const row of badges) {
      expect(["P1", "P2", "P3"]).toContain(row.priority);
      expect(row.ref?.length ?? 0).toBeGreaterThan(10);
    }
  });

  it("names the English parts of speech and clause types the book enumerates", async () => {
    const titles = await rows<{ title: string }>(
      db,
      `select st.title_bn as title
         from public.subtopics st
         join public.topics t on t.id = st.topic_id
         join public.subjects s on s.id = t.subject_id
        where s.course_id = $1 and s.slug = 'english' and t.slug = 'grammar'`,
      [courseId],
    );
    const have = titles.map((row) => row.title);
    for (const expected of [
      "Determiner",
      "Gender and Number",
      "Finite and Non-finite Verb",
      "Participle",
      "Infinitive",
      "Gerund",
      "Linking Verb",
      "Modals",
      "Noun Clause (Subordinate)",
      "Adjective Clause (Subordinate)",
      "Adverbial Clause (Subordinate)",
    ]) {
      expect(have).toContain(expected);
    }
  });

  it("does not duplicate a title the subject already owns", async () => {
    // Phrasal Verb is offered twice by the book (Parts of Speech and Words);
    // Vocabulary already owned it, so the alignment must not have added a
    // second one.
    await db.exec(`reset role;`);
    const dupes = await rows(
      db,
      `select s.slug, public.jh_title_norm(st.title_bn) as key, count(*) as n
         from public.subtopics st
         join public.topics t on t.id = st.topic_id
         join public.subjects s on s.id = t.subject_id
        where s.course_id = $1 and t.is_active and st.is_active
        group by 1, 2 having count(*) > 1`,
      [courseId],
    );
    expect(dupes).toEqual([]);
    await actAsService(db);
  });

  it("keeps the public syllabus caption truthful", async () => {
    // The page prints "31 subtopic · P1: 16 · P2: 15". The caption may carry a
    // trailing "· P3: n" (Composition legitimately does), so the first three
    // segments — the ones every caption has — must match the rows exactly.
    const published = await rows<{ slug: string; detail: string; actual: string }>(
      db,
      `select s.slug,
              t.metadata ->> 'priority_mix' as detail,
              format('%s subtopic · P1: %s · P2: %s', count(st.id),
                     count(st.id) filter (where coalesce(st.metadata ->> 'priority', 'P2') = 'P1'),
                     count(st.id) filter (where coalesce(st.metadata ->> 'priority', 'P2') = 'P2')) as actual
         from public.topics t
         join public.subjects s on s.id = t.subject_id
         left join public.subtopics st on st.topic_id = t.id and st.is_active
        where s.course_id = $1
          and s.slug in ('english', 'ict', 'ethics')
          and t.is_active
          and t.metadata ->> 'priority_mix' is not null
        group by 1, 2, s.sort_order, t.sort_order
        order by s.sort_order, t.sort_order`,
      [courseId],
    );
    expect(published.length).toBeGreaterThan(0);
    for (const row of published) {
      // Compare the first three "· "-separated segments, ignoring P3 tails.
      expect(row.detail.split(" · ").slice(0, 3).join(" · ")).toBe(row.actual);
    }
  });

  it("prioritises the two Bangla rows 20261219000000 created", async () => {
    const bangla = await rows<{ slug: string; priority: string | null }>(
      db,
      `select st.slug, st.metadata ->> 'priority' as priority
         from public.subtopics st
         join public.topics t on t.id = st.topic_id
         join public.subjects s on s.id = t.subject_id
        where s.course_id = $1 and s.slug = 'bangla' and st.slug in ('pod', 'prayog')`,
      [courseId],
    );
    expect(bangla).toHaveLength(2);
    for (const row of bangla) expect(row.priority).toBe("P1");
  });

  it("leaves no study-plan unit unassigned", async () => {
    const unassigned = await scalar<number>(
      db,
      `select coalesce(sum(units_unassigned), 0)::int from public.jh_coverage_summary($1)`,
      [courseId],
    );
    expect(Number(unassigned)).toBe(0);

    // The new rows specifically: each one has its own first-study row.
    const missing = await scalar<number>(
      db,
      `select count(*)::int
         from public.subtopics st
         join public.topics t on t.id = st.topic_id
         join public.subjects s on s.id = t.subject_id
        where s.course_id = $1
          and st.metadata ->> 'added_by' = 'bcs-syllabus-book-audit'
          and not exists (
            select 1 from public.study_plan_assignments a
             where a.course_id = $1 and a.topic_id = st.topic_id
               and a.subtopic_id = st.id)`,
      [courseId],
    );
    expect(Number(missing)).toBe(0);
  });

  it("is a no-op on re-run", async () => {
    const before = await shape();
    const beforeAssignments = await scalar<number>(
      db,
      `select count(*)::int from public.study_plan_assignments where course_id = $1`,
      [courseId],
    );

    await db.exec(`reset role;`);
    await db.exec(readFileSync(path.join(MIGRATIONS_DIR, TARGET), "utf8"));
    await actAsService(db);

    expect(await shape()).toEqual(before);
    const afterAssignments = await scalar<number>(
      db,
      `select count(*)::int from public.study_plan_assignments where course_id = $1`,
      [courseId],
    );
    expect(afterAssignments).toBe(beforeAssignments);
  });
});
