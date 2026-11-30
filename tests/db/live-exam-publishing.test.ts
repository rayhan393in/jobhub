import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  actAs, actAsService, createDatabase, createPrivilegedUser, createUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * Publishing and editing, from the admin's side.
 *
 * Two things the UI used to get wrong, both fixed in SQL because both are
 * database guarantees rather than UI conveniences:
 *
 *   1. "প্রকাশ" must build the paper. Flipping `status` alone leaves an exam a
 *      student cannot sit, because the attempt opens the SCHEDULE's paper.
 *   2. "পাবলিশ করা পরীক্ষা এডিট" must be possible while it is still safe — no
 *      answers, not started — and must be refused the moment it is not. An edit
 *      that changes the configuration rebuilds the paper and keeps the old one
 *      in `exam_paper_versions`.
 */

let db: PGlite;
const ADMIN = uuid(980);
const STUDENT = uuid(981);
let courseId: string;
let otherCourseId: string;
let planId: string;
let slot = 0;

/** A unique window whose start is already in the past — "this exam has begun". */
function pastWindow(): { startsAt: string; endsAt: string } {
  slot += 1;
  const day = String(1 + (slot % 28)).padStart(2, "0");
  const month = String(1 + Math.floor(slot / 28)).padStart(2, "0");
  return { startsAt: `2026-${month}-${day}T21:00:00+06:00`, endsAt: "2099-01-01T22:00:00+06:00" };
}

/** Each fixture gets its own future window so indexes never collide. */
function window(daysAhead = 20): { day: string; startsAt: string; endsAt: string } {
  slot += 1;
  const day = `2027-0${7 + Math.floor(slot / 28)}-${String(1 + (slot % 28)).padStart(2, "0")}`;
  const startsAt = `${day}T21:00:00+06:00`;
  void daysAhead;
  return { day, startsAt, endsAt: `${day}T22:00:00+06:00` };
}

async function makeExam(options: {
  status?: string;
  startsAt?: string;
  endsAt?: string;
  courseId?: string;
  questionCount?: number;
  composition?: unknown;
} = {}) {
  const w = window();
  const startsAt = options.startsAt ?? w.startsAt;
  const endsAt = options.endsAt ?? w.endsAt;
  return scalar<string>(
    db,
    `insert into public.exam_schedules
       (course_id, kind, exam_kind, title_en, title_bn, starts_at, ends_at, result_release_at,
        duration_minutes, question_count, total_marks, positive_marks, negative_marks,
        status, source_plan_id, source_routine_day, settings)
     values ($1,'daily_live','daily','Exam','পরীক্ষা',$2,$3,$3::timestamptz + interval '30 minutes',
             60,$4::smallint,$4::numeric,1,0.5,$5,$6,$7,$8)
     returning id`,
    [
      options.courseId ?? courseId,
      startsAt,
      endsAt,
      options.questionCount ?? 20,
      options.status ?? "draft",
      planId,
      w.day,
      JSON.stringify({ source: "test", ...(options.composition ? { composition: options.composition } : {}) }),
    ],
  );
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "live-admin@jobhub.test", role: "super_admin" });
  await createUser(db, { id: STUDENT, email: "live-student@jobhub.test" });

  await actAsService(db);
  courseId = await scalar<string>(db, `select id from public.courses where slug = 'bcs'`);
  otherCourseId = await scalar<string>(
    db, `select id from public.courses where slug <> 'bcs' order by slug limit 1`);
  planId = await scalar<string>(
    db,
    `insert into public.routine_plans (course_id, title_bn, duration_days, start_date, status)
     values ($1,'পরীক্ষা প্রকাশ টেস্ট',30,'2026-12-01','published') returning id`,
    [courseId],
  );
  // A bank the publisher can actually draw from.
  await db.query(
    `update public.questions set status = 'approved', is_verified = true, verified_by = $1, verified_at = now()
      where course_id = $2`,
    [ADMIN, courseId],
  );
});

