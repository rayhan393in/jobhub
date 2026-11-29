import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  actAs, actAsService, createDatabase, createPrivilegedUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * Daily soft-quota builder — `jh_build_paper_daily_soft`.
 *
 * The daily rotation can put a subject with a small PYQ archive in the main
 * block (mental reasoning has 13 verified PYQs in production, ethics 23,
 * Bangladesh affairs 29). Under the strict builder those days simply cannot
 * publish. This builder treats the PYQ quota as a TARGET: it takes every
 * publish-ready PYQ the subject has and covers the rest with approved practice
 * questions from the SAME subject, so the day still gets a full paper — while
 * the paper's composition records the ratio actually achieved.
 *
 * The strict builder must keep its hard-fail behaviour, so both are pinned here.
 */

let db: PGlite;
const ADMIN = uuid(970);

let courseId: string;
let mainSubjectId: string;
let secondarySubjectId: string;
let mainTopicId: string;
let secondaryTopicId: string;

let seedTag = 0;

async function seedQuestion(options: {
  subjectId: string;
  topicId: string;
  pyq: boolean;
}) {
  seedTag += 1;
  await db.query(
    `insert into public.questions
      (course_id, subject_id, topic_id, statement, option_a, option_b, option_c, option_d,
       correct_option, explanation, difficulty, source_type, status, is_verified,
       verified_by, verified_at, fingerprint, exam_name, year, question_type, source_url, source)
     values ($1,$2,$3,$4,'ক','খ','গ','ঘ',$5,'ব্যাখ্যা','medium',$6,'approved',true,$7,now(),$8,$9,$10,$11,$12,$13)`,
    [
      courseId, options.subjectId, options.topicId,
      `সফট-কোটা ফিক্সচার ${seedTag} — নমুনা প্রশ্ন।`,
      seedTag % 4,
      options.pyq ? "previous" : "manual",
      ADMIN,
      `daily-soft-${seedTag}`,
      options.pyq ? "৪৫তম বিসিএস প্রিলিমিনারি" : null,
      options.pyq ? 2023 : null,
      "mcq",
      options.pyq ? "https://bpsc.example.org/45th-prelim.pdf" : null,
      options.pyq ? "BPSC ৪৫তম প্রিলি প্রশ্নপত্র" : "ফিক্সচার উৎস",
    ],
  );
}

async function seedMany(count: number, options: Parameters<typeof seedQuestion>[0]) {
  for (let index = 0; index < count; index += 1) await seedQuestion(options);
}

/** 90:10 two-section paper, but with a deliberately PYQ-poor main subject. */
function sections() {
  return JSON.stringify([
    { subject_id: mainSubjectId, count: 90, topic_ids: [mainTopicId] },
    { subject_id: secondarySubjectId, count: 10, topic_ids: [secondaryTopicId] },
  ]);
}

async function buildSoft(): Promise<string> {
  return scalar<string>(
    db,
    `select public.jh_build_paper_daily_soft(
       $1, $2::jsonb, 70, 30,
       'Daily soft', 'দৈনিক সফট', 60, 100, 0.5, $3, 'scheduled', null)`,
    [courseId, sections(), ADMIN],
  );
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "soft-admin@jobhub.test", role: "super_admin", full_name: "Admin" });

  await actAsService(db);
  courseId = await scalar<string>(db, `select id from public.courses where slug = 'bcs'`);
  const subjects = await rows<{ id: string }>(
    db, `select id from public.subjects where course_id = $1 order by sort_order limit 2`, [courseId],
  );
  mainSubjectId = subjects[0].id;
  secondarySubjectId = subjects[1].id;
  mainTopicId = await scalar<string>(
    db, `select id from public.topics where subject_id = $1 order by sort_order limit 1`, [mainSubjectId],
  );
  secondaryTopicId = await scalar<string>(
    db, `select id from public.topics where subject_id = $1 order by sort_order limit 1`, [secondarySubjectId],
  );

  await db.query(
    `update public.questions set status = 'pending_review', is_verified = false where course_id = $1`,
    [courseId],
  );

  // Main block needs 63 PYQs but has only 20; practice is plentiful.
  await seedMany(20, { subjectId: mainSubjectId, topicId: mainTopicId, pyq: true });
  await seedMany(120, { subjectId: mainSubjectId, topicId: mainTopicId, pyq: false });
  // Secondary block covers its 7 exactly.
  await seedMany(7, { subjectId: secondarySubjectId, topicId: secondaryTopicId, pyq: true });
  await seedMany(20, { subjectId: secondarySubjectId, topicId: secondaryTopicId, pyq: false });
});

