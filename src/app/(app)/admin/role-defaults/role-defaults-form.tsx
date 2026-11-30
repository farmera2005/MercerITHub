"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ROLE_NAMES } from "@/lib/format";
import { setRoleDefaultAction } from "./actions";

type Row = { role: string; view: boolean; create: boolean; update: boolean; delete: boolean };
const FLAGS = ["view", "create", "update", "delete"] as const;

export function RoleDefaultsForm({ rows }: { rows: Row[] }) {
  const router = useRouter();
  const [state, setState] = useState(rows);
  const [message, setMessage] = useState<string>();
  const [pending, start] = useTransition();

  function toggle(role: string, flag: (typeof FLAGS)[number], value: boolean) {
    setState((s) =>
      s.map((r) => {
        if (r.role !== role) return r;
        const next = { ...r, [flag]: value };
        if (flag !== "view" && value) next.view = true; // other rights imply view
        if (flag === "view" && !value) Object.assign(next, { create: false, update: false, delete: false });
        return next;
      }),
    );
  }

  function save() {
    start(async () => {
      for (const r of state) {
        const orig = rows.find((o) => o.role === r.role)!;
        if (FLAGS.every((f) => orig[f] === r[f])) continue;
        const res = await setRoleDefaultAction({ ...r, role: r.role as never });
        if (!res.ok) return setMessage(res.error);
      }
      setMessage("Saved. Permissions were recomputed for every shelf, book, chapter and page.");
      router.refresh();
    });
  }

  return (
    <div className="grid max-w-2xl gap-3">
      {message && (
        <Alert>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
      <table className="text-sm">
        <thead>
          <tr className="text-muted-foreground text-left">
            <th className="py-2 font-medium">Role</th>
            {FLAGS.map((f) => (
              <th key={f} className="py-2 text-center font-medium capitalize">
                {f}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {state.map((r) => (
            <tr key={r.role} className="border-t">
              <td className="py-2">{ROLE_NAMES[r.role] ?? r.role}</td>
              {FLAGS.map((f) => (
                <td key={f} className="py-2 text-center">
                  <input
                    type="checkbox"
                    aria-label={`${ROLE_NAMES[r.role]} ${f}`}
                    checked={r[f]}
                    onChange={(e) => toggle(r.role, f, e.target.checked)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <Button onClick={save} disabled={pending}>
          Save
        </Button>
      </div>
    </div>
  );
}