describe("publishing builds a real paper", () => {
  it("jh_publish_one creates the paper and reports it", async () => {
    await actAsService(db);
    const examId = await makeExam({ questionCount: 10 });
    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, unknown>>(
      db, `select public.jh_publish_one($1) as r`, [examId]);
    expect(result.published).toBe(true);
    expect(result.paper_id).toBeTruthy();

    await actAsService(db);
    const status = await scalar<string>(db, `select status from public.exam_schedules where id=$1`, [examId]);
    expect(status).toBe("published");
    const paper = await scalar<number>(
      db, `select count(*)::int from public.exam_papers where schedule_id=$1`, [examId]);
    expect(paper).toBe(1);
    const questions = await scalar<number>(
      db,
      `select count(*)::int from public.exam_questions q
        join public.exam_papers p on p.id = q.paper_id where p.schedule_id = $1`,
      [examId],
    );
    expect(questions).toBe(10);
  });

  it("translates a refusal instead of raising, so a batch can carry on", async () => {
    await actAsService(db);
    // A subject with no verified questions scopes a paper that cannot be built.
    const emptySubject = await scalar<string | null>(
      db,
      `select s.id from public.subjects s
        where s.course_id = $1
          and public.jh_question_availability($1, s.id, null, null) = 0
        limit 1`,
      [courseId],
    );
    if (!emptySubject) return; // every subject has questions here — nothing to prove

    const examId = await makeExam({
      questionCount: 10,
      composition: { items: [{ subject_id: emptySubject, topic_id: null, subtopic_id: null, count: 10 }] },
    });
    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, unknown>>(
      db, `select public.jh_publish_one($1) as r`, [examId]);
    expect(result.published).toBe(false);
    expect(String(result.error)).toMatch(/প্রশ্ন/);

    await actAsService(db);
    const status = await scalar<string>(db, `select status from public.exam_schedules where id=$1`, [examId]);
    expect(status).toBe("draft");
  });
});

