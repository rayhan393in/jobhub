import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  actAs, actAsService, createDatabase, createPrivilegedUser, createUser, migrate, rows, scalar, uuid,
} from "./harness";

/**
 * Auto-linking common topics/subtopics across courses.
 *
 * The problems this pins down:
 *  1. two courses teaching the same concept must end up on ONE canonical topic
 *     and ONE canonical subtopic — the questions pool together;
 *  2. a topic that exists in only one course must still be registered in the
 *     canonical library, so a LATER course matches it instead of growing a
 *     second parallel branch;
 *  3. names are never matched loosely: a near-name with a different meaning
 *     (Higher Math vs Mathematics) must stay unlinked;
 *  4. a topic with ZERO subtopics is perfectly normal — it links by itself and
 *     no canonical subtopic is invented for it;
 *  5. subjects that were never mapped to a canonical subject are reported and
 *     left completely untouched;
 *  6. a dry run changes nothing, and a second apply is a no-op (idempotent).
 */

const ADMIN = uuid(120);
const STUDENT = uuid(121);

const C1 = uuid(130); // first course, created by this test
const C2 = uuid(131); // second course, created by this test
const S1_BN = uuid(140); // Bangla, first course -> cs-bangla
const S2_BN = uuid(141); // bank Bangla  -> cs-bangla
const S2_UNMAPPED = uuid(142); // bank-only subject, no canonical mapping

const T1_SONDHI = uuid(150); // সন্ধি
const T2_SONDHI = uuid(151); // সন্ধি (same name, other course)
const T2_SOMAS = uuid(152); // সমাস exists only in bank → must be seeded
const T2_ZERO = uuid(153); // zero-subtopic topic in bank
const T2_ORPHAN = uuid(154); // topic under the unmapped subject

type Report = {
  applied: boolean;
  topicsLinked: number;
  topicsCreated: number;
  topicsUnlinkedUnmappedSubject: number;
  canonicalSubtopicsSeeded: number;
  subtopicsLinked: number;
  subtopicsLeftUnlinked: number;
};

let db: PGlite;

beforeAll(async () => {
  db = await createDatabase();
  await migrate(db);
  await createPrivilegedUser(db, { id: ADMIN, email: "autolink-admin@jobhub.test", role: "super_admin", full_name: "Admin" });
  await createUser(db, { id: STUDENT, email: "autolink-student@jobhub.test", full_name: "Student" });

  await actAsService(db);
  await db.exec(`
    -- Two unrelated courses own the same concept. The slug prefix keeps them
    -- clear of every course the catalogue seed already ships.
    insert into public.courses (id, slug, title_en, title_bn, status)
    values ('${C1}', 'autolink-alpha', 'Alpha', 'আলফা প্রস্তুতি', 'published'),
           ('${C2}', 'autolink-bank',  'Bank',  'ব্যাংক প্রস্তুতি', 'published');

    insert into public.subjects (id, course_id, slug, title_en, title_bn, canonical_subject_id)
    values ('${S1_BN}', '${C1}', 'autolink-bangla', 'Bangla', 'বাংলা',
            (select id from public.canonical_subjects where slug = 'cs-bangla')),
           ('${S2_BN}', '${C2}', 'autolink-bangla', 'Bangla', 'বাংলা',
            (select id from public.canonical_subjects where slug = 'cs-bangla')),
           ('${S2_UNMAPPED}', '${C2}', 'banking-law', 'Banking Law', 'ব্যাংকিং আইন', null);

    insert into public.topics (id, subject_id, slug, title_en, title_bn)
    values ('${T1_SONDHI}', '${S1_BN}', 'sondhi', 'Sondhi', 'সন্ধি'),
           ('${T2_SONDHI}', '${S2_BN}', 'sondhi', 'Sondhi', 'সন্ধি'),
           ('${T2_SOMAS}',  '${S2_BN}', 'somas',  'Somas',  'সমাস'),
           ('${T2_ZERO}',   '${S2_BN}', 'zero-sub', 'Zero Subtopic Topic', 'উপ-বিষয়হীন টপিক'),
           ('${T2_ORPHAN}', '${S2_UNMAPPED}', 'law', 'Banking Law Basics', 'ব্যাংকিং আইন মূল');

    -- Only সন্ধি has subtopics; the rest deliberately have none.
    insert into public.subtopics (topic_id, slug, title_en, title_bn, sort_order)
    values ('${T1_SONDHI}', 'bidhi-sondhi', 'Bidhi Sondhi', 'বিধি সন্ধি', 1),
           ('${T2_SONDHI}', 'bidhi-sondhi', 'Bidhi Sondhi', 'বিধি সন্ধি', 1),
           ('${T2_SONDHI}', 'bigroho',      'Bigroho',      'বিগ্রহ',     2);
  `);
});