describe("jh_build_paper_daily_soft", () => {
  it("still gives a full paper when the main subject's PYQ pool is short", async () => {
    await actAsService(db);
    const paperId = await buildSoft();

    const [counts] = await rows<{ total: string; distinct_q: string; pyq: string; practice: string; bad_meta: string }>(
      db,
      `select count(*) as total,
              count(distinct eq.question_id) as distinct_q,
              count(*) filter (where q.source_type = 'previous') as pyq,
              count(*) filter (where q.source_type is distinct from 'previous') as practice,
              count(*) filter (where q.source_type = 'previous'
                                 and (q.exam_name is null or q.year is null)) as bad_meta
       from public.exam_questions eq
       join public.questions q on q.id = eq.question_id
       where eq.paper_id = $1`,
      [paperId],
    );
    expect(Number(counts.total)).toBe(100);
    expect(Number(counts.distinct_q)).toBe(100);   // no duplicates
    expect(Number(counts.pyq)).toBe(27);           // 20 + 7 actually available
    expect(Number(counts.practice)).toBe(73);      // the quota's shortfall, filled
    expect(Number(counts.bad_meta)).toBe(0);
  });

  it("records the ratio it really achieved, not the quota it asked for", async () => {
    await actAsService(db);
    const [composition] = await rows<{
      mode: string; pyq_mode: string; asked: string; achieved: string; practice_achieved: string;
    }>(
      db,
      `select composition ->> 'mode' as mode,
              composition ->> 'pyq_mode' as pyq_mode,
              composition ->> 'pyq_total' as asked,
              composition ->> 'pyq_total_achieved' as achieved,
              composition ->> 'practice_total_achieved' as practice_achieved
       from public.exam_papers
       where course_id = $1 and composition ->> 'pyq_mode' = 'fill'
       order by created_at desc limit 1`,
      [courseId],
    );
    expect(composition.mode).toBe("70_30_strict");
    expect(composition.pyq_mode).toBe("fill");
    expect(Number(composition.asked)).toBe(70);
    expect(Number(composition.achieved)).toBe(27);
    expect(Number(composition.practice_achieved)).toBe(73);
  });

  it("refuses to build when even practice cannot cover the paper", async () => {
    await actAsService(db);
    const message = await (async () => {
      try {
        await db.query(
          `select public.jh_build_paper_daily_soft($1, $2::jsonb, 70, 30, 'x', 'x', 60, 100, 0.5, $3)`,
          [
            courseId,
            JSON.stringify([
              { subject_id: mainSubjectId, count: 90, topic_ids: [mainTopicId] },
              // A subject with nothing at all in this topic.
              { subject_id: secondarySubjectId, count: 10, topic_ids: [mainTopicId] },
            ]),
            ADMIN,
          ],
        );
        return "no error";
      } catch (error) {
        return (error as Error).message;
      }
    })();
    expect(message).toMatch(/Practice ঘাটতি/);
  });

  it("leaves the strict builder's hard-fail rule untouched", async () => {
    await actAsService(db);
    let message = "";
    try {
      await db.query(
        `select public.jh_build_paper_7030($1, $2::jsonb, 70, 30, 'x', 'x', 60, 100, 0.5, $3)`,
        [courseId, sections(), ADMIN],
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/PYQ ঘাটতি/);
  });
});

describe("daily_exam_config.pyq_mode", () => {
  it("defaults to strict and only accepts strict or fill", async () => {
    await actAs(db, ADMIN, "authenticated");
    await actAsService(db);
    const config = await rows<{ pyq_mode: string }>(
      db, `select pyq_mode from public.daily_exam_config where course_id = $1`, [courseId],
    );
    expect(config[0]?.pyq_mode).toBe("strict");

    await expect(
      db.query(`update public.daily_exam_config set pyq_mode = 'anything' where course_id = $1`, [courseId]),
    ).rejects.toThrow(/violates check constraint/i);
  });
});
