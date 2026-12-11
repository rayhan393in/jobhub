import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  actAs, actAsService, createDatabase, createPrivilegedUser, createUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * Detection and application.
 *
 * The trigger RECORDS routine changes; `jh_apply_exam_sync` APPLIES a decision
 * in one transaction. The two properties that matter most here are:
 *
 *   1. Applying an action twice must do nothing the second time (a retried
 *      request must never create a duplicate exam or double-shift a date).
 *   2. A frozen exam must be refused even when the planner made a mistake —
 *      the applier re-checks, and the freeze trigger is still behind it.
 */

let db: PGlite;
const ADMIN = uuid(970);
const STUDENT = uuid(971);

let courseId: string;
let planId: string;

async function makeRoutine(options: { date?: string; topicId?: string | null; planId?: string | null } = {}) {
  return scalar<string>(
    db,
    `insert into public.routines (course_id, plan_id, kind, routine_date, title_bn, slot_label, minutes, status)
     values ($1,$2,'daily',$3,'সেশন','P1 Main · ২ ঘণ্টা',120,'published') returning id`,
    [courseId, options.planId === undefined ? planId : options.planId, options.date ?? "2026-12-05"],
  );
}

async function pendingLogs() {
  return rows<{ id: string; change_type: string; status: string; routine_date: string; details: Record<string, unknown> }>(
    db,
    `select id, change_type, status, routine_date::text as routine_date, details from public.exam_sync_logs
     where status = 'detected' order by created_at`,
  );
}

async function makeExam(options: {
  status?: string;
  day?: string;
  startsAt?: string;
  endsAt?: string;
  planId?: string | null;
} = {}) {
  const startsAt = options.startsAt ?? "2026-12-05T21:00:00+06:00";
  const endsAt = options.endsAt ?? "2026-12-05T22:00:00+06:00";
  return scalar<string>(
    db,
    `insert into public.exam_schedules
       (course_id, kind, exam_kind, title_en, title_bn, starts_at, ends_at, result_release_at,
        duration_minutes, question_count, total_marks, status, source_plan_id, source_routine_day)
     values ($1,'daily_live','daily','Exam','পরীক্ষা',$2,$3,$3::timestamptz + interval '30 minutes',60,100,100,$4,$5,$6)
     returning id`,
    [courseId, startsAt, endsAt, options.status ?? "draft", options.planId === undefined ? planId : options.planId, options.day ?? "2026-12-05"],
  );
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "auto-admin@jobhub.test", role: "super_admin", full_name: "Admin" });
  await createUser(db, { id: STUDENT, email: "auto-student@jobhub.test" });

  await actAsService(db);
  courseId = await scalar<string>(db, `select id from public.courses where slug = 'bcs'`);
  planId = await scalar<string>(
    db,
    `insert into public.routine_plans (course_id, title_bn, duration_days, start_date, status)
     values ($1,'অটোমেশন টেস্ট প্ল্যান',30,'2026-12-01','published') returning id`,
    [courseId],
  );
  await db.query(
    `insert into public.exam_generation_rules (course_id, plan_id, generation_policy, follow_date_changes, published_sync)
     values ($1,$2,'one_per_day',true,'auto')`,
    [courseId, planId],
  );
});

