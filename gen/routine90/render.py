#!/usr/bin/env python3
"""Render the 90-day BCS routine as an idempotent SQL file.

    cd gen/routine90 && python3 render.py

Output: data/bcs-routine/bcs-routine-90day.sql — the reviewable artefact.

Design:
  * three study slots per day, no MCQ column (V4 specification):
    P1 Main 120 min · P2 Second 60 min · P3-or-P4 Third 45 min;
  * days 62–87 carry TWO P4 topics in the same 45-minute block. They are written
    as two rows (one per subject) whose slot_label spells the shared block, so
    the day still totals 45 minutes for P3/P4 and each subject keeps its own
    id — the optional 1:1 mapping `routine_topic_links` then has a row to hang
    the topic's subtopics on. A day never mixes P3 and P4;
  * a routine row is unique on (course, kind, date, subject, topic, slot), so
    every insert is `on conflict ... do update` — re-running is safe;
  * old routine rows for the BCS course are ARCHIVED, never deleted, unless
    nothing references them (mirrors the 60-day file's guard);
  * slot_label keeps the "P1 Main" / "P2 Second" / "P3/P4 Third" prefixes: the
    web sheet and src/lib/routine-priorities.ts group rows by that prefix.
"""
from datetime import date
from pathlib import Path

from data import (
    DAYS,
    MAIN_BY_DAY,
    PHASES,
    SECOND_BY_DAY,
    SLOTS,
    START,
    SUBJECT_LABEL,
    THIRD_BY_DAY,
    date_for_day,
    phase_for_day,
)

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data/bcs-routine/bcs-routine-90day.sql"

# How many topics that day's 45-minute block covers. Two topics do not make the
# block 90 minutes; the label says so explicitly.
SHARED_BLOCK = "P3/P4 Third · ৪৫ মিনিট (দুটি টপিক)"

ROWS = []


def li(text: str) -> str:
    """SQL string literal, single-quoted, safe for the routine's Bengali text."""
    return "'" + str(text).replace("'", "''") + "'"


def arr(items) -> str:
    return "array[" + ", ".join(li(i) for i in items) + "]::text[]"


