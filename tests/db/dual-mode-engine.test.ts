import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  actAsService, createDatabase, createPrivilegedUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * The dual-mode engine in SQL.
 *
 * These assertions are the ones the UI cannot make for itself: that the
 * selection function takes pending/draft questions when — and only when — it is
 * allowed to, that the 4-level filters behave like an AND of the levels that
 * are present, and that the builder always produces a paper from a non-empty
 * bank instead of raising on a ratio mismatch.
 *
 * Every assertion runs against the real migrations in PGlite, so a schema drift
 * (a missing `micro_topic_id`, a renamed argument) fails here rather than in
 * production on the admin's first click.
 */

let db: PGlite;
const ADMIN = uuid(1400);
let courseId: string;
let subjectA: string;
let topicA: string;
let subtopicA: string;
let microA: string;
let microB: string;

let fingerprint = 0;

/** Inserts one question with the exact taxonomy depth the test needs. */
async function question(options: {
  status?: "approved" | "pending_review" | "draft";
  verified?: boolean;
  subject?: string;
  topic?: string | null;
  subtopic?: string | null;
  micro?: string | null;
  difficulty?: "easy" | "medium" | "hard";
  course?: string;
}): Promise<string> {
  await actAsService(db);
  fingerprint += 1;
  const status = options.status ?? "approved";
  const verified = options.verified ?? status === "approved";
  return scalar<string>(
    db,
    `insert into public.questions
       (course_id, subject_id, topic_id, subtopic_id, micro_topic_id, statement, statement_bn,
        option_a, option_b, option_c, option_d, correct_option, explanation, difficulty,
        status, is_verified, verified_by, verified_at, fingerprint, source_type)
     values ($1,$2,$3,$4,$5,$6,$6,'ক','খ','গ','ঘ',0,'ব্যাখ্যা',$7,$8,$9,
             case when $9 then $10::uuid else null end,
             case when $9 then now() else null end,
             $11,'manual')
     returning id`,
    [
      options.course ?? courseId,
      options.subject ?? subjectA,
      options.topic === undefined ? topicA : options.topic,
      options.subtopic === undefined ? subtopicA : options.subtopic,
      options.micro ?? null,
      `প্রশ্ন নম্বর ${fingerprint} — যথেষ্ট দীর্ঘ`,
      options.difficulty ?? "medium",
      status,
      verified,
      ADMIN,
      `fp-${fingerprint}`,
    ],
  );
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "studio-admin@jobhub.test", role: "super_admin" });
  // The migrations run as the database owner and revoke service_role's default
  // table access; every other fixture in the suite relies on the implicit
  // grant, so restore the one the taxonomy workbench also expects.
  await db.exec(`grant select, insert, update, delete on public.micro_topics to service_role;`);
  await actAsService(db);

  courseId = await scalar<string>(db, `select id from public.courses where slug = 'bcs'`);
  subjectA = await scalar<string>(db, `select id from public.subjects where course_id = $1 order by sort_order limit 1`, [courseId]);
  topicA = await scalar<string>(
    db,
    `insert into public.topics (subject_id, slug, title_en, title_bn, sort_order)
     values ($1,'dm-topic-a','Topic A','টপিক ক',1) returning id`,
    [subjectA],
  );
  subtopicA = await scalar<string>(
    db,
    `insert into public.subtopics (topic_id, slug, title_en, title_bn, sort_order)
     values ($1,'dm-sub-a','Sub A','সাব ক',1) returning id`,
    [topicA],
  );
  // Subtopic/topic tables are owned by the migration role and the migration
  // grants only what the app needs, so inserts happen as the owner.
  await db.exec(`reset role;`);
  microA = await scalar<string>(
    db,
    `insert into public.micro_topics (subtopic_id, slug, title_en, title_bn, sort_order)
     values ($1,'dm-micro-a','Micro A','মাইক্রো ক',1) returning id`,
    [subtopicA],
  );
  await actAsService(db);
  await db.exec(`reset role;`);
  microB = await scalar<string>(
    db,
    `insert into public.micro_topics (subtopic_id, slug, title_en, title_bn, sort_order)
     values ($1,'dm-micro-b','Micro B','মাইক্রো খ',2) returning id`,
    [subtopicA],
  );
});

