import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  actAs, actAsService, createDatabase, createPrivilegedUser, createUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * "জমা দিলেই উত্তরপত্র" — without leaking the answer key to classmates.
 *
 * Rules under test:
 *  1. a submitted student always gets their own summary;
 *  2. the answer key (correct options) is withheld while anyone else is still
 *     writing the same paper — otherwise the first submitter can text answers
 *     to friends still in the exam;
 *  3. the key opens on its own once the last classmate submits (or the admin
 *     turned the switch off, or the schedule's release time passed);
 *  4. the leaderboard is untouched by all of this.
 */

const ADMIN = uuid(300);
const STUDENT = uuid(301);
const CLASSMATE = uuid(302);
const COURSE = uuid(310);
const SUBJECT = uuid(311);
const SCHEDULE = uuid(320);
const PAPER = uuid(330);
const ATTEMPT_A = uuid(340);
const ATTEMPT_B = uuid(341);
const Q = [uuid(350), uuid(351), uuid(352)];

let db: PGlite;

async function attempt(attemptId: string, status: string) {
  await actAsService(db);
  await db.exec(`
    update public.exam_attempts set status = '${status}' where id = '${attemptId}';
  `);
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "sheet-admin@jobhub.test", role: "super_admin", full_name: "Admin" });
  await createUser(db, { id: STUDENT, email: "sheet-a@jobhub.test", full_name: "A" });
  await createUser(db, { id: CLASSMATE, email: "sheet-b@jobhub.test", full_name: "B" });

  await actAsService(db);
  await db.exec(`
    insert into public.courses (id, slug, title_en, title_bn, status)
    values ('${COURSE}', 'sheet-course', 'Sheet', 'শিট কোর্স', 'published');

    insert into public.subjects (id, course_id, slug, title_en, title_bn)
    values ('${SUBJECT}', '${COURSE}', 'sheet-subject', 'Subject', 'বিষয়');

    insert into public.exam_schedules
      (id, course_id, title_en, title_bn, starts_at, ends_at, result_release_at,
       duration_minutes, question_count, total_marks, positive_marks, negative_marks, status)
    values ('${SCHEDULE}', '${COURSE}', 'Sheet exam', 'শিট পরীক্ষা', now() - interval '1 hour',
            now() + interval '2 hours', now() + interval '3 days', 60, 3, 3, 1, 0.5, 'published');

    insert into public.exam_papers
      (id, course_id, schedule_id, paper_type, title_en, title_bn, question_count, duration_minutes, total_marks)
    values ('${PAPER}', '${COURSE}', '${SCHEDULE}', 'scheduled', 'Sheet paper', 'শিট পেপার', 3, 60, 3);

    -- Approved questions must be verified (schema check), and statements need
    -- at least 8 characters.
    insert into public.questions
      (id, course_id, subject_id, statement, option_a, option_b, option_c, option_d, correct_option,
       status, is_verified, fingerprint)
    values ('${Q[0]}', '${COURSE}', '${SUBJECT}', 'প্রশ্ন এক নম্বর', 'ক1', 'খ1', 'গ1', 'ঘ1', 0,
            'approved', true, 'sheet-q1'),
           ('${Q[1]}', '${COURSE}', '${SUBJECT}', 'প্রশ্ন দুই নম্বর', 'ক2', 'খ2', 'গ2', 'ঘ2', 1,
            'approved', true, 'sheet-q2'),
           ('${Q[2]}', '${COURSE}', '${SUBJECT}', 'প্রশ্ন তিন নম্বর', 'ক3', 'খ3', 'গ3', 'ঘ3', 2,
            'approved', true, 'sheet-q3');

    update public.questions set exam_name = 'পরীক্ষার নাম', source_title = 'বইয়ের নাম',
      source = 'মূল সম্পাদকীয় তথ্য', explanation = 'মূল ব্যাখ্যা' where id = '${Q[0]}';

    insert into public.exam_questions (paper_id, question_id, position)
    values ('${PAPER}', '${Q[0]}', 1), ('${PAPER}', '${Q[1]}', 2), ('${PAPER}', '${Q[2]}', 3);

    insert into public.exam_attempts
      (id, user_id, paper_id, schedule_id, course_id, mode, status, started_at, deadline_at,
       total_questions, total_marks, correct_count, wrong_count, unanswered_count, score, accuracy)
    values ('${ATTEMPT_A}', '${STUDENT}',  '${PAPER}', '${SCHEDULE}', '${COURSE}', 'timed_mock', 'submitted',
            now() - interval '40 minutes', now() + interval '20 minutes', 3, 3, 1, 1, 1, 0.5, 50),
           ('${ATTEMPT_B}', '${CLASSMATE}', '${PAPER}', '${SCHEDULE}', '${COURSE}', 'timed_mock', 'in_progress',
            now() - interval '10 minutes', now() + interval '50 minutes', 3, 3, null, null, null, null, null);

    insert into public.student_answers (attempt_id, question_id, selected_option)
    values ('${ATTEMPT_A}', '${Q[0]}', 0),
           ('${ATTEMPT_A}', '${Q[1]}', 2),
           ('${ATTEMPT_A}', '${Q[2]}', null);
  `);
});

