import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  actAs, actAsService, createDatabase, createPrivilegedUser, createUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * The immutability guarantee.
 *
 * "Routine changes must never modify started exams, completed exams, submitted
 *  attempts, historical question snapshots or published results."
 *
 * That promise lives in a database trigger, so it holds even if a future route
 * handler has a bug. These tests attack the trigger the way a bug would.
 */

let db: PGlite;
let slot = 0;
/** Each fixture gets its own hour so the (course, kind, starts_at) index never
 *  makes one test fail for another test's reasons. */
function uniqueWindow(): { startsAt: string; endsAt: string } {
  slot += 1;
  const day = String(10 + (slot % 18)).padStart(2, "0");
  const hour = String(9 + Math.floor(slot / 18) % 12).padStart(2, "0");
  return { startsAt: `2027-06-${day}T${hour}:00:00+06:00`, endsAt: `2027-06-${day}T${hour}:45:00+06:00` };
}
const ADMIN = uuid(960);
const STUDENT = uuid(961);

let courseId: string;
let otherCourseId: string;
let subjectId: string;
let topicId: string;

async function makeSchedule(options: {
  status?: string;
  startsAt?: string;
  endsAt?: string;
  courseId?: string;
  kind?: string;
  sourcePlanId?: string | null;
} = {}) {
  const window = uniqueWindow();
  return scalar<string>(
    db,
    `insert into public.exam_schedules
       (course_id, kind, exam_kind, title_en, title_bn, starts_at, ends_at, result_release_at,
        duration_minutes, question_count, total_marks, status, source_plan_id, source_routine_day)
     values ($1,$2,'daily','Exam','পরীক্ষা',$3,$4, $4::timestamptz + interval '30 minutes',60,100,100,$5,$6,'2026-12-05')
     returning id`,
    [
      options.courseId ?? courseId,
      options.kind ?? "daily_live",
      options.startsAt ?? window.startsAt,
      options.endsAt ?? window.endsAt,
      options.status ?? "draft",
      options.sourcePlanId ?? null,
    ],
  );
}

async function makeAttempt(scheduleId: string, status = "submitted") {
  const paperId = await scalar<string>(
    db,
    `insert into public.exam_papers
       (schedule_id, course_id, paper_type, question_count, duration_minutes, total_marks)
     values ($1,$2,'scheduled',1,60,1) returning id`,
    [scheduleId, courseId],
  );
  return scalar<string>(
    db,
    `insert into public.exam_attempts
       (user_id, paper_id, schedule_id, course_id, status, deadline_at, total_questions, total_marks)
     values ($1,$2,$3,$4,$5, now() + interval '1 hour', 1, 1) returning id`,
    [STUDENT, paperId, scheduleId, courseId, status],
  );
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "exam-admin@jobhub.test", role: "super_admin", full_name: "Admin" });
  await createUser(db, { id: STUDENT, email: "exam-student@jobhub.test" });

  await actAsService(db);
  courseId = await scalar<string>(db, `select id from public.courses where slug = 'bcs'`);
  otherCourseId = await scalar<string>(
    db,
    `select id from public.courses where slug <> 'bcs' order by sort_order limit 1`,
  );
  subjectId = await scalar<string>(db, `select id from public.subjects where course_id = $1 limit 1`, [courseId]);
  topicId = await scalar<string>(db, `select id from public.topics where subject_id = $1 limit 1`, [subjectId]);
});

