"use client";

import type { GroupSource } from "@/generated/prisma/enums";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { saveAssignmentGroupAction, setActiveAction, setGroupAssignableAction } from "../../config-actions";
import { Field, FormError, SectionHeading, Select, useAction } from "./ui";

type Person = { id: string; name: string; email?: string };

export interface AssignmentGroupRow {
  id: string;
  name: string;
  description: string | null;
  source: GroupSource;
  email: string | null;
  isActive: boolean;
  teamLead: Person | null;
  members: Person[];
  tickets: number;
}

export function GroupsEditor({
  groups,
  agents,
  otherGroups,
}: {
  groups: AssignmentGroupRow[];
  agents: Person[];
  /** Registered directory groups that don't work tickets yet. */
  otherGroups: Array<{ id: string; name: string; source: GroupSource }>;
}) {
  const empty = { name: "", description: "", teamLeadId: "", email: "", memberIds: [] as string[] };
  const [draft, setDraft] = useState<typeof empty & { id?: string; source?: GroupSource }>(empty);
  const { run, pending, error, setError } = useAction();
  // A directory group (Entra or AD) keeps the directory's name and members.
  const entra = !!draft.source && draft.source !== "MANUAL";
  const directoryName = draft.source === "AD" ? "Active Directory" : "Entra ID";
  const toggleMember = (id: string) =>
    setDraft({
      ...draft,
      memberIds: draft.memberIds.includes(id) ? draft.memberIds.filter((m) => m !== id) : [...draft.memberIds, id],
    });

  return (
    <div className="grid gap-6">
      <Table data-testid="assignment-groups">
        <TableHeader>
          <TableRow>
            <TableHead>Group</TableHead>
            <TableHead>Team lead</TableHead>
            <TableHead>Members</TableHead>
            <TableHead className="text-right">Tickets</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {groups.map((g) => (
            <TableRow key={g.id} className={g.isActive ? undefined : "opacity-60"}>
              <TableCell>
                <span className="font-medium">{g.name}</span>
                {g.source !== "MANUAL" && (
                  <Badge variant="outline" className="ml-2">
                    {g.source === "AD" ? "AD" : "Entra"}
                  </Badge>
                )}
                {g.email && <span className="text-muted-foreground block text-xs">{g.email}</span>}
              </TableCell>
              <TableCell>{g.teamLead?.name ?? "—"}</TableCell>
              <TableCell className="text-muted-foreground max-w-xs text-xs">
                {g.members.map((m) => m.name).join(", ") || "nobody yet"}
              </TableCell>
              <TableCell className="text-right">{g.tickets}</TableCell>
              <TableCell className="text-right whitespace-nowrap">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setError(undefined);
                    setDraft({
                      id: g.id,
                      source: g.source,
                      name: g.name,
                      description: g.description ?? "",
                      teamLeadId: g.teamLead?.id ?? "",
                      email: g.email ?? "",
                      memberIds: g.members.map((m) => m.id),
                    });
                  }}
                >
                  Edit
                </Button>
                {g.source !== "MANUAL" ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => run(setGroupAssignableAction, { id: g.id, isActive: false })}
                  >
                    Stop
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => run(setActiveAction, { kind: "group", id: g.id, isActive: !g.isActive })}
                  >
                    {g.isActive ? "Turn off" : "Turn on"}
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <form
        method="post"
        className="grid max-w-xl gap-3 rounded-lg border p-4"
        aria-label="Assignment group"
        onSubmit={(e) => {
          e.preventDefault();
          void run(saveAssignmentGroupAction, draft, () => setDraft(empty));
        }}
      >
        <h3 className="text-sm font-medium">{draft.id ? `Edit ${draft.name}` : "Add a group"}</h3>
        <Field
          id="grp-name"
          label="Name"
          hint={entra ? `Directory groups keep their name from ${directoryName}.` : undefined}
        >
          <Input
            id="grp-name"
            value={draft.name}
            disabled={entra}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            required
          />
        </Field>
        <Field id="grp-desc" label="Description (optional)">
          <Input
            id="grp-desc"
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="grp-lead" label="Team lead" hint="Hears about SLA breaches in the group.">
            <Select
              id="grp-lead"
              value={draft.teamLeadId}
              onChange={(e) => setDraft({ ...draft, teamLeadId: e.target.value })}
            >
              <option value="">None</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="grp-email" label="Team mailbox (optional)">
            <Input
              id="grp-email"
              type="email"
              value={draft.email}
              onChange={(e) => setDraft({ ...draft, email: e.target.value })}
              placeholder="infrastructure@…"
            />
          </Field>
        </div>
        {entra ? (
          <p className="text-muted-foreground text-xs">
            Members come from {directoryName}, at sign-in and every night.
          </p>
        ) : (
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-sm font-medium">Members</legend>
            {agents.length === 0 && (
              <p className="text-muted-foreground text-xs">
                Nobody has the Agent role yet. Give it through the AD group mapped to Agent (Admin → Active Directory),
                or the Entra app role; people appear here after signing in.
              </p>
            )}
            <div className="grid max-h-48 gap-1 overflow-y-auto sm:grid-cols-2">
              {agents.map((a) => (
                <label key={a.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="accent-primary size-4"
                    checked={draft.memberIds.includes(a.id)}
                    onChange={() => toggleMember(a.id)}
                  />
                  {a.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <FormError error={error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {draft.id ? "Save group" : "Add group"}
          </Button>
          {draft.id && (
            <Button type="button" variant="ghost" onClick={() => setDraft(empty)}>
              Cancel
            </Button>
          )}
        </div>
      </form>

      {otherGroups.length > 0 && (
        <section className="grid gap-2">
          <SectionHeading title="Registered directory groups">
            Groups registered under Admin → Groups can work tickets too; their members come from the directory.
          </SectionHeading>
          <ul className="grid gap-1 text-sm">
            {otherGroups.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5">
                {g.name}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => run(setGroupAssignableAction, { id: g.id, isActive: true })}
                >
                  Works tickets
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
