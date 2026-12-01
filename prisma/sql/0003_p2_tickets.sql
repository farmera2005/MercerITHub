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