describe("micro_topic_id on questions", () => {
  it("exists as a nullable column with a foreign key to micro_topics", async () => {
    await actAsService(db);
    const column = await rows<{ is_nullable: string; data_type: string }>(
      db,
      `select is_nullable, data_type from information_schema.columns
        where table_schema='public' and table_name='questions' and column_name='micro_topic_id'`,
    );
    expect(column).toHaveLength(1);
    expect(column[0].is_nullable).toBe("YES");

    const fk = await rows<{ def: string }>(
      db,
      `select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid='public.questions'::regclass and contype='f'
          and pg_get_constraintdef(oid) ilike '%micro_topics%'`,
    );
    expect(fk).toHaveLength(1);
  });

  it("rejects a micro topic that does not exist", async () => {
    await actAsService(db);
    await expect(
      question({ micro: uuid(9999) }),
    ).rejects.toThrow();
  });
});

describe("jh_question_coverage", () => {
  it("counts approved, pending and draft separately at subject depth", async () => {
    await actAsService(db);
    await question({ status: "approved" });
    await question({ status: "pending_review", verified: false });
    await question({ status: "draft", verified: false });

    const row = await scalar<Record<string, number>>(
      db,
      `select public.jh_question_coverage($1,$2,null,null,null) as r`,
      [courseId, subjectA],
    );
    const parsed = typeof row === "string" ? JSON.parse(row) : row;
    expect(Number(parsed.approved)).toBeGreaterThanOrEqual(1);
    expect(Number(parsed.pending)).toBeGreaterThanOrEqual(1);
    expect(Number(parsed.draft)).toBeGreaterThanOrEqual(1);
  });

  it("narrows by every level and treats an empty array as 'no filter'", async () => {
    await actAsService(db);
    const before = await scalar<Record<string, number>>(
      db,
      `select public.jh_question_coverage($1,$2,null,null,null) as r`,
      [courseId, subjectA],
    );
    const microRow = await scalar<Record<string, number>>(
      db,
      `select public.jh_question_coverage($1,$2,$3::uuid[],$4::uuid[],$5::uuid[]) as r`,
      [courseId, subjectA, [topicA], [subtopicA], [microA]],
    );
    const parsed = typeof microRow === "string" ? JSON.parse(microRow) : microRow;
    // Nothing is filed under microA yet, so a strict micro filter must find 0.
    expect(Number(parsed.total)).toBe(0);

    const emptyFilter = await scalar<Record<string, number>>(
      db,
      `select public.jh_question_coverage($1,$2,'{}'::uuid[],'{}'::uuid[],'{}'::uuid[]) as r`,
      [courseId, subjectA],
    );
    const parsedEmpty = typeof emptyFilter === "string" ? JSON.parse(emptyFilter) : emptyFilter;
    const parsedBefore = typeof before === "string" ? JSON.parse(before) : before;
    expect(Number(parsedEmpty.total)).toBe(Number(parsedBefore.total));
  });
});

