import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { actAs, actAsService, createDatabase, createPrivilegedUser, createUser, migrate, rows, scalar, uuid } from "./harness";

let db: PGlite;
const ADMIN = uuid(9801), STUDENT = uuid(9802), COURSE = uuid(9803), PLAN = uuid(9804);
const subjects = [uuid(9810), uuid(9811), uuid(9812)];
const topics = [uuid(9820), uuid(9821), uuid(9822), uuid(9823)];
const qs = [uuid(9830), uuid(9831), uuid(9832), uuid(9833)];
const date = "2032-06-03";
const sections = () => subjects.map((subject_id, index) => ({ subject_id, topic_ids: [topics[index]], subtopic_ids: [], count: [30, 30, 40][index], previous_max: [18, 18, 24][index], hard_count: [21, 21, 28][index] }));

beforeAll(async () => {
  db = await createDatabase(); await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "builder-admin@jobhub.test", role: "super_admin" });
  await createUser(db, { id: STUDENT, email: "builder-student@jobhub.test" });
  await actAsService(db);
  await db.query(`insert into public.courses(id,slug,title_en,title_bn,status) values($1,'builder-course','Builder','বিল্ডার','published')`, [COURSE]);
  for (const [i,id] of subjects.entries()) await db.query(`insert into public.subjects(id,course_id,slug,title_en,title_bn) values($1,$2,$3,'subject','বিষয়')`, [id,COURSE,`subject-${i}`]);
  for (const [i,id] of topics.entries()) await db.query(`insert into public.topics(id,subject_id,slug,title_en,title_bn) values($1,$2,$3,'topic','টপিক')`, [id,subjects[Math.min(i,2)],`topic-${i}`]);
  await db.query(`insert into public.routine_plans(id,course_id,title_bn,duration_days,start_date,status) values($1,$2,'প্ল্যান',30,'2032-06-01','published')`, [PLAN,COURSE]);
  for (const [i,id] of qs.entries()) await db.query(`insert into public.questions(id,course_id,subject_id,topic_id,statement,option_a,option_b,option_c,option_d,correct_option,status,is_verified,fingerprint,exam_name,difficulty,source_type)
    values($1,$2,$3,$4,'Sample question text','a','b','c','d',0,'approved',true,$5,'BCS 30th','hard','ai_assisted')`, [id,COURSE,subjects[Math.min(i,2)],topics[i],`builder-q-${i}`]);
  await db.query(`insert into public.routines(course_id,plan_id,kind,routine_date,title_bn,subject_id,topic_id,status)
    values($1,$2,'daily','2032-06-03','আজ',$3,$4,'published'),($1,$2,'daily','2032-06-02','আগে',$5,$6,'published')`, [COURSE,PLAN,subjects[0],topics[0],subjects[1],topics[1]]);
});

describe("advanced builder reviewed inventory", () => {
  it("denies students and anonymous callers; no direct review table access", async () => {
    await actAs(db, STUDENT);
    await expect(db.query(`select public.jh_exam_builder_inventory($1,$2,$3,null)`, [COURSE,PLAN,date])).rejects.toThrow(/requires exam.publish/i);
    await expect(db.query(`select public.jh_review_exam_builder_question($1,'editorial','hard','reviewed')`, [qs[0]])).rejects.toThrow(/requires question.edit/i);
    await expect(db.query(`select public.jh_get_exam_builder_review($1)`, [qs[0]])).rejects.toThrow(/requires question.edit/i);
    await expect(db.query(`select * from public.exam_builder_question_review`)).rejects.toThrow(/permission denied/i);
    await actAs(db, null, "anon");
    await expect(db.query(`select public.jh_exam_builder_inventory($1,$2,$3,null)`, [COURSE,PLAN,date])).rejects.toThrow(/permission denied/i);
  });
  it("does not mistake an AI question with an exam name for a previous-year question", async () => {
    await actAs(db, ADMIN);
    expect(await scalar(db, `select public.jh_get_exam_builder_review($1)`, [qs[0]])).toEqual({reviewed:false});
    await expect(db.query(`select public.jh_review_exam_builder_question($1,'previous','hard','reviewed')`, [qs[0]])).rejects.toThrow(/verified exact evidence/i);
    await expect(db.query(`select public.jh_review_exam_builder_question($1,'editorial','hard','x')`, [qs[0]])).rejects.toThrow(/reason/i);
    await db.query(`select public.jh_review_exam_builder_question($1,'editorial','hard','checked by editor')`, [qs[0]]);
    expect(await scalar(db, `select public.jh_get_exam_builder_review($1)`, [qs[0]])).toMatchObject({reviewed:true,source_class:'editorial',difficulty_class:'hard',reason:'checked by editor',stale:false,source_valid:true});
    const result = await scalar<{ scopes: Array<{ scope: string; available: number; ready: number; editorial_hard: number }> }>(db,
      `select public.jh_exam_builder_inventory($1,$2,$3,null)`, [COURSE,PLAN,date]);
    expect(result.scopes.find((s) => s.scope === "today")).toMatchObject({ available: 1, ready: 1, editorial_hard: 1 });
    expect(result.scopes.find((s) => s.scope === "earlier")).toMatchObject({ available: 1, ready: 0 });
    await actAsService(db);
    expect(await scalar<number>(db, `select count(*)::int from public.audit_logs where action='exam_builder.question_review' and entity_id=$1`, [qs[0]])).toBe(1);
  });
  it("reports exactly scoped manual inventory and rejects bad allocation and taxonomy", async () => {
    await actAs(db, ADMIN);
    const payload = sections();
    const inventory = await scalar<{ sections: Array<{ available: number; ready: number; editorial_hard: number }> }>(db,
      `select public.jh_exam_builder_inventory($1,$2,$3,$4::jsonb)`, [COURSE,PLAN,date,JSON.stringify(payload)]);
    expect(inventory.sections.map((p) => p.available)).toEqual([1,1,1]);
    expect(inventory.sections[0]).toMatchObject({ ready: 1, editorial_hard: 1 });
    payload[0].count = 29;
    await expect(db.query(`select public.jh_exam_builder_inventory($1,$2,$3,$4::jsonb)`, [COURSE,PLAN,date,JSON.stringify(payload)])).rejects.toThrow(/total 100/i);
    payload[0].count = 30; payload[0].topic_ids = [topics[1]];
    await expect(db.query(`select public.jh_exam_builder_inventory($1,$2,$3,$4::jsonb)`, [COURSE,PLAN,date,JSON.stringify(payload)])).rejects.toThrow(/does not belong/i);
    payload[0].topic_ids = [topics[0]]; payload[1].subject_id = subjects[0];
    await expect(db.query(`select public.jh_exam_builder_inventory($1,$2,$3,$4::jsonb)`, [COURSE,PLAN,date,JSON.stringify(payload)])).rejects.toThrow(/duplicate section/i);
  });
  it("keeps original metadata and records an audited change in reviewed classification", async () => {
    await actAs(db, ADMIN);
    await db.query(`select public.jh_review_exam_builder_question($1,'editorial','easy','second review')`, [qs[0]]);
    await actAsService(db);
    const original = await rows<{ difficulty: string; source_type: string; exam_name: string }>(db, `select difficulty,source_type,exam_name from public.questions where id=$1`, [qs[0]]);
    expect(original[0]).toEqual({ difficulty: "hard", source_type: "ai_assisted", exam_name: "BCS 30th" });
    expect(await scalar<number>(db, `select count(*)::int from public.audit_logs where action='exam_builder.question_review' and entity_id=$1`, [qs[0]])).toBe(2);
  });
});

