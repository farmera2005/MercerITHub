"use client";

import { ArrowDown, ArrowUp, ExternalLink, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FIELD_LABELS, FIELD_TYPES, type FieldDef, type ShowIf } from "../../catalog/forms";
import { deleteCatalogItemAction, saveCatalogItemAction } from "../../config-actions";
import { CATALOG_ICONS } from "../catalog-icon";
import { PeoplePicker } from "../ticket-form";
import { Check, Field, FormError, SectionHeading, Select, useAction } from "./ui";

type Ref = { id: string; name: string };
type Person = { id: string; name: string; email: string };
type Source = "MANAGER" | "NAMED_USER" | "GROUP";
type Level = "HIGH" | "MEDIUM" | "LOW";

export interface CatalogItemState {
  id?: string;
  slug: string;
  name: string;
  description: string;
  icon: string;
  serviceId: string;
  categoryId: string;
  defaultGroupId: string;
  defaultUrgency: Level;
  isActive: boolean;
  sortOrder: number;
  fields: FieldDef[];
  approvals: Array<{ source: Source; user: Person | null; groupId: string }>;
  tasks: Array<{
    id?: string;
    title: string;
    description: string;
    assignmentGroupId: string;
    condition: ShowIf | null;
  }>;
  /** Requests made from it; an item with requests can't be deleted. */
  tickets: number;
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

const keyFrom = (label: string, taken: string[]) => {
  const words = label
    .replace(/[^a-zA-Z0-9 ]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let key = words.map((w, i) => (i ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join("");
  if (!/^[a-z]/.test(key)) key = `field${key}`;
  key = key.slice(0, 36);
  let n = 2;
  let out = key;
  while (taken.includes(out)) out = `${key}${n++}`;
  return out;
};

function move<T>(list: T[], i: number, by: -1 | 1): T[] {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

function RowButtons({
  label,
  first,
  last,
  onMove,
  onRemove,
}: {
  label: string;
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <span className="flex shrink-0 gap-1">
      <Button
        type="button"
        size="icon"
        variant="ghost"
        disabled={first}
        onClick={() => onMove(-1)}
        aria-label={`Move ${label} up`}
      >
        <ArrowUp />
      </Button>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        disabled={last}
        onClick={() => onMove(1)}
        aria-label={`Move ${label} down`}
      >
        <ArrowDown />
      </Button>
      <Button type="button" size="icon" variant="ghost" onClick={onRemove} aria-label={`Remove ${label}`}>
        <Trash2 />
      </Button>
    </span>
  );
}

/** "Only when <field> is <value>": the fields it can depend on, and the value. */
function ConditionPicker({
  id,
  value,
  onChange,
  fields,
  label,
}: {
  id: string;
  value: ShowIf | null | undefined;
  onChange: (v: ShowIf | null) => void;
  fields: FieldDef[];
  label: string;
}) {
  const on = fields.filter((f) => f.type === "CHECKBOX" || f.type === "SELECT");
  const dep = on.find((f) => f.key === value?.field);
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor={id} className="text-muted-foreground">
        {label}
      </label>
      <Select
        id={id}
        className="w-auto"
        value={value?.field ?? ""}
        onChange={(e) => {
          const f = on.find((x) => x.key === e.target.value);
          onChange(f ? { field: f.key, equals: f.type === "CHECKBOX" ? true : (f.options?.[0] ?? "") } : null);
        }}
      >
        <option value="">always</option>
        {on.map((f) => (
          <option key={f.key} value={f.key}>
            when “{f.label}” {f.type === "CHECKBOX" ? "is ticked" : "is…"}
          </option>
        ))}
      </Select>
      {dep?.type === "SELECT" && (
        <Select
          aria-label={`${label}: value`}
          className="w-auto"
          value={String(value?.equals ?? "")}
          onChange={(e) => onChange({ field: dep.key, equals: e.target.value })}
        >
          {(dep.options ?? []).map((o) => (
            <option key={o}>{o}</option>
          ))}
        </Select>
      )}
    </div>
  );
}

/** Admin → Catalog → one item: details, form, approvals and checklist, saved together. */
export function CatalogEditor({
  initial,
  services,
  categories,
  groups,
  approverGroups,
}: {
  initial: CatalogItemState;
  services: Ref[];
  categories: Ref[];
  groups: Ref[];
  /** Any group (CAB-lite approvals); assignment groups are `groups`. */
  approverGroups: Ref[];
}) {
  const router = useRouter();
  const { run, pending, error } = useAction();
  const [s, setS] = useState(initial);
  const [slugTouched, setSlugTouched] = useState(!!initial.id);
  // Keys already in use by answers stay as they are; new questions take theirs from the wording.
  const [savedKeys] = useState(() => new Set(initial.fields.map((f) => f.key)));
  const [saved, setSaved] = useState(false);
  const set = <K extends keyof CatalogItemState>(k: K, v: CatalogItemState[K]) => {
    setSaved(false);
    setS((x) => ({ ...x, [k]: v }));
  };
  const setField = (i: number, patch: Partial<FieldDef>) =>
    set(
      "fields",
      s.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)),
    );
  const setTask = (i: number, patch: Partial<CatalogItemState["tasks"][number]>) =>
    set(
      "tasks",
      s.tasks.map((t, j) => (j === i ? { ...t, ...patch } : t)),
    );
  const setApproval = (i: number, patch: Partial<CatalogItemState["approvals"][number]>) =>
    set(
      "approvals",
      s.approvals.map((a, j) => (j === i ? { ...a, ...patch } : a)),
    );

  async function save() {
    await run(
      saveCatalogItemAction,
      {
        id: s.id,
        slug: s.slug,
        name: s.name,
        description: s.description,
        icon: s.icon,
        serviceId: s.serviceId,
        categoryId: s.categoryId,
        defaultGroupId: s.defaultGroupId,
        defaultUrgency: s.defaultUrgency,
        isActive: s.isActive,
        sortOrder: s.sortOrder,
        fields: s.fields.map((f) => ({
          ...f,
          options:
            f.type === "SELECT" || f.type === "MULTI_SELECT"
              ? (f.options ?? []).map((o) => o.trim()).filter(Boolean)
              : null,
          showIf: f.showIf && s.fields.some((x) => x.key === f.showIf!.field) ? f.showIf : null,
        })),
        approvals: s.approvals.map((a) => ({ source: a.source, userId: a.user?.id ?? null, groupId: a.groupId })),
        tasks: s.tasks,
      },
      (r) => {
        setSaved(true);
        if (!s.id) router.replace(`/admin/catalog/${r.id}`);
      },
    );
  }

  const hasManagerField = s.fields.some((f) => f.key === "manager" && f.type === "USER");

  return (
    <form
      method="post"
      className="grid max-w-3xl gap-10"
      aria-label="Catalog item"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <section className="grid gap-4">
        <SectionHeading title="The item">
          {s.id && (
            <Link href={`/portal/request/${s.slug}`} target="_blank" className="text-sm underline">
              See the form <ExternalLink className="inline size-3.5" aria-hidden />
            </Link>
          )}
        </SectionHeading>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="ci-name" label="Name">
            <Input
              id="ci-name"
              value={s.name}
              onChange={(e) => {
                set("name", e.target.value);
                if (!slugTouched) setS((x) => ({ ...x, name: e.target.value, slug: slugify(e.target.value) }));
              }}
            />
          </Field>
          <Field id="ci-slug" label="Web address" hint={`/portal/request/${s.slug || "…"}`}>
            <Input
              id="ci-slug"
              value={s.slug}
              onChange={(e) => {
                setSlugTouched(true);
                set("slug", e.target.value);
              }}
            />
          </Field>
        </div>
        <Field id="ci-description" label="Description" hint="Shown on the tile in Get help.">
          <Textarea
            id="ci-description"
            rows={2}
            value={s.description}
            onChange={(e) => set("description", e.target.value)}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="ci-icon" label="Icon">
            <Select id="ci-icon" value={s.icon} onChange={(e) => set("icon", e.target.value)}>
              {Object.keys(CATALOG_ICONS).map((k) => (
                <option key={k} value={k}>
                  {k.replace(/-/g, " ")}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="ci-urgency" label="Urgency">
            <Select
              id="ci-urgency"
              value={s.defaultUrgency}
              onChange={(e) => set("defaultUrgency", e.target.value as Level)}
            >
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </Select>
          </Field>
          <Field id="ci-order" label="Position" hint="Lower comes first.">
            <Input
              id="ci-order"
              type="number"
              min={0}
              max={1000}
              value={s.sortOrder}
              onChange={(e) => set("sortOrder", Number(e.target.value) || 0)}
            />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="ci-service" label="Service">
            <Select id="ci-service" value={s.serviceId} onChange={(e) => set("serviceId", e.target.value)}>
              <option value="">None</option>
              {services.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="ci-category" label="Category">
            <Select id="ci-category" value={s.categoryId} onChange={(e) => set("categoryId", e.target.value)}>
              <option value="">None</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field id="ci-group" label="Team" hint="Works the request. Empty: the Service Desk.">
            <Select id="ci-group" value={s.defaultGroupId} onChange={(e) => set("defaultGroupId", e.target.value)}>
              <option value="">Service Desk</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Check
          id="ci-active"
          label="People can request it"
          hint="Turned off, it disappears from Get help; old requests keep it."
          checked={s.isActive}
          onChange={(v) => set("isActive", v)}
        />
      </section>

      <section className="grid gap-3" aria-label="Form">
        <SectionHeading title="The form">
          <span className="text-muted-foreground text-sm">
            The request&apos;s title is the item&apos;s name plus the first required short answer.
          </span>
        </SectionHeading>
        <ol className="grid gap-3">
          {s.fields.map((f, i) => (
            <li key={i} className="grid gap-3 rounded-lg border p-3" data-testid="form-field">
              <div className="flex items-start gap-2">
                <div className="grid flex-1 gap-3 sm:grid-cols-[1fr_10rem_9rem]">
                  <Field id={`ff-${i}-label`} label="Question">
                    <Input
                      id={`ff-${i}-label`}
                      value={f.label}
                      onChange={(e) =>
                        setField(i, {
                          label: e.target.value,
                          ...(savedKeys.has(f.key)
                            ? {}
                            : {
                                key: keyFrom(
                                  e.target.value || "question",
                                  s.fields.filter((_, j) => j !== i).map((x) => x.key),
                                ),
                              }),
                        })
                      }
                    />
                  </Field>
                  <Field id={`ff-${i}-type`} label="Answer">
                    <Select
                      id={`ff-${i}-type`}
                      value={f.type}
                      onChange={(e) => setField(i, { type: e.target.value as FieldDef["type"] })}
                    >
                      {FIELD_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {FIELD_LABELS[t]}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field id={`ff-${i}-key`} label="Key" hint="Where the answer is kept.">
                    <Input
                      id={`ff-${i}-key`}
                      className="font-mono text-xs"
                      value={f.key}
                      onChange={(e) => setField(i, { key: e.target.value })}
                    />
                  </Field>
                </div>
                <RowButtons
                  label={f.label || `field ${i + 1}`}
                  first={i === 0}
                  last={i === s.fields.length - 1}
                  onMove={(by) => set("fields", move(s.fields, i, by))}
                  onRemove={() =>
                    set(
                      "fields",
                      s.fields.filter((_, j) => j !== i),
                    )
                  }
                />
              </div>
              {(f.type === "SELECT" || f.type === "MULTI_SELECT") && (
                <Field id={`ff-${i}-options`} label="Choices" hint="One per line.">
                  <Textarea
                    id={`ff-${i}-options`}
                    rows={3}
                    value={(f.options ?? []).join("\n")}
                    onChange={(e) => setField(i, { options: e.target.value.split("\n") })}
                  />
                </Field>
              )}
              <Field id={`ff-${i}-help`} label="Help text (optional)">
                <Input
                  id={`ff-${i}-help`}
                  value={f.helpText ?? ""}
                  onChange={(e) => setField(i, { helpText: e.target.value })}
                />
              </Field>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                {f.type !== "CHECKBOX" && (
                  <Check
                    id={`ff-${i}-required`}
                    label="Required"
                    checked={!!f.required}
                    onChange={(v) => setField(i, { required: v })}
                  />
                )}
                <ConditionPicker
                  id={`ff-${i}-showif`}
                  label="Ask"
                  fields={s.fields.slice(0, i)}
                  value={f.showIf}
                  onChange={(v) => setField(i, { showIf: v })}
                />
              </div>
              {f.key === "manager" && f.type === "USER" && (
                <p className="text-primary text-xs">This person approves when the approval step is “Their manager”.</p>
              )}
            </li>
          ))}
        </ol>
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              set("fields", [
                ...s.fields,
                {
                  key: keyFrom(
                    "question",
                    s.fields.map((f) => f.key),
                  ),
                  label: "",
                  type: "TEXT",
                  required: false,
                },
              ])
            }
          >
            <Plus aria-hidden /> Add a question
          </Button>
        </div>
      </section>

      <section className="grid gap-3" aria-label="Approvals">
        <SectionHeading title="Approvals">
          <span className="text-muted-foreground text-sm">In order. None: work starts straight away.</span>
        </SectionHeading>
        <ol className="grid gap-2">
          {s.approvals.map((a, i) => (
            <li key={i} className="flex flex-wrap items-start gap-2 rounded-lg border p-3" data-testid="approval-step">
              <span className="text-muted-foreground mt-2 w-14 text-sm">Step {i + 1}</span>
              <Select
                aria-label={`Step ${i + 1}: who approves`}
                className="w-56"
                value={a.source}
                onChange={(e) => setApproval(i, { source: e.target.value as Source })}
              >
                <option value="MANAGER">Their manager</option>
                <option value="NAMED_USER">A named person</option>
                <option value="GROUP">Anyone in a group</option>
              </Select>
              <div className="min-w-56 flex-1">
                {a.source === "NAMED_USER" && (
                  <PeoplePicker id={`ap-${i}-user`} value={a.user} onChange={(p) => setApproval(i, { user: p })} />
                )}
                {a.source === "GROUP" && (
                  <Select
                    aria-label={`Step ${i + 1}: group`}
                    value={a.groupId}
                    onChange={(e) => setApproval(i, { groupId: e.target.value })}
                  >
                    <option value="">Pick a group…</option>
                    {approverGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                )}
                {a.source === "MANAGER" && (
                  <p className="text-muted-foreground mt-1.5 text-xs">
                    {hasManagerField
                      ? "The person in the form's “manager” question."
                      : "The requester's manager in Microsoft 365."}{" "}
                    Else the team&apos;s lead, else anyone in the team.
                  </p>
                )}
              </div>
              <RowButtons
                label={`step ${i + 1}`}
                first={i === 0}
                last={i === s.approvals.length - 1}
                onMove={(by) => set("approvals", move(s.approvals, i, by))}
                onRemove={() =>
                  set(
                    "approvals",
                    s.approvals.filter((_, j) => j !== i),
                  )
                }
              />
            </li>
          ))}
        </ol>
        <div>
          <Button
            type="button"
            variant="outline"
            disabled={s.approvals.length >= 5}
            onClick={() => set("approvals", [...s.approvals, { source: "MANAGER", user: null, groupId: "" }])}
          >
            <Plus aria-hidden /> Add an approval step
          </Button>
        </div>
      </section>

      <section className="grid gap-3" aria-label="Checklist">
        <SectionHeading title="Checklist">
          <span className="text-muted-foreground text-sm">Created on the request once it&apos;s approved.</span>
        </SectionHeading>
        <ol className="grid gap-2">
          {s.tasks.map((t, i) => (
            <li key={t.id ?? `new-${i}`} className="grid gap-2 rounded-lg border p-3" data-testid="task-template">
              <div className="flex items-start gap-2">
                <div className="grid flex-1 gap-2 sm:grid-cols-[1fr_12rem]">
                  <Input
                    aria-label={`Task ${i + 1}`}
                    value={t.title}
                    placeholder="What needs doing"
                    onChange={(e) => setTask(i, { title: e.target.value })}
                  />
                  <Select
                    aria-label={`Task ${i + 1}: team`}
                    value={t.assignmentGroupId}
                    onChange={(e) => setTask(i, { assignmentGroupId: e.target.value })}
                  >
                    <option value="">The request&apos;s team</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <RowButtons
                  label={t.title || `task ${i + 1}`}
                  first={i === 0}
                  last={i === s.tasks.length - 1}
                  onMove={(by) => set("tasks", move(s.tasks, i, by))}
                  onRemove={() =>
                    set(
                      "tasks",
                      s.tasks.filter((_, j) => j !== i),
                    )
                  }
                />
              </div>
              <ConditionPicker
                id={`tt-${i}-condition`}
                label="Add it"
                fields={s.fields}
                value={t.condition}
                onChange={(v) => setTask(i, { condition: v })}
              />
            </li>
          ))}
        </ol>
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              set("tasks", [...s.tasks, { title: "", description: "", assignmentGroupId: "", condition: null }])
            }
          >
            <Plus aria-hidden /> Add a task
          </Button>
        </div>
      </section>

      <div className="bg-background sticky bottom-0 grid gap-2 border-t py-3">
        <FormError error={error} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={pending} data-testid="save-catalog-item">
            {pending ? "Saving…" : s.id ? "Save changes" : "Add the item"}
          </Button>
          {saved && <span className="text-primary text-sm">Saved.</span>}
          {s.id && s.tickets === 0 && (
            <Button
              type="button"
              variant="ghost"
              className="text-danger ml-auto"
              disabled={pending}
              onClick={async () => {
                if (!confirm(`Delete "${s.name}"? Nobody has requested it yet.`)) return;
                if (await run(deleteCatalogItemAction, { id: s.id! })) router.replace("/admin/catalog");
              }}
            >
              <Trash2 aria-hidden /> Delete
            </Button>
          )}
          {s.id && s.tickets > 0 && (
            <span className="text-muted-foreground ml-auto text-xs">
              Requested {s.tickets} time{s.tickets === 1 ? "" : "s"}; turn it off instead of deleting.
            </span>
          )}
        </div>
      </div>
    </form>
  );
}
