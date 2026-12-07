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