describe("review invalidation", () => {
  it("returns an edited question to the review queue rather than using stale classifications", async () => {
    await actAsService(db);
    await db.query(`update public.questions set statement='A changed question text' where id=$1`, [qs[0]]);
    await actAs(db, ADMIN);
    expect(await scalar(db, `select public.jh_get_exam_builder_review($1)`, [qs[0]])).toMatchObject({reviewed:true,source_class:'editorial',difficulty_class:'easy',stale:true,source_valid:false});
    const inventory = await scalar<{ scopes: Array<{ scope: string; ready: number; unreviewed: number }> }>(db,
      `select public.jh_exam_builder_inventory($1,$2,$3,null)`, [COURSE,PLAN,date]);
    expect(inventory.scopes.find((s) => s.scope === "today")).toMatchObject({ ready: 0, unreviewed: 1 });
  });
});

describe("verified previous-year evidence", () => {
  it("requires matching exam evidence and invalidates the review if evidence is withdrawn", async () => {
    await actAsService(db);
    await db.query(`insert into public.evidence_records(question_id,exam_name,exam_year,match_kind,verified_by)
      values($1,'Different exam',2021,'exact',$2)`, [qs[1],ADMIN]);
    await db.query(`update public.questions set source_type='previous' where id=$1`, [qs[1]]);
    await actAs(db, ADMIN);
    await expect(db.query(`select public.jh_review_exam_builder_question($1,'previous','easy','verified')`, [qs[1]])).rejects.toThrow(/verified exact evidence/i);
    await actAsService(db);
    await db.query(`insert into public.evidence_records(question_id,exam_name,exam_year,match_kind,verified_by)
      values($1,'BCS 30th',2022,'exact',$2)`, [qs[1],ADMIN]);
    await actAs(db, ADMIN);
    await db.query(`select public.jh_review_exam_builder_question($1,'previous','easy','verified')`, [qs[1]]);
    let inventory = await scalar<{ scopes: Array<{ scope: string; ready: number; previous_easy: number }> }>(db,
      `select public.jh_exam_builder_inventory($1,$2,$3,null)`, [COURSE,PLAN,date]);
    expect(inventory.scopes.find((s) => s.scope === "earlier")).toMatchObject({ ready: 1, previous_easy: 1 });
    await actAsService(db);
    await db.query(`delete from public.evidence_records where question_id=$1 and exam_name='BCS 30th'`, [qs[1]]);
    await actAs(db, ADMIN);
    expect(await scalar(db, `select public.jh_get_exam_builder_review($1)`, [qs[1]])).toMatchObject({reviewed:true,stale:false,source_valid:false});
    inventory = await scalar(db, `select public.jh_exam_builder_inventory($1,$2,$3,null)`, [COURSE,PLAN,date]);
    expect(inventory.scopes.find((s) => s.scope === "earlier")).toMatchObject({ ready: 0, previous_easy: 0 });
  });
});
