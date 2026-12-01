"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { savePriorityMatrixAction } from "../../config-actions";
import { FormError, Select, useAction } from "./ui";

type Level = "HIGH" | "MEDIUM" | "LOW";
type Priority = "P1" | "P2" | "P3" | "P4" | "P5";
const LEVELS: Level[] = ["HIGH", "MEDIUM", "LOW"];
const PRIORITIES: Priority[] = ["P1", "P2", "P3", "P4", "P5"];
const IMPACT: Record<Level, string> = {
  HIGH: "Site, division or company-wide; harvest-critical system",
  MEDIUM: "A department or several people",
  LOW: "One person",
};
const label = (l: Level) => l.charAt(0) + l.slice(1).toLowerCase();

/** Priority = impact × urgency (spec). The requester picks urgency; an agent confirms impact. */
export function PriorityMatrixForm({ matrix }: { matrix: Record<Level, Record<Level, Priority>> }) {
  const [m, setM] = useState(matrix);
  const { run, pending, error } = useAction();
  const [saved, setSaved] = useState(false);
  const changed = LEVELS.some((i) => LEVELS.some((u) => m[i][u] !== matrix[i][u]));

  return (
    <form
      method="post"
      className="grid max-w-3xl gap-4"
      aria-label="Priority matrix"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        void run(
          savePriorityMatrixAction,
          {
            rules: LEVELS.flatMap((impact) =>
              LEVELS.map((urgency) => ({ impact, urgency, priority: m[impact][urgency] })),
            ),
          },
          () => setSaved(true),
        );
      }}
    >
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm" data-testid="priority-matrix">
          <thead>
            <tr>
              <th className="p-2 text-left font-medium">Impact ↓ / Urgency →</th>
              {LEVELS.map((u) => (
                <th key={u} className="p-2 text-left font-medium">
                  {label(u)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LEVELS.map((impact) => (
              <tr key={impact} className="border-t">
                <th className="p-2 text-left align-top font-normal">
                  <span className="font-medium">{label(impact)}</span>
                  <span className="text-muted-foreground block text-xs">{IMPACT[impact]}</span>
                </th>
                {LEVELS.map((urgency) => (
                  <td key={urgency} className="p-2">
                    <Select
                      aria-label={`Impact ${label(impact)}, urgency ${label(urgency)}`}
                      value={m[impact][urgency]}
                      onChange={(e) =>
                        setM({ ...m, [impact]: { ...m[impact], [urgency]: e.target.value as Priority } })
                      }
                      className="w-24"
                    >
                      {PRIORITIES.map((p) => (
                        <option key={p}>{p}</option>
                      ))}
                    </Select>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <FormError error={error} />
      {saved && !changed && <p className="text-sm text-green-700">Saved. New and edited tickets use it now.</p>}
      <div>
        <Button type="submit" disabled={pending || !changed}>
          Save matrix
        </Button>
      </div>
    </form>
  );
}
