-- This is an empty migration.-- Postgres's text-search parser reads "<word>" as markup and drops it, which loses IT
-- placeholders such as "ping <hostname>" from the index and from ts_headline snippets.
-- search_text() turns angle brackets into spaces before indexing.
CREATE OR REPLACE FUNCTION search_text(t text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT translate(coalesce(t, ''), '<>', '  ') $$;

CREATE OR REPLACE FUNCTION pages_title_tsv_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.title_tsv := setweight(to_tsvector('english', search_text(NEW.title)), 'A');
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION page_blocks_tsv_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tsv := setweight(to_tsvector('english', search_text(NEW.heading_path)), 'B')
          || setweight(to_tsvector('english', search_text(NEW.text)), 'C');
  RETURN NEW;
END $$;

UPDATE pages SET title_tsv = setweight(to_tsvector('english', search_text(title)), 'A');
UPDATE page_blocks
   SET tsv = setweight(to_tsvector('english', search_text(heading_path)), 'B')
          || setweight(to_tsvector('english', search_text(text)), 'C');
