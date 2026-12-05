-- Peace search fallback for Bangla questions. When the free embedding quota
-- runs out, peace-api searches by shared words only; the index held English
-- text, so a Bangla question found nothing. This adds the Bangla translations
-- and a Bangla word query with prefix matching (রোজা also finds রোজার) and
-- a few everyday-to-translation synonyms (রোজা -> সিয়াম, নামাজ -> সালাত).

alter table peace.passages add column if not exists search_bn text;

update peace.passages p set search_bn = a.text_bengali
from public.quran_ayahs a
where p.kind = 'quran' and p.id = 'q:' || a.surah_no || ':' || a.ayah_no and coalesce(a.text_bengali, '') <> '';

update peace.passages p set search_bn = h.text
from public.hadith h
where p.kind = 'hadith' and h.edition_name = 'ben-' || split_part(p.id, ':', 2)
  and h.hadith_no = split_part(p.id, ':', 3)::int and coalesce(h.text, '') <> '';

create index if not exists passages_fts_bn on peace.passages using gin (to_tsvector('simple', coalesce(search_bn, '')));

create or replace function peace.bn_words(q text) returns tsquery
language sql immutable set search_path = '' as $$
  with words as (
    select distinct w from regexp_split_to_table(q, '[\s[:punct:]।৷]+') w
    where char_length(w) >= 3
      and w not in ('কিভাবে', 'কীভাবে', 'উচিত', 'সম্পর্কে', 'জন্য', 'থেকে', 'করতে', 'করবো', 'করব',
                    'সাথে', 'সঙ্গে', 'কেমন', 'কোথায়', 'কখন', 'আমার', 'আমাদের', 'তোমার', 'আপনার', 'বলুন', 'দিন',
                    'করা', 'করো', 'করার', 'করে', 'করেন', 'এবং', 'দাও', 'রাখা', 'রাখার', 'নিয়ম', 'হবে', 'হয়',
                    'কোনো', 'কোন', 'তার', 'তাদের', 'বিষয়ে', 'নিয়ে', 'দিয়ে', 'আছে', 'নেই', 'ব্যবহার')
  ),
  synonyms(word, alt) as (values
    ('রোজা', 'সিয়াম'), ('রোজা', 'সাওম'), ('রোজা', 'সওম'), ('নামাজ', 'সালাত'), ('নামায', 'সালাত'),
    ('ওযু', 'অজু'), ('ওযু', 'উযু'), ('ওযু', 'উযূ'), ('অজু', 'উযু'), ('অজু', 'উযূ'),
    ('মায়', 'মাতা'), ('বাবা', 'পিতা'), ('যাকাত', 'জাকাত'), ('হজ্জ', 'হাজ্জ'),
    ('দোয়া', 'দুআ'), ('ধৈর্য', 'সবর'), ('কুরআন', 'কোরআন')
  ),
  terms as (
    select w as t from words
    union select s.alt from words join synonyms s on words.w like s.word || '%'
  )
  select case when count(*) = 0 then ''::tsquery
    else to_tsquery('simple', string_agg(quote_literal(t) || ':*', ' | ')) end
  from terms;
$$;
revoke all on function peace.bn_words(text) from public, anon, authenticated;
