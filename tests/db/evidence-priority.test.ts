import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { actAsService, createDatabase, migrate, rows, scalar } from "./harness";

/**
 * 20270113000000_evidence_driven_priority.sql
 *
 * Two functions:
 *   jh_subtopic_frequency(course)          — measured counts per subtopic
 *   jh_apply_derived_priorities(course, …) — turn them into the P1/P2/P3 badge
 *
 * The rules under test:
 *  - a subtopic with no counted rows is ABSENT, not zero (zero would demote it);
 *  - 0–1 papers is `none` and never becomes a badge;
 *  - the default run (overwrite = false) never replaces a human's badge;
 *  - an explicit run (overwrite = true) does, and stamps priority_source;
 *  - topic priority_mix is repaired so the published caption stays true.
 */

let db: PGlite;
let courseId: string;

async function seedEvidence(
  subtopicId: string,
  papers: number[],
  perPaper: number,
  subjectId: string,
  topicId: string,
) {
  await asOwner();
  for (const year of papers) {
    await db.query(
      `insert into public.question_frequency
         (course_id, subject_id, topic_id, subtopic_id, exam_name, exam_year, question_count, source_title)
       values ($1,$2,$3,$4,$5,$6,$7,'fixture')`,
      [courseId, subjectId, topicId, subtopicId, `${year} BCS`, year, perPaper],
    );
  }
}

async function subtopicByName(title: string) {
  await asOwner();
  const [row] = await rows<{ id: string; topic_id: string; subject_id: string }>(
    db,
    `select st.id, st.topic_id, t.subject_id
       from public.subtopics st
       join public.topics t on t.id = st.topic_id
       join public.subjects s on s.id = t.subject_id
      where s.course_id = $1 and st.title_bn = $2 and st.is_active
      limit 1`,
    [courseId, title],
  );
  return row;
}

/** Fixtures and lookups run as the table owner; the RPC calls run as a caller. */
async function asOwner() {
  await db.exec("reset role;");
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await actAsService(db);
  courseId = await scalar<string>(db, `select id from public.courses where slug = 'bcs'`);
}, 300_000);

describe("jh_subtopic_frequency", () => {
  it("returns nothing for an uncounted course instead of zeros", async () => {
    const counted = await rows(db, `select * from public.jh_subtopic_frequency($1)`, [courseId]);
    expect(counted).toEqual([]);
  });

  it("aggregates papers and bands them", async () => {
    const target = await subtopicByName("সন্ধি");
    expect(target).toBeTruthy();

    // 9 papers × 2 questions = high
    await seedEvidence(target.id, [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023], 2, target.subject_id, target.topic_id);

    const [row] = await rows<{ total_questions: number; paper_count: number; band: string }>(
      db,
      `select total_questions, paper_count, band from public.jh_subtopic_frequency($1) where subtopic_id = $2`,
      [courseId, target.id],
    );
    expect(Number(row.paper_count)).toBe(9);
    expect(Number(row.total_questions)).toBe(18);
    expect(row.band).toBe("high");
  });

  it("bands a single paper as 'none' so it cannot drive a badge", async () => {
    const target = await subtopicByName("উপসর্গ");
    await seedEvidence(target.id, [2015], 9, target.subject_id, target.topic_id);

    const [row] = await rows<{ band: string }>(
      db,
      `select band from public.jh_subtopic_frequency($1) where subtopic_id = $2`,
      [courseId, target.id],
    );
    expect(row.band).toBe("none");
  });

  it("ignores topic-level counts with no subtopic", async () => {
    // সমাস itself was never counted, so its only rows can be the topic-level
    // one inserted here. If the function leaked topic rows into the subtopic
    // result, this would return a row.
    const target = await subtopicByName("সমাস");
    await asOwner();
    await db.query(
      `insert into public.question_frequency
         (course_id, subject_id, topic_id, subtopic_id, exam_name, exam_year, question_count, source_title)
       values ($1,$2,$3,null,'2014 BCS',2014,50,'fixture')`,
      [courseId, target.subject_id, target.topic_id],
    );
    // The topic-level row must not produce a subtopic row for সমাস itself.
    const child = await rows(
      db,
      `select 1 from public.jh_subtopic_frequency($1)
        where topic_id = $2 and subtopic_id = (select id from public.subtopics where title_bn = 'সমাস' and topic_id = $2)`,
      [courseId, target.topic_id],
    );
    expect(child).toEqual([]);
  });
});

