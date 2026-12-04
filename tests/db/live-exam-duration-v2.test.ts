import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { actAs, actAsService, createDatabase, createUser, migrate, rows, scalar, uuid } from "./harness";

let db: PGlite;
const STUDENT = uuid(9910);
const OTHER = uuid(9911);
const EXAMINEE = uuid(9912);
let courseId: string;

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createUser(db, { id: STUDENT, email: "v2-student@jobhub.test" });
  await createUser(db, { id: OTHER, email: "v2-other@jobhub.test" });
  await createUser(db, { id: EXAMINEE, email: "v2-examinee@jobhub.test" });
  await actAsService(db);
  courseId = await scalar<string>(db, `select id from public.courses where slug='bcs'`);
});

async function schedule(version: number) {
  await actAsService(db);
  const id = await scalar<string>(db, `
    insert into public.exam_schedules
      (course_id, kind, title_en, title_bn, starts_at, ends_at, result_release_at,
       duration_minutes, question_count, total_marks, status, lifecycle_version)
    values ($1,'daily_live','V2 test','পরীক্ষা',clock_timestamp()+interval '1 hour',
      clock_timestamp()+interval '2 hours',clock_timestamp()+interval '4 hours',60,1,1,'published',$2)
    returning id`, [courseId, version]);
  await db.query(`insert into public.exam_papers
    (schedule_id, course_id, paper_type, question_count, duration_minutes, total_marks)
    values ($1,$2,'scheduled',1,60,1)`, [id, courseId]);
  await db.query(`insert into public.exam_questions (paper_id,question_id,position)
    select p.id, q.id, 1 from public.exam_papers p
    cross join lateral (select id from public.questions where course_id=$2 order by id limit 1) q
    where p.schedule_id=$1`, [id, courseId]);
  // The fixture simulates the clock passing; production never sets this flag.
  await db.exec(`reset role; select set_config('jh.exam_freeze_bypass', 'on', false)`);
  await db.query(`update public.exam_schedules set starts_at=clock_timestamp()-interval '1 hour',
    ends_at=clock_timestamp()+interval '1 minute', result_release_at=clock_timestamp()+interval '2 hours'
    where id=$1`, [id]);
  await db.exec(`select set_config('jh.exam_freeze_bypass', 'off', false)`);
  await actAsService(db);
  return id;
}

async function close(id: string) {
  await actAsService(db);
  await db.exec(`reset role; select set_config('jh.exam_freeze_bypass', 'on', false)`);
  await db.query(`update public.exam_schedules set ends_at=clock_timestamp() where id=$1`, [id]);
  await db.exec(`select set_config('jh.exam_freeze_bypass', 'off', false)`);
  await actAsService(db);
}

describe("staged lifecycle v2", () => {
  it("rejects an unsafe release and does not alter legacy schedules", async () => {
    await actAsService(db);
    await expect(db.query(`insert into public.exam_schedules
      (course_id,title_en,title_bn,starts_at,ends_at,result_release_at,duration_minutes,question_count,total_marks,lifecycle_version)
      values ($1,'x','x',now()+interval '1 hour',now()+interval '2 hours',now()+interval '2 hours 59 minutes',60,1,1,2)`, [courseId]))
      .rejects.toThrow(/entry close plus duration/i);
    const legacy = await schedule(1);
    expect(await scalar<number>(db, `select lifecycle_version from public.exam_schedules where id=$1`, [legacy])).toBe(1);
  });

  it("gives a late entrant the full individual duration and resumes without duplicates", async () => {
    const id = await schedule(2);
    await actAs(db, STUDENT);
    const first = await scalar<{ attempt_id: string; resumed: boolean }>(db,
      `select public.jh_start_scheduled_attempt($1)`, [id]);
    expect(first.resumed).toBe(false);
    await actAsService(db);
    const [attempt] = await rows<{ seconds: number; beyond_close: boolean }>(db, `
      select extract(epoch from (a.deadline_at-a.started_at))::int as seconds,
        a.deadline_at > s.ends_at as beyond_close
      from public.exam_attempts a join public.exam_schedules s on s.id=a.schedule_id where a.id=$1`, [first.attempt_id]);
    expect(attempt.seconds).toBe(3600);
    expect(attempt.beyond_close).toBe(true);
    await close(id);
    await actAs(db, STUDENT);
    const resumed = await scalar<{ attempt_id: string; resumed: boolean }>(db,
      `select public.jh_start_scheduled_attempt($1)`, [id]);
    expect(resumed).toMatchObject({ attempt_id: first.attempt_id, resumed: true });
    await actAs(db, OTHER);
    await expect(db.query(`select public.jh_start_scheduled_attempt($1)`, [id]))
      .rejects.toThrow(/entry window.*closed/i);
    await actAsService(db);
    expect(await scalar<number>(db, `select count(*)::int from public.exam_attempts where schedule_id=$1`, [id])).toBe(1);
  });

  it("preserves legacy clamped deadlines", async () => {
    const id = await schedule(1);
    await actAs(db, STUDENT);
    const first = await scalar<{ attempt_id: string }>(db, `select public.jh_start_scheduled_attempt($1)`, [id]);
    await actAsService(db);
    expect(await scalar<boolean>(db, `select a.deadline_at=s.ends_at from public.exam_attempts a
      join public.exam_schedules s on s.id=a.schedule_id where a.id=$1`, [first.attempt_id])).toBe(true);
  });

  it("prevents switching versions once the exam has started", async () => {
    const id = await schedule(1);
    await actAsService(db);
    await expect(db.query(`update public.exam_schedules set lifecycle_version=2 where id=$1`, [id]))
      .rejects.toThrow(/only be enabled before/i);
  });
});