async function review(attemptId: string, asUser: string) {
  await actAs(db, asUser);
  const [row] = await rows<{ r: Record<string, unknown> }>(
    db,
    `select public.jh_get_attempt_review('${attemptId}') as r`,
  );
  return row.r;
}

describe("instant answer sheet", () => {
  it("withholds the key while a classmate is still writing, but keeps the summary", async () => {
    const result = await review(ATTEMPT_A, STUDENT);
    expect(result.released).toBe(false);
    expect(result.items).toEqual([]);
    expect(result.answer_sheet_instant).toBe(true);
    expect(Number(result.answer_sheet_pending_attempts)).toBe(1);
    // The student still sees their own numbers.
    expect(Number(result.correct)).toBe(1);
    expect(Number(result.score)).toBe(0.5);
  });

  it("opens the key as soon as the last classmate submits", async () => {
    await attempt(ATTEMPT_B, "submitted");
    const result = await review(ATTEMPT_A, STUDENT);
    expect(result.released).toBe(true);
    expect(result.key_released_early).toBe(true);
    const items = result.items as Array<{ position: number; correct_option: number; selected_option: number | null }>;
    expect(items).toHaveLength(3);
    // Positions and the student's own picks are intact; the key is now present.
    expect(items.map((i) => i.position)).toEqual([1, 2, 3]);
    expect(items[0].selected_option).toBe(0);
    expect(items[0].correct_option).toBe(0);
    expect(items[0]).toMatchObject({
      exam_name: "পরীক্ষার নাম", source_title: "বইয়ের নাম",
      source: "মূল সম্পাদকীয় তথ্য", explanation: "মূল ব্যাখ্যা",
    });
    expect(items[1].selected_option).toBe(2);
    expect(items[1].correct_option).toBe(1);
    expect(items[2].selected_option).toBeNull();
  });

  it("honours the admin switch: key stays shut until release time", async () => {
    await actAsService(db);
    await db.exec(`
      insert into public.system_settings (key, value)
      values ('result_policy', '{"answer_sheet_on_submit":false}'::jsonb)
      on conflict (key) do update set value = excluded.value;
    `);
    const closed = await review(ATTEMPT_A, STUDENT);
    expect(closed.released).toBe(false);
    expect(closed.answer_sheet_instant).toBe(false);

    // Flip it back for the rest of the suite.
    await actAsService(db);
    await db.exec(`
      update public.system_settings set value = '{"answer_sheet_on_submit":true}'::jsonb
       where key = 'result_policy';
    `);
    const open = await review(ATTEMPT_A, STUDENT);
    expect(open.released).toBe(true);
  });

  it("never lets another student read the attempt", async () => {
    await actAs(db, CLASSMATE);
    await expect(db.query(`select public.jh_get_attempt_review('${ATTEMPT_A}')`)).rejects.toThrow(
      /Not authorized/i,
    );
  });

  it("sends the paper to the browser without any answer key", async () => {
    await actAsService(db);
    await db.exec(`update public.exam_attempts set status = 'in_progress' where id = '${ATTEMPT_B}'`);
    await actAs(db, CLASSMATE);
    const [row] = await rows<{ p: Record<string, unknown> }>(
      db,
      `select public.jh_get_attempt_paper('${ATTEMPT_B}') as p`,
    );
    expect(row.p.answer_sheet_on_submit).toBe(true);
    const serialised = JSON.stringify(row.p);
    expect(serialised).not.toContain("correct_option");
    expect(serialised).not.toContain("explanation");
  });
});

