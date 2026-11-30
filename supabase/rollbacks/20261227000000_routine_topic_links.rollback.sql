-- ---------------------------------------------------------------------------
-- Rollback for 20261227000000_routine_topic_links.sql
--
-- Fully reversible: the migration only ADDED ids to routines.topic_id,
-- subtopic_id, topic_ids and subtopic_ids. It never changed a title, a date, a
-- minute count or a status, and `focus_note_bn` still holds the original text —
-- so clearing the ids restores the plan exactly.
--
-- Run it only for the sessions the migration could have touched (BCS, published,
-- carrying the id arrays it writes), so a manually curated link added later is
-- not thrown away.
-- ---------------------------------------------------------------------------

update public.routines r
set topic_id = null,
    subtopic_id = null,
    topic_ids = null,
    subtopic_ids = null,
    updated_at = now()
from public.courses c
where c.id = r.course_id
  and c.slug = 'bcs'
  and r.status = 'published'
  and r.subtopic_id is not null
  and r.subtopic_ids = array[r.subtopic_id]
  and r.topic_ids = array[r.topic_id];