describe("internal paper rebuild", () => {
  it("is not callable directly by students or authenticated staff", async () => {
    const id = await schedule(1);
    await actAs(db, STUDENT);
    await expect(db.query(`select public.jh_rebuild_paper($1,$2)`, [id, STUDENT]))
      .rejects.toThrow(/permission denied/i);
    await actAsService(db);
    expect(await scalar<number>(db, `select count(*)::int from public.exam_papers where schedule_id=$1`, [id])).toBe(1);
  });
});

describe("staged V2 result embargo", () => {
  it("hides the score, key, rankings, analytics and revision until release", async () => {
    const id = await schedule(2);
    await actAsService(db);
    const [question] = await rows<{ id: string; correct_option: number }>(db,
      `select id, correct_option from public.questions where course_id=$1 order by id limit 1`, [courseId]);
    await actAs(db, EXAMINEE);
    const started = await scalar<{ attempt_id: string }>(db, `select public.jh_start_scheduled_attempt($1)`, [id]);
    await db.query(`select public.jh_save_answer($1,$2,$3,false)`, [started.attempt_id, question.id, question.correct_option]);
    const submit = await scalar<Record<string, unknown>>(db,
      `select public.jh_submit_attempt($1,'manual')`, [started.attempt_id]);
    expect(submit).toMatchObject({ score: null, correct: null, wrong: null, accuracy: null, is_released: false });
    const again = await scalar<Record<string, unknown>>(db,
      `select public.jh_submit_attempt($1,'manual')`, [started.attempt_id]);
    expect(again).toMatchObject({ already_submitted: true, score: null });
    const review = await scalar<Record<string, unknown>>(db,
      `select public.jh_get_attempt_review($1)`, [started.attempt_id]);
    expect(review).toMatchObject({ released: false, score: null, correct: null, items: [] });
    const metadata = await rows<{ id: string; schedule_id: string; status: string; deadline_at: string }>(db,
      `select * from public.jh_own_schedule_attempts(array[$1]::uuid[])`, [id]);
    expect(metadata).toHaveLength(1);
    expect(Object.keys(metadata[0]).sort()).toEqual(["deadline_at", "id", "schedule_id", "status"]);
    await actAs(db, OTHER);
    expect(await rows(db, `select * from public.jh_own_schedule_attempts(array[$1]::uuid[])`, [id])).toEqual([]);
    await actAs(db, EXAMINEE);
    const paper = await scalar<{ attempt: Record<string, unknown> }>(db,
      `select public.jh_get_attempt_paper($1)`, [started.attempt_id]);
    expect(paper.attempt).not.toHaveProperty("score");
    expect(paper.attempt).not.toHaveProperty("correct_count");
    expect(await scalar<number>(db, `select count(*)::int from public.exam_attempts where id=$1`, [started.attempt_id])).toBe(0);
    expect(await scalar<number>(db, `select count(*)::int from public.results where attempt_id=$1`, [started.attempt_id])).toBe(0);
    const performance = await scalar<{ avg_score: number | null; exams: unknown[] }>(db,
      `select public.jh_my_performance($1)`, [courseId]);
    expect(performance.avg_score).toBeNull();
    expect(performance.exams).toEqual([]);
    const analytics = await scalar<{ history: unknown[]; weekly: Array<{ score: number }> }>(db,
      `select public.jh_student_analytics($1)`, [courseId]);
    expect(analytics.history).toEqual([]);
    expect(analytics.weekly.every((day) => Number(day.score) === 0)).toBe(true);
    expect(await scalar<number>(db, `select count(*)::int from public.jh_leaderboard('exam', $1, $2, 20)`, [courseId, id])).toBe(0);
    await expect(db.query(`select public.jh_seed_revision_from_attempt($1)`, [started.attempt_id])).rejects.toThrow(/not released/i);
    await expect(db.query(`select public.jh_save_answer($1,$2,$3,false)`, [started.attempt_id, question.id, 0]))
      .rejects.toThrow(/already been submitted/i);

    // Simulate the end of the embargo without changing the attempt or answer.
    await actAsService(db);
    await db.exec(`reset role; select set_config('jh.exam_freeze_bypass', 'on', false)`);
    await db.query(`update public.exam_schedules set starts_at=clock_timestamp()-interval '3 hours',
      ends_at=clock_timestamp()-interval '2 hours', result_release_at=clock_timestamp()-interval '1 hour'
      where id=$1`, [id]);
    await db.exec(`select set_config('jh.exam_freeze_bypass', 'off', false)`);
  await actAsService(db);
    await actAs(db, EXAMINEE);
    const awaitingWorker = await scalar<Record<string, unknown>>(db,
      `select public.jh_get_attempt_review($1)`, [started.attempt_id]);
    expect(awaitingWorker).toMatchObject({ released: false, score: null, items: [] });
    await actAsService(db);
    await db.query(`select public.jh_run_live_exam_worker(100)`);
    await actAs(db, EXAMINEE);
    const published = await scalar<{ released: boolean; score: number; items: unknown[] }>(db,
      `select public.jh_get_attempt_review($1)`, [started.attempt_id]);
    expect(published.released).toBe(true);
    expect(Number(published.score)).toBe(1);
    expect(published.items).toHaveLength(1);
    expect(await scalar<number>(db, `select count(*)::int from public.results where attempt_id=$1`, [started.attempt_id])).toBe(1);
  });
});