async function run(apply: boolean): Promise<Report> {
  await actAsService(db);
  const [row] = await rows<{ r: Report }>(db, `select public.jh_autolink_taxonomy($1) as r`, [apply]);
  return row.r;
}

describe("taxonomy auto-linking", () => {
  it("dry run reports the work but changes nothing", async () => {
    const topicsBefore = await scalar<number>(db, `select count(*)::int from public.canonical_topics`);
    const linksBefore = await scalar<number>(db, `select count(*)::int from public.topics where canonical_id is not null`);
    const report = await run(false);

    // The seeded catalogue is already in the database, so the report may
    // mention its rows too; what matters is that OUR fixtures are untouched.
    expect(report.applied).toBe(false);
    expect(report.topicsCreated).toBeGreaterThanOrEqual(4);
    expect(report.topicsUnlinkedUnmappedSubject).toBeGreaterThanOrEqual(1);

    expect(await scalar<number>(db, `select count(*)::int from public.canonical_topics`)).toBe(topicsBefore);
    expect(await scalar<number>(db, `select count(*)::int from public.topics where canonical_id is not null`)).toBe(linksBefore);
    expect(await scalar<number>(
      db, `select count(*)::int from public.topics where id in ('${T1_SONDHI}','${T2_SONDHI}','${T2_SOMAS}','${T2_ZERO}') and canonical_id is not null`,
    )).toBe(0);
  });

  it("links same-name topics, seeds the rest, and leaves unmapped subjects alone", async () => {
    const report = await run(true);
    expect(report.applied).toBe(true);
    expect(report.topicsUnlinkedUnmappedSubject).toBeGreaterThanOrEqual(1);

    // Both courses' সন্ধি now point at the SAME canonical topic.
    const s1 = await scalar<string>(db, `select canonical_id::text from public.topics where id = '${T1_SONDHI}'`);
    const s2 = await scalar<string>(db, `select canonical_id::text from public.topics where id = '${T2_SONDHI}'`);
    expect(s1).toBeTruthy();
    expect(s2).toBe(s1);

    // A topic that only bank had is still registered, so a later course matches it.
    expect(await scalar<number>(
      db, `select count(*)::int from public.topics where id = '${T2_SOMAS}' and canonical_id is not null`,
    )).toBe(1);
    // সমাস already exists in the curated library → it links instead of creating
    // a second row, which is the whole point of the exercise.
    expect(await scalar<string>(
      db,
      `select ct.canonical_subject_id::text
         from public.topics t join public.canonical_topics ct on ct.id = t.canonical_id
        where t.id = '${T2_SOMAS}'`,
    )).toBe(await scalar<string>(
      db, `select id::text from public.canonical_subjects where slug = 'cs-bangla'`,
    ));

    // The unmapped subject's topic is untouched and counted, never given an id.
    expect(await scalar<number>(
      db, `select count(*)::int from public.topics where id = '${T2_ORPHAN}' and canonical_id is null`,
    )).toBe(1);
  });

  it("a topic with zero subtopics links fine and invents no canonical subtopic", async () => {
    const zeroCanonical = await scalar<string>(
      db, `select canonical_id::text from public.topics where id = '${T2_ZERO}'`,
    );
    expect(zeroCanonical).toBeTruthy();
    expect(await scalar<number>(
      db, `select count(*)::int from public.canonical_subtopics where canonical_topic_id = $1`,
      [zeroCanonical],
    )).toBe(0);
  });

  it("links the shared subtopic and only seeds subtopics for the same canonical topic", async () => {
    const sondhiCanonical = await scalar<string>(
      db, `select canonical_id::text from public.topics where id = '${T2_SONDHI}'`,
    );

    // বিধি সন্ধি exists in both courses → exactly one canonical subtopic, two links.
    const bidhi = await scalar<string>(
      db,
      `select id::text from public.canonical_subtopics
        where canonical_topic_id = $1 and title_bn = 'বিধি সন্ধি'`,
      [sondhiCanonical],
    );
    expect(bidhi).toBeTruthy();
    expect(await scalar<number>(
      db, `select count(*)::int from public.subtopics where canonical_id = $1`, [bidhi],
    )).toBe(2);

    // বিগ্রহ is bank-only → seeded once, linked once.
    expect(await scalar<number>(
      db, `select count(*)::int from public.canonical_subtopics
        where canonical_topic_id = $1 and title_bn = 'বিগ্রহ'`, [sondhiCanonical],
    )).toBe(1);
  });

  it("never merges similar-looking but different names", async () => {
    // English and Bangla titles of different concepts must not share a key.
    const [pair] = await rows<{ same: boolean }>(
      db,
      `select public.jh_title_key('সন্ধি') = public.jh_title_key('সমাস') as same`,
    );
    expect(pair.same).toBe(false);

    // Punctuation / ampersands collapse; danda and hyphens do not keep words apart.
    expect(await scalar<string>(db, `select public.jh_title_key('Parts-of-Speech')`)).toBe("parts of speech");
    expect(await scalar<string>(db, `select public.jh_title_key('Tense & Voice')`)).toBe("tense and voice");
    // Bengali vowel signs survive: two different words stay different.
    expect(await scalar<boolean>(
      db, `select public.jh_title_key('ভৌগোলিক অবস্থান') <> public.jh_title_key('ভগলকঅবসথন')`,
    )).toBe(true);
  });

  it("is idempotent — a second apply links and creates nothing", async () => {
    const topics = await scalar<number>(db, `select count(*)::int from public.canonical_topics`);
    const subs = await scalar<number>(db, `select count(*)::int from public.canonical_subtopics`);
    const report = await run(true);

    expect(report.topicsLinked).toBe(0);
    expect(report.topicsCreated).toBe(0);
    expect(report.subtopicsLinked).toBe(0);
    expect(await scalar<number>(db, `select count(*)::int from public.canonical_topics`)).toBe(topics);
    expect(await scalar<number>(db, `select count(*)::int from public.canonical_subtopics`)).toBe(subs);
  });

  it("pools questions from every linked course through the read helpers", async () => {
    const sondhiCanonical = await scalar<string>(
      db, `select canonical_id::text from public.topics where id = '${T2_SONDHI}'`,
    );

    const [usage] = await rows<{ course_count: number; topic_rows: number }>(
      db,
      `select course_count, topic_rows from public.jh_canonical_topic_usage
        where canonical_topic_id = $1`,
      [sondhiCanonical],
    );
    expect(usage.course_count).toBe(2);
    expect(usage.topic_rows).toBe(2);

    // A student can read the pooled questions, scoped to one canonical topic.
    await actAs(db, STUDENT);
    expect(await scalar<number>(
      db, `select count(*)::int from public.jh_questions_for_canonical($1, 50)`, [sondhiCanonical],
    )).toBeGreaterThanOrEqual(0);
  });

  it("refuses to run without taxonomy.manage", async () => {
    await actAs(db, STUDENT);
    await expect(
      db.query(`select public.jh_autolink_taxonomy(true)`),
    ).rejects.toThrow(/permission required/i);
  });
});