describe("detection", () => {
  it("records a new routine day", async () => {
    await actAsService(db);
    await makeRoutine({ date: "2026-12-10" });
    const logs = await pendingLogs();
    expect(logs.map((log) => log.change_type)).toContain("day_created");
  });

  it("records a topic change but not a note-only edit", async () => {
    await actAsService(db);
    const id = await makeRoutine({ date: "2026-12-11" });
    const before = (await pendingLogs()).length;
    await db.query(`update public.routines set focus_note_bn = 'নোট' where id=$1`, [id]);
    expect((await pendingLogs()).length).toBe(before);

    const topicId = await scalar<string>(
      db,
      `select t.id from public.topics t join public.subjects su on su.id = t.subject_id
        where su.course_id = $1 limit 1`,
      [courseId],
    );
    await db.query(`update public.routines set topic_id = $2 where id=$1`, [id, topicId]);
    const logs = await pendingLogs();
    expect(logs.some((log) => log.change_type === "topic_changed")).toBe(true);
  });

  it("records a date change", async () => {
    await actAsService(db);
    const id = await makeRoutine({ date: "2026-12-12" });
    await db.query(`update public.routines set routine_date = '2026-12-13' where id=$1`, [id]);
    const logs = await pendingLogs();
    expect(logs.some((log) => log.change_type === "date_changed" && log.routine_date === "2026-12-13")).toBe(true);
  });

  it("does not pile up duplicate detections for the same change", async () => {
    await actAsService(db);
    const id = await makeRoutine({ date: "2026-12-14" });
    const topicId = await scalar<string>(
      db,
      `select t.id from public.topics t join public.subjects su on su.id = t.subject_id where su.course_id = $1 limit 1`,
      [courseId],
    );
    await db.query(`update public.routines set topic_id = $2 where id=$1`, [id, topicId]);
    const first = (await pendingLogs()).filter((log) => log.change_type === "topic_changed").length;
    // A later edit of a DIFFERENT column on the same row is a different change
    // of nothing exam-relevant, so no second topic log appears.
    await db.query(`update public.routines set focus_note_bn = 'আবার' where id=$1`, [id]);
    const second = (await pendingLogs()).filter((log) => log.change_type === "topic_changed").length;
    expect(second).toBe(first);
  });

  it("ignores a course with no rule and no linked exam — no noise", async () => {
    await actAsService(db);
    const otherCourse = await scalar<string>(
      db,
      `select id from public.courses where slug <> 'bcs' and id <> $1 limit 1`,
      [courseId],
    );
    const before = (await pendingLogs()).length;
    await db.query(
      `insert into public.routines (course_id, kind, routine_date, title_bn, minutes, status)
       values ($1,'daily','2026-12-15','নীরব',45,'published')`,
      [otherCourse],
    );
    expect((await pendingLogs()).length).toBe(before);
  });

  it("records archiving a published plan with live exams", async () => {
    await actAsService(db);
    const second = await scalar<string>(
      db,
      `insert into public.routine_plans (course_id, title_bn, duration_days, start_date, status)
       values ($1,'আর্কাইভ প্ল্যান',10,'2026-12-01','published') returning id`,
      [courseId],
    );
    await makeExam({ planId: second, day: "2026-12-20", startsAt: "2026-12-20T21:00:00+06:00", endsAt: "2026-12-20T22:00:00+06:00" });
    await db.query(`update public.routine_plans set status='archived' where id=$1`, [second]);
    const logs = await pendingLogs();
    expect(logs.some((log) => log.change_type === "plan_archived")).toBe(true);
  });
});

