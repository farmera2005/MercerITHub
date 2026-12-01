"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { saveCategoryAction, saveServiceAction, setActiveAction } from "../../config-actions";
import { Check, Field, FormError, SectionHeading, Select, useAction } from "./ui";

type Ref = { id: string; name: string };
type TicketType = "INCIDENT" | "SERVICE_REQUEST";

export interface ServiceRow {
  id: string;
  name: string;
  description: string | null;
  ownerGroup: Ref | null;
  isHarvestCritical: boolean;
  isSiteSystem: boolean;
  isActive: boolean;
  tickets: number;
}

export interface CategoryRow {
  id: string;
  name: string;
  isActive: boolean;
  appliesTo: TicketType[];
  defaultGroup: Ref | null;
  children: Array<Omit<CategoryRow, "children">>;
}

const TYPE_SHORT: Record<TicketType, string> = { INCIDENT: "incidents", SERVICE_REQUEST: "requests" };

export function ServicesEditor({ services, groups }: { services: ServiceRow[]; groups: Ref[] }) {
  const empty = { name: "", description: "", ownerGroupId: "", isHarvestCritical: false, isSiteSystem: false };
  const [draft, setDraft] = useState<typeof empty & { id?: string }>(empty);
  const { run, pending, error, setError } = useAction();

  return (
    <section className="grid gap-4">
      <SectionHeading title="Services">
        What a ticket is about (&quot;affected service&quot;). Harvest-critical and site-system services can be raised
        to high impact during a seasonal period.
      </SectionHeading>
      <Table data-testid="services">
        <TableHeader>
          <TableRow>
            <TableHead>Service</TableHead>
            <TableHead>Owner group</TableHead>
            <TableHead>Flags</TableHead>
            <TableHead className="text-right">Tickets</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {services.map((s) => (
            <TableRow key={s.id} className={s.isActive ? undefined : "opacity-60"}>
              <TableCell>
                <span className="font-medium">{s.name}</span>
                {s.description && <span className="text-muted-foreground block text-xs">{s.description}</span>}
              </TableCell>
              <TableCell>{s.ownerGroup?.name ?? "—"}</TableCell>
              <TableCell className="space-x-1">
                {s.isHarvestCritical && <Badge variant="outline">harvest-critical</Badge>}
                {s.isSiteSystem && <Badge variant="outline">site system</Badge>}
                {!s.isActive && <Badge variant="outline">off</Badge>}
              </TableCell>
              <TableCell className="text-right">{s.tickets}</TableCell>
              <TableCell className="text-right whitespace-nowrap">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setError(undefined);
                    setDraft({
                      id: s.id,
                      name: s.name,
                      description: s.description ?? "",
                      ownerGroupId: s.ownerGroup?.id ?? "",
                      isHarvestCritical: s.isHarvestCritical,
                      isSiteSystem: s.isSiteSystem,
                    });
                  }}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => run(setActiveAction, { kind: "service", id: s.id, isActive: !s.isActive })}
                >
                  {s.isActive ? "Turn off" : "Turn on"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <form
        method="post"
        className="grid max-w-xl gap-3 rounded-lg border p-4"
        aria-label="Service"
        onSubmit={(e) => {
          e.preventDefault();
          void run(saveServiceAction, draft, () => setDraft(empty));
        }}
      >
        <h3 className="text-sm font-medium">{draft.id ? `Edit ${draft.name}` : "Add a service"}</h3>
        <Field id="svc-name" label="Name">
          <Input
            id="svc-name"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            required
          />
        </Field>
        <Field id="svc-desc" label="Description (optional)">
          <Textarea
            id="svc-desc"
            rows={2}
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
        </Field>
        <Field id="svc-owner" label="Owner group (optional)">
          <Select
            id="svc-owner"
            value={draft.ownerGroupId}
            onChange={(e) => setDraft({ ...draft, ownerGroupId: e.target.value })}
          >
            <option value="">None</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </Field>
        <Check
          id="svc-harvest"
          label="Harvest-critical"
          checked={draft.isHarvestCritical}
          onChange={(v) => setDraft({ ...draft, isHarvestCritical: v })}
        />
        <Check
          id="svc-site"
          label="Site system"
          hint="Runs at the sites (scale house, grain handling…)."
          checked={draft.isSiteSystem}
          onChange={(v) => setDraft({ ...draft, isSiteSystem: v })}
        />
        <FormError error={error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {draft.id ? "Save service" : "Add service"}
          </Button>
          {draft.id && (
            <Button type="button" variant="ghost" onClick={() => setDraft(empty)}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}

export function CategoriesEditor({ categories, groups }: { categories: CategoryRow[]; groups: Ref[] }) {
  const empty = {
    name: "",
    parentId: "",
    defaultGroupId: "",
    appliesTo: ["INCIDENT", "SERVICE_REQUEST"] as TicketType[],
  };
  const [draft, setDraft] = useState<typeof empty & { id?: string }>(empty);
  const { run, pending, error, setError } = useAction();
  const edit = (c: Omit<CategoryRow, "children">, parentId: string) => {
    setError(undefined);
    setDraft({ id: c.id, name: c.name, parentId, defaultGroupId: c.defaultGroup?.id ?? "", appliesTo: c.appliesTo });
  };
  const toggleType = (t: TicketType) =>
    setDraft({
      ...draft,
      appliesTo: draft.appliesTo.includes(t) ? draft.appliesTo.filter((x) => x !== t) : [...draft.appliesTo, t],
    });

  const row = (c: Omit<CategoryRow, "children">, parentId: string, sub: boolean) => (
    <TableRow key={c.id} className={c.isActive ? undefined : "opacity-60"}>
      <TableCell className={sub ? "pl-8" : "font-medium"}>
        {sub && <span className="text-muted-foreground mr-1">›</span>}
        {c.name}
        {!c.isActive && (
          <Badge variant="outline" className="ml-2">
            off
          </Badge>
        )}
      </TableCell>
      <TableCell className="text-muted-foreground text-xs">
        {c.appliesTo.map((t) => TYPE_SHORT[t]).join(", ")}
      </TableCell>
      <TableCell>{c.defaultGroup?.name ?? "—"}</TableCell>
      <TableCell className="text-right whitespace-nowrap">
        <Button type="button" variant="ghost" size="sm" onClick={() => edit(c, parentId)}>
          Edit
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => run(setActiveAction, { kind: "category", id: c.id, isActive: !c.isActive })}
        >
          {c.isActive ? "Turn off" : "Turn on"}
        </Button>
      </TableCell>
    </TableRow>
  );

  return (
    <section className="grid gap-4">
      <SectionHeading title="Categories">
        Two levels: a category and its subcategories. A default group gets new tickets in that category.
      </SectionHeading>
      <Table data-testid="categories">
        <TableHeader>
          <TableRow>
            <TableHead>Category</TableHead>
            <TableHead>For</TableHead>
            <TableHead>Default group</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {categories.flatMap((c) => [row(c, "", false), ...c.children.map((x) => row(x, c.id, true))])}
        </TableBody>
      </Table>
      <form
        method="post"
        className="grid max-w-xl gap-3 rounded-lg border p-4"
        aria-label="Category"
        onSubmit={(e) => {
          e.preventDefault();
          void run(saveCategoryAction, draft, () => setDraft(empty));
        }}
      >
        <h3 className="text-sm font-medium">{draft.id ? `Edit ${draft.name}` : "Add a category"}</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="cat-name" label="Name">
            <Input
              id="cat-name"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              required
            />
          </Field>
          <Field id="cat-parent" label="Under">
            <Select
              id="cat-parent"
              value={draft.parentId}
              onChange={(e) => setDraft({ ...draft, parentId: e.target.value })}
            >
              <option value="">Top level</option>
              {categories
                .filter((c) => c.id !== draft.id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </Select>
          </Field>
        </div>
        <Field id="cat-group" label="Default group (optional)">
          <Select
            id="cat-group"
            value={draft.defaultGroupId}
            onChange={(e) => setDraft({ ...draft, defaultGroupId: e.target.value })}
          >
            <option value="">None</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </Field>
        <div className="flex gap-4">
          <Check
            id="cat-inc"
            label="Incidents"
            checked={draft.appliesTo.includes("INCIDENT")}
            onChange={() => toggleType("INCIDENT")}
          />
          <Check
            id="cat-req"
            label="Requests"
            checked={draft.appliesTo.includes("SERVICE_REQUEST")}
            onChange={() => toggleType("SERVICE_REQUEST")}
          />
        </div>
        <FormError error={error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {draft.id ? "Save category" : "Add category"}
          </Button>
          {draft.id && (
            <Button type="button" variant="ghost" onClick={() => setDraft(empty)}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </section>
  );
}
