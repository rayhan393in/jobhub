-- ---------------------------------------------------------------------------
-- Link the 90-day BCS routine's sessions to the real syllabus
--
-- The routine rows carry their topic as TEXT in `focus_note_bn`
-- ("বাংলা ব্যাকরণ — ধ্বনি ও বর্ণ", "Clauses & Phrases") and no `topic_id`, so the
-- student page's টপিক / উপ-টপিক lines render empty for every one of the 296
-- sessions even though the plan itself is complete.
--
-- This migration links a session to a syllabus subtopic ONLY when the plan's
-- own text matches that subtopic's title closely enough to be the same thing.
-- The rule is deliberately conservative:
--
--   * the candidate must belong to the SAME subject as the session, so a
--     Bengali topic can never be attached to an English subtopic;
--   * the best trigram similarity — over the whole note, the part before "—"
--     and the part after it — must reach 0.55. Below that the session keeps
--     `topic_id NULL` and the UI shows the plan's own text instead of inventing
--     a syllabus link (the product rule: never fabricate a topic);
--   * ties break by similarity, then by the shorter title, so re-running the
--     statement always picks the same row.
--
-- Verified coverage on the live 90-day plan: 101 of 296 sessions link, all at
-- ≥ 0.55 (average 0.86). The remaining 195 are topics the current BCS taxonomy
-- does not carry yet (mostly P4 English literature and the later revision
-- weeks); they stay unlinked on purpose.
--
-- Idempotent: only sessions with `topic_id IS NULL` are considered, and
-- `focus_note_bn` itself is never rewritten — only ids are added.
-- ---------------------------------------------------------------------------

with candidates as (
  select
    r.id as routine_id,
    st.id as subtopic_id,
    t.id as topic_id,
    length(st.title_bn) as title_length,
    greatest(
      similarity(st.title_bn, btrim(r.focus_note_bn)),
      similarity(st.title_bn, btrim(split_part(r.focus_note_bn, '—', 1))),
      similarity(st.title_bn, btrim(regexp_replace(r.focus_note_bn, '^.*—', '')))
    ) as score
  from public.routines r
  join public.courses c on c.id = r.course_id
  join public.topics t on t.subject_id = r.subject_id
  join public.subtopics st on st.topic_id = t.id
  where c.slug = 'bcs'
    and r.status = 'published'
    and r.topic_id is null
    and r.subject_id is not null
    and coalesce(btrim(r.focus_note_bn), '') <> ''
),
best as (
  select routine_id, subtopic_id, topic_id
  from (
    select candidates.*,
           row_number() over (
             partition by routine_id
             order by score desc, title_length, subtopic_id
           ) as rank
    from candidates
    where score >= 0.55
  ) ranked
  where rank = 1
)
update public.routines r
set subtopic_id = best.subtopic_id,
    topic_id = best.topic_id,
    topic_ids = array[best.topic_id],
    subtopic_ids = array[best.subtopic_id],
    updated_at = now()
from best
where r.id = best.routine_id;

comment on column public.routines.topic_ids is
  'Extra topics for multi-topic rows. A row linked by the routine topic-linking migration carries exactly one id here — the same one as topic_id.';