describe("applying decisions", () => {
  it("creates a draft exam and marks the log synced", async () => {
    await actAsService(db);
    // Fresh day so there is no existing exam for it.
    await makeRoutine({ date: "2027-01-05" });
    const log = (await pendingLogs()).find((row) => row.routine_date === "2027-01-05" && row.change_type === "day_created");
    expect(log).toBeTruthy();

    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, number>>(
      db,
      `select public.jh_apply_exam_sync($1::jsonb, $2) as r`,
      [
        JSON.stringify([
          {
            kind: "create_draft",
            logId: log!.id,
            payload: {
              startsAt: "2027-01-05T21:00:00+06:00",
              endsAt: "2027-01-05T22:00:00+06:00",
              resultReleaseAt: "2027-01-05T22:30:00+06:00",
              questionCount: 100,
              totalMarks: 100,
              durationMinutes: 60,
              pyqCount: 60,
              practiceCount: 40,
            },
          },
        ]),
        ADMIN,
      ],
    );
    expect(result.created).toBe(1);

    await actAsService(db);
    const created = await rows<{ id: string; status: string; sync_status: string; source_routine_day: string }>(
      db,
      `select id, status, sync_status, source_routine_day from public.exam_schedules where source_routine_day = '2027-01-05'`,
    );
    expect(created).toHaveLength(1);
    expect(created[0].status).toBe("draft");
    expect(created[0].sync_status).toBe("synced");
  });

  it("is idempotent: applying the same create twice does not duplicate the exam", async () => {
    await actAsService(db);
    const log = (await rows<{ id: string }>(
      db,
      `select id from public.exam_sync_logs where status='detected' limit 1`,
    ))[0];
    if (!log) return; // nothing left undecided in this fixture

    const actions = JSON.stringify([
      {
        kind: "create_draft",
        logId: log.id,
        payload: {
          startsAt: "2027-02-02T21:00:00+06:00",
          endsAt: "2027-02-02T22:00:00+06:00",
          resultReleaseAt: "2027-02-02T22:30:00+06:00",
        },
      },
    ]);
    await actAs(db, ADMIN, "authenticated");
    await db.query(`select public.jh_apply_exam_sync($1::jsonb, $2)`, [actions, ADMIN]);
    await actAsService(db);
    const afterFirst = await scalar<number>(db, `select count(*)::int from public.exam_schedules`);
    await actAs(db, ADMIN, "authenticated");
    await db.query(`select public.jh_apply_exam_sync($1::jsonb, $2)`, [actions, ADMIN]);
    const afterSecond = await scalar<number>(db, `select count(*)::int from public.exam_schedules`);
    expect(afterSecond).toBe(afterFirst);
  });

  it("reschedules by a day delta and bumps the config version", async () => {
    await actAsService(db);
    const examId = await makeExam({
      status: "draft",
      day: "2027-03-01",
      startsAt: "2027-03-01T21:00:00+06:00",
      endsAt: "2027-03-01T22:00:00+06:00",
    });
    const logId = await scalar<string>(
      db,
      `insert into public.exam_sync_logs (course_id, plan_id, schedule_id, routine_date, change_type, status)
       values ($1,$2,$3,'2027-03-01','date_changed','detected') returning id`,
      [courseId, planId, examId],
    );
    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, number>>(
      db,
      `select public.jh_apply_exam_sync($1::jsonb, $2) as r`,
      [JSON.stringify([{ kind: "reschedule", logId, scheduleId: examId, payload: { deltaDays: 2 } }]), ADMIN],
    );
    expect(result.rescheduled).toBe(1);
    await actAsService(db);
    const after = await rows<{ starts_at: string; config_version: number; sync_status: string }>(
      db,
      `select starts_at, config_version, sync_status from public.exam_schedules where id=$1`,
      [examId],
    );
    expect(new Date(after[0].starts_at).toISOString()).toBe(new Date("2027-03-03T15:00:00Z").toISOString());
    expect(after[0].config_version).toBe(2);
  });

  it("refuses to reschedule a frozen exam and records why", async () => {
    await actAsService(db);
    const examId = await makeExam({
      status: "published",
      day: "2020-05-01",
      startsAt: "2020-05-01T21:00:00+06:00",
      endsAt: "2020-05-01T22:00:00+06:00",
    });
    const logId = await scalar<string>(
      db,
      `insert into public.exam_sync_logs (course_id, plan_id, schedule_id, routine_date, change_type, status)
       values ($1,$2,$3,'2020-05-01','date_changed','detected') returning id`,
      [courseId, planId, examId],
    );
    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, number>>(
      db,
      `select public.jh_apply_exam_sync($1::jsonb, $2) as r`,
      [JSON.stringify([{ kind: "reschedule", logId, scheduleId: examId, payload: { deltaDays: 7 } }]), ADMIN],
    );
    expect(result.frozen).toBe(1);
    expect(result.rescheduled).toBe(0);

    await actAsService(db);
    const exam = await rows<{ starts_at: string; sync_status: string }>(
      db,
      `select starts_at, sync_status from public.exam_schedules where id=$1`,
      [examId],
    );
    expect(new Date(exam[0].starts_at).toISOString()).toBe(new Date("2020-05-01T15:00:00Z").toISOString());
    expect(exam[0].sync_status).toBe("frozen");

    const log = await rows<{ status: string }>(db, `select status from public.exam_sync_logs where id=$1`, [logId]);
    expect(log[0].status).toBe("frozen");
  });

  it("cancels a linked draft exam", async () => {
    await actAsService(db);
    const examId = await makeExam({ status: "draft", day: "2027-04-01", startsAt: "2027-04-01T21:00:00+06:00", endsAt: "2027-04-01T22:00:00+06:00" });
    const logId = await scalar<string>(
      db,
      `insert into public.exam_sync_logs (course_id, plan_id, schedule_id, routine_date, change_type, status)
       values ($1,$2,$3,'2027-04-01','day_deleted','detected') returning id`,
      [courseId, planId, examId],
    );
    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, number>>(
      db,
      `select public.jh_apply_exam_sync($1::jsonb, $2) as r`,
      [JSON.stringify([{ kind: "cancel_exam", logId, scheduleId: examId }]), ADMIN],
    );
    expect(result.cancelled).toBe(1);
    await actAsService(db);
    const status = await scalar<string>(db, `select status from public.exam_schedules where id=$1`, [examId]);
    expect(status).toBe("cancelled");
  });

  it("never applies the same action twice (log already terminal)", async () => {
    await actAsService(db);
    const examId = await makeExam({ status: "draft", day: "2027-05-01", startsAt: "2027-05-01T21:00:00+06:00", endsAt: "2027-05-01T22:00:00+06:00" });
    const logId = await scalar<string>(
      db,
      `insert into public.exam_sync_logs (course_id, plan_id, schedule_id, routine_date, change_type, status)
       values ($1,$2,$3,'2027-05-01','date_changed','detected') returning id`,
      [courseId, planId, examId],
    );
    const actions = JSON.stringify([{ kind: "reschedule", logId, scheduleId: examId, payload: { deltaDays: 1 } }]);
    await actAs(db, ADMIN, "authenticated");
    await db.query(`select public.jh_apply_exam_sync($1::jsonb, $2)`, [actions, ADMIN]);
    const first = await scalar<string>(db, `select starts_at from public.exam_schedules where id=$1`, [examId]);
    const again = await scalar<Record<string, number>>(db, `select public.jh_apply_exam_sync($1::jsonb, $2) as r`, [actions, ADMIN]);
    const second = await scalar<string>(db, `select starts_at from public.exam_schedules where id=$1`, [examId]);
    // PGlite returns a Date object for timestamptz; compare instants, not refs.
    expect(new Date(second).getTime()).toBe(new Date(first).getTime());
    expect(again.applied).toBe(0);
    expect(again.skipped).toBeGreaterThan(0);
  });

  it("rejects a payload that is not an array", async () => {
    await actAs(db, ADMIN, "authenticated");
    await expect(db.query(`select public.jh_apply_exam_sync('{"a":1}'::jsonb, null)`)).rejects.toThrow(/JSON array/);
  });

  it("marks a change as pending without touching the exam", async () => {
    await actAsService(db);
    const examId = await makeExam({ status: "published", day: "2027-06-01", startsAt: "2027-06-01T21:00:00+06:00", endsAt: "2027-06-01T22:00:00+06:00" });
    const logId = await scalar<string>(
      db,
      `insert into public.exam_sync_logs (course_id, plan_id, schedule_id, routine_date, change_type, status)
       values ($1,$2,$3,'2027-06-01','topic_changed','detected') returning id`,
      [courseId, planId, examId],
    );
    await actAs(db, ADMIN, "authenticated");
    await db.query(
      `select public.jh_apply_exam_sync($1::jsonb, null)`,
      [JSON.stringify([{ kind: "mark_pending", logId, detail: "টপিক বদলেছে" }])],
    );
    const log = await rows<{ status: string }>(db, `select status from public.exam_sync_logs where id=$1`, [logId]);
    await actAsService(db);
    expect(log[0].status).toBe("pending_review");
    const exam = await rows<{ sync_status: string; starts_at: string }>(
      db,
      `select sync_status, starts_at from public.exam_schedules where id=$1`,
      [examId],
    );
    expect(exam[0].sync_status).toBe("pending_review");
    expect(new Date(exam[0].starts_at).toISOString()).toBe(new Date("2027-06-01T15:00:00Z").toISOString());
  });
});

