-- CreateEnum
CREATE TYPE "TicketType" AS ENUM ('INCIDENT', 'SERVICE_REQUEST', 'PROBLEM', 'CHANGE');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('NEW', 'ASSIGNED', 'IN_PROGRESS', 'PENDING', 'RESOLVED', 'CLOSED', 'AWAITING_APPROVAL', 'APPROVED', 'FULFILLING', 'FULFILLED', 'REJECTED', 'INVESTIGATING', 'KNOWN_ERROR', 'DRAFT', 'ASSESSMENT', 'SCHEDULED', 'IMPLEMENTING', 'REVIEW', 'FAILED', 'BACKED_OUT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PendingReason" AS ENUM ('USER', 'VENDOR', 'CHANGE');

-- CreateEnum
CREATE TYPE "Channel" AS ENUM ('PORTAL', 'EMAIL', 'TEAMS', 'PHONE', 'WALK_UP', 'SOLARWINDS', 'API', 'IMPORT');

-- CreateEnum
CREATE TYPE "Level" AS ENUM ('HIGH', 'MEDIUM', 'LOW');

-- CreateEnum
CREATE TYPE "Priority" AS ENUM ('P1', 'P2', 'P3', 'P4', 'P5');

-- CreateEnum
CREATE TYPE "CommentVisibility" AS ENUM ('PUBLIC', 'INTERNAL');

-- CreateEnum
CREATE TYPE "TicketLinkKind" AS ENUM ('RELATED', 'CAUSED_BY', 'DUPLICATE_OF');

-- CreateEnum
CREATE TYPE "ParticipantRole" AS ENUM ('CC', 'WATCHER');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SKIPPED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApproverSource" AS ENUM ('MANAGER', 'NAMED_USER', 'GROUP');

-- CreateEnum
CREATE TYPE "DecisionChannel" AS ENUM ('PORTAL', 'EMAIL', 'TEAMS');

-- CreateEnum
CREATE TYPE "FormFieldType" AS ENUM ('TEXT', 'TEXTAREA', 'SELECT', 'MULTI_SELECT', 'CHECKBOX', 'USER', 'DATE', 'SITE', 'ATTACHMENT');

-- CreateEnum
CREATE TYPE "SlaKind" AS ENUM ('RESPONSE', 'RESOLUTION');

-- CreateEnum
CREATE TYPE "SlaEventKind" AS ENUM ('STARTED', 'PAUSED', 'RESUMED', 'WARNING', 'BREACHED', 'MET', 'RECALCULATED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('EMAIL', 'TEAMS', 'IN_APP');

-- CreateEnum
CREATE TYPE "EmailDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "EmailStatus" AS ENUM ('NEW_TICKET', 'THREADED', 'IGNORED_AUTO_REPLY', 'IGNORED_BOUNCE', 'IGNORED_LOOP', 'REVIEW_QUEUE', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "DeflectionOutcome" AS ENUM ('SOLVED', 'TICKET_OPENED', 'ABANDONED');

-- AlterTable
ALTER TABLE "attachments" ADD COLUMN     "comment_id" UUID,
ADD COLUMN     "ticket_id" UUID;

-- AlterTable
ALTER TABLE "sites" ADD COLUMN     "calendar_id" UUID;

-- AlterTable
ALTER TABLE "taggings" ADD COLUMN     "ticket_id" UUID;

-- CreateTable
CREATE TABLE "services" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "owner_group_id" UUID,
    "owner_user_id" UUID,
    "is_harvest_critical" BOOLEAN NOT NULL DEFAULT false,
    "is_site_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "parent_id" UUID,
    "applies_to" "TicketType"[],
    "default_group_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tickets" (
    "id" UUID NOT NULL,
    "type" "TicketType" NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description_html" TEXT NOT NULL,
    "description_text" TEXT NOT NULL,
    "status" "TicketStatus" NOT NULL,
    "pending_reason" "PendingReason",
    "channel" "Channel" NOT NULL,
    "requester_id" UUID NOT NULL,
    "on_behalf_of_id" UUID,
    "created_by_id" UUID,
    "division_id" UUID,
    "site_id" UUID,
    "service_id" UUID,
    "category_id" UUID,
    "subcategory_id" UUID,
    "impact" "Level" NOT NULL DEFAULT 'LOW',
    "impact_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "urgency" "Level" NOT NULL DEFAULT 'MEDIUM',
    "priority" "Priority" NOT NULL,
    "seasonal_boost" BOOLEAN NOT NULL DEFAULT false,
    "assignment_group_id" UUID,
    "assignee_id" UUID,
    "response_due_at" TIMESTAMPTZ(3),
    "resolution_due_at" TIMESTAMPTZ(3),
    "first_responded_at" TIMESTAMPTZ(3),
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by_id" UUID,
    "closed_at" TIMESTAMPTZ(3),
    "resolution_code" TEXT,
    "resolution_notes" TEXT,
    "first_contact_resolution" BOOLEAN NOT NULL DEFAULT false,
    "is_major_incident" BOOLEAN NOT NULL DEFAULT false,
    "reopen_count" INTEGER NOT NULL DEFAULT 0,
    "csat_score" INTEGER,
    "csat_comment" TEXT,
    "csat_at" TIMESTAMPTZ(3),
    "catalog_item_id" UUID,
    "form_data" JSONB,
    "parent_id" UUID,
    "merged_into_id" UUID,
    "email_conversation_id" TEXT,
    "alert_count" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(3),
    "deleted_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "tsv" tsvector,

    CONSTRAINT "tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_comments" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author_id" UUID,
    "author_email" TEXT,
    "visibility" "CommentVisibility" NOT NULL,
    "channel" "Channel" NOT NULL,
    "body_html" TEXT NOT NULL,
    "body_text" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "do_not_send_to_ai" BOOLEAN NOT NULL DEFAULT false,
    "email_message_id" TEXT,
    "graph_message_id" TEXT,
    "split_to_ticket_id" UUID,
    "edited_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ticket_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_links" (
    "id" UUID NOT NULL,
    "from_ticket_id" UUID NOT NULL,
    "to_ticket_id" UUID NOT NULL,
    "kind" "TicketLinkKind" NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ticket_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_page_links" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "page_id" UUID NOT NULL,
    "anchor" TEXT,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ticket_page_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_participants" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "user_id" UUID,
    "email" TEXT,
    "role" "ParticipantRole" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ticket_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_tasks" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "template_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "assignee_id" UUID,
    "assignment_group_id" UUID,
    "due_at" TIMESTAMPTZ(3),
    "is_done" BOOLEAN NOT NULL DEFAULT false,
    "done_at" TIMESTAMPTZ(3),
    "done_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ticket_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "time_entries" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "minutes" INTEGER NOT NULL,
    "note" TEXT,
    "worked_on" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "time_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "canned_responses" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "body_html" TEXT NOT NULL,
    "shortcut" TEXT,
    "is_shared" BOOLEAN NOT NULL DEFAULT true,
    "owner_id" UUID,
    "group_id" UUID,
    "actions" JSONB,
    "usage_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "canned_responses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_filters" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "owner_id" UUID,
    "filter" JSONB NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "saved_filters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_items" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "icon" TEXT,
    "category_id" UUID,
    "service_id" UUID,
    "default_group_id" UUID,
    "default_urgency" "Level" NOT NULL DEFAULT 'MEDIUM',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "catalog_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_fields" (
    "id" UUID NOT NULL,
    "catalog_item_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "FormFieldType" NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "help_text" TEXT,
    "options" JSONB,
    "validation" JSONB,
    "show_if" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "form_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_approval_steps" (
    "id" UUID NOT NULL,
    "catalog_item_id" UUID NOT NULL,
    "step" INTEGER NOT NULL,
    "source" "ApproverSource" NOT NULL,
    "user_id" UUID,
    "group_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "catalog_approval_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "catalog_task_templates" (
    "id" UUID NOT NULL,
    "catalog_item_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "assignment_group_id" UUID,
    "condition" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "catalog_task_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approvals" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "step" INTEGER NOT NULL,
    "source" "ApproverSource" NOT NULL,
    "approver_id" UUID,
    "group_id" UUID,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "decided_by_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decided_via" "DecisionChannel",
    "comment" TEXT,
    "link_token_hash" TEXT,
    "link_expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "priority_rules" (
    "impact" "Level" NOT NULL,
    "urgency" "Level" NOT NULL,
    "priority" "Priority" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "priority_rules_pkey" PRIMARY KEY ("impact","urgency")
);

-- CreateTable
CREATE TABLE "sla_policies" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "priority" "Priority" NOT NULL,
    "ticket_types" "TicketType"[],
    "response_minutes" INTEGER NOT NULL,
    "resolution_minutes" INTEGER,
    "calendar_id" UUID NOT NULL,
    "warn_at_percent" INTEGER NOT NULL DEFAULT 75,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sla_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendars" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'America/New_York',
    "is_24x7" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calendars_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_hours" (
    "id" UUID NOT NULL,
    "calendar_id" UUID NOT NULL,
    "weekday" INTEGER NOT NULL,
    "start_minute" INTEGER NOT NULL,
    "end_minute" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calendar_hours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "calendar_holidays" (
    "id" UUID NOT NULL,
    "calendar_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "rule" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "calendar_holidays_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seasonal_periods" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "repeats_yearly" BOOLEAN NOT NULL DEFAULT true,
    "override_calendar_id" UUID,
    "raise_impact_to" "Level",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "seasonal_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seasonal_period_divisions" (
    "period_id" UUID NOT NULL,
    "division_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "seasonal_period_divisions_pkey" PRIMARY KEY ("period_id","division_id")
);

-- CreateTable
CREATE TABLE "ticket_slas" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "kind" "SlaKind" NOT NULL,
    "policy_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "due_at" TIMESTAMPTZ(3),
    "paused_at" TIMESTAMPTZ(3),
    "paused_seconds" INTEGER NOT NULL DEFAULT 0,
    "warned_at" TIMESTAMPTZ(3),
    "breached_at" TIMESTAMPTZ(3),
    "met_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ticket_slas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sla_events" (
    "id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "kind" "SlaKind" NOT NULL,
    "event" "SlaEventKind" NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "due_at" TIMESTAMPTZ(3),
    "details" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sla_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "event" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "link" TEXT,
    "ticket_id" UUID,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "user_id" UUID NOT NULL,
    "event" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("user_id","event","channel")
);

-- CreateTable
CREATE TABLE "email_messages" (
    "id" UUID NOT NULL,
    "direction" "EmailDirection" NOT NULL,
    "status" "EmailStatus" NOT NULL,
    "graph_message_id" TEXT,
    "internet_message_id" TEXT,
    "in_reply_to" TEXT,
    "references" TEXT,
    "conversation_id" TEXT,
    "from_address" TEXT NOT NULL,
    "to_addresses" TEXT[],
    "cc_addresses" TEXT[],
    "subject" TEXT NOT NULL,
    "body_html" TEXT,
    "body_text" TEXT,
    "received_at" TIMESTAMPTZ(3),
    "ticket_id" UUID,
    "comment_id" UUID,
    "reason" TEXT,
    "headers" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "email_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deflections" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "query" TEXT NOT NULL,
    "outcome" "DeflectionOutcome" NOT NULL,
    "solved_by_page_id" UUID,
    "ask_question_id" UUID,
    "ticket_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "deflections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "services_name_key" ON "services"("name");

-- CreateIndex
CREATE UNIQUE INDEX "categories_parent_id_name_key" ON "categories"("parent_id", "name");

-- CreateIndex
CREATE INDEX "tickets_status_assignment_group_id_idx" ON "tickets"("status", "assignment_group_id");

-- CreateIndex
CREATE INDEX "tickets_assignee_id_status_idx" ON "tickets"("assignee_id", "status");

-- CreateIndex
CREATE INDEX "tickets_requester_id_idx" ON "tickets"("requester_id");

-- CreateIndex
CREATE INDEX "tickets_resolution_due_at_idx" ON "tickets"("resolution_due_at");

-- CreateIndex
CREATE INDEX "tickets_email_conversation_id_idx" ON "tickets"("email_conversation_id");

-- CreateIndex
CREATE INDEX "tickets_created_at_idx" ON "tickets"("created_at");

-- CreateIndex
CREATE INDEX "tickets_tsv_idx" ON "tickets" USING GIN ("tsv");

-- CreateIndex
CREATE UNIQUE INDEX "tickets_type_number_key" ON "tickets"("type", "number");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_comments_email_message_id_key" ON "ticket_comments"("email_message_id");

-- CreateIndex
CREATE INDEX "ticket_comments_ticket_id_created_at_idx" ON "ticket_comments"("ticket_id", "created_at");

-- CreateIndex
CREATE INDEX "ticket_links_to_ticket_id_idx" ON "ticket_links"("to_ticket_id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_links_from_ticket_id_to_ticket_id_kind_key" ON "ticket_links"("from_ticket_id", "to_ticket_id", "kind");

-- CreateIndex
CREATE INDEX "ticket_page_links_page_id_idx" ON "ticket_page_links"("page_id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_page_links_ticket_id_page_id_anchor_key" ON "ticket_page_links"("ticket_id", "page_id", "anchor");

-- CreateIndex
CREATE INDEX "ticket_participants_ticket_id_idx" ON "ticket_participants"("ticket_id");

-- CreateIndex
CREATE INDEX "ticket_tasks_ticket_id_idx" ON "ticket_tasks"("ticket_id");

-- CreateIndex
CREATE INDEX "time_entries_ticket_id_idx" ON "time_entries"("ticket_id");

-- CreateIndex
CREATE UNIQUE INDEX "catalog_items_slug_key" ON "catalog_items"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "form_fields_catalog_item_id_key_key" ON "form_fields"("catalog_item_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "catalog_approval_steps_catalog_item_id_step_key" ON "catalog_approval_steps"("catalog_item_id", "step");

-- CreateIndex
CREATE UNIQUE INDEX "approvals_link_token_hash_key" ON "approvals"("link_token_hash");

-- CreateIndex
CREATE INDEX "approvals_ticket_id_step_idx" ON "approvals"("ticket_id", "step");

-- CreateIndex
CREATE INDEX "approvals_approver_id_status_idx" ON "approvals"("approver_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "calendars_name_key" ON "calendars"("name");

-- CreateIndex
CREATE INDEX "calendar_hours_calendar_id_weekday_idx" ON "calendar_hours"("calendar_id", "weekday");

-- CreateIndex
CREATE UNIQUE INDEX "calendar_holidays_calendar_id_date_key" ON "calendar_holidays"("calendar_id", "date");

-- CreateIndex
CREATE INDEX "ticket_slas_due_at_idx" ON "ticket_slas"("due_at");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_slas_ticket_id_kind_key" ON "ticket_slas"("ticket_id", "kind");

-- CreateIndex
CREATE INDEX "sla_events_ticket_id_occurred_at_idx" ON "sla_events"("ticket_id", "occurred_at");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_idx" ON "notifications"("user_id", "read_at");

-- CreateIndex
CREATE UNIQUE INDEX "email_messages_graph_message_id_key" ON "email_messages"("graph_message_id");

-- CreateIndex
CREATE INDEX "email_messages_internet_message_id_idx" ON "email_messages"("internet_message_id");

-- CreateIndex
CREATE INDEX "email_messages_conversation_id_idx" ON "email_messages"("conversation_id");

-- CreateIndex
CREATE INDEX "email_messages_status_created_at_idx" ON "email_messages"("status", "created_at");

-- CreateIndex
CREATE INDEX "deflections_created_at_idx" ON "deflections"("created_at");

-- CreateIndex
CREATE INDEX "attachments_ticket_id_idx" ON "attachments"("ticket_id");

-- CreateIndex
CREATE INDEX "taggings_ticket_id_idx" ON "taggings"("ticket_id");

-- AddForeignKey
ALTER TABLE "sites" ADD CONSTRAINT "sites_calendar_id_fkey" FOREIGN KEY ("calendar_id") REFERENCES "calendars"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "taggings" ADD CONSTRAINT "taggings_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_comment_id_fkey" FOREIGN KEY ("comment_id") REFERENCES "ticket_comments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "services" ADD CONSTRAINT "services_owner_group_id_fkey" FOREIGN KEY ("owner_group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "services" ADD CONSTRAINT "services_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_default_group_id_fkey" FOREIGN KEY ("default_group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_requester_id_fkey" FOREIGN KEY ("requester_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_on_behalf_of_id_fkey" FOREIGN KEY ("on_behalf_of_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_assignment_group_id_fkey" FOREIGN KEY ("assignment_group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "divisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "sites"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_subcategory_id_fkey" FOREIGN KEY ("subcategory_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_catalog_item_id_fkey" FOREIGN KEY ("catalog_item_id") REFERENCES "catalog_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_comments" ADD CONSTRAINT "ticket_comments_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_comments" ADD CONSTRAINT "ticket_comments_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_from_ticket_id_fkey" FOREIGN KEY ("from_ticket_id") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_to_ticket_id_fkey" FOREIGN KEY ("to_ticket_id") REFERENCES "tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_page_links" ADD CONSTRAINT "ticket_page_links_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_page_links" ADD CONSTRAINT "ticket_page_links_page_id_fkey" FOREIGN KEY ("page_id") REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_participants" ADD CONSTRAINT "ticket_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_tasks" ADD CONSTRAINT "ticket_tasks_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_tasks" ADD CONSTRAINT "ticket_tasks_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "catalog_task_templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_tasks" ADD CONSTRAINT "ticket_tasks_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_tasks" ADD CONSTRAINT "ticket_tasks_assignment_group_id_fkey" FOREIGN KEY ("assignment_group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_tasks" ADD CONSTRAINT "ticket_tasks_done_by_id_fkey" FOREIGN KEY ("done_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "canned_responses" ADD CONSTRAINT "canned_responses_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "canned_responses" ADD CONSTRAINT "canned_responses_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_filters" ADD CONSTRAINT "saved_filters_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_default_group_id_fkey" FOREIGN KEY ("default_group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_fields" ADD CONSTRAINT "form_fields_catalog_item_id_fkey" FOREIGN KEY ("catalog_item_id") REFERENCES "catalog_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_approval_steps" ADD CONSTRAINT "catalog_approval_steps_catalog_item_id_fkey" FOREIGN KEY ("catalog_item_id") REFERENCES "catalog_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_approval_steps" ADD CONSTRAINT "catalog_approval_steps_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_approval_steps" ADD CONSTRAINT "catalog_approval_steps_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_task_templates" ADD CONSTRAINT "catalog_task_templates_catalog_item_id_fkey" FOREIGN KEY ("catalog_item_id") REFERENCES "catalog_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "catalog_task_templates" ADD CONSTRAINT "catalog_task_templates_assignment_group_id_fkey" FOREIGN KEY ("assignment_group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_approver_id_fkey" FOREIGN KEY ("approver_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_calendar_id_fkey" FOREIGN KEY ("calendar_id") REFERENCES "calendars"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_hours" ADD CONSTRAINT "calendar_hours_calendar_id_fkey" FOREIGN KEY ("calendar_id") REFERENCES "calendars"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calendar_holidays" ADD CONSTRAINT "calendar_holidays_calendar_id_fkey" FOREIGN KEY ("calendar_id") REFERENCES "calendars"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seasonal_periods" ADD CONSTRAINT "seasonal_periods_override_calendar_id_fkey" FOREIGN KEY ("override_calendar_id") REFERENCES "calendars"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seasonal_period_divisions" ADD CONSTRAINT "seasonal_period_divisions_period_id_fkey" FOREIGN KEY ("period_id") REFERENCES "seasonal_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seasonal_period_divisions" ADD CONSTRAINT "seasonal_period_divisions_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "divisions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_slas" ADD CONSTRAINT "ticket_slas_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ticket_slas" ADD CONSTRAINT "ticket_slas_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "sla_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sla_events" ADD CONSTRAINT "sla_events_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_messages" ADD CONSTRAINT "email_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deflections" ADD CONSTRAINT "deflections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deflections" ADD CONSTRAINT "deflections_solved_by_page_id_fkey" FOREIGN KEY ("solved_by_page_id") REFERENCES "pages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deflections" ADD CONSTRAINT "deflections_ticket_id_fkey" FOREIGN KEY ("ticket_id") REFERENCES "tickets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Hand-written SQL (prisma/sql/0003_p2_tickets.sql)
-- Hand-written SQL for the Phase 2 schema (tickets, catalog, SLAs, email). Appended to the
-- "phase2_tickets" migration. `pnpm db:check-drift` confirms Prisma leaves these alone.

-- ── Ticket numbers: one sequence per record type (INC-000001, REQ-000001, ...).
-- Inserting number = 0 takes the next one; imports may set their own.
CREATE SEQUENCE ticket_number_incident;
CREATE SEQUENCE ticket_number_service_request;
CREATE SEQUENCE ticket_number_problem;
CREATE SEQUENCE ticket_number_change;

CREATE FUNCTION next_ticket_number(t "TicketType") RETURNS integer LANGUAGE sql VOLATILE AS $$
  SELECT nextval(CASE t
    WHEN 'INCIDENT' THEN 'ticket_number_incident'
    WHEN 'SERVICE_REQUEST' THEN 'ticket_number_service_request'
    WHEN 'PROBLEM' THEN 'ticket_number_problem'
    ELSE 'ticket_number_change' END::regclass)::integer
$$;

CREATE FUNCTION tickets_before_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.number IS NULL OR NEW.number = 0 THEN
    NEW.number := next_ticket_number(NEW.type);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER tickets_number
  BEFORE INSERT ON tickets
  FOR EACH ROW EXECUTE FUNCTION tickets_before_insert();

-- ── Ticket search (agents): title A, description C
CREATE FUNCTION tickets_tsv_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.tsv := setweight(to_tsvector('english', search_text(NEW.title)), 'A')
          || setweight(to_tsvector('english', search_text(NEW.description_text)), 'C');
  RETURN NEW;
END $$;

CREATE TRIGGER tickets_tsv
  BEFORE INSERT OR UPDATE OF title, description_text ON tickets
  FOR EACH ROW EXECUTE FUNCTION tickets_tsv_update();

-- ── Tickets
ALTER TABLE tickets
  ADD CONSTRAINT tickets_number_positive CHECK (number > 0),
  ADD CONSTRAINT tickets_csat_range CHECK (csat_score IS NULL OR csat_score BETWEEN 1 AND 5),
  ADD CONSTRAINT tickets_pending_reason_only_when_pending CHECK (pending_reason IS NULL OR status = 'PENDING'),
  ADD CONSTRAINT tickets_not_merged_into_itself CHECK (merged_into_id IS NULL OR merged_into_id <> id),
  ADD CONSTRAINT tickets_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id);

ALTER TABLE ticket_links ADD CONSTRAINT ticket_links_not_self CHECK (from_ticket_id <> to_ticket_id);
ALTER TABLE ticket_participants ADD CONSTRAINT ticket_participants_one_person CHECK (num_nonnulls(user_id, email) = 1);
ALTER TABLE time_entries ADD CONSTRAINT time_entries_minutes_positive CHECK (minutes > 0 AND minutes <= 1440);

-- ── Taggings and attachments can now belong to a ticket
ALTER TABLE taggings DROP CONSTRAINT taggings_one_target;
ALTER TABLE taggings
  ADD CONSTRAINT taggings_one_target CHECK (num_nonnulls(shelf_id, book_id, chapter_id, page_id, ticket_id) = 1);
CREATE UNIQUE INDEX taggings_ticket_uq ON taggings (tag_id, ticket_id) WHERE ticket_id IS NOT NULL;

ALTER TABLE attachments
  ADD CONSTRAINT attachments_one_owner CHECK (num_nonnulls(page_id, ticket_id) <= 1),
  ADD CONSTRAINT attachments_comment_has_ticket CHECK (comment_id IS NULL OR ticket_id IS NOT NULL);

-- ── Catalog and approvals
ALTER TABLE catalog_approval_steps
  ADD CONSTRAINT catalog_approval_steps_target CHECK (
    (source = 'MANAGER') OR
    (source = 'NAMED_USER' AND user_id IS NOT NULL) OR
    (source = 'GROUP' AND group_id IS NOT NULL)
  );
ALTER TABLE approvals ADD CONSTRAINT approvals_someone_decides CHECK (num_nonnulls(approver_id, group_id) >= 1);

-- ── SLAs and calendars
ALTER TABLE sla_policies
  ADD CONSTRAINT sla_policies_targets CHECK (
    response_minutes > 0 AND (resolution_minutes IS NULL OR resolution_minutes > 0)
    AND warn_at_percent BETWEEN 1 AND 99
  );
ALTER TABLE calendar_hours
  ADD CONSTRAINT calendar_hours_range CHECK (
    weekday BETWEEN 0 AND 6 AND start_minute >= 0 AND end_minute <= 1440 AND start_minute < end_minute
  );
ALTER TABLE seasonal_periods
  ADD CONSTRAINT seasonal_periods_order CHECK (repeats_yearly OR starts_on <= ends_on);
