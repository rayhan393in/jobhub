import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import {
  actAs, actAsService, createDatabase, createPrivilegedUser, createUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * Routine plans — the grouping level added above study sessions.
 *
 * The migration must be additive: legacy `routines` rows have `plan_id NULL`
 * and keep behaving exactly as before. The one thing it must CHANGE is that a
 * published session inside a draft plan is no longer student-visible — that is
 * the guarantee the whole draft/publish workflow rests on, so it is pinned here.
 */

let db: PGlite;
const ADMIN = uuid(950);
const STUDENT = uuid(951);
const OTHER_STUDENT = uuid(952);

let courseId: string;
let subjectId: string;
let topicId: string;
let draftPlanId: string;

async function sessionFor(options: {
  planId: string | null;
  status: string;
  date?: string;
  slot?: string;
  title?: string;
}) {
  return scalar<string>(
    db,
    `insert into public.routines
       (course_id, plan_id, kind, routine_date, title_bn, subject_id, topic_id, minutes, slot_label, status)
     values ($1,$2,'daily',$3,$4,$5,$6,60,$7,$8) returning id`,
    [
      courseId,
      options.planId,
      options.date ?? "2026-12-01",
      options.title ?? "সেশন",
      subjectId,
      topicId,
      options.slot ?? "P1 Main · ২ ঘণ্টা",
      options.status,
    ],
  );
}

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "plan-admin@jobhub.test", role: "super_admin", full_name: "Admin" });
  await createUser(db, { id: STUDENT, email: "plan-student@jobhub.test" });
  await createUser(db, { id: OTHER_STUDENT, email: "plan-student2@jobhub.test" });

  await actAsService(db);
  courseId = await scalar<string>(db, `select id from public.courses where slug = 'bcs'`);
  subjectId = await scalar<string>(
    db, `select id from public.subjects where course_id = $1 order by sort_order limit 1`, [courseId],
  );
  topicId = await scalar<string>(
    db, `select id from public.topics where subject_id = $1 order by sort_order limit 1`, [subjectId],
  );

  draftPlanId = await scalar<string>(
    db,
    `insert into public.routine_plans (course_id, title_bn, duration_days, start_date, status, created_by)
     values ($1, 'ড্রাফট প্ল্যান', 30, '2026-12-01', 'draft', $2) returning id`,
    [courseId, ADMIN],
  );
});