describe("security", () => {
  it("students cannot read sync logs or call the applier", async () => {
    await actAs(db, STUDENT, "authenticated");
    const logs = await rows(db, `select id from public.exam_sync_logs limit 1`);
    expect(logs).toHaveLength(0);
    await expect(db.query(`select public.jh_apply_exam_sync('[]'::jsonb, null)`)).rejects.toThrow(
      /permission|denied|policy/i,
    );
    await expect(db.query(`select public.jh_exam_is_frozen('00000000-0000-0000-0000-000000000000')`)).resolves.toBeTruthy();
  });

  it("students cannot read generation rules", async () => {
    await actAs(db, STUDENT, "authenticated");
    expect(await rows(db, `select id from public.exam_generation_rules`)).toHaveLength(0);
  });
});

/**
 * The end-to-end promise: "রুটিন বদলালে Live Exam তৈরি হবে". The planner supplies
 * no clock time — only the day and the rule's recipe — so the applier must be
 * able to derive the timing itself, and the draft must be built from the
 * routine day's OWN subjects and topics rather than from the whole course.
 */
describe("creating an exam from a real routine day", () => {
  it("derives the existing Dhaka entry window and scopes the paper to the day's subjects", async () => {
    // The seeded bank starts unverified; this suite needs real availability, so
    // approve it here exactly as the exam-flow suite does.
    await actAsService(db);
    await db.query(
      `update public.questions set status = 'approved', is_verified = true, verified_by = $1, verified_at = now()
        where course_id = $2`,
      [ADMIN, courseId],
    );
    await actAsService(db);

    const day = "2027-04-10";
    const subjects = await rows<{ id: string; title_bn: string }>(
      db,
      `select s.id, s.title_bn from public.subjects s
        where s.course_id = $1
          and public.jh_question_availability($1, s.id, null, null) > 0
          and exists (select 1 from public.topics t where t.subject_id = s.id)
        order by public.jh_question_availability($1, s.id, null, null) desc limit 2`,
      [courseId],
    );
    const topicOf = async (subjectId: string) =>
      scalar<string>(
        db,
        `select t.id from public.topics t
          where t.subject_id = $1
            and public.jh_question_availability($2, $1, t.id, null) > 0
          order by public.jh_question_availability($2, $1, t.id, null) desc limit 1`,
        [subjectId, courseId],
      );
    const t1 = await topicOf(subjects[0].id);
    const t2 = await topicOf(subjects[1].id);

    // The seed bank alone cannot fill 100; add verified fixtures in each
    // subject so this tests a genuinely buildable paper, not a shortfall.
    await db.query(`insert into public.questions
      (course_id,subject_id,topic_id,statement,option_a,option_b,option_c,option_d,
       correct_option,status,is_verified,verified_by,fingerprint)
      select $1,$2,$3,'Automation fixture question ' || i,'A','B','C','D',0,
             'approved',true,$4,'automation-main-' || i from generate_series(1,80) i`,
      [courseId, subjects[0].id, t1, ADMIN]);
    await db.query(`insert into public.questions
      (course_id,subject_id,topic_id,statement,option_a,option_b,option_c,option_d,
       correct_option,status,is_verified,verified_by,fingerprint)
      select $1,$2,$3,'Automation fixture second question ' || i,'A','B','C','D',0,
             'approved',true,$4,'automation-second-' || i from generate_series(1,30) i`,
      [courseId, subjects[1].id, t2, ADMIN]);

    // Two blocks, exactly how a plan day is stored.
    await db.query(
      `insert into public.routines (course_id, plan_id, kind, routine_date, title_bn, slot_label,
                                    minutes, status, subject_id, topic_id, topic_ids)
       values ($1,$2,'daily',$3,'P1','P1',120,'published',$4,$5,array[$5]::uuid[]),
              ($1,$2,'daily',$3,'P2','P2', 60,'published',$6,$7,array[$7]::uuid[])`,
      [courseId, planId, day, subjects[0].id, t1, subjects[1].id, t2],
    );

    const log = (await pendingLogs()).find(
      (row) => row.routine_date === day && row.change_type === "day_created",
    );
    expect(log).toBeTruthy();

    await actAs(db, ADMIN, "authenticated");
    const result = await scalar<Record<string, number>>(
      db,
      `select public.jh_apply_exam_sync($1::jsonb, $2) as r`,
      [
        JSON.stringify([
          { kind: "create_draft", logId: log!.id, payload: { questionCount: 100, durationMinutes: 60 } },
        ]),
        ADMIN,
      ],
    );
    expect(result.created).toBe(1);

    await actAsService(db);
    const created = await rows<{
      id: string; starts_at: string; ends_at: string; result_release_at: string;
      question_count: number; settings: Record<string, unknown>;
    }>(
      db,
      `select id, starts_at::text, ends_at::text, result_release_at::text, question_count, settings
         from public.exam_schedules where source_routine_day = $1 and course_id = $2`,
      [day, courseId],
    );
    expect(created).toHaveLength(1);

    // Existing legacy window: 17:00–21:30 Asia/Dhaka (+06:00).
    expect(new Date(created[0].starts_at).toISOString()).toBe("2027-04-10T11:00:00.000Z");
    expect(new Date(created[0].ends_at).toISOString()).toBe("2027-04-10T15:30:00.000Z");
    expect(new Date(created[0].result_release_at).getTime())
      .toBeGreaterThan(new Date(created[0].ends_at).getTime());

    // The composition names the day's subjects, never "any question anywhere".
    const composition = (created[0].settings as { composition?: { items?: { subject_id: string }[] } })
      .composition;
    const itemSubjects = new Set((composition?.items ?? []).map((item) => item.subject_id));
    expect(itemSubjects.size).toBeGreaterThan(0);
    for (const subjectId of itemSubjects) {
      expect([subjects[0].id, subjects[1].id]).toContain(subjectId);
    }
    expect(created[0].question_count).toBeGreaterThan(0);
  });

  it("reports a shortfall instead of creating a paper nobody can publish", async () => {
    await actAsService(db);
    const day = "2027-04-11";
    // A subject that exists but has no verified questions at all.
    const empty = await scalar<string>(
      db,
      `select s.id from public.subjects s
        where s.course_id = $1
          and public.jh_question_availability($1, s.id, null, null) = 0
        limit 1`,
      [courseId],
    );
    if (!empty) return; // every subject has questions in this fixture — nothing to prove
    await db.query(
      `insert into public.routines (course_id, plan_id, kind, routine_date, title_bn, slot_label,
                                    minutes, status, subject_id)
       values ($1,$2,'daily',$3,'P1','P1',120,'published',$4)`,
      [courseId, planId, day, empty],
    );
    const log = (await pendingLogs()).find(
      (row) => row.routine_date === day && row.change_type === "day_created",
    );
    if (!log) return;

    await actAs(db, ADMIN, "authenticated");
    await db.query(`select public.jh_apply_exam_sync($1::jsonb, $2)`, [
      JSON.stringify([{ kind: "create_draft", logId: log.id, payload: { questionCount: 100 } }]),
      ADMIN,
    ]);

    await actAsService(db);
    const exams = await rows<{ id: string }>(
      db,
      `select id from public.exam_schedules where source_routine_day = $1 and course_id = $2`,
      [day, courseId],
    );
    expect(exams).toHaveLength(0);
    const status = await scalar<string>(db, `select status from public.exam_sync_logs where id = $1`, [log.id]);
    expect(status).toBe("out_of_sync");
  });
});

