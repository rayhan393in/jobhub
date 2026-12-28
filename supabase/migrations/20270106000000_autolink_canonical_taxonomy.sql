-- ---------------------------------------------------------------------------
-- ২০২৭-০১-০৬ · সাধারণ টপিক/সাব-টপিক স্বয়ংক্রিয়ভাবে লিংক
--
-- সমস্যা
--   বিসিএস ও অন্য চাকরির কোর্সে একই টপিক (সন্ধি, Parts of Speech, শতকরা …)
--   আলাদা সারিতে বসে থাকে। ফলে প্রশ্নগুলোও আলাদা হয়ে যায় — একই প্রশ্ন দুই
--   জায়গায় লেখা হয়, এক জায়গায় সংশোধন করলে অন্য জায়গায় পুরোনো থাকে।
--
-- সমাধান
--   ট্যাক্সোনমির একটি "ক্যানোনিকাল" লাইব্রেরি (canonical_topics /
--   canonical_subtopics) আগেই আছে। এই মাইগ্রেশন সেটাকে ভরে ও লিংক করে:
--     ১. বিষয় (subject) আগে থেকেই canonical_subject_id-এ ম্যাপ করা থাকলে,
--        তার ভেতরের হুবহু একই নামের টপিক বিদ্যমান ক্যানোনিকাল টপিকে যুক্ত হয়;
--     ২. বিদ্যমান না থাকলে একবার ক্যানোনিকাল সারি তৈরি হয় (subject_group =
--        'auto-linked'), যাতে পরের কোর্স সেটাই ব্যবহার করে — নতুন শাখা গজায় না;
--     ৩. একই ভাবে সাব-টপিক: প্রতিটি ক্যানোনিকাল টপিকের নিচে নাম-ভিত্তিক
--        canonical_subtopics সিড হয় এবং কোর্সের সাব-টপিক সেখানে যুক্ত হয়।
--
-- নিয়ম (জোর করে কিছু মেলা হয় না)
--   * শুধু বিষয়-ম্যাপ করা টপিক নিয়ে কাজ হয়; অম্যাপকৃত বিষয়ের ১৫৪টি টপিক
--     অক্ষত থাকে (রিপোর্টে গোনা হয়, বদলানো হয় না)।
--   * মেলানো হয় "হুবহু" — jh_title_key (NFC → lower → &→and → অ-আলফানিউমেরিক
--     এক স্পেস)। কোনো contains/trigram নয়: ভিন্ন অর্থের কাছাকাছি নাম
--     (Higher Math বনাম Mathematics) কখনো এক হয় না।
--   * প্রাচীন jh_title_norm (বাংলা কার/চিহ্ন ফেলে দেয়) ব্যবহার করা হয়নি —
--     সেটি "ভৌগোলিক অবস্থান" আর "ভগলকঅবসথন" এক করে ফেলে।
--   * সাব-টপিক ছাড়া টপিক সম্পূর্ণ স্বাভাবিক: কোনো ধাপেই সাব-টপিক ধরে নেওয়া
--     হয় না, লিংক শুধু থাকলে হয়। UI-ও ০ সাব-টপিকে টপিক নিজেই বেছে নিতে দেয়।
--   * কিছুই মুছে ফেলা হয় না — কেবল canonical_id সেট হয়।
--
-- প্রয়োগ (ধাপে ধাপে, ড্রাই-রান আগে)
--   select public.jh_autolink_taxonomy(false);   -- শুধু সংখ্যা দেখায়
--   select public.jh_autolink_taxonomy(true);    -- সত্যিই লিংক করে
--   ফাংশনটি idempotent — দ্বিতীয়বার চালালে নতুন কিছু যুক্ত হয় না।
--
-- প্রথম প্রয়োগের ফল (২০২৬-১১-২৬, দুই ধাপে)
--   ধাপ ১: টপিক লিংক ৯, নতুন ক্যানোনিকাল টপিক ২৬৩, সাব-টপিক লিংক ৫০২।
--   ধাপ ২ (সব কোর্স থেকে সাব-টপিক সিড করার পর): আরও ১৩০ সাব-টপিক লিংক।
--   মোট: ৩৮৬ ক্যানোনিকাল টপিক, ৬৩২ ক্যানোনিকাল সাব-টপিক,
--         ৩৫৪/৫০৮ টপিক এবং ৬৩২/১০৬২ সাব-টপিক লিংকড।
--   ৩৭টি টপিক এখন ২+ কোর্সে শেয়ার হয় (৩টি ৪ কোর্সে); Parts of Speech-এ
--   ৪ কোর্স মিলে ৫০৩টি প্রশ্ন এক জায়গায় পাওয়া যায়।
--   বাকি ৪২৫টি সাব-টপিকের বিষয়ই ক্যানোনিকাল বিষয়ে ম্যাপ করা নেই (ইচ্ছাকৃত
--   বাদ), ৫টির নাম সত্যিই আলাদা — কোনোটা জোর করে মেলানো হয়নি।
--
-- রোলব্যাক
--   drop function public.jh_questions_for_canonical(uuid, integer);
--   drop function public.jh_autolink_taxonomy(boolean);
--   drop view public.jh_canonical_topic_usage;
--   update public.subtopics set canonical_id = null where canonical_id in
--     (select id from public.canonical_subtopics);
--   update public.topics set canonical_id = null where canonical_id in
--     (select id from public.canonical_topics where subject_group = 'auto-linked');
--   delete from public.canonical_subtopics
--    where canonical_topic_id in (select id from public.canonical_topics
--                                   where subject_group = 'auto-linked');
--   delete from public.canonical_topics where subject_group = 'auto-linked';
--   (auto-linked সারিগুলো আগে থেকে থাকলে সেগুলো মুছবেন না — শুধু নতুনগুলো।)
-- ---------------------------------------------------------------------------

