-- The Quran wording peace-api shows, under the same name as its table on Neon
-- (neon/peace.sql), so one query works on both databases.
create view peace.ayahs with (security_invoker = true) as
  select 'q:' || a.surah_no || ':' || a.ayah_no as id, s.name_english, s.name_bengali,
    a.text_arabic as arabic, a.text_english as english, a.text_bengali as bengali
  from public.quran_ayahs a join public.quran_surahs s using (surah_no);
revoke all on peace.ayahs from public, anon, authenticated;
