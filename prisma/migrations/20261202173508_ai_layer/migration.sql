-- CreateEnum
CREATE TYPE "AiFeature" AS ENUM ('ASK', 'TRIAGE', 'DUPLICATES', 'SUMMARY', 'RECOMMENDATION', 'DRAFT_REPLY', 'KB_DRAFT', 'DIGEST', 'TEAMS_INTAKE', 'EMBEDDING', 'EVAL');

-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('ANTHROPIC', 'VOYAGE');

-- CreateEnum
CREATE TYPE "AiCallStatus" AS ENUM ('OK', 'ERROR', 'REFUSAL', 'BUDGET_BLOCKED');

-- CreateEnum
CREATE TYPE "SuggestionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'PARTIALLY_ACCEPTED', 'DISMISSED', 'USED');

-- CreateEnum
CREATE TYPE "Feedback" AS ENUM ('HELPFUL', 'NOT_HELPFUL');

-- CreateEnum
CREATE TYPE "EvalItemStatus" AS ENUM ('DRAFT', 'KEPT', 'REJECTED');

-- CreateEnum
CREATE TYPE "EvalItemSource" AS ENUM ('AI', 'MANUAL', 'IMPORT');

-- CreateEnum
CREATE TYPE "EvalRunStatus" AS ENUM ('RUNNING', 'DONE', 'FAILED');

