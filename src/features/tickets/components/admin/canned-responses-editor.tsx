"use client";

import { useState } from "react";
import { RichTextEditor } from "@/components/rich-text-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { deleteCannedResponseAction, saveCannedResponseAction } from "../../config-actions";
import type { MacroAction } from "../../schemas";
import { STATUS_LABELS } from "../../state-machines";
import { Check, Field, FormError, Select, useAction } from "./ui";

export interface CannedRow {
  id: string;
  title: string;
  bodyHtml: string;
  shortcut: string | null;
  isShared: boolean;
  owner: { id: string; name: string } | null;
  group: { id: string; name: string } | null;
  actions: MacroAction[];
  usageCount: number;
}

const FIELDS = {
  status: "Set status",
  pendingReason: "Pending reason",
  assignmentGroupId: "Assign to group",
  urgency: "Set urgency",
  impact: "Set impact",
  addTag: "Add tag",
} as const;
type MacroField = keyof typeof FIELDS;

const MACRO_STATUSES = ["IN_PROGRESS", "PENDING", "RESOLVED", "FULFILLING", "FULFILLED"] as const;

function describe(a: MacroAction, groups: Array<{ id: string; name: string }>): string {
  switch (a.field) {
    case "status":
      return `status → ${STATUS_LABELS[a.value as keyof typeof STATUS_LABELS] ?? a.value}`;
    case "pendingReason":
      return `waiting on ${a.value.toLowerCase()}`;
    case "assignmentGroupId":
      return `group → ${groups.find((g) => g.id === a.value)?.name ?? "?"}`;
    case "addTag":
      return `tag "${a.value}"`;
    default:
      return `${a.field} → ${a.value.toLowerCase()}`;
  }
}

