"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Priority, TicketStatus } from "@/generated/prisma/enums";
import { cn } from "@/lib/utils";
import {
  bulkUpdateAction,
  createProblemAction,
  deleteTicketsAction,
  mergeTicketsAction,
  saveFilterAction,
} from "../ticket-actions";
import { currentClock, PriorityBadge, SlaBadge, StatusBadge } from "./badges";
import { Select } from "./admin/ui";

export interface QueueRow {
  id: string;
  key: string;
  title: string;
  status: TicketStatus;
  pendingReason: string | null;
  priority: Priority;
  isMajorIncident: boolean;
  updatedAt: string;
  requester: string;
  assignee: string | null;
  group: string | null;
  site: string | null;
  slas: Array<{
    kind: "RESPONSE" | "RESOLUTION";
    dueAt: string | null;
    metAt: string | null;
    pausedAt: string | null;
    breachedAt: string | null;
  }>;
}

const d = (s: string | null) => (s ? new Date(s) : null);

/** Filter controls: they change the address, so every view can be bookmarked and shared. */
export function QueueFilters({ canShare }: { canShare: boolean }) {
  const router = useRouter();
  const params = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string>();
  const searchRef = useRef<HTMLInputElement>(null);

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("page");
    router.push(`/tickets?${next.toString()}`);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function save() {
    const filter = Object.fromEntries(params.entries());
    const res = await saveFilterAction({ name, shared, filter: filter as never });
    if (!res.ok) return setError(res.error);
    setSaving(false);
    setName("");
    router.refresh();
  }

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <form
          method="get"
          className="flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            set("q", q);
          }}
        >
          <Input
            ref={searchRef}
            type="search"
            aria-label="Search tickets"
            placeholder="Search tickets, or go to INC-000123  ( / )"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="min-w-56"
          />
        </form>
        <Select
          aria-label="Status"
          className="w-32"
          value={params.get("status") ?? "open"}
          onChange={(e) => set("status", e.target.value)}
        >
          <option value="open">Open</option>
          <option value="done">Resolved</option>
          <option value="closed">Closed</option>
          <option value="any">Any status</option>
        </Select>
        <Select
          aria-label="Type"
          className="w-36"
          value={params.get("type") ?? ""}
          onChange={(e) => set("type", e.target.value)}
        >
          <option value="">All types</option>
          <option value="INCIDENT">Incidents</option>
          <option value="SERVICE_REQUEST">Requests</option>
          <option value="PROBLEM">Problems</option>
          <option value="CHANGE">Changes</option>
        </Select>
        <Select
          aria-label="Priority"
          className="w-28"
          value={params.get("priority") ?? ""}
          onChange={(e) => set("priority", e.target.value)}
        >
          <option value="">Any priority</option>
          {["P1", "P2", "P3", "P4", "P5"].map((p) => (
            <option key={p}>{p}</option>
          ))}
        </Select>
        <Select
          aria-label="Sort"
          className="w-36"
          value={params.get("sort") ?? "due"}
          onChange={(e) => set("sort", e.target.value)}
        >
          <option value="due">Due first</option>
          <option value="priority">Priority</option>
          <option value="updated">Recently updated</option>
          <option value="created">Newest</option>
        </Select>
        <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setSaving(!saving)}>
          Save as queue
        </Button>
      </div>
      {saving && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border p-2">
          <Input
            aria-label="Queue name"
            placeholder="Queue name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-56"
          />
          {canShare && (
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                className="accent-primary size-4"
                checked={shared}
                onChange={(e) => setShared(e.target.checked)}
              />
              Shared with every agent
            </label>
          )}
          <Button type="button" size="sm" onClick={save} disabled={!name.trim()}>
            Save
          </Button>
          {error && <span className="text-destructive text-sm">{error}</span>}
        </div>
      )}
    </div>
  );
}

/**
 * The queue: select tickets for bulk changes or a merge. Keys: j/k move, x selects, Enter opens,
 * / searches, ? lists the keys.
 */
