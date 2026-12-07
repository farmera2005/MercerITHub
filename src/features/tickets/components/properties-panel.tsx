"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Level, TicketStatus, TicketType } from "@/generated/prisma/enums";
import { nextStatuses, STATUS_LABELS } from "../state-machines";
import type { ChangeStatusInput } from "../schemas";
import { changeStatusAction, updateTicketAction } from "../ticket-actions";
import { Select } from "./admin/ui";

type Ref = { id: string; name: string };

export interface PropertiesData {
  id: string;
  type: TicketType;
  status: TicketStatus;
  impact: Level;
  impactConfirmed: boolean;
  urgency: Level;
  seasonalBoost: boolean;
  isMajorIncident: boolean;
  assigneeId: string | null;
  assignmentGroupId: string | null;
  siteId: string | null;
  serviceId: string | null;
  categoryId: string | null;
  subcategoryId: string | null;
}

export interface PropertiesOptions {
  agents: Ref[];
  groups: Ref[];
  sites: Ref[];
  services: Ref[];
  categories: Array<Ref & { children: Ref[] }>;
  resolutionCodes: string[];
  /** A problem: its incidents still open, which resolving it can resolve too. */
  openIncidents?: number;
  /** A change: the moves its type and state allow (changeMoves, from the server). */
  moves?: TicketStatus[];
}

/** A change's buttons say what they do. */
const CHANGE_MOVE_LABELS: Partial<Record<TicketStatus, string>> = {
  DRAFT: "Back to draft",
  ASSESSMENT: "Assessment",
  AWAITING_APPROVAL: "Send for approval",
  SCHEDULED: "Schedule",
  IMPLEMENTING: "Start implementing",
  REVIEW: "Review",
  CLOSED: "Close: it worked",
  FAILED: "Failed",
  BACKED_OUT: "Backed out",
  CANCELLED: "Cancel the change",
};
/** A change ending: these ask for notes (what happened; the review). */
const CHANGE_ENDINGS: TicketStatus[] = ["CLOSED", "FAILED", "BACKED_OUT"];

const LEVELS: Level[] = ["HIGH", "MEDIUM", "LOW"];
const word = (l: Level) => l.charAt(0) + l.slice(1).toLowerCase();