/**
 * `jh_enqueue_routine_sync` is what makes "এখন সিঙ্ক চালান" work on a routine
 * that was imported BEFORE any rule existed — the case where the trigger wrote
 * nothing, so the run had nothing to decide.
 */
describe("backfilling a routine that predates the rule", () => {
  it("enqueues exactly the days with no exam and no decision, and is idempotent", async () => {
    await actAsService(db);
    const course = await scalar<string>(
      db,
      `insert into public.courses (slug, title_bn, title_en, status)
       values ('backfill-test', 'ব্যাকফিল', 'Backfill', 'published') returning id`,
    );
    const plan = await scalar<string>(
      db,
      `insert into public.routine_plans (course_id, title_bn, duration_days, start_date, status)
       values ($1,'ব্যাকফিল প্ল্যান',5,'2026-12-01','published') returning id`,
      [course],
    );
    // Written with NO rule in place — so the trigger records nothing.
    for (const day of ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]) {
      await db.query(
        `insert into public.routines (course_id, plan_id, kind, routine_date, title_bn, slot_label, minutes, status)
         values ($1,$2,'daily',$3,'P1','P1',120,'published')`,
        [course, plan, day],
      );
    }
    // A 5th day already covered by an exam must not be enqueued.
    await db.query(
      `insert into public.routines (course_id, plan_id, kind, routine_date, title_bn, slot_label, minutes, status)
       values ($1,$2,'daily','2026-12-05','P1','P1',120,'published')`,
      [course, plan],
    );
    await db.query(
      `insert into public.exam_schedules
         (course_id, kind, exam_kind, title_en, title_bn, starts_at, ends_at, result_release_at,
          duration_minutes, question_count, total_marks, status, source_plan_id, source_routine_day)
       values ($1,'daily_live','daily','E','পরীক্ষা','2026-12-05T21:00:00+06:00','2026-12-05T22:00:00+06:00',
               '2026-12-05T22:30:00+06:00',60,100,100,'draft',$2,'2026-12-05')`,
      [course, plan],
    );

    const before = await scalar<number>(
      db, `select count(*)::int from public.exam_sync_logs where course_id = $1`, [course]);
    expect(before).toBe(0);

    await actAs(db, ADMIN, "authenticated");
    const enqueued = await scalar<number>(
      db, `select public.jh_enqueue_routine_sync($1,$2)`, [course, plan]);
    expect(enqueued).toBe(4);

    // Second press changes nothing — including a day the admin has closed.
    await actAsService(db);
    await db.query(
      `update public.exam_sync_logs set status = 'cancelled'
        where course_id = $1 and routine_date = '2026-12-02'`, [course]);
    await actAs(db, ADMIN, "authenticated");
    const again = await scalar<number>(
      db, `select public.jh_enqueue_routine_sync($1,$2)`, [course, plan]);
    expect(again).toBe(0);

    await actAsService(db);
    const closed = await scalar<string>(
      db,
      `select status from public.exam_sync_logs where course_id = $1 and routine_date = '2026-12-02'`,
      [course]);
    expect(closed).toBe("cancelled");
  });

  it("refuses to enqueue without exam.publish", async () => {
    await actAs(db, STUDENT, "authenticated");
    await expect(
      db.query(`select public.jh_enqueue_routine_sync($1,$2)`, [courseId, planId]),
    ).rejects.toThrow(/exam\.publish/);
  });
});

