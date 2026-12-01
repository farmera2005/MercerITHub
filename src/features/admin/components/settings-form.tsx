"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { saveGeneralSettingsAction } from "../setup-actions";

export interface GeneralSettings {
  maxUploadMb: number;
  reviewIntervalMonths: number;
  staleDueSoonDays: number;
  breakglassEmails: string[];
}

export function SettingsForm({ values, onSaved }: { values: GeneralSettings; onSaved?: () => void }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [pending, setPending] = useState(false);

  async function save(form: FormData) {
    setPending(true);
    setError(undefined);
    setNotice(undefined);
    const res = await saveGeneralSettingsAction({
      maxUploadMb: Number(form.get("maxUploadMb")),
      reviewIntervalMonths: Number(form.get("reviewIntervalMonths")),
      staleDueSoonDays: Number(form.get("staleDueSoonDays")),
      breakglassEmails: String(form.get("breakglassEmails") ?? "")
        .split(/[\s,;]+/)
        .map((e) => e.trim())
        .filter(Boolean),
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    setNotice("Saved.");
    router.refresh();
    onSaved?.();
  }

  const number = (name: keyof GeneralSettings, label: string, help: string, min: number, max: number) => (
    <div className="grid gap-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        type="number"
        min={min}
        max={max}
        defaultValue={String(values[name])}
        className="w-32"
        required
      />
      <p className="text-muted-foreground text-xs">{help}</p>
    </div>
  );

  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        void save(new FormData(e.currentTarget));
      }}
      className="grid max-w-xl gap-5"
      aria-label="Settings and alerts"
    >
      {number("maxUploadMb", "Largest upload (MB)", "Per file, for images and attachments on pages.", 1, 500)}
      {number(
        "reviewIntervalMonths",
        "Review pages every (months)",
        "New pages get a review date this far ahead. Owners are reminded when it comes up.",
        1,
        60,
      )}
      {number(
        "staleDueSoonDays",
        "'Review due soon' window (days)",
        "Pages whose review date is this close count as due soon in the stale docs report.",
        1,
        365,
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="breakglassEmails">Who to email when the break-glass account is used</Label>
        <Textarea
          id="breakglassEmails"
          name="breakglassEmails"
          rows={3}
          defaultValue={values.breakglassEmails.join("\n")}
          placeholder="it-security@mercerlandmark.com"
        />
        <p className="text-muted-foreground text-xs">
          One address per line. Every sign-in is emailed, and failed attempts at most once per 15 minutes, from the help
          desk mailbox once email is on (Admin → Email). You can also alert on the <code>auth.breakglass</code> log
          lines in SolarWinds; every attempt is in the audit log.
        </p>
      </div>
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
      <div>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save settings"}
        </Button>
      </div>
    </form>
  );
}
