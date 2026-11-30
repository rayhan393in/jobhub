/**
 * The 90-day BCS routine (data/bcs-routine/bcs-routine-90day.sql) must:
 *   * land the P3-or-P4 plan — three study slots a day, no MCQ column:
 *     P1 Main 120 · P2 Second 60 · P3-or-P4 45, 90 days each;
 *   * keep P3/P4 to ONE priority a day: 61 days of P3, then 29 days of P4 in
 *     which days 62–87 carry two P4 topics in a single 45-minute block and
 *     days 88–90 carry one — 55 P4 topics in all, never P3 + P4 together;
 *   * resolve each row's subject through subjects.slug, not a title guess, on
 *     the LIVE BCS titles (বাংলা ভাষা ও সাহিত্য, English Language & Literature,
 *     ভূগোল, পরিবেশ ও দুর্যোগ …), which do not match the routine's short labels;
 *   * be re-runnable without duplicating a row;
 *   * archive the previous routine rather than deleting rows a progress record
 *     still points at, and delete only genuinely unreferenced ones.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createDatabase, migrate } from "./harness";

const SQL = readFileSync(
  path.join(process.cwd(), "data", "bcs-routine", "bcs-routine-90day.sql"),
  "utf8",
);

type Counts = { rows: number; days: number; subjects: number; minutes: number };

async function snapshot(db: { query: (sql: string) => Promise<{ rows: unknown[] }> }) {
  const { rows } = await db.query(`
    select count(*)::int as rows,
           count(distinct r.routine_date)::int as days,
           count(distinct r.subject_id)::int as subjects,
           coalesce(sum(r.minutes), 0)::int as minutes
    from public.routines r
    join public.courses c on c.id = r.course_id
    where c.slug = 'bcs' and r.status = 'published' and r.archived_at is null
  `);
  return rows[0] as Counts;
}

describe("90-day BCS routine", () => {
  it("lands 3 slots × 90 days with the P3-or-P4 minutes", async () => {
    const db = await createDatabase();
    await migrate(db);
    await db.exec(SQL);

    const counts = await snapshot(db as never);
    // 90 P1 + 90 P2 + (61 P3 + 26×2 + 3 P4) = 296 rows.
    expect(counts.rows).toBe(296);
    expect(counts.days).toBe(90);
    expect(counts.subjects).toBe(10);

    const { rows: bands } = await db.query<{ slot: string; n: number; minutes: number }>(`
      select split_part(r.slot_label, ' ·', 1) as slot, count(*)::int as n,
             max(r.minutes)::int as minutes
      from public.routines r
      join public.courses c on c.id = r.course_id
      where c.slug = 'bcs'
      group by 1 order by 1
    `);
    const bySlot = new Map(bands.map((b) => [b.slot, b]));
    expect(bySlot.get("P1 Main")).toMatchObject({ n: 90, minutes: 120 });
    expect(bySlot.get("P2 Second")).toMatchObject({ n: 90, minutes: 60 });
    // 61 P3 rows + 55 P4 rows. A day's P3/P4 work stays 45 minutes even when
    // two P4 topics share the block (asserted as a day total below), so the
    // largest single row is 45.
    expect(bySlot.get("P3/P4 Third")).toMatchObject({ n: 116, minutes: 45 });
    // No MCQ column in this routine.
    expect(bySlot.has("MCQ ও ভুল বিশ্লেষণ")).toBe(false);

    // Day 1 = 2026-12-01 and the last day = 2027-02-28 (the Dec-01 edition).
    const { rows: span } = await db.query<{ first: string; last: string }>(`
      select min(routine_date)::text as first, max(routine_date)::text as last
      from public.routines r join public.courses c on c.id = r.course_id
      where c.slug = 'bcs'
    `);
    expect(span[0]).toEqual({ first: "2026-12-01", last: "2027-02-28" });

    // Day 1's P2 slot is সাধারণ বিজ্ঞান (পদার্থের অবস্থা ও ধর্ম) — a real
    // science subject_id, and the P3 slot is English, as the spec's table says.
    const { rows: day1 } = await db.query<{ slot: string; subject: string | null; title_bn: string }>(`
      select split_part(r.slot_label, ' ·', 1) as slot, su.slug as subject, r.title_bn
      from public.routines r
      join public.courses c on c.id = r.course_id
      left join public.subjects su on su.id = r.subject_id
      where c.slug = 'bcs' and r.routine_date = '2026-12-01'
      order by r.slot_label
    `);
    const day1BySlot = new Map(day1.map((row) => [row.slot, row]));
    expect(day1BySlot.get("P1 Main")?.subject).toBe("bangla");
    expect(day1BySlot.get("P1 Main")?.title_bn).toContain("ধ্বনি ও বর্ণ");
    expect(day1BySlot.get("P2 Second")?.subject).toBe("science");
    expect(day1BySlot.get("P3/P4 Third")?.subject).toBe("english");
    expect(day1BySlot.get("P3/P4 Third")?.title_bn).toContain("Clauses & Phrases");
  });

  it("keeps one P3-or-P4 priority a day and covers all 55 P4 topics", async () => {
    const db = await createDatabase();
    await migrate(db);
    await db.exec(SQL);

    // Two P4 topics on the same day share the 45-minute block: the label says
    // so, and the day's P3/P4 minutes stay 45 — not 90.
    const { rows: shared } = await db.query<{ day: string; n: number; minutes: number }>(`
      select r.routine_date::text as day, count(*)::int as n, sum(r.minutes)::int as minutes
      from public.routines r join public.courses c on c.id = r.course_id
      where c.slug = 'bcs' and r.slot_label like 'P3/P4 Third%'
      group by 1 having count(*) > 1 order by 1
    `);
    expect(shared).toHaveLength(26);
    for (const row of shared) {
      expect(row.n).toBe(2);
      expect(row.minutes).toBe(45);
      // P4 starts on day 62 = 2027-01-31 and runs to day 87 = 2027-02-25.
      expect(row.day >= "2027-01-31" && row.day <= "2027-02-25").toBe(true);
    }

    // Every other day has exactly one P3/P4 row, and no day loses the slot.
    const { rows: perDay } = await db.query<{ n: number; days: number }>(`
      select n, count(*)::int as days from (
        select r.routine_date, count(*)::int as n
        from public.routines r join public.courses c on c.id = r.course_id
        where c.slug = 'bcs' and r.slot_label like 'P3/P4 Third%'
        group by 1) x
      group by 1 order by 1
    `);
    expect(perDay).toEqual([
      { n: 1, days: 64 },
      { n: 2, days: 26 },
    ]);

    // 55 P4 topics in total, and the P4 block never repeats a subject that day.
    const { rows: p4 } = await db.query<{ topics: number }>(`
      select count(*)::int as topics
      from public.routines r join public.courses c on c.id = r.course_id
      where c.slug = 'bcs' and r.slot_label like 'P3/P4 Third%' and r.routine_date >= '2027-01-31'
    `);
    expect(p4[0].topics).toBe(55);

    const { rows: dup } = await db.query<{ day: string; subject: string }>(`
      select r.routine_date::text as day, su.slug as subject
      from public.routines r join public.courses c on c.id = r.course_id
      left join public.subjects su on su.id = r.subject_id
      where c.slug = 'bcs'
      group by 1, 2 having count(*) > 1
    `);
    expect(dup).toEqual([]);
  });

  it("is idempotent on re-run, archiving referenced rows and deleting only orphans", async () => {
    const db = await createDatabase();
    await migrate(db);
    await db.exec(SQL);
    const first = await snapshot(db as never);
    await db.exec(SQL);
    expect(await snapshot(db as never)).toEqual(first);

    // Two stale rows outside the 90-day set: one referenced by a published
    // exam, one referenced by nothing.
    await db.exec(`
      reset role;
      insert into public.routines (course_id, kind, routine_date, title_bn, status, slot_label)
      select id, 'daily', '2026-11-01', 'পুরোনো · রেফারেন্সড', 'published', 'পুরোনো স্লট'
        from public.courses where slug = 'bcs';
      insert into public.routines (course_id, kind, routine_date, title_bn, status, slot_label)
      select id, 'daily', '2026-11-02', 'পুরোনো · এতিম', 'published', 'পুরোনো স্লট'
        from public.courses where slug = 'bcs';

      insert into public.exam_schedules
        (course_id, kind, title_en, title_bn, starts_at, ends_at, result_release_at,
         duration_minutes, question_count, total_marks, status, routine_id)
      select r.course_id, 'daily_live', 'stale', 'stale', '2026-11-01T11:00:00Z',
             '2026-11-01T12:00:00Z', '2026-11-01T12:30:00Z', 60, 100, 100, 'published', r.id
        from public.routines r where r.title_bn = 'পুরোনো · রেফারেন্সড';
    `);

    await db.exec(SQL);

    const { rows: stale } = await db.query<{ title_bn: string; status: string }>(`
      select title_bn, status from public.routines
       where title_bn in ('পুরোনো · রেফারেন্সড', 'পুরোনো · এতিম') order by title_bn
    `);
    // The referenced row survives as archived; the orphan is gone.
    expect(stale).toEqual([{ title_bn: "পুরোনো · রেফারেন্সড", status: "archived" }]);

    // And the fresh 90-day rows are all published.
    expect((await snapshot(db as never)).rows).toBe(296);
  });
});

describe("90-day BCS routine · plan binding", () => {
  it("binds every imported day to the course plan and derives the plan's span", async () => {
    const db = await createDatabase();
    await migrate(db);
    await db.exec(SQL);

    const { rows: plans } = await db.query<{
      status: string;
      start_date: string | null;
      end_date: string | null;
      duration_days: number;
      bound: number;
      days: number;
    }>(`
      select p.status, p.start_date::text, p.end_date::text, p.duration_days,
             (select count(*)::int from public.routines r where r.plan_id = p.id) as bound,
             (select count(distinct r.routine_date)::int from public.routines r where r.plan_id = p.id) as days
        from public.routine_plans p
        join public.courses c on c.id = p.course_id
       where c.slug = 'bcs'
    `);

    expect(plans).toHaveLength(1);
    // 296 sessions over 90 days, none of them left unbound — an unbound row is
    // invisible to the student planner, which is the whole bug this guards.
    expect(plans[0]).toMatchObject({
      status: "published",
      start_date: "2026-12-01",
      end_date: "2027-02-28",
      duration_days: 90,
      bound: 296,
      days: 90,
    });

    const { rows: unbound } = await db.query<{ n: number }>(`
      select count(*)::int as n
        from public.routines r join public.courses c on c.id = r.course_id
       where c.slug = 'bcs' and r.plan_id is null
    `);
    expect(unbound[0].n).toBe(0);
  });

  it("creates a plan when the course has none, and stays idempotent", async () => {
    const db = await createDatabase();
    await migrate(db);
    await db.exec(`reset role; delete from public.routine_plans;`);
    await db.exec(SQL);

    const { rows: first } = await db.query<{ id: string; start_date: string; days: number }>(`
      select p.id, p.start_date::text, p.duration_days as days
        from public.routine_plans p join public.courses c on c.id = p.course_id
       where c.slug = 'bcs'
    `);
    expect(first).toHaveLength(1);
    expect(first[0].start_date).toBe("2026-12-01");
    expect(first[0].days).toBe(90);

    // A second import must reuse the same plan, not mint a duplicate.
    await db.exec(SQL);
    const { rows: second } = await db.query<{ id: string; start_date: string; days: number }>(`
      select p.id, p.start_date::text, p.duration_days as days
        from public.routine_plans p join public.courses c on c.id = p.course_id
       where c.slug = 'bcs'
    `);
    expect(second).toEqual(first);
  });
});
