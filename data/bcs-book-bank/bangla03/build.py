#!/usr/bin/env python3
"""
Batch 03 — অমৃত বাংলা: "বাংলা ভাষা ও ব্যাকরণ" অনুশীলনী।

উৎস: ব্যবহারকারীর আপলোড করা ১৯টি স্ক্যান (image-23 … image-41) — অমৃত বাংলা
বইয়ের "বাংলা ভাষা ও ব্যাকরণ" অধ্যায়ের অনুশীলনী।

স্ক্যানের গঠন (যাচাই করা): প্রতিটি ছবি = বইয়ের এক পৃষ্ঠা, দুই কলামে ~২৪টি
প্রশ্ন। পৃষ্ঠা নম্বর = ৮২৮ + (ছবি নম্বর − ২৩); ছাপা ফোলিও দিয়ে যাচাই:
image-23→৮২৮, image-24→৮২৯, image-25→৮৩০, image-26→৮৩১, image-27→৮৩২,
image-28→৮৩৩, image-29→৮৩৪।

Source-Verified নিয়ম (README + ব্যাচ ০২): বইয়ের নিজের চার অপশন ও ছাপা
পৃষ্ঠা থাকলে সারি `approved` + `is_verified = true`। এখানে সব সারির অপশন ও
উত্তরই বইয়ে ছাপা, তাই সবগুলো verified-eligible (`book_options = true`)।
তবু এগুলো বিসিএস বিগত বছরের প্রশ্ন নয় — `exam_name`/`year` খালি, যাতে
past-paper frequency-তে কখনো না ঢোকে।

একাধিক উত্তর ছাপা থাকলে (`উ. ক, খ`) বা অপশন কাটা পড়লে সারি বাদ — `SKIPPED`-এ
কারণসহ, কারণ একটিমাত্র `correct_option`-এ দুই উত্তর ফেলা যায় না।
"""

import csv
import json
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]

COURSE = "599509ae-c4c3-440a-9463-802a4efc7a0c"
SUBJECT_BN = "বাংলা ভাষা ও সাহিত্য"
TOPIC_BN = "বাংলা ভাষা ও ব্যাকরণ"
BOOK = "অমৃত বাংলা (বিসিএস প্রস্তুতি)"
AUTHOR = "অমৃত"
BATCH = "bcs-book-bank-03"

from rows_grammar import ROWS, SKIPPED  # noqa: E402

LETTERS = ("A", "B", "C", "D")
BN_LETTER = {"A": "ক", "B": "খ", "C": "গ", "D": "ঘ"}


def build():
    rows, dropped = [], list(SKIPPED)

    for page, qno, section, subtopic, statement, options, ans, expl in ROWS:
        opts = [o.strip() for o in options]
        stmt = statement.strip()

        if len(opts) != 4 or any(not o for o in opts):
            dropped.append((page, qno, "অপশন অসম্পূর্ণ"))
            continue
        if len(set(opts)) != 4:
            dropped.append((page, qno, "একই অপশন দুইবার"))
            continue
        if len(stmt) < 8:
            dropped.append((page, qno, "প্রশ্ন খুব ছোট"))
            continue
        if ans not in LETTERS:
            dropped.append((page, qno, "ছাপা উত্তর একাধিক/অস্পষ্ট"))
            continue

        rows.append({
            "statement": stmt,
            "statement_bn": "",
            "option_a": opts[0], "option_b": opts[1],
            "option_c": opts[2], "option_d": opts[3],
            "correct": ans,
            "explanation": expl.strip(),
            "difficulty": "medium",
            "source_type": "manual",
            "source_title": BOOK,
            "author": AUTHOR,
            "book_chapter": section,
            "book_page": page,
            "source_file_id": "",
            "source_locator": f"বই পৃ. {page} · প্রশ্ন {qno}",
            "source_url": "",
            "exam_name": "", "exam_year": "",
            "subject_bn": SUBJECT_BN,
            "topic_bn": TOPIC_BN,
            "subtopic_bn": subtopic,
            "official_paper_crosschecked": "false",
            "provenance_note": (
                f"অমৃত বাংলা বইয়ের {section} অনুশীলনী, পৃ. {page}, প্রশ্ন {qno} "
                f"থেকে হুবহু ট্রান্সক্রাইব; বইয়ে ছাপা উত্তর: উ. {BN_LETTER[ans]}"
            ),
            # বইয়ের নিজের চার অপশন + ছাপা উত্তর + ছাপা পৃষ্ঠা ⇒ Source Verified
            "book_options": True,
        })

    seen, unique = set(), []
    for row in rows:
        if row["statement"] in seen:
            dropped.append((row["book_page"], None, f"পুনরাবৃত্ত প্রশ্ন: {row['statement'][:30]}"))
            continue
        seen.add(row["statement"])
        unique.append(row)
    return unique, dropped