describe("staged V2 worker", () => {
  it("is service-only, submits expired answers idempotently and publishes all together", async () => {
    const id = await schedule(2);
    await actAsService(db);
    const [question] = await rows<{ id: string; correct_option: number }>(db,
      `select id,correct_option from public.questions where course_id=$1 order by id limit 1`, [courseId]);
    const attempts: string[] = [];
    for (const user of [EXAMINEE, OTHER]) {
      await actAs(db, user);
      const started = await scalar<{ attempt_id: string }>(db, `select public.jh_start_scheduled_attempt($1)`, [id]);
      attempts.push(started.attempt_id);
      await db.query(`select public.jh_save_answer($1,$2,$3,false)`, [started.attempt_id, question.id, question.correct_option]);
    }
    await expect(db.query(`select public.jh_run_live_exam_worker(1)`)).rejects.toThrow(/permission denied/i);
    await expect(db.query(`select public.jh_submit_attempt_internal($1,'timeout',true)`, [attempts[0]]))
      .rejects.toThrow(/permission denied/i);

    await actAsService(db);
    await db.query(`update public.exam_attempts set started_at=clock_timestamp()-interval '90 minutes',
      deadline_at=clock_timestamp()-interval '30 minutes' where id=any($1::uuid[])`, [attempts]);
    await db.exec(`reset role; select set_config('jh.exam_freeze_bypass', 'on', false)`);
    await db.query(`update public.exam_schedules set starts_at=clock_timestamp()-interval '3 hours',
      ends_at=clock_timestamp()-interval '2 hours', result_release_at=clock_timestamp()-interval '1 hour'
      where id=$1`, [id]);
    await db.exec(`select set_config('jh.exam_freeze_bypass', 'off', false)`);
  await actAsService(db);
    const first = await scalar<{ processed: number; published: number; errors: unknown[] }>(db,
      `select public.jh_run_live_exam_worker(1)`);
    expect(first).toMatchObject({ processed: 1, published: 0, errors: [] });
    await db.query(`select public.jh_release_due_results()`);
    expect(await scalar<number>(db, `select count(*)::int from public.results where schedule_id=$1 and is_released`, [id])).toBe(0);
    const second = await scalar<{ processed: number; published: number; errors: unknown[] }>(db,
      `select public.jh_run_live_exam_worker(1)`);
    expect(second).toMatchObject({ processed: 1, published: 1, errors: [] });
    const third = await scalar<{ processed: number; published: number; errors: unknown[] }>(db,
      `select public.jh_run_live_exam_worker(1)`);
    expect(third).toMatchObject({ processed: 0, published: 0, errors: [] });
    expect(await scalar<number>(db, `select count(*)::int from public.results where schedule_id=$1 and is_released`, [id])).toBe(2);
    expect(await scalar<number>(db, `select count(*)::int from public.results where schedule_id=$1 and rank=1`, [id])).toBe(2);
    expect(await scalar<number>(db, `select count(*)::int from public.student_answers where attempt_id=any($1::uuid[]) and selected_option=$2`, [attempts, question.correct_option])).toBe(2);
    expect(await scalar<number>(db, `select count(*)::int from public.exam_attempts where id=any($1::uuid[]) and submit_reason='timeout' and duration_seconds=3600`, [attempts])).toBe(2);
  });
});

