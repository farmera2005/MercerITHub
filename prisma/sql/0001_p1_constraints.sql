-- Hand-written SQL for the Phase 1 schema. Appended to the "init" migration.
-- Prisma can't express these; `pnpm db:check-drift` confirms Prisma leaves them alone.

-- ── Permission overrides: exactly one target entity, matching entity_type, valid principal
ALTER TABLE permission_overrides
  ADD CONSTRAINT permission_overrides_one_target
    CHECK (num_nonnulls(shelf_id, book_id, chapter_id, page_id) = 1),
  ADD CONSTRAINT permission_overrides_entity_type_matches
    CHECK (
      (entity_type = 'SHELF'   AND shelf_id   IS NOT NULL) OR
      (entity_type = 'BOOK'    AND book_id    IS NOT NULL) OR
      (entity_type = 'CHAPTER' AND chapter_id IS NOT NULL) OR
      (entity_type = 'PAGE'    AND page_id    IS NOT NULL)
    ),
  ADD CONSTRAINT permission_overrides_principal
    CHECK (
      (principal_type = 'ROLE'  AND role IS NOT NULL AND group_id IS NULL) OR
      (principal_type = 'GROUP' AND group_id IS NOT NULL AND role IS NULL)
    );

-- One grant row per entity per principal
CREATE UNIQUE INDEX permission_overrides_shelf_role_uq   ON permission_overrides (shelf_id, role)       WHERE shelf_id IS NOT NULL AND role IS NOT NULL;
CREATE UNIQUE INDEX permission_overrides_shelf_group_uq  ON permission_overrides (shelf_id, group_id)   WHERE shelf_id IS NOT NULL AND group_id IS NOT NULL;
CREATE UNIQUE INDEX permission_overrides_book_role_uq    ON permission_overrides (book_id, role)        WHERE book_id IS NOT NULL AND role IS NOT NULL;
CREATE UNIQUE INDEX permission_overrides_book_group_uq   ON permission_overrides (book_id, group_id)    WHERE book_id IS NOT NULL AND group_id IS NOT NULL;
CREATE UNIQUE INDEX permission_overrides_chapter_role_uq ON permission_overrides (chapter_id, role)     WHERE chapter_id IS NOT NULL AND role IS NOT NULL;
CREATE UNIQUE INDEX permission_overrides_chapter_group_uq ON permission_overrides (chapter_id, group_id) WHERE chapter_id IS NOT NULL AND group_id IS NOT NULL;
CREATE UNIQUE INDEX permission_overrides_page_role_uq    ON permission_overrides (page_id, role)        WHERE page_id IS NOT NULL AND role IS NOT NULL;
CREATE UNIQUE INDEX permission_overrides_page_group_uq   ON permission_overrides (page_id, group_id)    WHERE page_id IS NOT NULL AND group_id IS NOT NULL;

-- ── Taggings: exactly one target; a tag at most once per target
ALTER TABLE taggings
  ADD CONSTRAINT taggings_one_target CHECK (num_nonnulls(shelf_id, book_id, chapter_id, page_id) = 1);
CREATE UNIQUE INDEX taggings_shelf_uq   ON taggings (tag_id, shelf_id)   WHERE shelf_id IS NOT NULL;
CREATE UNIQUE INDEX taggings_book_uq    ON taggings (tag_id, book_id)    WHERE book_id IS NOT NULL;
CREATE UNIQUE INDEX taggings_chapter_uq ON taggings (tag_id, chapter_id) WHERE chapter_id IS NOT NULL;
CREATE UNIQUE INDEX taggings_page_uq    ON taggings (tag_id, page_id)    WHERE page_id IS NOT NULL;

-- ── Favorites: exactly one target; at most once per user
ALTER TABLE favorites
  ADD CONSTRAINT favorites_one_target CHECK (num_nonnulls(shelf_id, book_id, chapter_id, page_id) = 1);
CREATE UNIQUE INDEX favorites_shelf_uq   ON favorites (user_id, shelf_id)   WHERE shelf_id IS NOT NULL;
CREATE UNIQUE INDEX favorites_book_uq    ON favorites (user_id, book_id)    WHERE book_id IS NOT NULL;
CREATE UNIQUE INDEX favorites_chapter_uq ON favorites (user_id, chapter_id) WHERE chapter_id IS NOT NULL;
CREATE UNIQUE INDEX favorites_page_uq    ON favorites (user_id, page_id)    WHERE page_id IS NOT NULL;

-- ── Misc sanity checks
ALTER TABLE page_feedback ADD CONSTRAINT page_feedback_comment_len CHECK (comment IS NULL OR length(comment) <= 2000);
ALTER TABLE attachments   ADD CONSTRAINT attachments_size_nonneg CHECK (size_bytes >= 0);
ALTER TABLE pages         ADD CONSTRAINT pages_version_nonneg CHECK (current_version >= 0);

-- ── Full-text search vectors (weights: title A, headings B, body C)
CREATE FUNCTION pages_title_tsv_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.title_tsv := setweight(to_tsvector('english', coalesce(NEW.title, '')), 'A');
  RETURN NEW;
END $$;

CREATE TRIGGER pages_title_tsv
  BEFORE INSERT OR UPDATE OF title ON pages
  FOR EACH ROW EXECUTE FUNCTION pages_title_tsv_update();

CREATE FUNCTION page_blocks_tsv_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tsv := setweight(to_tsvector('english', coalesce(NEW.heading_path, '')), 'B')
          || setweight(to_tsvector('english', coalesce(NEW.text, '')), 'C');
  RETURN NEW;
END $$;

CREATE TRIGGER page_blocks_tsv
  BEFORE INSERT OR UPDATE OF text, heading_path ON page_blocks
  FOR EACH ROW EXECUTE FUNCTION page_blocks_tsv_update();