describe("jh_pick_questions_soft", () => {
  it("prefers approved+verified and only then spends pending questions", async () => {
    await actAsService(db);
    const subjectC = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-c','Subject C','বিষয় গ',1,90) returning id`,
      [courseId],
    );
    await question({ subject: subjectC, topic: null, subtopic: null, status: "approved" });
    await question({ subject: subjectC, topic: null, subtopic: null, status: "approved" });
    await question({ subject: subjectC, topic: null, subtopic: null, status: "pending_review", verified: false });

    const approvedOnly = await scalar<string[]>(
      db,
      `select public.jh_pick_questions_soft($1, array[$2]::uuid[], null, null, null, 5, false) as r`,
      [courseId, subjectC],
    );
    expect(approvedOnly).toHaveLength(2);

    const withPending = await scalar<string[]>(
      db,
      `select public.jh_pick_questions_soft($1, array[$2]::uuid[], null, null, null, 5, true) as r`,
      [courseId, subjectC],
    );
    expect(withPending).toHaveLength(3);

    // The two approved ones must be in the answer whenever it is allowed to
    // take all of them — that is what "approved first" means.
    const picked = new Set(withPending);
    for (const id of approvedOnly) expect(picked.has(id)).toBe(true);
  });

  it("never raises for a short pool — it returns what exists", async () => {
    await actAsService(db);
    const subjectD = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-d','Subject D','বিষয় ঘ',1,91) returning id`,
      [courseId],
    );
    await question({ subject: subjectD, topic: null, subtopic: null });
    const picked = await scalar<string[]>(
      db,
      `select public.jh_pick_questions_soft($1, array[$2]::uuid[], null, null, null, 100, true) as r`,
      [courseId, subjectD],
    );
    expect(picked).toHaveLength(1);
  });

  it("filters strictly by micro topic when one is given", async () => {
    await actAsService(db);
    const subjectE = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-e','Subject E','বিষয় ঙ',1,92) returning id`,
      [courseId],
    );
    const inMicroA = await question({ subject: subjectE, micro: microA, subtopic: subtopicA });
    await question({ subject: subjectE, micro: microB, subtopic: subtopicA });
    await question({ subject: subjectE, micro: null, subtopic: subtopicA });

    const picked = await scalar<string[]>(
      db,
      `select public.jh_pick_questions_soft($1, array[$2]::uuid[], null, null, array[$3]::uuid[], 10, true) as r`,
      [courseId, subjectE, microA],
    );
    expect(picked).toEqual([inMicroA]);
  });

  it("excludes questions already on the paper", async () => {
    await actAsService(db);
    const subjectF = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-f','Subject F','বিষয় চ',1,93) returning id`,
      [courseId],
    );
    const first = await question({ subject: subjectF, topic: null, subtopic: null });
    await question({ subject: subjectF, topic: null, subtopic: null });

    const picked = await scalar<string[]>(
      db,
      `select public.jh_pick_questions_soft($1, array[$2]::uuid[], null, null, null, 10, true, array[$3]::uuid[]) as r`,
      [courseId, subjectF, first],
    );
    expect(picked).not.toContain(first);
  });

  it("honours a difficulty filter without failing when it is scarce", async () => {
    await actAsService(db);
    const subjectG = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-g','Subject G','বিষয় ছ',1,94) returning id`,
      [courseId],
    );
    await question({ subject: subjectG, topic: null, subtopic: null, difficulty: "hard" });
    await question({ subject: subjectG, topic: null, subtopic: null, difficulty: "easy" });

    const hard = await scalar<string[]>(
      db,
      `select public.jh_pick_questions_soft($1, array[$2]::uuid[], null, null, null, 5, true, '{}'::uuid[], 'hard') as r`,
      [courseId, subjectG],
    );
    expect(hard).toHaveLength(1);

    const impossible = await scalar<string[]>(
      db,
      `select public.jh_pick_questions_soft($1, array[$2]::uuid[], null, null, null, 5, true, '{}'::uuid[], 'medium') as r`,
      [courseId, subjectG],
    );
    expect(impossible).toHaveLength(0);
  });
});

