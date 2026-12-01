"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ownerCandidatesAction, savePageDetailsAction } from "../metadata-actions";
import { cleanTags, TagEditor, type TagValue } from "./tag-editor";

interface Person {
  id: string;
  name: string;
  email: string;
}

export function PageDetailsForm({
  pageId,
  returnTo,
  initial,
  sensitive,
}: {
  pageId: string;
  returnTo: string;
  initial: { tags: TagValue[]; owner: Person | null; reviewDueAt: string | null; isSensitive: boolean };
  /** What this actor may do with the Sensitive flag. */
  sensitive: { canMark: boolean; canClear: boolean };
}) {
  const router = useRouter();
  const [tags, setTags] = useState(initial.tags);
  const [owner, setOwner] = useState<Person | null>(initial.owner);
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [due, setDue] = useState(initial.reviewDueAt ?? "");
  const [isSensitive, setSensitive] = useState(initial.isSensitive);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!q.trim()) return;
    let live = true;
    const t = setTimeout(async () => {
      const res = await ownerCandidatesAction({ pageId, q });
      if (live && res.ok) setPeople(res.data);
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q, pageId]);

  const sensitiveLocked = initial.isSensitive ? !sensitive.canClear : !sensitive.canMark;

  return (
    <form
      method="post"
      className="grid gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const res = await savePageDetailsAction({
            pageId,
            tags: cleanTags(tags),
            ownerId: owner?.id ?? null,
            reviewDueAt: due || null,
            isSensitive,
          });
          if (!res.ok) return setError(res.error);
          router.push(returnTo);
          router.refresh();
        });
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Tags</legend>
        <TagEditor value={tags} onChange={setTags} />
      </fieldset>

      <div className="grid gap-2">
        <Label htmlFor="owner-search">Owner</Label>
        {owner ? (
          <div className="flex items-center gap-2 text-sm" data-testid="owner-current">
            <span>
              {owner.name} <span className="text-muted-foreground">({owner.email})</span>
            </span>
            <Button type="button" variant="ghost" size="sm" onClick={() => setOwner(null)}>
              Change
            </Button>
          </div>
        ) : (
          <>
            <Input
              id="owner-search"
              placeholder="Search IT staff by name or email"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              autoComplete="off"
            />
            {q.trim() && (
              <ul className="rounded-md border text-sm" role="listbox" aria-label="Matching people">
                {people.length === 0 && <li className="text-muted-foreground px-3 py-2">No matches.</li>}
                {people.map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="hover:bg-accent w-full px-3 py-2 text-left"
                      onClick={() => {
                        setOwner(p);
                        setQ("");
                        setPeople([]);
                      }}
                    >
                      {p.name} <span className="text-muted-foreground">({p.email})</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        <p className="text-muted-foreground text-xs">The owner keeps the page current and gets the review reminders.</p>
      </div>

      <div className="grid max-w-xs gap-2">
        <Label htmlFor="review-due">Review due</Label>
        <Input id="review-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        <p className="text-muted-foreground text-xs">Publishing a new version moves this forward automatically.</p>
      </div>

      <div className="grid gap-1">
        <label className="flex items-center gap-2 text-sm font-medium">
          <input
            type="checkbox"
            className="size-4"
            checked={isSensitive}
            disabled={sensitiveLocked}
            onChange={(e) => setSensitive(e.target.checked)}
          />
          Sensitive
        </label>
        <p className="text-muted-foreground text-xs">
          Sensitive pages are never sent to AI features and every view is logged.
          {initial.isSensitive && !sensitive.canClear && " Only Knowledge Managers and Admins can clear this flag."}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          Save details
        </Button>
        <Button type="button" variant="ghost" onClick={() => router.push(returnTo)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