def add(day, band, subject_key, topic, subs, minutes, slot_label, task_kind):
    ROWS.append(
        {
            "day": day,
            "band": band,
            "routine_date": date_for_day(day).isoformat(),
            "week_index": ((day - 1) // 7) + 1,
            "phase": phase_for_day(day),
            "subject_slug": subject_key,
            "topic_bn": topic,
            "subtopic_bns": subs,
            "minutes": minutes,
            "slot_label": slot_label,
            "task_kind": task_kind,
        }
    )


def task_kind(topic: str) -> str:
    if "Revision" in topic or "previous BCS" in topic:
        return "revision"
    return "study"


for day in range(1, DAYS + 1):
    _d, key, topic, subs = MAIN_BY_DAY[day]
    add(day, "p1", key, topic, subs, SLOTS["p1"]["minutes"], SLOTS["p1"]["label"], task_kind(topic))

    _d, key, topic, subs = SECOND_BY_DAY[day]
    add(day, "p2", key, topic, subs, SLOTS["p2"]["minutes"], SLOTS["p2"]["label"], task_kind(topic))

    _d, entries = THIRD_BY_DAY[day]
    label = SHARED_BLOCK if len(entries) > 1 else SLOTS["p3"]["label"]
    for key, topic, subs in entries:
        add(day, "p3", key, topic, subs, SLOTS["p3"]["minutes"], label, task_kind(topic))


HEADER = f"""-- ============================================================================
-- JobHub — BCS Preliminary ৯০ দিনের পূর্ণাঙ্গ রুটিন (V4)
--        P3 অথবা P4 · প্রতিদিন কোনো একটি, কখনো দুটো একসঙ্গে নয়
-- ============================================================================
-- দিন ১ = {START.isoformat()} (শনিবার) · দিন {DAYS} = {date_for_day(DAYS).isoformat()}
--
-- দৈনিক সময়: P1 ২ ঘণ্টা + P2 ১ ঘণ্টা + P3 অথবা P4 ৪৫ মিনিট = ৩ ঘণ্টা ৪৫ মিনিট।
-- MCQ/Revision কলাম নেই — তাই প্রতিদিন তিনটি স্লট, MCQ সারি আর তৈরি হয় না।
--
-- প্রথম ৬১ দিন P3, পরের ২৯ দিন P4। P4-এর ৫৫টি Topic ২৯ দিনে শেষ করতে
-- দিন ৬২–৮৭-এ একই P4 ব্লকে দুটি করে Topic (২৬ × ২ = ৫২) এবং দিন ৮৮–৯০-এ
-- একটি করে (৩) = ৫৫। দুটিই P4-এর, P3 নয়; কোনো দিন P3 ও P4 একসঙ্গে নেই।
--
-- পুরোনো রুটিন ডিলিট হয় না (পরীক্ষা বা progress থেকে রেফারেন্স থাকলে
-- আর্কাইভ, নাহলে মুছে ফেলা হয়), ঠিক যেমন bcs-routine-60day.sql করে।
--
-- ROLLBACK: পুরোনো রুটিন আর্কাইভ করা আছে (status='archived'); ফেরাতে
--   update public.routines set status='published', archived_at=null
--    where course_id = <bcs> and status='archived';
-- ============================================================================

begin;

-- পুরোনো সক্রিয় BCS রুটিন সরানো। আগে আর্কাইভ, পরে (রেফারেন্সহীন) সারি মুছে
-- ফেলা — ৬০ দিনের ফাইলে অর্ডারটা উল্টো ছিল, ফলে delete-এর guard কখনোই
-- কাজ করত না: update ঠিক তার আগেই সব সারি archived করে দিত।
update public.routines r
   set archived_at = now(), status = 'archived', updated_at = now()
  from public.courses c
 where c.id = r.course_id and c.slug = 'bcs'
   and r.status = 'published';

delete from public.routines r
using public.courses c
where c.id = r.course_id and c.slug = 'bcs'
  and r.status = 'archived'
  and not exists (select 1 from public.exam_schedules es
                   where es.routine_id = r.id
                      or r.id = any (coalesce(es.routine_ids, '{{}}'::uuid[])))
  and not exists (select 1 from public.study_plan_assignments a where a.routine_id = r.id)
  and not exists (select 1 from public.routine_progress rp where rp.routine_id = r.id);

commit;
"""

STAGE = "public.jh_r90_stage"

STAGE_DDL = f"""
-- Scratch table for the day rows. The same DDL is used by the chunked apply
-- script, which stages the days in several small calls because the whole plan
-- is larger than one Supabase SQL-editor request.
create table if not exists {STAGE} (
  day_no        smallint not null,
  band          text not null,
  ordinal       smallint not null,   -- 1 = first topic of the slot, 2 = the second P4 topic
  routine_date  date not null,
  phase         text not null,
  week_index    smallint not null,
  subject_id    uuid,
  topic_bn      text not null,
  subtopic_bns  text[] not null default '{{}}',
  minutes       smallint not null,
  slot_label    text not null,
  task_kind     text not null,
  primary key (day_no, band, ordinal)
);
"""

PHASE_CASE = "case\n" + "".join(
    f"         when day_no <= {hi} then {li(label)}\n" for _lo, hi, label in PHASES
) + "       end"


def value_tuple(row, ordinal: int) -> str:
    """Only the facts that differ per row; every repeated label is derived in SQL.

    Spelling the slot label, the routine title and the focus note into all 300
    tuples would triple the file for no information — each one is built from
    these columns instead.
    """
    return "  ({}, {}, {}, {}, {}, {}, {}, {})".format(
        row["day"],
        li(row["band"]),
        ordinal,
        li(row["subject_slug"]),
        li(row["topic_bn"]),
        arr(row["subtopic_bns"]),
        row["minutes"],
        li(row["slot_label"]),
    )


def batches(days_per_batch: int = 5):
    """One self-contained statement per batch of days.

    The whole 90-day plan is larger than the Supabase SQL editor accepts in a
    single call, so each batch is an independent statement that can be run on
    its own, in order.
    """
    out = []
    for start in range(0, DAYS, days_per_batch):
        lo, hi = start + 1, min(start + days_per_batch, DAYS)
        chunk = [r for r in ROWS if lo <= r["day"] <= hi]
        # ordinal restarts per (day, band): rows share the slot, not the minutes.
        seen = {}
        tuples = []
        for row in chunk:
            key = (row["day"], row["band"])
            seen[key] = seen.get(key, 0) + 1
            tuples.append(value_tuple(row, seen[key]))
        out.append((lo, hi, ",\n".join(tuples)))
    return out


def insert_statement(body: str) -> str:
    return f"""
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
seed(day_no, band, ordinal, subject_slug, topic_bn, subtopic_bns, minutes, slot_label) as (
  values
{body}
),
built as (
  select b.course_id,
         s.day_no,
         s.ordinal,
         date '{START.isoformat()}' + (s.day_no - 1) as routine_date,
         ((s.day_no - 1) / 7) + 1 as week_index,
         s.band, s.topic_bn, s.subtopic_bns, s.minutes, s.slot_label,
         {PHASE_CASE.replace(chr(10), chr(10) + '  ')} as phase,
         (select su.id from public.subjects su
           where su.course_id = b.course_id and su.slug = s.subject_slug limit 1) as subject_id
    from seed s cross join bcs b
)
insert into {STAGE}
  (day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
   subtopic_bns, minutes, slot_label, task_kind)
select day_no, band, ordinal, routine_date, phase, week_index, subject_id, topic_bn,
       subtopic_bns, minutes, slot_label,
       case when band = 'p3' and (topic_bn like '%Revision%' or topic_bn like '%previous BCS%')
            then 'revision' else 'study' end
  from built;
"""


# Turns the staged facts into routine rows. Every repeated Bengali label (the
# slot name, the routine title, the focus note) is spelled once here rather than
# per row, and the run is idempotent through the existing unique index.
PUBLISH = """
with bcs as (select id as course_id from public.courses where slug = 'bcs'),
r as (
  select g.*,
         -- A shared 45-minute block is written as two subject rows. Storing 45
         -- on each would make the day claim 90 minutes, so the block's duration
         -- is shared out across its topics, remainder first: 45 becomes 23 + 22
         -- rather than 22 + 22, so the day still totals exactly 45.
         (g.minutes / count(*) over (partition by g.day_no, g.band)
          + case when g.ordinal <= g.minutes % count(*) over (partition by g.day_no, g.band)
                 then 1 else 0 end)::smallint as block_minutes,
         case g.band
           when 'p1' then 'P1 Main'
           when 'p2' then 'P2 Second'
           else 'P3/P4 Third'
         end as slot_name,
         case g.band
           when 'p1' then 'P1 Main'
           when 'p2' then 'P2 Second'
           else 'P3/P4 Third'
         end
         || ' — ' || case
              when array_length(g.subtopic_bns, 1) is not null
                then g.topic_bn || ' (' || array_to_string(g.subtopic_bns, ', ') || ')'
              else g.topic_bn
            end as slot_title,
         case
           when array_length(g.subtopic_bns, 1) is not null
             then g.topic_bn || ' — ' || array_to_string(g.subtopic_bns, ', ')
           else g.topic_bn
         end as focus_bn
    from public.jh_r90_stage g
)
insert into public.routines
  (course_id, kind, routine_date, title_en, title_bn, subject_id, minutes,
   focus_note_bn, slot_label, target_bn, task_kind, week_index, status, created_by)
select b.course_id, 'daily', r.routine_date,
       'দিন ' || r.day_no || ' · ' || r.phase || ' · ' || r.slot_title,
       'দিন ' || r.day_no || ' · ' || r.phase || ' · ' || r.slot_title,
       r.subject_id, r.block_minutes,
       r.focus_bn, r.slot_label, null, r.task_kind, r.week_index, 'published', null
  from r cross join bcs b
on conflict (course_id, kind, routine_date, subject_id, topic_id, slot_label) do update
  set title_bn = excluded.title_bn,
      title_en = excluded.title_en,
      minutes = excluded.minutes,
      focus_note_bn = excluded.focus_note_bn,
      task_kind = excluded.task_kind,
      week_index = excluded.week_index,
      status = 'published',
      archived_at = null,
      updated_at = now();

drop table if exists public.jh_r90_stage;
"""


def main():
    parts = [HEADER, STAGE_DDL]
    for lo, hi, body in batches():
        parts.append(f"\n-- ── দিন {lo}–{hi} ──{insert_statement(body)}")
    parts.append(PUBLISH)
    sql = "".join(parts)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(sql, encoding="utf-8")
    print(OUT, len(sql), "bytes,", len(ROWS), "rows,", len(batches()), "batches")


if __name__ == "__main__":
    main()
