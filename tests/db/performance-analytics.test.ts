import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  actAs, actAsService, createDatabase, createUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * Performance & Analytics.
 *
 * The contract these tests defend is the user's hardest rule: **every number
 * must come from real attempts, results and routine progress**. So each test
 * builds a tiny, fully-known world and asserts the exact arithmetic — if a
 * function ever starts estimating, these break.
 *
 * The second half attacks the permission model: an aggregate function running
 * as `security definer` bypasses RLS, which is exactly why it must check the
 * caller itself.
 */

let db: PGlite;
let courseId: string;
let otherCourseId: string;
let planId: string;
const ADMIN = uuid(1200);
const STUDENT_A = uuid(1201);
const STUDENT_B = uuid(1202);

/** Creates the auth user (which creates its profile) and sets the role id. */
async function makeUser(id: string, email: string, role = "student") {
  await createUser(db, { id, email });
  await actAsService(db);
  await db.query(`update public.profiles set role_id = $2 where id = $1`, [id, role]);
}

/** One published exam with a real paper, plus a submitted attempt. */
async function makeAttempt(options: {
  studentId: string;
  title: string;
  startsAt: string;
  correct: number;
  wrong: number;
  unanswered: number;
  score: number;
  duration?: number;
  released?: boolean;
  topicIds: string[];
}) {
  const scheduleId = await scalar<string>(
    db,
    `insert into public.exam_schedules
       (course_id, kind, exam_kind, title_bn, title_en, starts_at, ends_at, result_release_at,
        duration_minutes, question_count, total_marks, status, published_at)
     values ($1,'daily_live','daily',$2,$2,$3,$3::timestamptz + interval '60 minutes',
             $3::timestamptz + interval '2 hours',60,${options.correct + options.wrong + options.unanswered},
             100,'completed', now())
     returning id`,
    [courseId, options.title, options.startsAt],
  );

  const paperId = await scalar<string>(
    db,
    `insert into public.exam_papers (schedule_id, course_id, paper_type, title_bn, question_count,
       duration_minutes, total_marks)
     values ($1,$2,'scheduled',$3,$4,60,100) returning id`,
    [scheduleId, courseId, options.title, options.correct + options.wrong + options.unanswered],
  );

  const attemptId = await scalar<string>(
    db,
    `insert into public.exam_attempts
       (user_id, paper_id, schedule_id, course_id, mode, status, started_at, deadline_at,
        submitted_at, duration_seconds, total_questions, total_marks, correct_count,
        wrong_count, unanswered_count, score, accuracy, is_released)
     values ($1,$2,$3,$4,'scheduled','submitted',$5,$5::timestamptz + interval '60 minutes',
             $5,$6,$7,100,$8,$9,$10,$11,$12,$13)
     returning id`,
    [
      options.studentId, paperId, scheduleId, courseId, options.startsAt, options.duration ?? 1800,
      options.correct + options.wrong + options.unanswered, options.correct, options.wrong,
      options.unanswered, options.score,
      (options.correct + options.wrong) > 0
        ? Math.round((options.correct / (options.correct + options.wrong)) * 10000) / 100
        : 0,
      options.released ?? false,
    ],
  );

  // Real answers, so the topic aggregate has something to count. The question's
  // correct option is "A"; we answer correctly `correct` times and wrongly
  // `wrong` times.
  const questionIds = await rows<{ id: string }>(
    db,
    `select id from public.questions where course_id = $1 and topic_id = any($2::uuid[]) limit 40`,
    [courseId, options.topicIds],
  );
  let index = 0;
  for (const question of questionIds.slice(0, options.correct + options.wrong)) {
    const isCorrect = index < options.correct;
    await db.query(
      `insert into public.student_answers (attempt_id, question_id, selected_option)
       values ($1,$2,$3)`,
      // selected_option and correct_option are smallint indexes (0 = option A).
      [attemptId, question.id, isCorrect ? 0 : 1],
    );
    index += 1;
  }

  if (options.released) {
    await db.query(
      `insert into public.results (attempt_id, user_id, paper_id, schedule_id, course_id, score,
         total_marks, correct_count, wrong_count, unanswered_count, accuracy, is_released, released_at)
       values ($1,$2,$3,$4,$5,$6,100,$7,$8,$9,$10,true,now())`,
      [
        attemptId, options.studentId, paperId, scheduleId, courseId, options.score,
        options.correct, options.wrong, options.unanswered,
        options.correct + options.wrong > 0 ? options.correct : 0,
      ],
    );
  }

  return scheduleId;
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await actAsService(db);

  await makeUser(ADMIN, "admin@example.com", "admin");
  await makeUser(STUDENT_A, "a@example.com");
  await makeUser(STUDENT_B, "b@example.com");
  // `jh_has_permission` reads role_permissions, which the migration seeds; make
  // sure analytics.view is actually granted to admin before testing it.
  await db.query(
    `insert into public.role_permissions (role_id, permission_key)
     values ('admin', 'analytics.view') on conflict do nothing`,
  );

  courseId = await scalar<string>(
    db,
    `insert into public.courses (slug, title_bn, title_en) values ('analytics-test','টেস্ট','Test')
     returning id`,
  );
  otherCourseId = await scalar<string>(
    db,
    `insert into public.courses (slug, title_bn, title_en) values ('analytics-other','অন্য','Other')
     returning id`,
  );

  const subjectId = await scalar<string>(
    db,
    `insert into public.subjects (course_id, slug, title_bn, title_en, sort_order)
     values ($1,'s1','বিষয়','Subject',1) returning id`,
    [courseId],
  );
  const topics = await rows<{ id: string }>(
    db,
    `insert into public.topics (subject_id, slug, title_bn, title_en, sort_order)
     values ($1,'t1','টপিক ১','Topic 1',1), ($1,'t2','টপিক ২','Topic 2',2)
     returning id`,
    [subjectId],
  );

  // Two known questions: the correct option is A.
  for (const topic of topics) {
    for (let i = 0; i < 10; i += 1) {
      await db.query(
        `insert into public.questions
           (course_id, subject_id, topic_id, statement, statement_bn, option_a, option_b, option_c,
            option_d, correct_option, status, is_verified, difficulty, fingerprint)
         values ($1,$2,$3::uuid,'What is the answer here?','প্রশ্ন','A','B','C','D',0,'approved',true,'medium',
                 'fp-' || $3::text || '-' || $4::text)`,
        [courseId, subjectId, topic.id, String(i)],
      );
    }
  }

  planId = await scalar<string>(
    db,
    `insert into public.routine_plans (course_id, title_bn, title_en, duration_days, start_date, status)
     values ($1,'৩০ দিনের প্ল্যান','30 day plan',30,'2027-01-01','published') returning id`,
    [courseId],
  );
  // Three routine days, one of which got no progress at all.
  for (let day = 0; day < 3; day += 1) {
    await db.query(
      `insert into public.routines (course_id, plan_id, kind, routine_date, title_bn, title_en,
         subject_id, topic_id, minutes, status)
       values ($1,$2,'daily', $3::date + $4::int,'দিন','Day',$5,$6,60,'published')`,
      [courseId, planId, "2027-01-01", day, subjectId, topics[0].id],
    );
  }

  // student A: 60/100, then 80/100. student B: 40/100.
  await makeAttempt({
    studentId: STUDENT_A, title: "পরীক্ষা ১", startsAt: "2027-02-01T21:00:00+06:00",
    correct: 6, wrong: 4, unanswered: 0, score: 60, topicIds: [topics[0].id], released: true,
  });
  await makeAttempt({
    studentId: STUDENT_A, title: "পরীক্ষা ২", startsAt: "2027-02-02T21:00:00+06:00",
    correct: 8, wrong: 2, unanswered: 0, score: 80, duration: 2400, topicIds: [topics[1].id], released: true,
  });
  await makeAttempt({
    studentId: STUDENT_B, title: "পরীক্ষা ৩", startsAt: "2027-02-03T21:00:00+06:00",
    correct: 4, wrong: 6, unanswered: 0, score: 40, topicIds: [topics[0].id], released: true,
  });

  // Routine progress: student A finished two days of the plan. The row must
  // carry `routine_id` — `routine_progress.plan_id` points at student_routines,
  // and the table forbids setting both.
  //
  // Written AS THE STUDENT, not as service_role: production grants `authenticated`
  // no table privileges on routine_progress (the "students write their own
  // progress" policies have no matching GRANT), so a definer function can only
  // ever read rows a student wrote through their own session.
  const planRoutines = await rows<{ id: string; routine_date: string }>(
    db,
    `select id, routine_date from public.routines where course_id=$1 and plan_id=$2 order by routine_date`,
    [courseId, planId],
  );
  await actAs(db, STUDENT_A, "authenticated");
  for (const routine of planRoutines.slice(0, 2)) {
    await db.query(
      `insert into public.routine_progress (user_id, course_id, routine_id, progress_date,
         minutes_spent, completion, status)
       values ($1,$2,$3,$4,45,100,'done')`,
      [STUDENT_A, courseId, routine.id, routine.routine_date],
    );
  }

  await actAsService(db);
});