/** Agents' controls on the ticket page: status and every field, saved as soon as they change. */
export function PropertiesPanel({ t: saved, o }: { t: PropertiesData; o: PropertiesOptions }) {
  const router = useRouter();
  // Changes show at once; the page refresh then brings the saved ticket (the parent re-keys us).
  const [t, setLocal] = useState(saved);
  const [error, setError] = useState<string>();
  const [resolving, setResolving] = useState<TicketStatus>();
  const [pendingReason, setPendingReason] = useState<"USER" | "VENDOR" | "CHANGE">("USER");
  const [pendingOn, setPendingOn] = useState("");
  const [code, setCode] = useState("");
  const [notes, setNotes] = useState("");
  const [alsoIncidents, setAlsoIncidents] = useState(true);
  const [busy, setBusy] = useState(false);
  const closed = ["CLOSED", "REJECTED", "CANCELLED", "FAILED", "BACKED_OUT"].includes(t.status);
  const problem = t.type === "PROBLEM";
  const change = t.type === "CHANGE";

  async function update(patch: Partial<Record<keyof PropertiesData, string | boolean | null>>) {
    setLocal((x) => ({ ...x, ...patch }) as PropertiesData);
    setBusy(true);
    setError(undefined);
    const res = await updateTicketAction({ id: t.id, ...patch } as never);
    setBusy(false);
    if (!res.ok) {
      setLocal(saved);
      return setError(res.error);
    }
    router.refresh();
  }

  async function move(status: TicketStatus) {
    if (
      status === "RESOLVED" ||
      status === "FULFILLED" ||
      status === "REJECTED" ||
      (change && CHANGE_ENDINGS.includes(status))
    ) {
      setResolving(status);
      return;
    }
    setBusy(true);
    setError(undefined);
    const res = await changeStatusAction({
      id: t.id,
      status: status as ChangeStatusInput["status"],
      pendingReason: status === "PENDING" ? pendingReason : undefined,
      pendingOn: status === "PENDING" && pendingReason === "CHANGE" && pendingOn.trim() ? pendingOn.trim() : undefined,
    });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    router.refresh();
  }

  async function resolve() {
    setBusy(true);
    setError(undefined);
    const res = await changeStatusAction({
      id: t.id,
      status: resolving as ChangeStatusInput["status"],
      resolutionCode: code || undefined,
      resolutionNotes: notes || undefined,
      resolveIncidents: problem && resolving === "RESOLVED" && !!o.openIncidents && alsoIncidents,
    });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setResolving(undefined);
    router.refresh();
  }

  // Approving and rejecting a request waiting for approval is the approver's, on the approval page.
  const next =
    o.moves ??
    nextStatuses(t.type, t.status).filter(
      (s) => s !== "AWAITING_APPROVAL" && s !== "APPROVED" && !(s === "REJECTED" && t.status === "AWAITING_APPROVAL"),
    );
  const label = (s: TicketStatus) =>
    change
      ? s === "ASSESSMENT" && t.status === "AWAITING_APPROVAL"
        ? "Withdraw to assessment"
        : (CHANGE_MOVE_LABELS[s] ?? STATUS_LABELS[s])
      : STATUS_LABELS[s];
  const review = change && t.status === "REVIEW";
  const notesRequired =
    t.type === "INCIDENT" ||
    problem ||
    resolving === "REJECTED" ||
    (change && (review || resolving === "FAILED" || resolving === "BACKED_OUT"));
  const subcats = o.categories.find((c) => c.id === t.categoryId)?.children ?? [];
  const field = (id: string, label: string, el: React.ReactNode) => (
    <div className="grid gap-1">
      <Label htmlFor={id} className="text-muted-foreground text-xs">
        {label}
      </Label>
      {el}
    </div>
  );

  return (
    <section className="grid gap-3" aria-label="Properties" data-testid="properties">
      {next.length > 0 && !resolving && (
        <div className="grid gap-1.5">
          <span className="text-muted-foreground text-xs">Move to</span>
          <div className="flex flex-wrap gap-1.5">
            {next.map((s) => (
              <Button
                key={s}
                type="button"
                size="sm"
                variant={
                  s === "RESOLVED" || s === "FULFILLED" || (change && (s === "AWAITING_APPROVAL" || s === "SCHEDULED"))
                    ? "default"
                    : "outline"
                }
                disabled={busy}
                onClick={() => move(s)}
              >
                {label(s)}
              </Button>
            ))}
          </div>
          {next.includes("PENDING") && (
            <Select
              aria-label="Pending on"
              className="h-8"
              value={pendingReason}
              onChange={(e) => setPendingReason(e.target.value as typeof pendingReason)}
            >
              <option value="USER">Pending on the requester</option>
              <option value="VENDOR">Pending on a vendor</option>
              <option value="CHANGE">Pending on a change</option>
            </Select>
          )}
          {next.includes("PENDING") && pendingReason === "CHANGE" && (
            <input
              aria-label="Which change"
              className="border-input bg-background h-8 rounded-md border px-2 text-sm"
              placeholder="CHG-000123 (its agent hears when it ends)"
              value={pendingOn}
              onChange={(e) => setPendingOn(e.target.value)}
            />
          )}
        </div>
      )}
      {resolving && (
        <form
          method="post"
          className="grid gap-2 rounded-md border p-3"
          aria-label="Resolve"
          onSubmit={(e) => {
            e.preventDefault();
            void resolve();
          }}
        >
          <h3 className="text-sm font-medium">
            {resolving === "REJECTED" ? "Reject the request" : change ? label(resolving) : STATUS_LABELS[resolving]}
          </h3>
          {t.type === "INCIDENT" && resolving === "RESOLVED" && (
            <Select aria-label="Resolution code" value={code} onChange={(e) => setCode(e.target.value)} required>
              <option value="">Resolution code…</option>
              {o.resolutionCodes.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          )}
          <Textarea
            aria-label={change ? (review ? "Review notes" : "Notes") : "Resolution notes"}
            rows={review ? 5 : 3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={
              change
                ? review
                  ? "The review: what happened, and what we'd do differently"
                  : resolving === "CLOSED"
                    ? "Anything worth knowing (optional)"
                    : "What went wrong"
                : resolving === "REJECTED"
                  ? "Why (the requester sees this)"
                  : problem
                    ? "What fixed it for good"
                    : "What fixed it (the requester sees this)"
            }
            required={notesRequired}
          />
          {problem && resolving === "RESOLVED" && !!o.openIncidents && (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={alsoIncidents}
                onChange={(e) => setAlsoIncidents(e.target.checked)}
              />
              <span>
                Also resolve its {o.openIncidents === 1 ? "open incident" : `${o.openIncidents} open incidents`}, with
                these notes (their requesters are told)
              </span>
            </label>
          )}
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {change ? label(resolving) : STATUS_LABELS[resolving]}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setResolving(undefined)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <fieldset disabled={closed || busy} className="grid gap-3">
        {field(
          "p-assignee",
          change ? "Implementer" : "Assignee",
          <Select
            id="p-assignee"
            value={t.assigneeId ?? ""}
            onChange={(e) => update({ assigneeId: e.target.value || null })}
          >
            <option value="">Nobody</option>
            {o.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>,
        )}
        {field(
          "p-group",
          "Group",
          <Select
            id="p-group"
            value={t.assignmentGroupId ?? ""}
            onChange={(e) => update({ assignmentGroupId: e.target.value || null })}
          >
            <option value="">None</option>
            {o.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>,
        )}
        {!change && (
          <>
            <div className="grid grid-cols-2 gap-2">
              {field(
                "p-impact",
                t.impactConfirmed ? "Impact" : "Impact (not confirmed)",
                <Select id="p-impact" value={t.impact} onChange={(e) => update({ impact: e.target.value })}>
                  {LEVELS.map((l) => (
                    <option key={l} value={l}>
                      {word(l)}
                    </option>
                  ))}
                </Select>,
              )}
              {field(
                "p-urgency",
                "Urgency",
                <Select id="p-urgency" value={t.urgency} onChange={(e) => update({ urgency: e.target.value })}>
                  {LEVELS.map((l) => (
                    <option key={l} value={l}>
                      {word(l)}
                    </option>
                  ))}
                </Select>,
              )}
            </div>
            {t.seasonalBoost && (
              <p className="text-warning text-xs">Impact raised for the season (harvest-critical service).</p>
            )}
            {field(
              "p-site",
              "Site",
              <Select id="p-site" value={t.siteId ?? ""} onChange={(e) => update({ siteId: e.target.value || null })}>
                <option value="">None</option>
                {o.sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>,
            )}
            {field(
              "p-service",
              "Service",
              <Select
                id="p-service"
                value={t.serviceId ?? ""}
                onChange={(e) => update({ serviceId: e.target.value || null })}
              >
                <option value="">None</option>
                {o.services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>,
            )}
            {field(
              "p-category",
              "Category",
              <Select
                id="p-category"
                value={t.categoryId ?? ""}
                onChange={(e) => update({ categoryId: e.target.value || null })}
              >
                <option value="">None</option>
                {o.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>,
            )}
            {subcats.length > 0 &&
              field(
                "p-subcategory",
                "Subcategory",
                <Select
                  id="p-subcategory"
                  value={t.subcategoryId ?? ""}
                  onChange={(e) => update({ subcategoryId: e.target.value || null })}
                >
                  <option value="">None</option>
                  {subcats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>,
              )}
          </>
        )}
        {t.type === "INCIDENT" && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary size-4"
              checked={t.isMajorIncident}
              onChange={(e) => update({ isMajorIncident: e.target.checked })}
            />
            Major incident <span className="text-muted-foreground text-xs">(a banner for everyone)</span>
          </label>
        )}
      </fieldset>
    </section>
  );
}