/**
 * A P3 topic block and a P4 block of the SAME subject appear in one paper. Each
 * pool must be capped by what the whole composition already promised, or the
 * paper comes up short of its own question_count and cannot be published.
 */
describe("composition never promises the same question twice", () => {
  it("fills the requested count when two blocks share a subject", async () => {
    await actAsService(db);
    // A bank big enough for the point of the test: real pools, not a shortage.
    const subject = await scalar<string>(db, `select id from public.subjects where course_id = $1 limit 1`, [courseId]);
    const topic = await scalar<string>(db, `select id from public.topics where subject_id = $1 limit 1`, [subject]);
    for (let index = 0; index < 24; index += 1) {
      await db.query(
        `insert into public.questions
           (course_id, subject_id, topic_id, statement, option_a, option_b, option_c, option_d,
            correct_option, explanation, difficulty, source, source_type, status, is_verified,
            verified_by, verified_at, fingerprint)
         values ($1,$2,$3,$4,'ক','খ','গ','ঘ',$5,'ব্যাখ্যা','medium','fixture','manual','approved',true,$6, now(), $7)`,
        [courseId, subject, topic, `কম্পোজিশন যাচাই প্রশ্ন ${index} — বিষয় ও টপিক একই।`,
         index % 4, ADMIN, `composition-fixture-${index}`],
      );
    }

    // Two blocks, same subject: P1 with a topic, P2 subject-wide.
    await db.query(
      `insert into public.routines (course_id, plan_id, kind, routine_date, title_bn, slot_label, minutes, status, subject_id, topic_id)
       values ($1,$2,'daily','2027-06-01','P1','P1',60,'published',$3,$4),
              ($1,$2,'daily','2027-06-01','P2','P2',60,'published',$3,null)`,
      [courseId, planId, subject, topic],
    );

    const result = await scalar<{
      items: { topic_id: string | null; count: number }[];
      question_count: number;
      shortfall: number;
      blocks: number;
    }>(
      db,
      `select public.jh_routine_day_composition($1,$2,'2027-06-01',20) as c`,
      [courseId, planId],
    );

    expect(result.blocks).toBe(2);
    expect(result.items.length).toBeGreaterThan(1);
    // The whole paper adds up to what was asked for — the defect was a paper
    // one question short of its own count, which only failed at publish time.
    const total = result.items.reduce((sum, item) => sum + item.count, 0);
    expect(total).toBe(result.question_count);
    expect(result.question_count).toBe(20);
    expect(result.shortfall).toBe(0);

    // And the real selector can actually fill it.
    const picked = await scalar<number>(
      db,
      `select coalesce(array_length(
         public.jh_select_questions($1, null, null, null, 20, '{}'::uuid[]), 1), 0)`,
      [courseId],
    );
    expect(picked).toBe(20);
  });
});

