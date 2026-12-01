"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { registerGroupAction, syncNowAction } from "./actions";

export function RegisterGroupForm({ graphConfigured }: { graphConfigured: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [pending, setPending] = useState(false);

  async function submit(formEl: HTMLFormElement) {
    const form = new FormData(formEl);
    setPending(true);
    setError(undefined);
    setNotice(undefined);
    const res = await registerGroupAction({
      entraObjectId: String(form.get("entraObjectId") ?? "").trim(),
      name: String(form.get("name") ?? "").trim() || undefined,
      isAssignmentGroup: form.get("isAssignmentGroup") === "on",
    });
    setPending(false);
    // On an error the fields stay for correcting; once registered they clear for the next group.
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    formEl.reset();
    setNotice("Group registered. Members appear after the directory sync runs (queued now).");
    router.refresh();
  }

  async function syncNow() {
    const res = await syncNowAction({});
    setNotice(
      res.ok
        ? res.data.graphConfigured
          ? "Directory sync queued."
          : "Sync queued, but Graph isn't configured yet, so it will skip. See the Entra registration guide."
        : res.error,
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
      className="grid max-w-xl gap-3 rounded-lg border p-4"
    >
      <h2 className="font-medium">Register an Entra security group</h2>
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
      <div className="grid gap-1.5">
        <Label htmlFor="entraObjectId">Object ID</Label>
        <Input id="entraObjectId" name="entraObjectId" placeholder="00000000-0000-0000-0000-000000000000" required />
        <p className="text-muted-foreground text-xs">Entra admin center → Groups → the group → Overview → Object ID.</p>
      </div>
      {!graphConfigured && (
        <div className="grid gap-1.5">
          <Label htmlFor="name">Name</Label>
          <Input id="name" name="name" placeholder="IT-Security" required />
          <p className="text-muted-foreground text-xs">
            Graph isn&apos;t configured, so the name can&apos;t be looked up.
          </p>
        </div>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="isAssignmentGroup" /> Also an IT assignment group (for tickets, Phase 2)
      </label>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          Register group
        </Button>
        <Button type="button" variant="outline" onClick={syncNow}>
          Sync directory now
        </Button>
      </div>
    </form>
  );
}
