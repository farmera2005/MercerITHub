"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { registerAdGroupAction, searchAdGroupsForRegisterAction, syncNowAction } from "./actions";

/** Registers an AD group (decision 34): search by name, pick one. Members come from the AD sync. */
export function RegisterAdGroupForm() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Array<{ guid: string; name: string; description: string | null }>>([]);
  const [assignment, setAssignment] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  async function search() {
    setError(undefined);
    const res = await searchAdGroupsForRegisterAction({ q });
    if (!res.ok) return setError(res.error);
    setResults(res.data);
    if (!res.data.length) setNotice("No AD groups match.");
  }

  return (
    <div className="grid max-w-xl gap-3 rounded-lg border p-4">
      <h2 className="font-medium">Register an Active Directory group</h2>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {notice && (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      <div className="flex gap-2">
        <Input
          aria-label="Find an AD group"
          placeholder="Group name"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void search();
            }
          }}
        />
        <Button type="button" variant="outline" disabled={q.trim().length < 2} onClick={search}>
          Search
        </Button>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={assignment} onChange={(e) => setAssignment(e.target.checked)} /> Also an IT
        assignment group (works tickets)
      </label>
      {results.length > 0 && (
        <ul className="grid gap-1 text-sm" data-testid="ad-register-results">
          {results.map((g) => (
            <li key={g.guid} className="flex items-center gap-2">
              <span className="font-medium">{g.name}</span>
              <span className="text-muted-foreground truncate text-xs">{g.description}</span>
              <Button
                type="button"
                size="sm"
                className="ml-auto"
                onClick={async () => {
                  setError(undefined);
                  const res = await registerAdGroupAction({ adObjectGuid: g.guid, isAssignmentGroup: assignment });
                  if (!res.ok) return setError(res.error);
                  setNotice(`${g.name} registered. Its members appear after the directory sync (queued now).`);
                  setResults([]);
                  router.refresh();
                }}
              >
                Register
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            const res = await syncNowAction({});
            setNotice(res.ok ? "Directory sync queued." : res.error);
          }}
        >
          Sync directory now
        </Button>
      </div>
    </div>
  );
}
