-- Hand-written SQL for Phase 3 (the AI layer, PLAN.md §12). Appended to the "ai_layer" migration.
-- `pnpm db:check-drift` confirms Prisma leaves these alone: the vec schema is outside Prisma's view.

-- ── Embeddings live in their own schema (PLAN §1 D): Prisma has no vector type or HNSW index.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE SCHEMA IF NOT EXISTS vec;

-- One embedding per doc chunk (voyage-3.5 by default: 1024 dimensions, cosine).
CREATE TABLE vec.doc_chunk_embeddings (
  chunk_id  uuid PRIMARY KEY REFERENCES public.doc_chunks(id) ON DELETE CASCADE,
  model     text NOT NULL,
  embedding vector(1024) NOT NULL
);
CREATE INDEX doc_chunk_embeddings_hnsw ON vec.doc_chunk_embeddings USING hnsw (embedding vector_cosine_ops);

-- Tickets: "new" (title and description, for duplicates) and "resolved" (summary and resolution,
-- for similar tickets and answers).
CREATE TABLE vec.ticket_embeddings (
  ticket_id uuid NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('new', 'resolved')),
  model     text NOT NULL,
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (ticket_id, kind)
);
CREATE INDEX ticket_embeddings_hnsw ON vec.ticket_embeddings USING hnsw (embedding vector_cosine_ops);

-- ── Full text over chunks: page title A, heading path B, chunk text C.
CREATE FUNCTION doc_chunks_tsv_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tsv := setweight(to_tsvector('english', search_text((SELECT title FROM pages WHERE id = NEW.page_id))), 'A')
          || setweight(to_tsvector('english', search_text(NEW.heading_path)), 'B')
          || setweight(to_tsvector('english', search_text(NEW.text)), 'C');
  RETURN NEW;
END $$;

CREATE TRIGGER doc_chunks_tsv
  BEFORE INSERT OR UPDATE OF text, heading_path, page_id ON doc_chunks
  FOR EACH ROW EXECUTE FUNCTION doc_chunks_tsv_update();

-- Resolved tickets: the summary A, the resolution B, the rest of the indexed text C.
CREATE FUNCTION ticket_knowledge_tsv_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tsv := setweight(to_tsvector('english', search_text(NEW.summary)), 'A')
          || setweight(to_tsvector('english', search_text(NEW.resolution)), 'B')
          || setweight(to_tsvector('english', search_text(NEW.text)), 'C');
  RETURN NEW;
END $$;

CREATE TRIGGER ticket_knowledge_tsv
  BEFORE INSERT OR UPDATE OF summary, resolution, text ON ticket_knowledge
  FOR EACH ROW EXECUTE FUNCTION ticket_knowledge_tsv_update();

-- ── Constraints
ALTER TABLE doc_chunks
  ADD CONSTRAINT doc_chunks_token_count_positive CHECK (token_count > 0),
  ADD CONSTRAINT doc_chunks_anchor_listed CHECK (anchor = anchors[1]);

ALTER TABLE eval_results
  ADD CONSTRAINT eval_results_one_item CHECK (num_nonnulls(question_id, ticket_id) <= 1),
  ADD CONSTRAINT eval_results_rank_positive CHECK (rank IS NULL OR rank > 0);

ALTER TABLE ai_call_logs
  ADD CONSTRAINT ai_call_logs_tokens_nonnegative CHECK (
    input_tokens >= 0 AND output_tokens >= 0 AND cache_read_tokens >= 0 AND cache_write_tokens >= 0
    AND cost_usd >= 0 AND latency_ms >= 0 AND masked_count >= 0
  );