def render_sql(rows):
    payload = json.dumps(rows, ensure_ascii=False).replace("$rows$", "$rows $")
    return f"""-- ---------------------------------------------------------------------------
-- JobHub — BCS book-based question bank, batch 03
-- অমৃত বাংলা: "বাংলা ভাষা ও ব্যাকরণ" অনুশীলনী (বই পৃ. ৮২৮–৮৩৪ …)
--
-- Source: the user's photographed pages (image-23 … image-41), transcribed at 4x.
-- Rule (user's decision): book options + printed page ⇒ Source Verified, so
-- these land approved + is_verified = true. They are book exercises, NOT BCS
-- past papers — exam_name/year stay NULL so they never feed past-paper frequency.
--
-- Idempotent: duplicates skipped on the statement fingerprint; subject, topic and
-- subtopic resolved by NAME inside the course (no hard-coded uuids).
-- ---------------------------------------------------------------------------
begin;

do $bb3$
declare
  v_course uuid := '{COURSE}';
  v_author uuid; v_subject uuid; v_topic uuid; v_subtopic uuid;
  v_created int := 0; v_skipped int := 0; r jsonb; v_verified boolean;
  v_rows jsonb := $rows${payload}$rows$;
begin
  select p.id into v_author
    from public.profiles p join public.roles ro on ro.id = p.role_id
   where ro.name_en = 'super_admin' order by p.created_at limit 1;
  if v_author is null then
    select p.id into v_author from public.profiles p order by p.created_at limit 1;
  end if;

  for r in select value from jsonb_array_elements(v_rows) loop
    v_subject := null; v_topic := null; v_subtopic := null;

    select s.id into v_subject from public.subjects s
     where s.course_id = v_course and s.title_bn = r->>'subject_bn' limit 1;

    select t.id into v_topic from public.topics t
      join public.subjects s on s.id = t.subject_id
     where s.course_id = v_course and s.title_bn = r->>'subject_bn'
       and t.title_bn = r->>'topic_bn' limit 1;

    if v_topic is not null and coalesce(r->>'subtopic_bn','') <> '' then
      select st.id into v_subtopic from public.subtopics st
       where st.topic_id = v_topic and st.title_bn = r->>'subtopic_bn' limit 1;
    end if;

    if exists (select 1 from public.questions qq
                where qq.course_id = v_course
                  and qq.fingerprint = encode(digest(btrim(r->>'statement'),'sha256'),'hex')) then
      v_skipped := v_skipped + 1; continue;
    end if;

    v_verified := coalesce((r->>'book_options')::boolean, false);

    insert into public.questions (
      course_id, subject_id, topic_id, subtopic_id,
      statement, statement_bn, option_a, option_b, option_c, option_d,
      correct_option, explanation, difficulty, source, source_type, year,
      status, is_verified, fingerprint, external_ref,
      source_title, source_locator, source_url, source_file_id,
      book_chapter, book_page, author, edition, exam_name, created_by
    ) values (
      v_course, v_subject, v_topic, v_subtopic,
      r->>'statement', nullif(r->>'statement_bn',''),
      r->>'option_a', r->>'option_b', r->>'option_c', r->>'option_d',
      case upper(btrim(r->>'correct'))
        when 'A' then 0 when 'B' then 1 when 'C' then 2 when 'D' then 3 end,
      r->>'explanation',
      case when r->>'difficulty' in ('easy','medium','hard') then r->>'difficulty' else 'medium' end,
      (r->>'source_title') || ' — ' || (r->>'source_locator'),
      'manual', null,
      case when v_verified then 'approved' else 'draft' end,
      v_verified,
      encode(digest(btrim(r->>'statement'),'sha256'),'hex'),
      '{BATCH}-' || lpad((v_created + v_skipped + 1)::text, 3, '0'),
      nullif(r->>'source_title',''), nullif(r->>'source_locator',''),
      nullif(r->>'source_url',''), nullif(r->>'source_file_id',''),
      nullif(r->>'book_chapter',''),
      case when coalesce(r->>'book_page','') ~ '^[0-9]+$' then (r->>'book_page')::int else null end,
      nullif(r->>'author',''), null, nullif(r->>'exam_name',''), v_author
    );
    v_created := v_created + 1;
  end loop;

  raise notice 'bcs-book-bank-03: % created, % skipped', v_created, v_skipped;
end;
$bb3$;

commit;
"""


def main():
    rows, dropped = build()

    (HERE / "_rows03.json").write_text(
        json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    (HERE / "_skipped03.json").write_text(
        json.dumps([{"page": p, "q_no": q, "reason": r} for p, q, r in dropped],
                   ensure_ascii=False, indent=1), encoding="utf-8")

    cols = ["statement", "statement_bn", "option_a", "option_b", "option_c", "option_d",
            "correct", "explanation", "difficulty", "source_type", "source_title", "author",
            "book_chapter", "book_page", "source_file_id", "source_locator", "source_url",
            "exam_name", "exam_year", "subject_id", "subject_bn", "topic_id", "topic_bn",
            "subtopic_id", "subtopic_bn", "official_paper_crosschecked", "provenance_note"]
    for target in (HERE, ROOT / "data/bcs-book-bank"):
        (target / "bcs-book-bank-questions-03.csv").write_text("", encoding="utf-8")
        with (target / "bcs-book-bank-questions-03.csv").open("w", encoding="utf-8-sig", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols, extrasaction="ignore")
            w.writeheader()
            w.writerows(rows)

    sql = render_sql(rows)
    (ROOT / "data/bcs-book-bank/bcs-book-bank-questions-03.sql").write_text(sql, encoding="utf-8")
    (HERE / "bcs-book-bank-questions-03.sql").write_text(sql, encoding="utf-8")

    print(f"rows={len(rows)} dropped={len(dropped)}")
    print("pages:", dict(sorted(Counter(r['book_page'] for r in rows).items())))
    print("subtopics:", dict(Counter(r['subtopic_bn'] for r in rows)))


if __name__ == "__main__":
    main()