describe("routine_plans schema", () => {
  it("creates the plan, batch and revision tables with RLS forced", async () => {
    await actAsService(db);
    const protectedTables = await rows<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      db,
      `select relname, relrowsecurity, relforcerowsecurity from pg_class
       where relname in ('routine_plans','routine_import_batches','routine_plan_revisions')`,
    );
    expect(protectedTables).toHaveLength(3);
    for (const table of protectedTables) {
      expect(table.relrowsecurity, `${table.relname} RLS`).toBe(true);
      expect(table.relforcerowsecurity, `${table.relname} FORCE RLS`).toBe(true);
    }
  });

  it("keeps legacy sessions plan-less and still accepts them", async () => {
    await actAsService(db);
    const id = await sessionFor({ planId: null, status: "published", slot: "সকাল ৭:০০–৯:০০" });
    const planId = await scalar<string | null>(db, `select plan_id from public.routines where id = $1`, [id]);
    expect(planId).toBeNull();
  });

  it("refuses two plans with the same title in one course", async () => {
    await actAsService(db);
    await expect(
      db.query(
        `insert into public.routine_plans (course_id, title_bn, duration_days) values ($1, 'ড্রাফট প্ল্যান', 10)`,
        [courseId],
      ),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it("rejects an unknown plan status", async () => {
    await actAsService(db);
    await expect(
      db.query(
        `insert into public.routine_plans (course_id, title_bn, duration_days, status)
         values ($1, 'অদ্ভুত', 10, 'live')`,
        [courseId],
      ),
    ).rejects.toThrow(/check constraint/i);
  });
});

describe("student visibility", () => {
  it("hides published sessions that belong to a DRAFT plan", async () => {
    await actAsService(db);
    await sessionFor({ planId: draftPlanId, status: "published", date: "2026-12-05", title: "ড্রাফট প্ল্যানের সেশন" });

    await actAs(db, STUDENT, "authenticated");
    const visible = await rows<{ title_bn: string }>(
      db, `select title_bn from public.routines where title_bn like '%ড্রাফট প্ল্যানের%'`,
    );
    expect(visible).toHaveLength(0);
    // The plan itself is invisible too, so it cannot leak its existence.
    const plans = await rows<{ id: string }>(db, `select id from public.routine_plans`);
    expect(plans).toHaveLength(0);
  });

  it("shows published sessions of a PUBLISHED plan to students", async () => {
    await actAsService(db);
    const publishedPlan = await scalar<string>(
      db,
      `insert into public.routine_plans (course_id, title_bn, duration_days, start_date, status)
       values ($1, 'প্রকাশিত প্ল্যান', 10, '2026-12-10', 'published') returning id`,
      [courseId],
    );
    await sessionFor({ planId: publishedPlan, status: "published", date: "2026-12-10", title: "প্রকাশিত প্ল্যানের সেশন", slot: "P2 Second · ১ ঘণ্টা" });

    await actAs(db, STUDENT, "authenticated");
    const visible = await rows<{ title_bn: string }>(
      db, `select title_bn from public.routines where title_bn like '%প্রকাশিত প্ল্যানের%'`,
    );
    expect(visible).toHaveLength(1);
    const plans = await rows<{ title_bn: string }>(db, `select title_bn from public.routine_plans`);
    expect(plans.map((plan) => plan.title_bn)).toEqual(["প্রকাশিত প্ল্যান"]);
  });

  it("keeps legacy published sessions visible (no regression for existing rows)", async () => {
    await actAs(db, STUDENT, "authenticated");
    const legacy = await rows<{ id: string }>(
      db, `select id from public.routines where plan_id is null and status = 'published'`,
    );
    expect(legacy.length).toBeGreaterThan(0);
  });

  it("blocks a student from creating or editing a plan", async () => {
    await actAs(db, STUDENT, "authenticated");
    await expect(
      db.query(`insert into public.routine_plans (course_id, title_bn, duration_days) values ($1, 'ছাত্র প্ল্যান', 5)`, [courseId]),
    ).rejects.toThrow(/policy|permission/i);

    const updated = await rows<{ id: string }>(
      db, `update public.routine_plans set title_bn = 'হ্যাক' returning id`,
    );
    expect(updated).toHaveLength(0);
  });

  it("lets an admin manage plans", async () => {
    await actAs(db, ADMIN, "authenticated");
    const created = await rows<{ id: string }>(
      db,
      `insert into public.routine_plans (course_id, title_bn, duration_days, status)
       values ($1, 'অ্যাডমিন প্ল্যান', 7, 'draft') returning id`,
      [courseId],
    );
    expect(created).toHaveLength(1);
  });
});

describe("import batches and revisions", () => {
  it("records a batch with its counts and rejects", async () => {
    await actAsService(db);
    const id = await scalar<string>(
      db,
      `insert into public.routine_import_batches
         (course_id, plan_id, file_name, mode, status, total_rows, imported_rows, rejected_rows, errors, created_by)
       values ($1,$2,'routine.csv','append','completed',10,8,2,
               '[{"row":3,"field":"topic","message":"টপিক নেই"}]'::jsonb,$3) returning id`,
      [courseId, draftPlanId, ADMIN],
    );
    const [batch] = await rows<{ imported_rows: number; rejected_rows: number }>(
      db, `select imported_rows, rejected_rows from public.routine_import_batches where id = $1`, [id],
    );
    expect(batch.imported_rows).toBe(8);
    expect(batch.rejected_rows).toBe(2);
  });

  it("keeps one revision per number and stores the session snapshot", async () => {
    await actAsService(db);
    const insert = (revisionNo: number) =>
      db.query(
        `insert into public.routine_plan_revisions
           (plan_id, course_id, revision_no, day_count, session_count, total_minutes, sessions)
         values ($1,$2,$3,1,2,180,'[{"id":"a","minutes":120},{"id":"b","minutes":60}]'::jsonb)`,
        [draftPlanId, courseId, revisionNo],
      );
    await insert(1);
    await expect(insert(1)).rejects.toThrow(/duplicate key|unique/i);

    const [revision] = await rows<{ session_count: number; total_minutes: number }>(
      db, `select session_count, total_minutes from public.routine_plan_revisions where revision_no = 1`,
    );
    expect(revision.session_count).toBe(2);
    expect(revision.total_minutes).toBe(180);
  });

  it("hides batches and revisions from students", async () => {
    await actAs(db, OTHER_STUDENT, "authenticated");
    const batches = await rows<{ id: string }>(db, `select id from public.routine_import_batches`);
    const revisions = await rows<{ id: string }>(db, `select id from public.routine_plan_revisions`);
    expect(batches).toHaveLength(0);
    expect(revisions).toHaveLength(0);
  });
});