describe("staged V2 paper snapshots", () => {
  it("locks at start and scores and reviews the frozen content even if the bank changes", async () => {
    const id = await schedule(2);
    await actAsService(db);
    const [original] = await rows<{ id: string; statement: string; correct_option: number; explanation: string }>(db,
      `select id,statement,correct_option,explanation from public.questions where course_id=$1 order by id limit 1`, [courseId]);
    const paperId = await scalar<string>(db, `select id from public.exam_papers where schedule_id=$1`, [id]);
    await expect(db.query(`update public.questions set statement='Changed after start' where id=$1`, [original.id]))
      .rejects.toThrow(/locked until/i);
    await expect(db.query(`update public.exam_questions set marks=2 where paper_id=$1`, [paperId]))
      .rejects.toThrow(/locked after start/i);
    await expect(db.query(`update public.exam_papers set positive_marks=2 where id=$1`, [paperId]))
      .rejects.toThrow(/locked after start/i);
    await actAs(db, STUDENT);
    await expect(db.query(`select * from public.exam_frozen_questions_v2`)).rejects.toThrow(/permission denied/i);
    const started = await scalar<{ attempt_id: string }>(db, `select public.jh_start_scheduled_attempt($1)`, [id]);
    await actAsService(db);
    await db.query(`update public.questions set statement='Changed after freeze', correct_option=$2,
      explanation='new explanation' where id=$1`, [original.id, (original.correct_option + 1) % 4]);
    await actAs(db, STUDENT);
    const paper = await scalar<{ questions: Array<{ statement: string }> }>(db, `select public.jh_get_attempt_paper($1)`, [started.attempt_id]);
    expect(paper.questions[0].statement).toBe(original.statement);
    await db.query(`select public.jh_save_answer($1,$2,$3,false)`, [started.attempt_id, original.id, original.correct_option]);
    await db.query(`select public.jh_submit_attempt($1,'manual')`, [started.attempt_id]);
    await actAsService(db);
    const stored = await scalar<number>(db, `select score from public.results where attempt_id=$1`, [started.attempt_id]);
    expect(Number(stored)).toBe(1);
    await db.query(`update public.questions set statement=$2,correct_option=$3,explanation=$4 where id=$1`,
      [original.id, original.statement, original.correct_option, original.explanation]);
  });
});

describe("V2 builder authorization", () => {
  it("refuses a student invoking a security-definer builder for a future V2 schedule", async () => {
    await actAsService(db);
    const [question] = await rows<{ id: string; subject_id: string }>(db,
      `select id,subject_id from public.questions where course_id=$1 and subject_id is not null order by id limit 1`, [courseId]);
    await db.query(`update public.questions set status='approved',is_verified=true where id=$1`, [question.id]);
    const id = await scalar<string>(db, `insert into public.exam_schedules
      (course_id,title_en,title_bn,starts_at,ends_at,result_release_at,duration_minutes,question_count,total_marks,status,lifecycle_version)
      values ($1,'Protected','সুরক্ষিত',clock_timestamp()+interval '5 hours',clock_timestamp()+interval '6 hours',
              clock_timestamp()+interval '8 hours',60,1,1,'published',2) returning id`, [courseId]);
    await actAs(db, STUDENT);
    await expect(db.query(`select public.jh_build_paper_sectioned($1,
      jsonb_build_array(jsonb_build_object('subject_id',$2::uuid,'count',1)),
      'x','x',60,1,0.5,$3,'{"previous":0,"easy":30,"medium":50,"hard":20}'::jsonb,'scheduled',$4)`,
      [courseId, question.subject_id, STUDENT, id])).rejects.toThrow(/changes require exam.publish/i);
    await actAsService(db);
    expect(await scalar<number>(db, `select count(*)::int from public.exam_papers where schedule_id=$1`, [id])).toBe(0);
  });
});