-- ── ০ · নাম-মেলানোর চাবি ────────────────────────────────────────────────────
--  NFC (বাংলা যুক্তাক্ষর এক রূপে), lower, '&'→' and ', অ-আলফানিউমেরিক/বাংলা
--  অক্ষর ছাড়া সব এক স্পেস। বাংলা রেঞ্জ U+0980–U+09FF এবং ZWNJ/ZWJ রাখা হয়,
--  তাই যুক্তাক্ষর ও কার-চিহ্ন অটুট থাকে — sirf বানানই আলাদা করে।
create or replace function public.jh_title_key(p_title text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select btrim(
           regexp_replace(
             lower(normalize(replace(coalesce(p_title, ''), '&', ' and '), NFC)),
             '[^[:alnum:]' || chr(2432) || '-' || chr(2559)
               || chr(8204) || chr(8205) || ']+',
             ' ',
             'g'
           )
         );
$$;

revoke all on function public.jh_title_key(text) from public, anon;
grant execute on function public.jh_title_key(text) to authenticated, service_role;

-- ── ১ · কোন কোর্স-বিষয়টি "প্রতিনিধি" ───────────────────────────────────────
--  সাব-টপিক সিড করার সময় একটিই কোর্স বাছতে হয়, নাহলে একই নাম ৪ বার তৈরি হবে।
--  অগ্রাধিকার: বিসিএস → যার টপিক সবচেয়ে বেশি → sort_order।
create or replace function public.jh_canonical_representative_subject(p_canonical_subject_id uuid)
returns uuid
language sql
stable
set search_path = public, pg_temp
as $$
  select s.id
  from public.subjects s
  where s.canonical_subject_id = p_canonical_subject_id
    and s.is_active
  order by
    case when exists (
      select 1 from public.courses c
      where c.id = s.course_id and c.slug in ('bcs', 'bcs-written')
    ) then 0 else 1 end,
    (select count(*) from public.topics t where t.subject_id = s.id and t.is_active) desc,
    s.sort_order
  limit 1;
$$;

revoke all on function public.jh_canonical_representative_subject(uuid) from public, anon;
grant execute on function public.jh_canonical_representative_subject(uuid) to authenticated, service_role;

-- ── ২ · লিংকার ──────────────────────────────────────────────────────────────
create or replace function public.jh_autolink_taxonomy(p_apply boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_topic_links int := 0;
  v_topic_created int := 0;
  v_sub_links int := 0;
  v_sub_seeded int := 0;
  v_subject_unmapped int := 0;
  v_sub_unlinked int := 0;
  v_new_id uuid;
  v_rec record;
begin
  if auth.role() is distinct from 'service_role'
     and not public.jh_has_permission('taxonomy.manage') then
    raise exception 'taxonomy.manage permission required' using errcode = '42501';
  end if;

  -- ২ক · বিদ্যমান ক্যানোনিকাল টপিকে হুবহু-নামের লিংক
  for v_rec in
    select t.id as topic_id, ct.id as canonical_topic_id
    from public.topics t
    join public.subjects s on s.id = t.subject_id
    join public.canonical_topics ct
      on ct.canonical_subject_id = s.canonical_subject_id
     and ct.is_active
     and public.jh_title_key(ct.title_bn) = public.jh_title_key(t.title_bn)
    where t.is_active and t.canonical_id is null and s.canonical_subject_id is not null
    order by t.id
  loop
    if p_apply then
      update public.topics
         set canonical_id = v_rec.canonical_topic_id, updated_at = now()
       where id = v_rec.topic_id;
    end if;
    v_topic_links := v_topic_links + 1;
  end loop;

  -- ২খ · বাকি টপিকের জন্য ক্যানোনিকাল সারি তৈরি (slug হ্যাশড —
  --       canonical_topics_slug_key global unique)
  for v_rec in
    select t.id as topic_id, t.title_bn, t.title_en, s.canonical_subject_id
    from public.topics t
    join public.subjects s on s.id = t.subject_id
    where t.is_active and t.canonical_id is null and s.canonical_subject_id is not null
    order by t.id
  loop
    if p_apply then
      insert into public.canonical_topics
        (slug, title_en, title_bn, subject_group, canonical_subject_id, approval_status, is_active)
      values
        ('link-' || substr(md5(v_rec.canonical_subject_id::text || ':'
                               || public.jh_title_key(v_rec.title_bn)), 1, 12),
         coalesce(nullif(v_rec.title_en, ''), v_rec.title_bn),
         v_rec.title_bn, 'auto-linked', v_rec.canonical_subject_id, 'approved', true)
      on conflict (slug) do nothing
      returning id into v_new_id;

      if v_new_id is null then
        select id into v_new_id
        from public.canonical_topics
        where slug = 'link-' || substr(md5(v_rec.canonical_subject_id::text || ':'
                                          || public.jh_title_key(v_rec.title_bn)), 1, 12);
      end if;

      update public.topics
         set canonical_id = v_new_id, updated_at = now()
       where id = v_rec.topic_id;
      v_new_id := null;
    end if;
    v_topic_created := v_topic_created + 1;
  end loop;

  select count(*)
    into v_subject_unmapped
    from public.topics t
    join public.subjects s on s.id = t.subject_id
   where t.is_active and t.canonical_id is null and s.canonical_subject_id is null;

  -- ২গ · ক্যানোনিকাল সাব-টপিক সিড
  --      এক কোর্সের ওপর ভরসা করা যায় না: বিসিএস-এ থাকা সাব-টপিক অন্য কোর্সে
  --      না-ও থাকতে পারে, আবার অন্য কোর্সের নিজস্ব সাব-টপিকও লাইব্রেরিতে
  --      ঢোকা দরকার। তাই সব লিংকড কোর্স থেকেই সিড হয়; একই নাম একবারই,
  --      আর নামের রূপ হিসেবে প্রতিনিধি (বিসিএস) কোর্সের বানান অগ্রাধিকার পায়।
  for v_rec in
    select distinct on (public.jh_title_key(st.title_bn))
           public.jh_title_key(st.title_bn) as key,
           st.title_bn, st.title_en, t.canonical_id as canonical_topic_id
    from public.subtopics st
    join public.topics t on t.id = st.topic_id
    join public.subjects s on s.id = t.subject_id
    where st.is_active and t.is_active and t.canonical_id is not null
      and not (st.metadata ? 'retired_by')
    order by public.jh_title_key(st.title_bn),
             case when t.subject_id = public.jh_canonical_representative_subject(s.canonical_subject_id)
                  then 0 else 1 end,
             st.sort_order, st.id
  loop
    if p_apply then
      insert into public.canonical_subtopics
        (slug, title_en, title_bn, canonical_topic_id, is_active)
      values
        ('sub-' || substr(md5(v_rec.canonical_topic_id::text || ':' || v_rec.key), 1, 12),
         coalesce(nullif(v_rec.title_en, ''), v_rec.title_bn),
         v_rec.title_bn, v_rec.canonical_topic_id, true)
      on conflict (slug) do nothing;
    end if;
    v_sub_seeded := v_sub_seeded + 1;
  end loop;

  -- ২ঘ · সব কোর্সের সাব-টপিক ক্যানোনিকাল সাব-টপিকে যুক্ত
  for v_rec in
    select st.id as subtopic_id, cst.id as canonical_subtopic_id
    from public.subtopics st
    join public.topics t on t.id = st.topic_id and t.canonical_id is not null
    join public.canonical_subtopics cst
      on cst.canonical_topic_id = t.canonical_id
     and cst.is_active
     and public.jh_title_key(cst.title_bn) = public.jh_title_key(st.title_bn)
    where st.is_active and st.canonical_id is null
      and not (st.metadata ? 'retired_by')
  loop
    if p_apply then
      update public.subtopics
         set canonical_id = v_rec.canonical_subtopic_id, updated_at = now()
       where id = v_rec.subtopic_id;
    end if;
    v_sub_links := v_sub_links + 1;
  end loop;

  select count(*)
    into v_sub_unlinked
    from public.subtopics st
    join public.topics t on t.id = st.topic_id
   where st.is_active and t.is_active and st.canonical_id is null
     and not (st.metadata ? 'retired_by');

  return jsonb_build_object(
    'applied', p_apply,
    'topicsLinked', v_topic_links,
    'topicsCreated', v_topic_created,
    'topicsUnlinkedUnmappedSubject', v_subject_unmapped,
    'canonicalSubtopicsSeeded', v_sub_seeded,
    'subtopicsLinked', v_sub_links,
    'subtopicsLeftUnlinked', v_sub_unlinked
  );
end;
$$;

revoke all on function public.jh_autolink_taxonomy(boolean) from public, anon;
grant execute on function public.jh_autolink_taxonomy(boolean) to authenticated, service_role;

-- ── ৩ · পড়ার দিক: কোন টপিক কত কোর্সে, কত প্রশ্ন ────────────────────────────
create or replace view public.jh_canonical_topic_usage as
select ct.id                        as canonical_topic_id,
       ct.slug                      as canonical_slug,
       ct.title_bn                  as canonical_title_bn,
       cs.id                        as canonical_subject_id,
       cs.title_bn                  as canonical_subject_bn,
       count(distinct t.id)         as topic_rows,
       count(distinct s.course_id)  as course_count,
       (select count(*)
          from public.questions q
          join public.topics t2 on t2.id = q.topic_id
         where t2.canonical_id = ct.id and q.archived_at is null) as question_count
from public.canonical_topics ct
join public.canonical_subjects cs on cs.id = ct.canonical_subject_id
left join public.topics t on t.canonical_id = ct.id and t.is_active
left join public.subjects s on s.id = t.subject_id
where ct.is_active
group by ct.id, ct.slug, ct.title_bn, cs.id, cs.title_bn;

revoke all on public.jh_canonical_topic_usage from anon;
grant select on public.jh_canonical_topic_usage to authenticated, service_role;

-- ── ৪ · এক টপিকের সব কোর্সের প্রশ্ন একসাথে ─────────────────────────────────
create or replace function public.jh_questions_for_canonical(
  p_canonical_topic_id uuid,
  p_limit integer default 200
)
returns table (question_id uuid, course_id uuid, topic_id uuid, statement text, difficulty text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select q.id, q.course_id, q.topic_id, q.statement, q.difficulty
  from public.questions q
  join public.topics t on t.id = q.topic_id
  where t.canonical_id = p_canonical_topic_id
    and t.is_active
    and q.archived_at is null
  order by q.created_at
  limit greatest(coalesce(p_limit, 200), 1);
$$;

revoke all on function public.jh_questions_for_canonical(uuid, integer) from public, anon;
grant execute on function public.jh_questions_for_canonical(uuid, integer) to authenticated, service_role;
