"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ActionResult } from "@/server/actions";

/** Which books sit on a shelf (a book can be on several shelves). */
export function ShelfBooksForm({
  save,
  selected,
  books,
}: {
  save: (bookIds: string[]) => Promise<ActionResult>;
  selected: string[];
  books: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const [ids, setIds] = useState(selected);
  const [message, setMessage] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <section className="grid gap-3">
      <h2 className="font-medium">Books on this shelf</h2>
      {message && (
        <Alert>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
      <ul className="grid max-h-80 gap-1 overflow-auto rounded-lg border p-3 text-sm">
        {books.map((b) => (
          <li key={b.id}>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={ids.includes(b.id)}
                onChange={(e) => setIds((cur) => (e.target.checked ? [...cur, b.id] : cur.filter((x) => x !== b.id)))}
              />
              {b.name}
            </label>
          </li>
        ))}
      </ul>
      <div>
        <Button
          variant="secondary"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await save(ids);
              setMessage(res.ok ? "Saved. Visibility of these books was updated." : res.error);
              router.refresh();
            })
          }
        >
          Save books
        </Button>
      </div>
    </section>
  );
}