describe("staged V2 routine timing", () => {
  it("returns the requested Dhaka window without changing legacy schedules", async () => {
    await actAs(db, STUDENT);
    const timing = await scalar<{ startsAt: string; endsAt: string; resultReleaseAt: string }>(db,
      `select public.jh_routine_day_timing_v2('2026-12-04'::date,60)`);
    expect(new Date(timing.startsAt).toISOString()).toBe("2026-12-04T12:00:00.000Z");
    expect(new Date(timing.endsAt).toISOString()).toBe("2026-12-04T15:30:00.000Z");
    expect(new Date(timing.resultReleaseAt).toISOString()).toBe("2026-12-04T16:30:00.000Z");
  });
});

describe("deadline enforcement", () => {
  it("rejects both answer changes and self-marks once the individual deadline passes", async () => {
    const id = await schedule(2);
    await actAs(db, OTHER);
    const started = await scalar<{ attempt_id: string }>(db, `select public.jh_start_scheduled_attempt($1)`, [id]);
    await actAsService(db);
    const questionId = await scalar<string>(db, `select question_id from public.exam_questions eq
      join public.exam_papers p on p.id=eq.paper_id where p.schedule_id=$1`, [id]);
    await db.query(`update public.exam_attempts set started_at=clock_timestamp()-interval '1 hour',
      deadline_at=clock_timestamp() where id=$1`, [started.attempt_id]);
    await actAs(db, OTHER);
    await expect(db.query(`select public.jh_save_answer($1,$2,0,false)`, [started.attempt_id, questionId]))
      .rejects.toThrow(/time is up/i);
    await expect(db.query(`select public.jh_set_answer_mark($1,$2,'correct')`, [started.attempt_id, questionId]))
      .rejects.toThrow(/time is up/i);
  });
});

describe("V2 publication progress accounting", () => {
  it("applies only per-topic contributions at release, rolls back on failure, and retries once", async () => {
    const user = uuid(9913);
    await createUser(db, { id: user, email: "v2-progress@jobhub.test" });
    const id = await schedule(2);
    await actAsService(db);
    const [question] = await rows<{ id: string; correct_option: number; subject_id: string; topic_id: string | null; subtopic_id: string | null }>(db,
      `select id,correct_option,subject_id,topic_id,subtopic_id from public.questions where course_id=$1 order by id limit 1`, [courseId]);
    await db.query(`insert into public.study_progress (user_id,course_id,subject_id,topic_id,subtopic_id,questions_attempted,questions_correct)
      values ($1,$2,$3,$4,$5,7,3)`, [user,courseId,question.subject_id,question.topic_id,question.subtopic_id]);
    await actAs(db, user);
    const started = await scalar<{ attempt_id: string }>(db, `select public.jh_start_scheduled_attempt($1)`, [id]);
    await db.query(`select public.jh_save_answer($1,$2,$3,false)`, [started.attempt_id,question.id,question.correct_option]);
    await db.query(`select public.jh_submit_attempt($1,'manual')`, [started.attempt_id]);
    await actAsService(db);
    expect(await rows(db, `select questions_attempted,questions_correct from public.study_progress where user_id=$1`, [user]))
      .toEqual([{ questions_attempted: 7, questions_correct: 3 }]);
    await db.exec(`reset role; select set_config('jh.exam_freeze_bypass','on',false)`);
    await db.query(`update public.exam_schedules set starts_at=clock_timestamp()-interval '3 hours',
      ends_at=clock_timestamp()-interval '2 hours',result_release_at=clock_timestamp()-interval '1 hour' where id=$1`, [id]);
    await db.exec(`select set_config('jh.exam_freeze_bypass','off',false);
      create function public.test_fail_progress() returns trigger language plpgsql as $$ begin raise exception 'forced progress failure'; end $$;
      create trigger test_fail_progress before update or insert on public.study_progress for each row execute function public.test_fail_progress();`);
    await actAsService(db);
    const failed = await scalar<{ errors: Array<{ schedule_id: string }> }>(db, `select public.jh_run_live_exam_worker(100)`);
    expect(failed.errors.some((e) => e.schedule_id === id)).toBe(true);
    expect(await scalar<boolean>(db, `select lifecycle_results_published_at is null from public.exam_schedules where id=$1`, [id])).toBe(true);
    expect(await scalar<boolean>(db, `select is_released from public.results where attempt_id=$1`, [started.attempt_id])).toBe(false);
    await db.exec(`reset role`);
    expect(await scalar<number>(db, `select count(*)::int from public.exam_progress_contributions_v2 where attempt_id=$1`, [started.attempt_id])).toBe(0);
    await db.exec(`drop trigger test_fail_progress on public.study_progress; drop function public.test_fail_progress();`);
    await actAsService(db);
    const success = await scalar<{ errors: unknown[] }>(db, `select public.jh_run_live_exam_worker(100)`);
    expect(success.errors).toEqual([]);
    expect(await rows(db, `select questions_attempted,questions_correct from public.study_progress where user_id=$1`, [user]))
      .toEqual([{ questions_attempted: 8, questions_correct: 4 }]);
    await db.query(`select public.jh_run_live_exam_worker(100)`);
    expect(await rows(db, `select questions_attempted,questions_correct from public.study_progress where user_id=$1`, [user]))
      .toEqual([{ questions_attempted: 8, questions_correct: 4 }]);
    await db.exec(`reset role`);
    expect(await scalar<number>(db, `select count(*)::int from public.exam_progress_contributions_v2 where attempt_id=$1`, [started.attempt_id])).toBe(1);
    await expect(db.query(`update public.exam_frozen_questions_v2 set marks=2 where paper_id=(select paper_id from public.exam_attempts where id=$1)`, [started.attempt_id]))
      .rejects.toThrow(/snapshots are immutable/i);
  });
});