describe("schema", () => {
  it("adds archived as the only new status, and sync tracking", async () => {
    await actAsService(db);
    const columns = await rows<{ column_name: string }>(
      db,
      `select column_name from information_schema.columns
       where table_schema='public' and table_name='exam_schedules'
         and column_name in ('archived_at','source_plan_id','source_routine_day','config_version','sync_status','generated_by_rule_id')
       order by column_name`,
    );
    expect(columns.map((c) => c.column_name)).toEqual([
      "archived_at", "config_version", "generated_by_rule_id", "source_plan_id", "source_routine_day", "sync_status",
    ]);
  });

  it("accepts 'archived' and still rejects an invented status", async () => {
    await actAsService(db);
    const id = await makeSchedule();
    await db.query(`update public.exam_schedules set status='archived' where id=$1`, [id]);
    await expect(db.query(`update public.exam_schedules set status='live' where id=$1`, [id])).rejects.toThrow(
      /check constraint/i,
    );
  });

  it("has RLS forced on the new tables", async () => {
    await actAsService(db);
    const protectedTables = await rows<{ relname: string; rls: boolean; forced: boolean }>(
      db,
      `select relname, relrowsecurity as rls, relforcerowsecurity as forced from pg_class
       where relname in ('exam_templates','exam_generation_rules','exam_sync_logs','exam_paper_versions')`,
    );
    expect(protectedTables).toHaveLength(4);
    for (const table of protectedTables) {
      expect(table.rls, table.relname).toBe(true);
      expect(table.forced, table.relname).toBe(true);
    }
  });

  it("no longer counts archived exams as duplicates of a slot", async () => {
    await actAsService(db);
    const first = await makeSchedule({ startsAt: "2027-07-01T21:00:00+06:00", endsAt: "2027-07-01T22:00:00+06:00" });
    await db.query(`update public.exam_schedules set status='archived' where id=$1`, [first]);
    // The same slot can be created again once the old exam is archived.
    const second = await makeSchedule({ startsAt: "2027-07-01T21:00:00+06:00", endsAt: "2027-07-01T22:00:00+06:00" });
    expect(second).not.toBe(first);
  });
});

describe("freeze: a started exam cannot be rewritten", () => {
  it("refuses a time change on an exam that has already started", async () => {
    await actAsService(db);
    const id = await makeSchedule({
      status: "published",
      startsAt: "2020-01-01T21:00:00+06:00",
      endsAt: "2020-01-01T22:00:00+06:00",
    });
    await expect(
      db.query(`update public.exam_schedules set starts_at = '2020-01-08T21:00:00+06:00' where id=$1`, [id]),
    ).rejects.toThrow(/শুরু হয়ে গেছে/);
  });

  it("refuses a marks or question-count change on a live exam", async () => {
    await actAsService(db);
    const id = await makeSchedule({
      status: "published",
      startsAt: "2020-01-02T21:00:00+06:00",
      endsAt: "2020-01-02T22:00:00+06:00",
    });
    await expect(db.query(`update public.exam_schedules set total_marks = 120 where id=$1`, [id])).rejects.toThrow(
      /পরিবর্তন করা যাবে না/,
    );
    await expect(db.query(`update public.exam_schedules set question_count = 50 where id=$1`, [id])).rejects.toThrow(
      /পরিবর্তন করা যাবে না/,
    );
    await expect(
      db.query(`update public.exam_schedules set settings = '{"composition":{"items":[]}}'::jsonb where id=$1`, [id]),
    ).rejects.toThrow(/পরিবর্তন করা যাবে না/);
  });

  it("still allows lifecycle changes on a started exam (cancel / archive / complete)", async () => {
    await actAsService(db);
    const id = await makeSchedule({
      status: "published",
      startsAt: "2020-01-03T21:00:00+06:00",
      endsAt: "2020-01-03T22:00:00+06:00",
    });
    await db.query(`update public.exam_schedules set status='completed' where id=$1`, [id]);
    const status = await scalar<string>(db, `select status from public.exam_schedules where id=$1`, [id]);
    expect(status).toBe("completed");
  });

  it("freezes an exam with a submitted attempt even before it starts", async () => {
    await actAsService(db);
    const id = await makeSchedule({ status: "published", startsAt: "2027-08-01T21:00:00+06:00", endsAt: "2027-08-01T22:00:00+06:00" });
    await makeAttempt(id, "submitted");
    await expect(
      db.query(`update public.exam_schedules set starts_at='2027-08-02T21:00:00+06:00' where id=$1`, [id]),
    ).rejects.toThrow(/জমা দেওয়া উত্তর/);
  });

  it("keeps an in-progress attempt from freezing the exam (it may still be corrected)", async () => {
    await actAsService(db);
    const id = await makeSchedule({ status: "published", startsAt: "2027-09-01T21:00:00+06:00", endsAt: "2027-09-01T22:00:00+06:00" });
    await makeAttempt(id, "in_progress");
    await db.query(`update public.exam_schedules set title_bn='সংশোধিত' where id=$1`, [id]);
    const title = await scalar<string>(db, `select title_bn from public.exam_schedules where id=$1`, [id]);
    expect(title).toBe("সংশোধিত");
  });

  it("still allows a draft that has not started to be edited freely", async () => {
    await actAsService(db);
    const id = await makeSchedule({ status: "draft", startsAt: "2027-10-01T21:00:00+06:00", endsAt: "2027-10-01T22:00:00+06:00" });
    await db.query(
      `update public.exam_schedules
          set starts_at='2027-10-02T17:00:00+06:00',
              ends_at='2027-10-02T18:00:00+06:00',
              result_release_at='2027-10-02T18:30:00+06:00',
              question_count=50, total_marks=50
        where id=$1`,
      [id],
    );
    const row = await rows<{ question_count: number }>(db, `select question_count from public.exam_schedules where id=$1`, [id]);
    expect(row[0].question_count).toBe(50);
  });
});