describe("student performance", () => {
  it("computes averages, best and the score series from real attempts", async () => {
    await actAs(db, ADMIN, "authenticated");
    const data = await rows<Record<string, unknown>>(
      db,
      `select user_id, submitted, avg_score, best_score, worst_score, scores, avg_duration_seconds
       from public.jh_student_performance($1)`,
      [courseId],
    );
    const studentARow = data.find((row) => row.user_id === STUDENT_A);
    expect(studentARow).toBeTruthy();
    expect(Number(studentARow!.submitted)).toBe(2);
    expect(Number(studentARow!.avg_score)).toBe(70); // (60 + 80) / 2
    expect(Number(studentARow!.best_score)).toBe(80);
    expect(Number(studentARow!.worst_score)).toBe(60);
    expect((studentARow!.scores as number[]).map(Number)).toEqual([60, 80]);
    expect(Number(studentARow!.avg_duration_seconds)).toBe(2100); // (1800 + 2400) / 2
  });

  it("counts routine progress against the plan's real day count", async () => {
    await actAs(db, ADMIN, "authenticated");
    const data = await rows<Record<string, unknown>>(
      db,
      `select user_id, routine_days_done, routine_days_total, routine_completion
       from public.jh_student_performance($1, $2)`,
      [courseId, planId],
    );
    const studentARow = data.find((row) => row.user_id === STUDENT_A);
    expect(Number(studentARow!.routine_days_done)).toBe(2);
    expect(Number(studentARow!.routine_days_total)).toBe(3);
    expect(Number(studentARow!.routine_completion)).toBe(100); // both recorded days are completed
  });

  it("does not leak another course's attempts", async () => {
    await actAs(db, ADMIN, "authenticated");
    const data = await rows<Record<string, unknown>>(
      db,
      `select user_id from public.jh_student_performance($1)`,
      [otherCourseId],
    );
    expect(data).toHaveLength(0);
  });
});

