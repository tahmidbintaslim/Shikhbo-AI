-- Peace search over the full hadith books, in Bangla and English.
--
-- peace.texts holds one row per ayah or hadith with one vector: the average of
-- the bge-m3 vectors of its Bangla and English translations. text_bits is the
-- same vectors cut to one bit per number, small enough to scan on every search,
-- so no vector index is needed. Quran wording shown to people still comes from
-- public.quran_ayahs; the copy here is only for matching words.
--
-- The hadith come from hadith-api (public domain) with its standard numbering
-- and grades. peace.passages and public.hadith stay as they are.

-- The free database holds 500 MB. Make room without dropping any row: these two
-- indexes are not used by any query now (search sorts every row and matches words with
-- passages_fts_en), and half-size numbers rank the same.
drop index if exists peace.passages_m3;
drop index if exists peace.passages_fts;
alter table peace.passages alter embedding type extensions.halfvec(1024);

create or replace function peace.search(
  query_embedding extensions.vector(1024), query_text text, kinds text[], match_count int default 5
) returns table (id text, kind text, similarity float)
language sql stable security definer set search_path = '' as $$
  with docs as (
    select p.id, p.kind, p.search_text, p.embedding operator(extensions.<=>) query_embedding::extensions.halfvec(1024) as far
    from peace.passages p where p.kind = any(kinds) and p.embedding is not null
  ),
  by_meaning as (
    select id, 1.0 as w, row_number() over (order by far) as r from docs order by far limit 40
  ),
  by_words as (
    select id, 0.5 as w, row_number() over (order by ts_rank_cd(to_tsvector('english', search_text), q, 2) desc) as r
    from docs, peace.words(query_text) q where to_tsvector('english', search_text) @@ q
    order by ts_rank_cd(to_tsvector('english', search_text), q, 2) desc limit 40
  ),
  fused as (
    select id, sum(w / (60 + r)) as score from (select * from by_meaning union all select * from by_words) x group by id
  )
  select d.id, d.kind, 1 - d.far
  from fused f join docs d using (id) order by f.score desc limit least(greatest(match_count, 1), 20);
$$;

create table peace.texts (
  n int primary key,
  id text not null unique,               -- q:<surah>:<ayah> or n:<collection>:<number>
  kind text not null check (kind in ('quran', 'hadith')),
  collection text,
  number text,                           -- the collection's own hadith number
  book text,
  in_book text,
  english text,
  bengali text,
  arabic text,
  grade text,                            -- "Sahih (Al-Albani), ..." as the source gives it
  embedding extensions.halfvec(1024) not null,
  check (english is not null or bengali is not null)
);
-- Compress every text, not only the long ones: a third less space.
alter table peace.texts set (toast_tuple_target = 128);
alter table peace.texts alter english set storage main, alter bengali set storage main, alter arabic set storage main,
  alter embedding set storage external;

create table peace.text_bits (
  n int primary key references peace.texts (n) on delete cascade,
  kind text not null,
  bits bit(1024) not null
);
alter table peace.texts enable row level security;
alter table peace.text_bits enable row level security;
revoke all on peace.texts, peace.text_bits from public, anon, authenticated;

create function peace.text_bits_sync() returns trigger
language plpgsql set search_path = '' as $$
begin
  insert into peace.text_bits values (new.n, new.kind, extensions.binary_quantize(new.embedding))
  on conflict (n) do update set kind = excluded.kind, bits = excluded.bits;
  return null;
end $$;
revoke all on function peace.text_bits_sync() from public, anon, authenticated;
create trigger text_bits_sync after insert or update of embedding, kind on peace.texts
  for each row execute function peace.text_bits_sync();

-- Take the 300 nearest of each kind by bits, then order them by meaning, by the question's
-- words found in the text (rare words count more), and against very short texts,
-- which sit close to every short question without answering it. When both kinds
-- are asked for they take turns, or six times as many hadith would hide the Quran.
create function peace.search_texts(
  query_embedding extensions.halfvec(1024), terms text[], kinds text[], match_count int default 5
) returns table (id text, kind text, similarity float)
language sql stable security definer set search_path = '' as $$
  with near as materialized (
    select c.n from (select distinct unnest(kinds) as kind) k cross join lateral (
      select b.n from peace.text_bits b where b.kind = k.kind
      order by b.bits operator(extensions.<~>) (select extensions.binary_quantize(query_embedding)) limit 300
    ) c
  ),
  docs as materialized (
    select t.n, t.id, t.kind, 1 - (t.embedding operator(extensions.<=>) query_embedding) as sim,
      char_length(coalesce(t.bengali, t.english)) as len,
      lower(concat_ws(' ', t.bengali, t.english)) as body
    from near join peace.texts t using (n)
  ),
  hits as materialized (
    select d.n, w from docs d, unnest(terms) w where d.body ~ ('\m' || w)
  ),
  weights as (
    select w, ln(1 + ((select count(*) from docs) - count(*) + 0.5) / (count(*) + 0.5)) as idf from hits group by w
  ),
  words as (select n, sum(idf) as found from hits join weights using (w) group by n),
  scored as (
    select d.id, d.kind, d.sim,
      d.sim - 0.15 * exp(-d.len / 80.0) + 0.12 * least(coalesce(found, 0) / 8, 1) as score
    from docs d left join words using (n)
  )
  select s.id, s.kind, s.sim from scored s
  order by row_number() over (partition by s.kind order by s.score desc), s.score desc
  limit least(greatest(match_count, 1), 20);
$$;
revoke all on function peace.search_texts(extensions.halfvec, text[], text[], int) from public, anon, authenticated;

-- When the free embedding quota is used up: the texts holding most of the
-- question's words, rare words first. Reads every text, so it is only the
-- fallback.
create function peace.search_words(terms text[], kinds text[], match_count int default 5)
returns table (id text, kind text)
language sql stable security definer set search_path = '' as $$
  with docs as materialized (
    select t.n, t.id, t.kind, lower(concat_ws(' ', t.bengali, t.english)) as body
    from peace.texts t where t.kind = any(kinds)
  ),
  hits as materialized (
    select d.n, char_length(d.body) as len, w from docs d, unnest(terms) w where position(w in d.body) > 0
  ),
  weights as (select w, ln(1 + (select count(*) from docs) / count(*)::float) as idf from hits group by w),
  words as (select n, sum(idf) / (1 + max(len) / 2000.0) as found from hits join weights using (w) group by n)
  select d.id, d.kind from words join docs d using (n)
  order by found desc, d.n limit least(greatest(match_count, 1), 20);
$$;
revoke all on function peace.search_words(text[], text[], int) from public, anon, authenticated;