describe("deletion rules", () => {
  it("refuses to delete an exam a student has attempted", async () => {
    await actAsService(db);
    const id = await makeSchedule({ status: "published", startsAt: "2027-11-01T21:00:00+06:00", endsAt: "2027-11-01T22:00:00+06:00" });
    await makeAttempt(id, "submitted");
    await expect(db.query(`delete from public.exam_schedules where id=$1`, [id])).rejects.toThrow(
      /ইতিহাস হারিয়ে যাবে/,
    );
  });

  it("deletes an untouched draft, which is what admins actually need", async () => {
    await actAsService(db);
    const id = await makeSchedule({ status: "draft", startsAt: "2027-12-05T21:00:00+06:00", endsAt: "2027-12-05T22:00:00+06:00" });
    await db.query(`delete from public.exam_schedules where id=$1`, [id]);
    const remaining = await rows(db, `select id from public.exam_schedules where id=$1`, [id]);
    expect(remaining).toHaveLength(0);
  });

  it("refuses to delete a completed exam even without attempts", async () => {
    await actAsService(db);
    const id = await makeSchedule({ status: "completed", startsAt: "2020-02-01T21:00:00+06:00", endsAt: "2020-02-01T22:00:00+06:00" });
    await expect(db.query(`delete from public.exam_schedules where id=$1`, [id])).rejects.toThrow(/আর্কাইভ করুন/);
  });
});