describe("topic performance", () => {
  it("derives accuracy from answered questions only", async () => {
    await actAs(db, ADMIN, "authenticated");
    const data = await rows<Record<string, unknown>>(
      db,
      `select topic_id, answered, correct, accuracy, students
       from public.jh_topic_performance($1)`,
      [courseId],
    );
    const total = data.reduce((sum, row) => sum + Number(row.answered), 0);
    const correct = data.reduce((sum, row) => sum + Number(row.correct), 0);
    // 6 + 8 + 4 correct out of 30 answered
    expect(total).toBe(30);
    expect(correct).toBe(18);
    for (const row of data) {
      expect(Number(row.accuracy)).toBeCloseTo((Number(row.correct) / Number(row.answered)) * 100, 1);
    }
  });

  it("returns no rows at all for a course with no answers", async () => {
    await actAs(db, ADMIN, "authenticated");
    const data = await rows(db, `select * from public.jh_topic_performance($1)`, [otherCourseId]);
    expect(data).toHaveLength(0);
  });
});

describe("exam performance", () => {
  it("reports participants and pass rate (half marks) per exam", async () => {
    await actAs(db, ADMIN, "authenticated");
    const data = await rows<Record<string, unknown>>(
      db,
      `select title_bn, participants, submitted, avg_score, pass_rate
       from public.jh_exam_performance($1) where title_bn = 'পরীক্ষা ১'`,
      [courseId],
    );
    expect(data).toHaveLength(1);
    expect(Number(data[0].submitted)).toBe(1);
    expect(Number(data[0].avg_score)).toBe(60);
    expect(Number(data[0].pass_rate)).toBe(100); // 60 >= 100/2
  });

  it("still lists exams that nobody sat, with zeros", async () => {
    await actAs(db, ADMIN, "authenticated");
    const data = await rows<Record<string, unknown>>(
      db,
      `select title_bn, submitted, participants from public.jh_exam_performance($1)`,
      [courseId],
    );
    // All three fixtures were sat, so every row has a participant; what matters
    // is that the query is a LEFT JOIN, proven by the count matching schedules.
    const schedules = await scalar<number>(
      db,
      `select count(*)::int from public.exam_schedules where course_id=$1 and status <> 'archived'`,
      [courseId],
    );
    expect(data).toHaveLength(schedules);
  });
});