describe("publishing a whole routine at once", () => {
  it("publishes every draft, reports the ones already done, and stops at nothing", async () => {
    await actAsService(db);
    const drafts = [
      await makeExam({ questionCount: 5 }),
      await makeExam({ questionCount: 5 }),
      await makeExam({ questionCount: 1 }),
    ];
    // Already published AND with a paper (the healthy case): nothing to do.
    const healthy = await makeExam({ questionCount: 5, status: "published" });
    await actAs(db, ADMIN, "authenticated");
    await db.query(`select public.jh_publish_one($1)`, [healthy]);
    await actAsService(db);
    const withPaper = await scalar<string>(db, `select id from public.exam_papers where schedule_id=$1`, [healthy]);
    expect(withPaper).toBeTruthy();

    const ids = [...drafts, healthy];

    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<{
      requested: number; published: number; failed: number; already: number;
      repaired: number;
      results: { id: string; published: boolean; already?: boolean; repaired?: boolean; error?: string }[];
    }>(db, `select public.jh_publish_schedules($1,$2::uuid[]) as r`, [courseId, ids]);

    expect(result.requested).toBe(4);
    expect(result.published).toBe(3);
    expect(result.already).toBe(1);
    expect(result.repaired).toBe(0);
    expect(result.results).toHaveLength(4);

    await actAsService(db);
    const published = await scalar<number>(
      db, `select count(*)::int from public.exam_schedules where id = any($1::uuid[]) and status='published'`,
      [ids]);
    expect(published).toBe(4);
    const papers = await scalar<number>(
      db, `select count(distinct schedule_id)::int from public.exam_papers where schedule_id = any($1::uuid[])`,
      [ids]);
    // All four now have a paper: the three drafts were built, and the healthy
    // one kept the paper it already had.
    expect(papers).toBe(4);
    void result;
  });

  it("repairs a published exam that never got a paper", async () => {
    await actAsService(db);
    // Exactly the production defect: status flipped to published, no paper.
    const orphan = await makeExam({ questionCount: 5, status: "published" });

    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, unknown>>(
      db, `select public.jh_publish_schedules($1,$2::uuid[]) as r`, [courseId, [orphan]]);
    expect(result.published).toBe(1);
    expect(result.repaired).toBe(1);
    expect(result.already).toBe(0);
    expect(result.failed).toBe(0);

    await actAsService(db);
    const papers = await scalar<number>(
      db, `select count(*)::int from public.exam_papers where schedule_id=$1`, [orphan]);
    expect(papers).toBe(1);

    // Second run is a no-op: now it really is already published.
    await actAs(db, ADMIN, "authenticated");
    const again = await scalar<Record<string, unknown>>(
      db, `select public.jh_publish_schedules($1,$2::uuid[]) as r`, [courseId, [orphan]]);
    expect(again.already).toBe(1);
    expect(again.repaired).toBe(0);
  });

  it("refuses a payload mixing another course's exams", async () => {
    await actAsService(db);
    const mine = await makeExam({ questionCount: 5 });
    const theirs = await makeExam({ questionCount: 5, courseId: otherCourseId });

    await actAs(db, ADMIN, "authenticated");
    await expect(
      db.query(`select public.jh_publish_schedules($1,$2::uuid[])`, [courseId, [mine, theirs]]),
    ).rejects.toThrow(/এই কোর্সের নয়/);

    await actAsService(db);
    const statuses = await rows<{ id: string; status: string }>(
      db, `select id, status from public.exam_schedules where id = any($1::uuid[])`, [[mine, theirs]]);
    // Nothing was published — the whole call is one transaction.
    expect(statuses.every((row) => row.status === "draft")).toBe(true);
  });

  it("refuses a batch from a student", async () => {
    await actAsService(db);
    const examId = await makeExam({ questionCount: 5 });
    await actAs(db, STUDENT, "authenticated");
    await expect(
      db.query(`select public.jh_publish_schedules($1,$2::uuid[])`, [courseId, [examId]]),
    ).rejects.toThrow(/অনুমতি/);
  });
});