describe("jh_apply_derived_priorities", () => {
  it("does not replace a human-assigned badge by default", async () => {
    const target = await subtopicByName("সন্ধি");
    const before = await scalar<string>(
      db,
      `select metadata ->> 'priority' from public.subtopics where id = $1`,
      [target.id],
    );
    expect(before).toBe("P1"); // hand-assigned by the taxonomy migration

    const summary = await scalar<{ updated: number; skipped_human: number }>(
      db,
      `select public.jh_apply_derived_priorities($1, false)`,
      [courseId],
    );
    expect(Number(summary.updated)).toBe(0);
    expect(Number(summary.skipped_human)).toBeGreaterThan(0);

    const after = await scalar<string>(
      db,
      `select metadata ->> 'priority' from public.subtopics where id = $1`,
      [target.id],
    );
    expect(after).toBe(before);
  });

  it("applies measured badges when asked to overwrite, and records the source", async () => {
    const target = await subtopicByName("সন্ধি");
    await actAsService(db);
    await db.exec(`reset role;`);
    // Pretend a human had it wrong: force it to P3 first.
    await db.query(
      `update public.subtopics set metadata = metadata || '{"priority":"P3"}'::jsonb where id = $1`,
      [target.id],
    );

    const summary = await scalar<{ updated: number; overwrote_human: boolean }>(
      db,
      `select public.jh_apply_derived_priorities($1, true)`,
      [courseId],
    );
    expect(Number(summary.updated)).toBeGreaterThan(0);
    expect(summary.overwrote_human).toBe(true);

    const meta = await rows<{ priority: string; source: string; papers: number }>(
      db,
      `select metadata ->> 'priority' as priority,
              metadata ->> 'priority_source' as source,
              (metadata ->> 'priority_papers')::int as papers
         from public.subtopics where id = $1`,
      [target.id],
    );
    expect(meta[0].priority).toBe("P1");
    expect(meta[0].source).toBe("frequency");
    expect(meta[0].papers).toBe(9);
    await actAsService(db);
  });

  it("never badges a subtopic whose evidence is 'none'", async () => {
    const target = await subtopicByName("উপসর্গ");
    await db.exec(`reset role;`);
    await db.query(
      `update public.subtopics set metadata = metadata - 'priority' - 'priority_source' where id = $1`,
      [target.id],
    );
    await db.query(`select public.jh_apply_derived_priorities($1, true)`, [courseId]);
    const priority = await scalar<string | null>(
      db,
      `select metadata ->> 'priority' from public.subtopics where id = $1`,
      [target.id],
    );
    expect(priority).toBeNull();
    await actAsService(db);
  });

  it("repairs the topic caption after badges move", async () => {
    const target = await subtopicByName("সন্ধি");
    const mix = await scalar<string>(
      db,
      `select metadata ->> 'priority_mix' from public.topics where id = $1`,
      [target.topic_id],
    );
    const actual = await scalar<string>(
      db,
      `select format('%s subtopic · P1: %s · P2: %s', count(*),
                      count(*) filter (where metadata ->> 'priority' = 'P1'),
                      count(*) filter (where metadata ->> 'priority' = 'P2'))
         from public.subtopics where topic_id = $1 and is_active`,
      [target.topic_id],
    );
    expect(mix.split(" · ").slice(0, 3).join(" · ")).toBe(actual);
  });
});