-- CreateTable
CREATE TABLE "doc_chunks" (
    "id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "revision_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "anchor" TEXT NOT NULL,
    "anchors" TEXT[],
    "heading_path" TEXT NOT NULL,
    "context_prefix" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "token_count" INTEGER NOT NULL,
    "content_hash" TEXT NOT NULL,
    "embedding_model" TEXT,
    "embedded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "tsv" tsvector,

    CONSTRAINT "doc_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_knowledge" (
    "ticket_id" UUID NOT NULL,
    "summary" TEXT NOT NULL,
    "resolution" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "embedding_model" TEXT,
    "embedded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "tsv" tsvector,

    CONSTRAINT "ticket_knowledge_pkey" PRIMARY KEY ("ticket_id")
);

-- CreateTable
CREATE TABLE "ask_questions" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "conversation_id" UUID,
    "question" TEXT NOT NULL,
    "answer" TEXT,
    "citations" JSONB,
    "low_confidence" BOOLEAN NOT NULL DEFAULT false,
    "feedback" "Feedback",
    "ticket_id" UUID,
    "ai_call_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ask_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_suggestions" (
    "id" UUID NOT NULL,
    "feature" "AiFeature" NOT NULL,
    "ticket_id" UUID,
    "page_id" UUID,
    "model" TEXT NOT NULL,
    "output" JSONB NOT NULL,
    "sources" JSONB,
    "confidence" JSONB,
    "agent_notes" TEXT,
    "status" "SuggestionStatus" NOT NULL DEFAULT 'PENDING',
    "acted_by_id" UUID,
    "acted_at" TIMESTAMPTZ(3),
    "feedback" "Feedback",
    "ai_call_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_call_logs" (
    "id" UUID NOT NULL,
    "feature" "AiFeature" NOT NULL,
    "provider" "AiProvider" NOT NULL,
    "model" TEXT NOT NULL,
    "prompt_version" TEXT,
    "user_id" UUID,
    "ticket_id" UUID,
    "page_id" UUID,
    "source_refs" JSONB,
    "masked_count" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_read_tokens" INTEGER NOT NULL DEFAULT 0,
    "cache_write_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "latency_ms" INTEGER NOT NULL,
    "status" "AiCallStatus" NOT NULL,
    "stop_reason" TEXT,
    "error_code" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ai_call_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_questions" (
    "id" UUID NOT NULL,
    "question" TEXT NOT NULL,
    "expected_page_id" UUID,
    "status" "EvalItemStatus" NOT NULL DEFAULT 'DRAFT',
    "source" "EvalItemSource" NOT NULL DEFAULT 'MANUAL',
    "created_by_id" UUID,
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "eval_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_tickets" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "resolution" TEXT NOT NULL,
    "expected_page_id" UUID,
    "external_ref" TEXT,
    "status" "EvalItemStatus" NOT NULL DEFAULT 'KEPT',
    "source" "EvalItemSource" NOT NULL DEFAULT 'MANUAL',
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "eval_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_runs" (
    "id" UUID NOT NULL,
    "status" "EvalRunStatus" NOT NULL DEFAULT 'RUNNING',
    "started_by_id" UUID,
    "models" JSONB NOT NULL,
    "prompt_versions" JSONB NOT NULL,
    "questions" INTEGER NOT NULL DEFAULT 0,
    "tickets" INTEGER NOT NULL DEFAULT 0,
    "hit_at_1" DECIMAL(5,4),
    "hit_at_5" DECIMAL(5,4),
    "cited_right" DECIMAL(5,4),
    "ticket_hit_at_5" DECIMAL(5,4),
    "cost_usd" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "eval_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_results" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "question_id" UUID,
    "ticket_id" UUID,
    "rank" INTEGER,
    "retrieved_page_ids" UUID[],
    "cited_expected" BOOLEAN,
    "detail" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "eval_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "doc_chunks_content_hash_idx" ON "doc_chunks"("content_hash");

-- CreateIndex
CREATE INDEX "doc_chunks_tsv_idx" ON "doc_chunks" USING GIN ("tsv");

-- CreateIndex
CREATE UNIQUE INDEX "doc_chunks_page_id_position_key" ON "doc_chunks"("page_id", "position");

-- CreateIndex
CREATE INDEX "ticket_knowledge_tsv_idx" ON "ticket_knowledge" USING GIN ("tsv");

-- CreateIndex
CREATE INDEX "ask_questions_low_confidence_created_at_idx" ON "ask_questions"("low_confidence", "created_at");

-- CreateIndex
CREATE INDEX "ask_questions_conversation_id_idx" ON "ask_questions"("conversation_id");

-- CreateIndex
CREATE INDEX "ai_suggestions_ticket_id_feature_idx" ON "ai_suggestions"("ticket_id", "feature");

-- CreateIndex
CREATE INDEX "ai_call_logs_created_at_idx" ON "ai_call_logs"("created_at");

-- CreateIndex
CREATE INDEX "ai_call_logs_feature_created_at_idx" ON "ai_call_logs"("feature", "created_at");

-- CreateIndex
CREATE INDEX "eval_questions_status_idx" ON "eval_questions"("status");

-- CreateIndex
CREATE INDEX "eval_runs_started_at_idx" ON "eval_runs"("started_at");

-- CreateIndex
CREATE INDEX "eval_results_run_id_idx" ON "eval_results"("run_id");

-- AddForeignKey
ALTER TABLE "deflections" ADD CONSTRAINT "deflections_ask_question_id_fkey" FOREIGN KEY ("ask_question_id") REFERENCES "ask_questions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doc_chunks" ADD CONSTRAINT "doc_chunks_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "doc_chunks" ADD CONSTRAINT "doc_chunks_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "page_revisions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_knowledge" ADD CONSTRAINT "ticket_knowledge_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ask_questions" ADD CONSTRAINT "ask_questions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ask_questions" ADD CONSTRAINT "ask_questions_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ask_questions" ADD CONSTRAINT "ask_questions_ai_call_id_fkey" FOREIGN KEY ("ai_call_id") REFERENCES "ai_call_logs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_acted_by_id_fkey" FOREIGN KEY ("acted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_suggestions" ADD CONSTRAINT "ai_suggestions_ai_call_id_fkey" FOREIGN KEY ("ai_call_id") REFERENCES "ai_call_logs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_call_logs" ADD CONSTRAINT "ai_call_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_call_logs" ADD CONSTRAINT "ai_call_logs_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_call_logs" ADD CONSTRAINT "ai_call_logs_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_questions" ADD CONSTRAINT "eval_questions_expected_page_id_fkey" FOREIGN KEY ("expected_page_id") REFERENCES "pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_questions" ADD CONSTRAINT "eval_questions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_questions" ADD CONSTRAINT "eval_questions_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_tickets" ADD CONSTRAINT "eval_tickets_expected_page_id_fkey" FOREIGN KEY ("expected_page_id") REFERENCES "pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_tickets" ADD CONSTRAINT "eval_tickets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_runs" ADD CONSTRAINT "eval_runs_started_by_id_fkey" FOREIGN KEY ("started_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "eval_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_question_id_fkey" FOREIGN KEY ("question_id") REFERENCES "eval_questions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "eval_tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;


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