describe("jh_build_dual_mode_paper", () => {
  it("builds exactly 100 questions when the bank can supply them — one subject is enough", async () => {
    await actAsService(db);
    const subjectH = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-h','Subject H','বিষয় জ',1,95) returning id`,
      [courseId],
    );
    for (let i = 0; i < 120; i += 1) {
      await question({ subject: subjectH, topic: null, subtopic: null, status: i < 100 ? "approved" : "pending_review", verified: i < 100 });
    }

    const result = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_build_dual_mode_paper(
         $1, jsonb_build_array(jsonb_build_object('subject_id', $2::text, 'count', 100)),
         false, 'Dual', 'দ্বৈত', 60, 100, 0.5, null) as r`,
      [courseId, subjectH],
    );
    expect(Number(result.requested_total)).toBe(100);
    expect(Number(result.achieved_total)).toBe(100);
    expect(Number(result.pending_used)).toBe(0);
    const warnings = result.warnings as Array<{ code: string }>;
    expect(warnings.some((warning) => warning.code === "short_paper")).toBe(false);
  });

  it("backfills from the whole subject and reports it when the scope is thin", async () => {
    await actAsService(db);
    const subjectI = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-i','Subject I','বিষয় ঝ',1,96) returning id`,
      [courseId],
    );
    const narrowTopic = await scalar<string>(
      db,
      `insert into public.topics (subject_id, slug, title_en, title_bn, sort_order)
       values ($1,'dm-topic-narrow','Narrow','সংকীর্ণ',1) returning id`,
      [subjectI],
    );
    // 5 questions under the narrow topic, 60 elsewhere in the subject.
    for (let i = 0; i < 5; i += 1) await question({ subject: subjectI, topic: narrowTopic, subtopic: null });
    for (let i = 0; i < 60; i += 1) await question({ subject: subjectI, topic: null, subtopic: null });

    const result = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_build_dual_mode_paper(
         $1,
         jsonb_build_array(jsonb_build_object('subject_id', $2::text, 'count', 40, 'topic_ids', jsonb_build_array($3::text))),
         false, 'Backfill', 'ব্যাকফিল', 60, 40, 0.5, null) as r`,
      [courseId, subjectI, narrowTopic],
    );
    expect(Number(result.achieved_total)).toBe(40);
    const sections = result.sections as Array<{ from_scope: number; from_subject_backfill: number }>;
    expect(Number(sections[0].from_scope)).toBe(5);
    expect(Number(sections[0].from_subject_backfill)).toBe(35);
    const warnings = result.warnings as Array<{ code: string }>;
    expect(warnings.map((warning) => warning.code)).toContain("subject_backfill");
  });

  it("uses pending questions to reach the target when approved ones run out", async () => {
    await actAsService(db);
    const subjectJ = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-j','Subject J','বিষয় ঞ',1,97) returning id`,
      [courseId],
    );
    for (let i = 0; i < 10; i += 1) await question({ subject: subjectJ, topic: null, subtopic: null });
    for (let i = 0; i < 40; i += 1) await question({ subject: subjectJ, topic: null, subtopic: null, status: "pending_review", verified: false });

    const result = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_build_dual_mode_paper(
         $1, jsonb_build_array(jsonb_build_object('subject_id', $2::text, 'count', 30)),
         true, 'Pending', 'অপেক্ষমাণ', 60, 30, 0.5, null) as r`,
      [courseId, subjectJ],
    );
    expect(Number(result.achieved_total)).toBe(30);
    expect(Number(result.approved_used)).toBe(10);
    expect(Number(result.pending_used)).toBe(20);
    const warnings = result.warnings as Array<{ code: string }>;
    expect(warnings.map((warning) => warning.code)).toContain("pending_used");
  });

  it("respects allow_pending = false and stays inside the subject", async () => {
    await actAsService(db);
    // Its own course, so the course-wide backfill cannot supply questions from
    // a neighbour: with pending off, only this subject's approved pool may be
    // used, and the paper must come up short rather than borrow.
    const strictCourse = await scalar<string>(
      db,
      `insert into public.courses (slug, title_en, title_bn, level, status, price_bdt)
       values ('dm-strict','Strict','স্ট্রিক্ট','foundation','published',0) returning id`,
    );
    const subjectK = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-k','Subject K','বিষয় ট',1,98) returning id`,
      [strictCourse],
    );
    for (let i = 0; i < 6; i += 1) {
      await question({ course: strictCourse, subject: subjectK, topic: null, subtopic: null });
    }
    for (let i = 0; i < 20; i += 1) {
      await question({ course: strictCourse, subject: subjectK, topic: null, subtopic: null, status: "pending_review", verified: false });
    }

    const result = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_build_dual_mode_paper(
         $1, jsonb_build_array(jsonb_build_object('subject_id', $2::text, 'count', 30)),
         false, 'NoPending', 'শুধু অনুমোদিত', 60, 30, 0.5, null) as r`,
      [strictCourse, subjectK],
    );
    expect(Number(result.achieved_total)).toBe(6);
    expect(Number(result.pending_used)).toBe(0);
    const warnings = result.warnings as Array<{ code: string }>;
    expect(warnings.map((warning) => warning.code)).toContain("short_paper");
  });

  it("builds a short paper instead of raising when the bank is smaller than the request", async () => {
    await actAsService(db);
    const tinyCourse = await scalar<string>(
      db,
      `insert into public.courses (slug, title_en, title_bn, level, status, price_bdt)
       values ('dm-tiny','Tiny','টিনি','foundation','published',0) returning id`,
    );
    const tinySubject = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-tiny-subject','Tiny','টিনি বিষয়',1,1) returning id`,
      [tinyCourse],
    );
    for (let i = 0; i < 3; i += 1) {
      await question({ course: tinyCourse, subject: tinySubject, topic: null, subtopic: null });
    }

    const result = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_build_dual_mode_paper(
         $1, jsonb_build_array(jsonb_build_object('subject_id', $2::text, 'count', 100)),
         true, 'Tiny', 'টিনি', 60, 100, 0.5, null) as r`,
      [tinyCourse, tinySubject],
    );
    expect(Number(result.achieved_total)).toBe(3);
    const warnings = result.warnings as Array<{ code: string }>;
    expect(warnings.map((warning) => warning.code)).toContain("short_paper");
  });

  it("raises only when the whole bank is empty", async () => {
    await actAsService(db);
    const emptyCourse = await scalar<string>(
      db,
      `insert into public.courses (slug, title_en, title_bn, level, status, price_bdt)
       values ('dm-empty','Empty','খালি','foundation','published',0) returning id`,
    );
    const emptySubject = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-empty-subject','Empty','খালি বিষয়',1,1) returning id`,
      [emptyCourse],
    );
    await expect(
      db.query(
        `select public.jh_build_dual_mode_paper(
           $1, jsonb_build_array(jsonb_build_object('subject_id', $2::text, 'count', 10)),
           true, 'Empty', 'খালি', 60, 10, 0.5, null)`,
        [emptyCourse, emptySubject],
      ),
    ).rejects.toThrow(/প্রশ্নব্যাংক খালি/);
  });

  it("writes the paper, its questions and a composition the UI can read", async () => {
    await actAsService(db);
    const subjectL = await scalar<string>(
      db,
      `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
       values ($1,'dm-subject-l','Subject L','বিষয় ঠ',1,99) returning id`,
      [courseId],
    );
    for (let i = 0; i < 15; i += 1) await question({ subject: subjectL, topic: null, subtopic: null });

    const result = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_build_dual_mode_paper(
         $1, jsonb_build_array(jsonb_build_object('subject_id', $2::text, 'count', 12)),
         true, 'Paper', 'প্রশ্নপত্র', 45, 12, 0.25, null,
         '{"hard": 50, "medium": 30, "easy": 20}'::jsonb, 'practice', null, true,
         '{"source":"manual"}'::jsonb) as r`,
      [courseId, subjectL],
    );

    const paperId = String(result.paper_id);
    const paper = await rows<{ question_count: number; duration_minutes: number; total_marks: string; composition: Record<string, unknown> }>(
      db,
      `select question_count, duration_minutes, total_marks, composition from public.exam_papers where id = $1`,
      [paperId],
    );
    expect(paper).toHaveLength(1);
    expect(Number(paper[0].question_count)).toBe(12);
    expect(Number(paper[0].duration_minutes)).toBe(45);
    expect(paper[0].composition.mode).toBe("dual_mode");
    expect((paper[0].composition.meta as Record<string, unknown>).source).toBe("manual");
    // Difficulty is measured: the tiers exist and sum to the paper size.
    const difficulty = paper[0].composition.difficulty as { achieved: Record<string, number> };
    const sum =
      Number(difficulty.achieved.hard) + Number(difficulty.achieved.medium) + Number(difficulty.achieved.easy);
    expect(sum).toBe(12);

    const questions = await scalar<number>(
      db,
      `select count(*)::int from public.exam_questions where paper_id = $1`,
      [paperId],
    );
    expect(questions).toBe(12);
    const distinct = await scalar<number>(
      db,
      `select count(distinct question_id)::int from public.exam_questions where paper_id = $1`,
      [paperId],
    );
    expect(distinct).toBe(12);
  });

  it("honours a 10-subject request without any minimum or maximum beyond the input", async () => {
    await actAsService(db);
    const tenCourse = await scalar<string>(
      db,
      `insert into public.courses (slug, title_en, title_bn, level, status, price_bdt)
       values ('dm-ten','Ten','দশ','foundation','published',0) returning id`,
    );
    const sections: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 10; i += 1) {
      const subject = await scalar<string>(
        db,
        `insert into public.subjects (course_id, slug, title_en, title_bn, weight, sort_order)
         values ($1, $2, $3, $3, 1, $4) returning id`,
        [tenCourse, `dm-ten-${i}`, `Subject ${i}`, i + 1],
      );
      for (let q = 0; q < 10; q += 1) {
        await question({ course: tenCourse, subject, topic: null, subtopic: null });
      }
      sections.push({ subject_id: subject, count: 10 });
    }

    const result = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_build_dual_mode_paper(
         $1, $2::jsonb, true, 'Ten', 'দশ', 60, 100, 0.5, null) as r`,
      [tenCourse, JSON.stringify(sections)],
    );
    expect(Number(result.achieved_total)).toBe(100);
    expect((result.sections as unknown[]).length).toBe(10);
  });

  it("refuses a request with no sections — the only validation that remains", async () => {
    await actAsService(db);
    await expect(
      db.query(`select public.jh_build_dual_mode_paper($1, '[]'::jsonb, true, 'x', 'x', 60, 10, 0.5, null)`, [courseId]),
    ).rejects.toThrow(/non-empty/);
  });
});

describe("permissions", () => {
  it("lets a staff caller build and keeps the function off the student role", async () => {
    await actAsService(db);
    const grants = await rows<{ grantee: string }>(
      db,
      `select distinct grantee from information_schema.routine_privileges
        where routine_name = 'jh_build_dual_mode_paper'`,
    );
    const grantees = grants.map((row) => row.grantee);
    expect(grantees).not.toContain("PUBLIC");
    expect(grantees).toContain("service_role");
  });
});
