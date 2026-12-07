-- CreateEnum
CREATE TYPE "ChangeType" AS ENUM ('STANDARD', 'NORMAL', 'EMERGENCY');

-- CreateEnum
CREATE TYPE "RiskLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "ChangeOutcome" AS ENUM ('SUCCESSFUL', 'FAILED', 'BACKED_OUT');

-- CreateEnum
CREATE TYPE "TeamsCardKind" AS ENUM ('TICKET', 'APPROVAL', 'IT_CHANNEL', 'MAJOR_INCIDENT');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "teams_used_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "problem_details" (
    "ticket_id" UUID NOT NULL,
    "root_cause" TEXT,
    "workaround" TEXT,
    "known_error_page_id" UUID,
    "known_error_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "problem_details_pkey" PRIMARY KEY ("ticket_id")
);

-- CreateTable
CREATE TABLE "change_details" (
    "ticket_id" UUID NOT NULL,
    "change_type" "ChangeType" NOT NULL,
    "standard_template_id" UUID,
    "reason" TEXT NOT NULL,
    "risk_answers" JSONB,
    "risk_score" INTEGER,
    "risk_level" "RiskLevel",
    "impact_description" TEXT,
    "implementation_plan" TEXT,
    "test_plan" TEXT,
    "backout_plan" TEXT,
    "planned_start" TIMESTAMPTZ(3),
    "planned_end" TIMESTAMPTZ(3),
    "actual_start" TIMESTAMPTZ(3),
    "actual_end" TIMESTAMPTZ(3),
    "outcome" "ChangeOutcome",
    "pir_required" BOOLEAN NOT NULL DEFAULT false,
    "pir_notes" TEXT,
    "pir_completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "change_details_pkey" PRIMARY KEY ("ticket_id")
);

-- CreateTable
CREATE TABLE "change_affected_services" (
    "change_id" UUID NOT NULL,
    "service_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "change_affected_services_pkey" PRIMARY KEY ("change_id","service_id")
);

-- CreateTable
CREATE TABLE "change_affected_sites" (
    "change_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "change_affected_sites_pkey" PRIMARY KEY ("change_id","site_id")
);

-- CreateTable
CREATE TABLE "standard_change_templates" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "defaults" JSONB NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "standard_change_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blackout_windows" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "blocking" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "blackout_windows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blackout_window_services" (
    "blackout_id" UUID NOT NULL,
    "service_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "blackout_window_services_pkey" PRIMARY KEY ("blackout_id","service_id")
);

-- CreateTable
CREATE TABLE "teams_conversation_refs" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "channel_key" TEXT,
    "conversation_id" TEXT NOT NULL,
    "reference" JSONB NOT NULL,
    "last_used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "teams_conversation_refs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teams_cards" (
    "id" UUID NOT NULL,
    "kind" "TeamsCardKind" NOT NULL,
    "conversation_id" UUID NOT NULL,
    "activity_id" TEXT NOT NULL,
    "ticket_id" UUID,
    "approval_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "teams_cards_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "change_details_planned_start_planned_end_idx" ON "change_details"("planned_start", "planned_end");

-- CreateIndex
CREATE INDEX "blackout_windows_starts_at_ends_at_idx" ON "blackout_windows"("starts_at", "ends_at");

-- CreateIndex
CREATE UNIQUE INDEX "teams_conversation_refs_channel_key_key" ON "teams_conversation_refs"("channel_key");

-- CreateIndex
CREATE INDEX "teams_conversation_refs_user_id_idx" ON "teams_conversation_refs"("user_id");

-- CreateIndex
CREATE INDEX "teams_cards_ticket_id_idx" ON "teams_cards"("ticket_id");

-- CreateIndex
CREATE INDEX "teams_cards_approval_id_idx" ON "teams_cards"("approval_id");

-- CreateIndex
CREATE INDEX "teams_cards_conversation_id_idx" ON "teams_cards"("conversation_id");

-- AddForeignKey
ALTER TABLE "problem_details" ADD CONSTRAINT "problem_details_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problem_details" ADD CONSTRAINT "problem_details_known_error_page_id_fkey" FOREIGN KEY ("known_error_page_id") REFERENCES "pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_details" ADD CONSTRAINT "change_details_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_details" ADD CONSTRAINT "change_details_standard_template_id_fkey" FOREIGN KEY ("standard_template_id") REFERENCES "standard_change_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_affected_services" ADD CONSTRAINT "change_affected_services_change_id_fkey" FOREIGN KEY ("change_id") REFERENCES "change_details"("ticket_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_affected_services" ADD CONSTRAINT "change_affected_services_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_affected_sites" ADD CONSTRAINT "change_affected_sites_change_id_fkey" FOREIGN KEY ("change_id") REFERENCES "change_details"("ticket_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_affected_sites" ADD CONSTRAINT "change_affected_sites_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blackout_window_services" ADD CONSTRAINT "blackout_window_services_blackout_id_fkey" FOREIGN KEY ("blackout_id") REFERENCES "blackout_windows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blackout_window_services" ADD CONSTRAINT "blackout_window_services_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams_conversation_refs" ADD CONSTRAINT "teams_conversation_refs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams_cards" ADD CONSTRAINT "teams_cards_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "teams_conversation_refs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams_cards" ADD CONSTRAINT "teams_cards_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams_cards" ADD CONSTRAINT "teams_cards_approval_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approvals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written SQL for Phase 4 (problems, changes, Teams; PLAN.md §13).
-- Appended to the "p4_problems_changes_teams" migration.

-- ── Changes: windows run forwards, the questionnaire's score is not negative.
ALTER TABLE change_details
  ADD CONSTRAINT change_details_planned_order CHECK (planned_start IS NULL OR planned_end IS NULL OR planned_start < planned_end),
  ADD CONSTRAINT change_details_actual_order CHECK (actual_start IS NULL OR actual_end IS NULL OR actual_start <= actual_end),
  ADD CONSTRAINT change_details_risk_score CHECK (risk_score IS NULL OR risk_score >= 0),
  -- An Emergency change always needs a review after it's implemented (PLAN §13.1 H).
  ADD CONSTRAINT change_details_emergency_review CHECK (change_type <> 'EMERGENCY' OR pir_required);

ALTER TABLE blackout_windows ADD CONSTRAINT blackout_windows_order CHECK (starts_at < ends_at);

-- ── Teams: a reference is a person's chat or a channel, never both; a card belongs to one thing.
ALTER TABLE teams_conversation_refs
  ADD CONSTRAINT teams_conversation_refs_one_target CHECK (num_nonnulls(user_id, channel_key) = 1);
CREATE UNIQUE INDEX teams_conversation_refs_user_uq ON teams_conversation_refs (user_id) WHERE user_id IS NOT NULL;

ALTER TABLE teams_cards
  ADD CONSTRAINT teams_cards_one_subject CHECK (num_nonnulls(ticket_id, approval_id) = 1),
  ADD CONSTRAINT teams_cards_kind_subject CHECK ((kind = 'APPROVAL') = (approval_id IS NOT NULL));
-- One card per thing, kind and conversation: later sends update it.
CREATE UNIQUE INDEX teams_cards_ticket_uq ON teams_cards (conversation_id, kind, ticket_id) WHERE ticket_id IS NOT NULL;
CREATE UNIQUE INDEX teams_cards_approval_uq ON teams_cards (conversation_id, approval_id) WHERE approval_id IS NOT NULL;
