-- Peace search: match words with the English dictionary instead of 'simple'.
-- 'simple' keeps filler words ("to", "the"), so "kindness to neighbors" ranked
-- every hadith containing "to" alongside the rare word that matters. 'english'
-- drops filler words and stems (neighbors -> neighbor). British spellings
-- ("neighbour", "honour") are also searched in their American form, which most
-- of the hadith translations use.

create or replace function peace.words(q text) returns tsquery
language sql immutable set search_path = '' as $$
  select replace(
    plainto_tsquery('english',
      q || ' ' || regexp_replace(q, '([[:alpha:]]{3,})our', '\1or', 'g'))::text,
    ' & ', ' | ')::tsquery;
$$;

create index if not exists passages_fts_en on peace.passages using gin (to_tsvector('english', search_text));

create or replace function peace.search(
  query_embedding extensions.vector(1024), query_text text, kinds text[], match_count int default 5
) returns table (id text, kind text, similarity float)
language sql stable security definer set search_path = '' as $$
  with docs as (
    select p.id, p.kind, p.search_text, p.embedding from peace.passages p
    where p.kind = any(kinds) and p.embedding is not null
  ),
  by_meaning as (
    select id, 1.0 as w, row_number() over (order by embedding operator(extensions.<=>) query_embedding) as r
    from docs order by embedding operator(extensions.<=>) query_embedding limit 40
  ),
  by_words as (
    select id, 0.5 as w, row_number() over (order by ts_rank_cd(to_tsvector('english', search_text), q, 2) desc) as r
    from docs, peace.words(query_text) q where to_tsvector('english', search_text) @@ q
    order by ts_rank_cd(to_tsvector('english', search_text), q, 2) desc limit 40
  ),
  fused as (
    select id, sum(w / (60 + r)) as score from (select * from by_meaning union all select * from by_words) x group by id
  )
  select d.id, d.kind, 1 - (d.embedding operator(extensions.<=>) query_embedding)
  from fused f join docs d using (id) order by f.score desc limit least(greatest(match_count, 1), 20);
$$;
revoke all on function peace.search(extensions.vector, text, text[], int) from public, anon, authenticated;
revoke all on function peace.words(text) from public, anon, authenticated;
