-- New textbook pages (Classes 1-5) are embedded with bge-m3 only. The old
-- gte-small column is no longer searched, so it may be empty for them.
alter table shikhbo.textbook_pages alter column embedding drop not null;