export function CannedResponsesEditor({
  responses,
  groups,
  canShare,
}: {
  responses: CannedRow[];
  groups: Array<{ id: string; name: string }>;
  canShare: boolean;
}) {
  const empty = {
    title: "",
    bodyHtml: "",
    shortcut: "",
    isShared: canShare,
    groupId: "",
    actions: [] as MacroAction[],
  };
  const [draft, setDraft] = useState<typeof empty & { id?: string }>(empty);
  const [newField, setNewField] = useState<MacroField>("status");
  const [newValue, setNewValue] = useState("");
  const { run, pending, error, setError } = useAction();

  function addAction() {
    const value = newValue || (newField === "status" ? "PENDING" : newField === "pendingReason" ? "USER" : "");
    if (!value) return;
    setDraft({ ...draft, actions: [...draft.actions, { field: newField, value } as MacroAction] });
    setNewValue("");
  }

  const valueInput = () => {
    switch (newField) {
      case "status":
        return (
          <Select aria-label="Status" value={newValue || "PENDING"} onChange={(e) => setNewValue(e.target.value)}>
            {MACRO_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        );
      case "pendingReason":
        return (
          <Select aria-label="Pending reason" value={newValue || "USER"} onChange={(e) => setNewValue(e.target.value)}>
            <option value="USER">The requester</option>
            <option value="VENDOR">A vendor</option>
            <option value="CHANGE">A change</option>
          </Select>
        );
      case "assignmentGroupId":
        return (
          <Select aria-label="Group" value={newValue} onChange={(e) => setNewValue(e.target.value)}>
            <option value="">Pick a group</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        );
      case "urgency":
      case "impact":
        return (
          <Select aria-label="Level" value={newValue || "MEDIUM"} onChange={(e) => setNewValue(e.target.value)}>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </Select>
        );
      default:
        return (
          <Input aria-label="Tag" value={newValue} onChange={(e) => setNewValue(e.target.value)} placeholder="tag" />
        );
    }
  };

  return (
    <div className="grid gap-6">
      <ul className="grid gap-2" data-testid="canned-responses">
        {responses.length === 0 && <li className="text-muted-foreground text-sm">None yet.</li>}
        {responses.map((r) => (
          <li key={r.id} className="grid gap-1 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{r.title}</span>
                {r.shortcut && <code className="bg-muted rounded px-1 text-xs">/{r.shortcut}</code>}
                <Badge variant="outline">{r.isShared ? "shared" : `${r.owner?.name ?? "personal"}`}</Badge>
                {r.actions.length > 0 && (
                  <span className="text-muted-foreground text-xs">
                    then {r.actions.map((a) => describe(a, groups)).join(", ")}
                  </span>
                )}
              </div>
              <div className="whitespace-nowrap">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setError(undefined);
                    setDraft({
                      id: r.id,
                      title: r.title,
                      bodyHtml: r.bodyHtml,
                      shortcut: r.shortcut ?? "",
                      isShared: r.isShared,
                      groupId: r.group?.id ?? "",
                      actions: r.actions,
                    });
                  }}
                >
                  Edit
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => run(deleteCannedResponseAction, { id: r.id })}
                >
                  Delete
                </Button>
              </div>
            </div>
            <div
              className="rich-text text-muted-foreground line-clamp-2 text-sm"
              dangerouslySetInnerHTML={{ __html: r.bodyHtml }}
            />
          </li>
        ))}
      </ul>

      <form
        method="post"
        className="grid max-w-2xl gap-3 rounded-lg border p-4"
        aria-label="Canned response"
        onSubmit={(e) => {
          e.preventDefault();
          void run(saveCannedResponseAction, draft, () => setDraft(empty));
        }}
      >
        <h3 className="text-sm font-medium">{draft.id ? `Edit "${draft.title}"` : "Add a canned response"}</h3>
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <Field id="cr-title" label="Title">
            <Input
              id="cr-title"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              required
            />
          </Field>
          <Field id="cr-shortcut" label="Shortcut (optional)" hint='Type "/" and this in a reply.'>
            <Input
              id="cr-shortcut"
              value={draft.shortcut}
              onChange={(e) => setDraft({ ...draft, shortcut: e.target.value.toLowerCase() })}
              placeholder="reset"
            />
          </Field>
        </div>
        <Field id="cr-body" label="Text">
          <RichTextEditor
            id="cr-body"
            value={draft.bodyHtml}
            onChange={(bodyHtml) => setDraft({ ...draft, bodyHtml })}
            placeholder="Hi, …"
            aria-label="Text"
          />
        </Field>
        <fieldset className="grid gap-2">
          <legend className="text-sm font-medium">Then (optional macro)</legend>
          {draft.actions.length > 0 && (
            <ul className="flex flex-wrap gap-2 text-xs">
              {draft.actions.map((a, i) => (
                <li key={i} className="bg-muted flex items-center gap-1 rounded px-2 py-1">
                  {describe(a, groups)}
                  <button
                    type="button"
                    aria-label="Remove"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => setDraft({ ...draft, actions: draft.actions.filter((_, j) => j !== i) })}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Select
              aria-label="Macro step"
              className="w-44"
              value={newField}
              onChange={(e) => {
                setNewField(e.target.value as MacroField);
                setNewValue("");
              }}
            >
              {(Object.keys(FIELDS) as MacroField[]).map((f) => (
                <option key={f} value={f}>
                  {FIELDS[f]}
                </option>
              ))}
            </Select>
            <div className="w-48">{valueInput()}</div>
            <Button type="button" variant="outline" size="sm" className="h-9" onClick={addAction}>
              Add step
            </Button>
          </div>
        </fieldset>
        {canShare && (
          <Check
            id="cr-shared"
            label="Shared with every agent"
            checked={draft.isShared}
            onChange={(isShared) => setDraft({ ...draft, isShared })}
          />
        )}
        <FormError error={error} />
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {draft.id ? "Save" : "Add"}
          </Button>
          {draft.id && (
            <Button type="button" variant="ghost" onClick={() => setDraft(empty)}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