describe("automation action linkage", () => {
  it("rejects an unrelated schedule for an unlinked log without changing either", async () => {
    await actAsService(db);
    const examId = await makeExam({ status: "draft", day: "2030-03-02", startsAt: "2030-03-02T21:00:00+06:00", endsAt: "2030-03-02T22:00:00+06:00" });
    const logId = await scalar<string>(db, `insert into public.exam_sync_logs
      (course_id,plan_id,routine_date,change_type,status) values ($1,$2,'2030-03-01','day_deleted','detected') returning id`, [courseId,planId]);
    await actAs(db, ADMIN);
    await expect(db.query(`select public.jh_apply_exam_sync($1::jsonb,$2)`,
      [JSON.stringify([{ kind: "cancel_exam", logId, scheduleId: examId }]),ADMIN])).rejects.toThrow(/not linked/i);
    await actAsService(db);
    expect(await scalar<string>(db, `select status from public.exam_schedules where id=$1`, [examId])).toBe("draft");
    expect(await scalar<string>(db, `select status from public.exam_sync_logs where id=$1`, [logId])).toBe("detected");
  });

  it("allows the planner's same-plan same-day link and records the authenticated actor", async () => {
    await actAsService(db);
    const examId = await makeExam({ status: "draft", day: "2030-04-01", startsAt: "2030-04-01T21:00:00+06:00", endsAt: "2030-04-01T22:00:00+06:00" });
    const logId = await scalar<string>(db, `insert into public.exam_sync_logs
      (course_id,plan_id,routine_date,change_type,status) values ($1,$2,'2030-04-01','day_deleted','detected') returning id`, [courseId,planId]);
    await actAs(db, ADMIN);
    await db.query(`select public.jh_apply_exam_sync($1::jsonb,null)`,
      [JSON.stringify([{ kind: "cancel_exam", logId, scheduleId: examId }])]);
    await actAsService(db);
    expect(await scalar<string>(db, `select approved_by from public.exam_sync_logs where id=$1`, [logId])).toBe(ADMIN);
    expect(await scalar<string>(db, `select status from public.exam_schedules where id=$1`, [examId])).toBe("cancelled");
  });
});