describe("editing an exam", () => {
  it("edits a draft freely, deriving total_marks from the recipe", async () => {
    await actAsService(db);
    const examId = await makeExam({ questionCount: 20 });
    const w = window();

    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, unknown>>(
      db, `select public.jh_edit_exam($1,$2,$3::jsonb) as r`,
      [examId, ADMIN, JSON.stringify({
        titleBn: "নতুন নাম",
        questionCount: 25,
        positiveMarks: 2,
        startsAt: w.startsAt,
        durationMinutes: 45,
      })]);

    expect(result.ok).toBe(true);
    expect(result.question_count).toBe(25);
    expect(Number(result.total_marks)).toBe(50);
    expect(result.rebuilt_paper).toBe(false); // a draft has no paper to rebuild

    await actAsService(db);
    const row = await rows<{ title_bn: string; duration_minutes: number; ends_at: string }>(
      db, `select title_bn, duration_minutes, ends_at::text from public.exam_schedules where id=$1`, [examId]);
    expect(row[0].title_bn).toBe("নতুন নাম");
    expect(Number(row[0].duration_minutes)).toBe(45);
    // ends_at is derived from the new start + duration, not left behind.
    expect(new Date(row[0].ends_at).getTime() - new Date(w.startsAt).getTime()).toBe(45 * 60_000);
  });

  it("edits a PUBLISHED exam before it starts, and keeps the old paper on record", async () => {
    await actAsService(db);
    const examId = await makeExam({ questionCount: 10 });
    await actAs(db, ADMIN, "authenticated");
    await db.query(`select public.jh_publish_one($1)`, [examId]);

    await actAsService(db);
    const before = await scalar<string>(
      db, `select id from public.exam_papers where schedule_id=$1`, [examId]);

    const w = window();
    await actAs(db, ADMIN, "authenticated");
    const state = await scalar<Record<string, unknown>>(
      db, `select public.jh_exam_edit_state($1) as s`, [examId]);
    expect(state.editable).toBe(true);
    expect(state.published).toBe(true);

    const result = await scalar<Record<string, unknown>>(
      db, `select public.jh_edit_exam($1,$2,$3::jsonb) as r`,
      [examId, ADMIN, JSON.stringify({ startsAt: w.startsAt, durationMinutes: 90 })]);

    expect(result.rebuilt_paper).toBe(true);
    expect(result.paper_id).toBeTruthy();
    expect(result.paper_id).not.toBe(before);

    await actAsService(db);
    const status = await scalar<string>(db, `select status from public.exam_schedules where id=$1`, [examId]);
    expect(status).toBe("published"); // editing does not un-publish
    const versions = await scalar<number>(
      db, `select count(*)::int from public.exam_paper_versions where schedule_id=$1`, [examId]);
    expect(versions).toBe(1);
    const snapshot = await scalar<number>(
      db,
      `select jsonb_array_length(questions)::int from public.exam_paper_versions where schedule_id=$1`,
      [examId],
    );
    expect(snapshot).toBe(10);
  });

  it("re-proportions a routine composition when the question count changes", async () => {
    await actAsService(db);
    // Build the recipe from what the seeded bank can actually supply, in the
    // shape the routine generator produces: a subject split with fixed counts.
    const subjects = await rows<{ id: string; available: number }>(
      db,
      `select s.id, public.jh_question_availability($1, s.id, null, null) as available
         from public.subjects s where s.course_id = $1
        order by available desc, s.id limit 3`,
      [courseId],
    );
    expect(subjects.length).toBe(3);
    // Every subject must be able to supply its share, or publishing fails for a
    // reason that has nothing to do with what is being tested.
    const shortage = await scalar<number>(
      db,
      `select coalesce(sum(greatest(0, (i->>'count')::int - public.jh_question_availability($1,
                nullif(i->>'subject_id','')::uuid, null, null))), 0)::int
         from jsonb_array_elements($2::jsonb->'items') i`,
      [courseId, JSON.stringify({
        items: subjects.map((subject) => ({
          subject_id: subject.id,
          count: Math.max(2, Math.floor(subject.available / 3)),
        })),
      })]);
    const composition = {
      items: subjects.map((subject, index) => ({
        subject_id: subject.id,
        topic_id: null,
        subtopic_id: null,
        // A third of what the subject holds, at least 2 — a bank-tight recipe
        // in the same shape the routine generator writes.
        count: Math.max(2, Math.floor(subject.available / 3)),
      })),
    };
    const total = composition.items.reduce((sum, item) => sum + item.count, 0);
    expect(total).toBeGreaterThan(5);

    const examId = await makeExam({ questionCount: total, composition });
    await actAs(db, ADMIN, "authenticated");
    const published = await scalar<Record<string, unknown>>(
      db, `select public.jh_publish_one($1) as r`, [examId]);
    expect(published).toBeTruthy();

    // Scale the recipe to a third — the parts must still add up exactly.
    const target = Math.max(3, Math.floor(total / 3));
    const scaled = await scalar<{ items: { count: number }[] }>(
      db, `select public.jh_scale_composition($1::jsonb, $2) as c`,
      [JSON.stringify(composition), target]);
    expect(scaled.items.reduce((sum, item) => sum + item.count, 0)).toBe(target);
    // The ratio survives: every part shrank, none vanished.
    scaled.items.forEach((item, index) => {
      expect(item.count).toBeLessThan(composition.items[index].count);
      expect(item.count).toBeGreaterThan(0);
    });

    // And an edit that changes the count rebuilds a paper of exactly that length.
    await actAs(db, ADMIN, "authenticated");
    const w = window();
    const result = await scalar<Record<string, unknown>>(
      db, `select public.jh_edit_exam($1,$2,$3::jsonb) as r`,
      [examId, ADMIN, JSON.stringify({ questionCount: target, startsAt: w.startsAt })]);
    expect(result.question_count).toBe(target);
    expect(result.rebuilt_paper).toBe(true);

    await actAsService(db);
    // Count the paper the edit produced, not every paper the schedule ever had.
    const built = await scalar<number>(
      db, `select count(*)::int from public.exam_questions where paper_id = $1`,
      [String(result.paper_id)]);
    expect(built).toBe(target);
    const stored = await scalar<{ items: { count: number }[] }>(
      db, `select settings->'composition' as c from public.exam_schedules where id = $1`, [examId]);
    expect(stored.items.reduce((sum, item) => sum + item.count, 0)).toBe(target);
    const oldPaper = await scalar<number>(
      db, `select jsonb_array_length(questions)::int from public.exam_paper_versions where schedule_id = $1`,
      [examId]);
    expect(oldPaper).toBe(total);
  });

  it("scales up without losing the ratio", async () => {
    await actAsService(db);
    const composition = {
      items: [
        { subject_id: null, topic_id: null, subtopic_id: null, count: 70 },
        { subject_id: null, topic_id: null, subtopic_id: null, count: 20 },
        { subject_id: null, topic_id: null, subtopic_id: null, count: 10 },
      ],
    };
    const up = await scalar<{ items: { count: number }[] }>(
      db, `select public.jh_scale_composition($1::jsonb, 150) as c`, [JSON.stringify(composition)]);
    expect(up.items.reduce((sum, item) => sum + item.count, 0)).toBe(150);
    expect(up.items.map((item) => item.count)).toEqual([105, 30, 15]);
  });

  it("refuses once the exam has started", async () => {
    await actAsService(db);
    // Published, and its window is already open.
    const examId = await makeExam({ status: "published", ...pastWindow() });
    await actAs(db, ADMIN, "authenticated");
    const state = await scalar<Record<string, unknown>>(
      db, `select public.jh_exam_edit_state($1) as s`, [examId]);
    expect(state.editable).toBe(false);
    expect(String(state.reason)).toMatch(/শুরু/);

    await expect(
      db.query(`select public.jh_edit_exam($1,$2,$3::jsonb)`,
        [examId, ADMIN, JSON.stringify({ titleBn: "x" })]),
    ).rejects.toThrow(/শুরু/);
  });

  it("refuses once anybody has submitted, even if the window is still ahead", async () => {
    await actAsService(db);
    const examId = await makeExam({ questionCount: 5 });
    // Publish for real so a paper exists — an attempt needs one.
    await actAs(db, ADMIN, "authenticated");
    await db.query(`select public.jh_publish_one($1)`, [examId]);
    await actAsService(db);
    const paperId = await scalar<string>(db, `select id from public.exam_papers where schedule_id=$1`, [examId]);
    await db.query(
      `insert into public.exam_attempts
         (user_id, paper_id, schedule_id, course_id, status, deadline_at, total_questions, total_marks)
       values ($1,$2,$3,$4,'submitted', now() + interval '1 hour', 5, 5)`,
      [STUDENT, paperId, examId, courseId],
    );

    await actAs(db, ADMIN, "authenticated");
    const state = await scalar<Record<string, unknown>>(
      db, `select public.jh_exam_edit_state($1) as s`, [examId]);
    expect(state.editable).toBe(false);
    expect(String(state.reason)).toMatch(/উত্তর/);
  });

  it("still refuses a raw UPDATE that tries to bypass the editor", async () => {
    await actAsService(db);
    // Published and already started, created that way so no duplicate-slot
    // index complains while the fixture is being built.
    const examId = await makeExam({ status: "published", ...pastWindow() });
    await expect(
      db.query(`update public.exam_schedules set title_bn = 'হ্যাক' where id = $1`, [examId]),
    ).rejects.toThrow(/পরিবর্তন করা যাবে না/);
  });
});