export function QueueTable({
  rows,
  agents,
  groups,
  canDelete = false,
}: {
  rows: QueueRow[];
  agents: Array<{ id: string; name: string }>;
  groups: Array<{ id: string; name: string }>;
  /** Admins: "Delete" in the bulk bar (decision 12d). */
  canDelete?: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [cursor, setCursor] = useState(0);
  const [help, setHelp] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const [pending, setPending] = useState(false);
  const now = useMemo(() => new Date(), []);
  const rowRefs = useRef<Array<HTMLTableRowElement | null>>([]);

  const toggle = useCallback(
    (id: string) =>
      setSelected((s) => {
        const n = new Set(s);
        if (n.has(id)) n.delete(id);
        else n.add(id);
        return n;
      }),
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "j") setCursor((c) => Math.min(rows.length - 1, c + 1));
      else if (e.key === "k") setCursor((c) => Math.max(0, c - 1));
      else if (e.key === "x" && rows[cursor]) toggle(rows[cursor]!.id);
      else if (e.key === "Enter" && rows[cursor]) router.push(`/tickets/${rows[cursor]!.key}`);
      else if (e.key === "?") setHelp((h) => !h);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [rows, cursor, router, toggle]);

  // Braces matter: browsers now return a Promise from scrollIntoView, and an effect may only
  // return a clean-up function.
  useEffect(() => {
    rowRefs.current[cursor]?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  async function bulk(change: Record<string, string | null>) {
    setPending(true);
    setMessage(undefined);
    const res = await bulkUpdateAction({ ids: [...selected], ...change });
    setPending(false);
    if (!res.ok) return setMessage({ ok: false, text: res.error });
    const { done, failed } = res.data;
    setMessage({
      ok: failed.length === 0,
      text: `${done} updated${failed.length ? `; ${failed.length} couldn't be: ${failed[0]!.error}` : "."}`,
    });
    setSelected(new Set());
    router.refresh();
  }

  async function merge() {
    const chosen = rows.filter((r) => selected.has(r.id));
    const target = chosen[0]!;
    if (
      !window.confirm(
        `Merge ${chosen
          .slice(1)
          .map((r) => r.key)
          .join(", ")} into ${target.key}?`,
      )
    )
      return;
    const res = await mergeTicketsAction({ targetId: target.id, sourceIds: chosen.slice(1).map((r) => r.id) });
    setMessage(res.ok ? { ok: true, text: `Merged into ${target.key}.` } : { ok: false, text: res.error });
    setSelected(new Set());
    router.refresh();
  }

  /** A problem behind the selected incidents (PLAN §13.1 G): opened for the agent to edit. */
  async function raiseProblem() {
    setPending(true);
    setMessage(undefined);
    const chosen = rows.filter((r) => selected.has(r.id));
    const res = await createProblemAction({ incidentIds: chosen.map((r) => r.id) });
    setPending(false);
    if (!res.ok) return setMessage({ ok: false, text: res.error });
    router.push(res.data.url);
  }
  const allIncidents = rows.filter((r) => selected.has(r.id)).every((r) => r.key.startsWith("INC-"));

  async function remove() {
    const keys = rows.filter((r) => selected.has(r.id)).map((r) => r.key);
    const what = keys.length === 1 ? keys[0] : `these ${keys.length} tickets`;
    if (!window.confirm(`Delete ${what}? They stay in the recycle bin for 30 days, where an Admin can restore them.`))
      return;
    setPending(true);
    setMessage(undefined);
    const res = await deleteTicketsAction({ ids: [...selected] });
    setPending(false);
    setMessage(
      res.ok
        ? { ok: true, text: `${res.data.deleted} deleted. They're in Admin → Recycle bin for 30 days.` }
        : { ok: false, text: res.error },
    );
    setSelected(new Set());
    router.refresh();
  }

  return (
    <div className="grid gap-2">
      {selected.size > 0 && (
        <div
          className="bg-muted/60 flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm"
          data-testid="bulk-bar"
        >
          <span className="font-medium">{selected.size} selected</span>
          <Select
            aria-label="Assign to"
            className="h-8 w-40"
            value=""
            disabled={pending}
            onChange={(e) => e.target.value && bulk({ assigneeId: e.target.value === "-" ? null : e.target.value })}
          >
            <option value="">Assign to…</option>
            <option value="-">Nobody</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Move to group"
            className="h-8 w-40"
            value=""
            disabled={pending}
            onChange={(e) => e.target.value && bulk({ assignmentGroupId: e.target.value })}
          >
            <option value="">Move to group…</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Set status"
            className="h-8 w-36"
            value=""
            disabled={pending}
            onChange={(e) => e.target.value && bulk({ status: e.target.value })}
          >
            <option value="">Set status…</option>
            <option value="IN_PROGRESS">In progress</option>
            <option value="PENDING">Pending</option>
          </Select>
          <Select
            aria-label="Set urgency"
            className="h-8 w-36"
            value=""
            disabled={pending}
            onChange={(e) => e.target.value && bulk({ urgency: e.target.value })}
          >
            <option value="">Set urgency…</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </Select>
          {selected.size > 1 && (
            <Button type="button" size="sm" variant="outline" className="h-8" onClick={merge} disabled={pending}>
              Merge into the first
            </Button>
          )}
          {allIncidents && (
            <Button type="button" size="sm" variant="outline" className="h-8" onClick={raiseProblem} disabled={pending}>
              Create problem
            </Button>
          )}
          {canDelete && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-danger h-8"
              onClick={remove}
              disabled={pending}
            >
              Delete
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" className="h-8" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}
      {message && (
        <Alert variant={message.ok ? "default" : "destructive"}>
          <AlertDescription>{message.text}</AlertDescription>
        </Alert>
      )}
      {help && (
        <div className="text-muted-foreground rounded-md border p-3 text-sm" data-testid="shortcuts">
          <kbd>j</kbd>/<kbd>k</kbd> move · <kbd>x</kbd> select · <kbd>Enter</kbd> open · <kbd>/</kbd> search ·{" "}
          <kbd>?</kbd> this help. On a ticket: <kbd>r</kbd> reply, <kbd>n</kbd> internal note.
        </div>
      )}
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm" data-testid="queue">
          <thead className="bg-muted/50 text-muted-foreground text-left text-xs">
            <tr>
              <th className="w-8 p-2">
                <input
                  type="checkbox"
                  aria-label="Select all"
                  className="accent-primary size-4"
                  checked={rows.length > 0 && selected.size === rows.length}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                />
              </th>
              <th className="p-2 font-medium">Ticket</th>
              <th className="p-2 font-medium">Status</th>
              <th className="p-2 font-medium">SLA</th>
              <th className="p-2 font-medium">Requester</th>
              <th className="p-2 font-medium">Assignee</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="text-muted-foreground p-6 text-center">
                  Nothing here.
                </td>
              </tr>
            )}
            {rows.map((r, i) => {
              const clock = currentClock(
                r.slas.map((s) => ({
                  ...s,
                  dueAt: d(s.dueAt),
                  metAt: d(s.metAt),
                  pausedAt: d(s.pausedAt),
                  breachedAt: d(s.breachedAt),
                })),
              );
              return (
                <tr
                  key={r.id}
                  ref={(el) => {
                    rowRefs.current[i] = el;
                  }}
                  className={cn("border-t", i === cursor && "bg-accent/60", selected.has(r.id) && "bg-primary/5")}
                  onClick={() => setCursor(i)}
                >
                  <td className="p-2 align-top">
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.key}`}
                      className="accent-primary size-4"
                      checked={selected.has(r.id)}
                      onChange={() => toggle(r.id)}
                    />
                  </td>
                  <td className="p-2">
                    <div className="flex items-center gap-2">
                      <PriorityBadge priority={r.priority} />
                      <Link href={`/tickets/${r.key}`} className="font-medium hover:underline">
                        <span className="text-muted-foreground mr-1.5 font-mono text-xs">{r.key}</span>
                        {r.title}
                      </Link>
                      {r.isMajorIncident && <span className="bg-danger rounded px-1.5 text-xs text-white">major</span>}
                    </div>
                    <div className="text-muted-foreground mt-0.5 text-xs">
                      {[r.group, r.site].filter(Boolean).join(" · ")}
                    </div>
                  </td>
                  <td className="p-2 align-top">
                    <StatusBadge status={r.status} pendingReason={r.pendingReason} />
                  </td>
                  <td className="p-2 align-top">{clock && <SlaBadge clock={clock} now={now} compact />}</td>
                  <td className="p-2 align-top">{r.requester}</td>
                  <td className="text-muted-foreground p-2 align-top">{r.assignee ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
