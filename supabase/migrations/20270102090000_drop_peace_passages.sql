-- Peace AI's first search index. Nothing reads it since peace.texts replaced it
-- (20261230060000), and the free database holds 500 MB. Every text in it is still
-- in public.hadith and public.quran_ayahs.
drop function if exists peace.search(extensions.vector, text, text[], int);
drop table if exists peace.passages;