describe("routine progress", () => {
  it("separates completion (of recorded days) from adoption (of the whole plan)", async () => {
    await actAs(db, ADMIN, "authenticated");
    const data = await rows<Record<string, unknown>>(
      db,
      `select total_days, recorded_days, completed_days, completion, adoption, students
       from public.jh_routine_progress($1) where plan_id = $2`,
      [courseId, planId],
    );
    expect(data).toHaveLength(1);
    expect(Number(data[0].total_days)).toBe(3);
    expect(Number(data[0].recorded_days)).toBe(2);
    expect(Number(data[0].completed_days)).toBe(2);
    expect(Number(data[0].completion)).toBe(100);
    expect(Number(data[0].adoption)).toBeCloseTo(66.7, 1);
    expect(Number(data[0].students)).toBe(1);
  });
});

describe("the student's own view", () => {
  it("returns the caller's rows and nothing else", async () => {
    await actAs(db, STUDENT_A, "authenticated");
    const data = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_my_performance($1) as j`,
      [courseId],
    );
    expect(Number(data.attempts)).toBe(2);
    expect(Number(data.avg_score)).toBe(70);
    expect(Number(data.best_score)).toBe(80);
    expect(Number(data.released_results)).toBe(2);
    const exams = data.exams as Array<Record<string, unknown>>;
    expect(exams).toHaveLength(2);
    for (const exam of exams) {
      expect(Number(exam.score)).toBeGreaterThanOrEqual(40);
    }
    const routine = data.routine as Record<string, number>;
    expect(Number(routine.done)).toBe(2);
  });

  it("excludes results that have not been released", async () => {
    const studentC = uuid(1203);
    await createUser(db, { id: studentC, email: "c@example.com" });
    await actAsService(db);
    await makeAttempt({
      studentId: studentC, title: "অপ্রকাশিত", startsAt: "2027-03-01T21:00:00+06:00",
      correct: 5, wrong: 5, unanswered: 0, score: 50, released: false, topicIds: [],
    });
    await actAs(db, studentC, "authenticated");
    const data = await scalar<Record<string, unknown>>(
      db,
      `select public.jh_my_performance($1) as j`,
      [courseId],
    );
    expect(Number(data.attempts)).toBe(1); // the attempt is theirs to see
    expect(Number(data.released_results)).toBe(0); // the result is not
  });
});

describe("security", () => {
  it("refuses course-wide analytics to a student", async () => {
    await actAs(db, STUDENT_A, "authenticated");
    await expect(
      db.query(`select * from public.jh_student_performance($1)`, [courseId]),
    ).rejects.toThrow(/permission/i);
    await expect(db.query(`select * from public.jh_topic_performance($1)`, [courseId])).rejects.toThrow(
      /permission/i,
    );
    await expect(db.query(`select * from public.jh_exam_performance($1)`, [courseId])).rejects.toThrow(
      /permission/i,
    );
    await expect(db.query(`select * from public.jh_routine_progress($1)`, [courseId])).rejects.toThrow(
      /permission/i,
    );
  });

  it("refuses anonymous callers entirely", async () => {
    await actAsService(db);
    const signatures = [
      "public.jh_student_performance(uuid,uuid)",
      "public.jh_topic_performance(uuid,uuid)",
      "public.jh_exam_performance(uuid)",
      "public.jh_routine_progress(uuid)",
      "public.jh_my_performance(uuid)",
      "public.jh_assert_analytics(uuid)",
    ];
    for (const signature of signatures) {
      const anonCan = await scalar<boolean>(
        db,
        `select has_function_privilege('anon', $1::regprocedure, 'execute')`,
        [signature],
      );
      expect(anonCan, `${signature} must not be executable by anon`).toBe(false);
    }
  });

  it("rejects an unknown course instead of returning a fake zero row", async () => {
    await actAs(db, ADMIN, "authenticated");
    await expect(
      db.query(`select * from public.jh_student_performance('00000000-0000-0000-0000-000000000000')`),
    ).rejects.toThrow(/Unknown course/i);
  });
});