describe("templates and rules", () => {
  it("stores a course-aware template with a consistent recipe", async () => {
    await actAsService(db);
    const id = await scalar<string>(
      db,
      `insert into public.exam_templates (course_id, name_bn, question_count, pyq_count, practice_count)
       values ($1,'দৈনিক লাইভ MCQ',100,60,40) returning id`,
      [courseId],
    );
    expect(id).toBeTruthy();
  });

  it("refuses PYQ + practice greater than the question count", async () => {
    await actAsService(db);
    await expect(
      db.query(
        `insert into public.exam_templates (course_id, name_bn, question_count, pyq_count, practice_count)
         values ($1,'ভুল টেমপ্লেট',50,60,40)`,
        [courseId],
      ),
    ).rejects.toThrow(/check constraint/i);
  });

  it("keeps template names unique per course but allows the same name elsewhere", async () => {
    await actAsService(db);
    await expect(
      db.query(`insert into public.exam_templates (course_id, name_bn) values ($1,'দৈনিক লাইভ MCQ')`, [courseId]),
    ).rejects.toThrow(/duplicate key|unique/i);
    await db.query(`insert into public.exam_templates (course_id, name_bn) values ($1,'দৈনিক লাইভ MCQ')`, [otherCourseId]);
  });

  it("allows one course-wide rule and one per plan", async () => {
    await actAsService(db);
    const planId = await scalar<string>(
      db,
      `insert into public.routine_plans (course_id, title_bn, duration_days, start_date, status)
       values ($1,'অটোমেশন প্ল্যান',30,'2026-12-01','draft') returning id`,
      [courseId],
    );
    await db.query(`insert into public.exam_generation_rules (course_id, plan_id, generation_policy) values ($1,null,'manual')`, [courseId]);
    await db.query(
      `insert into public.exam_generation_rules (course_id, plan_id, generation_policy, pyq_count, practice_count)
       values ($1,$2,'one_per_day',60,40)`,
      [courseId, planId],
    );
    // A second rule for the same scope must be refused.
    await expect(
      db.query(`insert into public.exam_generation_rules (course_id, plan_id) values ($1,$2)`, [courseId, planId]),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it("refuses an unknown generation policy", async () => {
    await actAsService(db);
    await expect(
      db.query(`insert into public.exam_generation_rules (course_id, generation_policy) values ($1,'every_hour')`, [otherCourseId]),
    ).rejects.toThrow(/check constraint/i);
  });
});

describe("students", () => {
  it("cannot see archived exams even though they were once published", async () => {
    await actAsService(db);
    const id = await makeSchedule({
      status: "published",
      startsAt: "2027-12-20T21:00:00+06:00",
      endsAt: "2027-12-20T22:00:00+06:00",
    });
    await db.query(`update public.exam_schedules set status='archived' where id=$1`, [id]);

    await actAs(db, STUDENT, "authenticated");
    const visible = await rows(db, `select id from public.exam_schedules where id=$1`, [id]);
    expect(visible).toHaveLength(0);
  });

  it("cannot read templates, rules, sync logs or paper versions", async () => {
    await actAs(db, STUDENT, "authenticated");
    for (const table of ["exam_templates", "exam_generation_rules", "exam_sync_logs", "exam_paper_versions"]) {
      const result = await rows(db, `select * from public.${table} limit 1`);
      expect(result, table).toHaveLength(0);
    }
  });

  it("cannot write an exam", async () => {
    await actAs(db, STUDENT, "authenticated");
    await expect(
      db.query(
        `insert into public.exam_schedules (course_id, title_en, title_bn, starts_at, ends_at, result_release_at, duration_minutes, question_count, total_marks)
         values ($1,'x','x', now() + interval '1 day', now() + interval '1 day 1 hour', now() + interval '1 day 2 hours', 60, 10, 10)`,
        [courseId],
      ),
    ).rejects.toThrow(/policy|permission/i);
  });

  it("still sees a published exam of a published course", async () => {
    await actAsService(db);
    const id = await makeSchedule({ status: "published", startsAt: "2027-12-25T17:00:00+06:00", endsAt: "2027-12-25T18:00:00+06:00" });
    await actAs(db, STUDENT, "authenticated");
    const visible = await rows(db, `select id from public.exam_schedules where id=$1`, [id]);
    expect(visible).toHaveLength(1);
  });
});

describe("the clock-simulation bypass cannot rewrite a paper", () => {
  it("still refuses question_count / total_marks / settings changes under bypass", async () => {
    await actAsService(db);
    const id = await makeSchedule({
      status: "published",
      startsAt: "2020-03-01T21:00:00+06:00",
      endsAt: "2020-03-01T22:00:00+06:00",
    });
    await db.query(`set jh.exam_freeze_bypass = 'on'`);
    try {
      await expect(
        db.query(`update public.exam_schedules set question_count = 50 where id=$1`, [id]),
      ).rejects.toThrow(/bypass/);
      await expect(
        db.query(`update public.exam_schedules set settings = '{"x":1}'::jsonb where id=$1`, [id]),
      ).rejects.toThrow(/bypass/);
      // Timestamps alone are permitted, which is the only documented purpose.
      await db.query(`update public.exam_schedules set ends_at = '2020-03-01T22:30:00+06:00' where id=$1`, [id]);
    } finally {
      await db.query(`reset jh.exam_freeze_bypass`);
    }
  });

  it("is off by default, so the guard is the normal path", async () => {
    await actAsService(db);
    // An unset custom GUC reads as '' (not NULL) — the trigger treats anything
    // other than 'on' as off, which is what makes the guard the default path.
    const value = await scalar<string>(db, `select current_setting('jh.exam_freeze_bypass', true)`);
    expect(value === "" || value === null || value === "off").toBe(true);
    const frozenButChangeable = await (async () => {
      const id = await makeSchedule({ status: "completed", startsAt: "2020-04-01T21:00:00+06:00", endsAt: "2020-04-01T22:00:00+06:00" });
      return id;
    })();
    await expect(
      db.query(`update public.exam_schedules set starts_at = '2020-04-05T21:00:00+06:00' where id=$1`, [frozenButChangeable]),
    ).rejects.toThrow(/পরিবর্তন করা যাবে না/);
  });
});
