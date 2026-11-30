"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Lock, Unlock } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ROLE_NAMES } from "@/lib/format";
import { setOverridesAction } from "../actions";

type Flags = { view: boolean; create: boolean; update: boolean; delete: boolean };
type Row = Flags & { principal: string; label: string };

export interface PermissionsEditorProps {
  entity: { type: "SHELF" | "BOOK" | "CHAPTER" | "PAGE"; id: string };
  hasOverrides: boolean;
  overrides: Row[];
  inheritsFrom: string | null;
  effective: Row[];
  availableGroups: Array<{ id: string; name: string }>;
}

const FLAGS = ["view", "create", "update", "delete"] as const;
const ROLE_ORDER = ["REQUESTER", "AGENT", "APPROVER", "KNOWLEDGE_MANAGER", "ADMIN"];
const label = (r: Row) => (r.principal.startsWith("role:") ? (ROLE_NAMES[r.label] ?? r.label) : `Group: ${r.label}`);

/** Permissions tab: inherit, or restrict to explicit grants for roles and Entra groups. */
export function PermissionsEditor(props: PermissionsEditorProps) {
  const router = useRouter();
  const [restricted, setRestricted] = useState(props.hasOverrides);
  const [rows, setRows] = useState<Row[]>(() => {
    const base = ROLE_ORDER.map((r) => {
      const existing = props.overrides.find((o) => o.principal === `role:${r}`);
      return existing ?? { principal: `role:${r}`, label: r, view: false, create: false, update: false, delete: false };
    });
    return [...base, ...props.overrides.filter((o) => o.principal.startsWith("group:"))];
  });
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string }>();
  const [pending, start] = useTransition();

  const set = (principal: string, flag: (typeof FLAGS)[number], value: boolean) =>
    setRows((rs) =>
      rs.map((r) => {
        if (r.principal !== principal) return r;
        const next = { ...r, [flag]: value };
        if (flag !== "view" && value) next.view = true;
        if (flag === "view" && !value) Object.assign(next, { create: false, update: false, delete: false });
        return next;
      }),
    );

  function addGroup(groupId: string) {
    const g = props.availableGroups.find((x) => x.id === groupId);
    if (!g || rows.some((r) => r.principal === `group:${g.id}`)) return;
    setRows((rs) => [
      ...rs,
      { principal: `group:${g.id}`, label: g.name, view: true, create: false, update: false, delete: false },
    ]);
  }

  function save() {
    start(async () => {
      const grants = restricted
        ? rows
            .filter((r) => r.view)
            .map((r) =>
              r.principal.startsWith("role:")
                ? { principalType: "ROLE" as const, role: r.principal.slice(5) as never, ...pick(r) }
                : { principalType: "GROUP" as const, groupId: r.principal.slice(6), ...pick(r) },
            )
        : null;
      const res = await setOverridesAction({ entity: props.entity, grants });
      setMessage(res.ok ? { kind: "ok", text: "Permissions saved." } : { kind: "error", text: res.error });
      router.refresh();
    });
  }

  return (
    <div className="grid gap-4" data-testid="permissions-editor">
      {message && (
        <Alert variant={message.kind === "error" ? "destructive" : "default"}>
          <AlertDescription>{message.text}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={restricted ? "outline" : "secondary"}
          onClick={() => setRestricted(false)}
          aria-pressed={!restricted}
        >
          <Unlock /> Inherit
        </Button>
        <Button
          variant={restricted ? "secondary" : "outline"}
          onClick={() => setRestricted(true)}
          aria-pressed={restricted}
        >
          <Lock /> Restrict to…
        </Button>
      </div>
      {!restricted ? (
        <p className="text-muted-foreground text-sm">
          Inherits from: <strong>{props.inheritsFrom ?? "its parent"}</strong>
        </p>
      ) : (
        <div className="grid gap-2">
          <p className="text-muted-foreground text-sm">
            Only the roles and groups ticked below can access this item and what&apos;s inside it. Admins always keep
            full access.
          </p>
          <table className="text-sm">
            <thead>
              <tr className="text-muted-foreground text-left">
                <th className="py-1 font-medium">Who</th>
                {FLAGS.map((f) => (
                  <th key={f} className="py-1 text-center font-medium capitalize">
                    {f}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.principal} className="border-t">
                  <td className="py-1.5">{label(r)}</td>
                  {FLAGS.map((f) => (
                    <td key={f} className="text-center">
                      <input
                        type="checkbox"
                        aria-label={`${label(r)} ${f}`}
                        checked={r.principal === "role:ADMIN" ? true : r[f]}
                        disabled={r.principal === "role:ADMIN"}
                        onChange={(e) => set(r.principal, f, e.target.checked)}
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {props.availableGroups.length > 0 && (
            <select
              className="border-input h-9 max-w-xs rounded-md border bg-transparent px-2 text-sm"
              value=""
              onChange={(e) => addGroup(e.target.value)}
              aria-label="Add a group"
            >
              <option value="">+ Add a group…</option>
              {props.availableGroups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <div>
        <Button onClick={save} disabled={pending}>
          Save permissions
        </Button>
      </div>
      <div className="grid gap-1">
        <h3 className="text-sm font-medium">Who has access now</h3>
        <ul className="text-muted-foreground text-sm" data-testid="effective-access">
          {props.effective.map((r) => (
            <li key={r.principal}>
              {label(r)}: {FLAGS.filter((f) => r[f]).join(", ")}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function pick(r: Flags): Flags {
  return { view: r.view, create: r.create, update: r.update, delete: r.delete };
}