describe("student self-check marks", () => {
  const MARK_ATTEMPT = uuid(342);

  beforeAll(async () => {
    await actAsService(db);
    await db.exec(`
      -- One live attempt per student per schedule (unique index), so this uses
      -- the practice path: a paper with no schedule.
      insert into public.exam_attempts
        (id, user_id, paper_id, schedule_id, course_id, mode, status, started_at, deadline_at,
         total_questions, total_marks)
      values ('${MARK_ATTEMPT}', '${STUDENT}', '${PAPER}', null, '${COURSE}', 'topic_practice',
              'in_progress', now() - interval '5 minutes', now() + interval '55 minutes', 3, 3);
    `);
  });

  async function mark(markValue: string | null) {
    await actAs(db, STUDENT);
    const [row] = await rows<{ r: Record<string, unknown> }>(
      db,
      `select public.jh_set_answer_mark('${MARK_ATTEMPT}', '${Q[0]}', $1) as r`,
      [markValue],
    );
    return row.r;
  }

  it("stores one tick at a time and never touches the actual answer", async () => {
    const first = await mark("wrong");
    expect(first.student_marks).toEqual({ wrong: true });

    // Switching the tick replaces it, it does not accumulate.
    const second = await mark("correct");
    expect(second.student_marks).toEqual({ correct: true });

    // The answer column is untouched by self-checking.
    await actAsService(db);
    const selected = await scalar<number | null>(
      db,
      `select selected_option from public.student_answers where attempt_id = '${MARK_ATTEMPT}' and question_id = '${Q[0]}'`,
    );
    expect(selected).toBeNull();
  });

  it("a mark on a real answer keeps that answer intact", async () => {
    await actAsService(db);
    await db.exec(`
      insert into public.student_answers (attempt_id, question_id, selected_option)
      values ('${MARK_ATTEMPT}', '${Q[1]}', 3)
      on conflict (attempt_id, question_id) do update set selected_option = 3;
    `);
    await actAs(db, STUDENT);
    await db.query(`select public.jh_set_answer_mark('${MARK_ATTEMPT}', '${Q[1]}', 'wrong')`);

    await actAsService(db);
    const [row] = await rows<{ selected_option: number; student_marks: Record<string, boolean> }>(
      db,
      `select selected_option, student_marks from public.student_answers
        where attempt_id = '${MARK_ATTEMPT}' and question_id = '${Q[1]}'`,
    );
    expect(row.selected_option).toBe(3);
    expect(row.student_marks).toEqual({ wrong: true });
  });

  it("clears the tick when asked and rejects an unknown mark", async () => {
    await mark("correct");
    const cleared = await mark(null);
    expect(cleared.student_marks).toEqual({});

    await actAs(db, STUDENT);
    await expect(
      db.query(`select public.jh_set_answer_mark('${MARK_ATTEMPT}', '${Q[0]}', 'maybe')`),
    ).rejects.toThrow(/Unsupported self-check mark/i);
  });

  it("refuses a mark from another student", async () => {
    await actAs(db, CLASSMATE);
    await expect(
      db.query(`select public.jh_set_answer_mark('${MARK_ATTEMPT}', '${Q[0]}', 'correct')`),
    ).rejects.toThrow(/Attempt not found/i);
  });

  it("refuses a mark once the paper is submitted", async () => {
    await actAsService(db);
    await db.exec(`update public.exam_attempts set status = 'submitted' where id = '${MARK_ATTEMPT}'`);
    await actAs(db, STUDENT);
    await expect(
      db.query(`select public.jh_set_answer_mark('${MARK_ATTEMPT}', '${Q[0]}', 'correct')`),
    ).rejects.toThrow(/already been submitted/i);
  });
});