describe("V2 source privacy", () => {
  it("withholds unstructured notes during embargo and preserves exact metadata after publication", async () => {
    const user = uuid(9914);
    await createUser(db, { id: user, email: "v2-source@jobhub.test" });
    await actAsService(db);
    const [original] = await rows<{ id: string; source: string | null; exam_name: string | null; source_title: string | null; explanation: string | null }>(db,
      `select id,source,exam_name,source_title,explanation from public.questions where course_id=$1 order by id limit 1`, [courseId]);
    const note = "JobHub editorial: সম্ভাব্য উত্তর খ; বিস্তারিত উৎস";
    const explanation = "প্রথম লাইন\nদ্বিতীয় লাইন";
    await db.query(`update public.questions set source=$2,exam_name='নমুনা পরীক্ষা',source_title='নমুনা বই',explanation=$3 where id=$1`,
      [original.id,note,explanation]);
    const id = await schedule(2);
    await actAs(db, user);
    const started = await scalar<{ attempt_id: string }>(db, `select public.jh_start_scheduled_attempt($1)`, [id]);
    const paper = await scalar<{ questions: Array<Record<string, unknown>> }>(db, `select public.jh_get_attempt_paper($1)`, [started.attempt_id]);
    expect(paper.questions[0]).toMatchObject({ source: null, exam_name: "নমুনা পরীক্ষা", source_title: "নমুনা বই" });
    await db.query(`select public.jh_submit_attempt($1,'manual')`, [started.attempt_id]);
    await actAsService(db);
    await db.query(`update public.questions set source=$2,exam_name=$3,source_title=$4,explanation=$5 where id=$1`,
      [original.id,original.source,original.exam_name,original.source_title,original.explanation]);
    await db.exec(`reset role; select set_config('jh.exam_freeze_bypass','on',false)`);
    await db.query(`update public.exam_schedules set starts_at=clock_timestamp()-interval '3 hours',
      ends_at=clock_timestamp()-interval '2 hours',result_release_at=clock_timestamp()-interval '1 hour' where id=$1`, [id]);
    await db.exec(`select set_config('jh.exam_freeze_bypass','off',false)`);
    await actAsService(db);
    await db.query(`select public.jh_run_live_exam_worker(100)`);
    await actAs(db, user);
    const review = await scalar<{ items: Array<Record<string, unknown>> }>(db, `select public.jh_get_attempt_review($1)`, [started.attempt_id]);
    expect(review.items[0]).toMatchObject({ source: note, exam_name: "নমুনা পরীক্ষা", source_title: "নমুনা বই", explanation });
  });
});
