"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { pagePickerAction } from "../editor-actions";
import type { PickerPage } from "../service/picker";

/** Inline picker: search pages, choose the page or one of its headings. */
export function PagePicker({
  title,
  onPick,
  onClose,
}: {
  title: string;
  onPick: (choice: { page: PickerPage; anchor: string | null; label: string }) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<PickerPage[]>([]);
  useEffect(() => {
    const handle = setTimeout(async () => {
      const res = await pagePickerAction({ q });
      if (res.ok) setResults(res.data);
    }, 200);
    return () => clearTimeout(handle);
  }, [q]);
  return (
    <div className="bg-popover grid gap-2 rounded-lg border p-3 shadow-md" data-testid="page-picker">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{title}</span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <Input autoFocus placeholder="Search page titles…" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="grid max-h-72 gap-1 overflow-auto text-sm">
        {results.map((p) => (
          <li key={p.id} className="rounded border p-2">
            <button
              type="button"
              className="font-medium hover:underline"
              onClick={() => onPick({ page: p, anchor: null, label: `${p.book} › ${p.title}` })}
            >
              {p.title}
            </button>
            <span className="text-muted-foreground"> · {p.book}</span>
            {p.headings.length > 0 && (
              <ul className="mt-1 grid gap-0.5 pl-3">
                {p.headings.map((h) => (
                  <li key={h.anchor}>
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground hover:underline"
                      onClick={() => onPick({ page: p, anchor: h.anchor, label: `${p.title} › ${h.text}` })}
                    >
                      # {h.text}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
        {results.length === 0 && <li className="text-muted-foreground">No published pages match.</li>}
      </ul>
    </div>
  );
}
