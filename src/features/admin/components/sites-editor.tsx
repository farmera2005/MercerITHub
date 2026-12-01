"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { saveSiteAction, setSiteActiveAction } from "../setup-actions";

export interface SiteRow {
  id: string;
  name: string;
  code: string | null;
  address: string | null;
  isActive: boolean;
  officeLocationAliases: string[];
  division: { id: string; name: string } | null;
  people: number;
}

interface Draft {
  id?: string;
  name: string;
  code: string;
  divisionId: string;
  address: string;
  aliases: string;
}

const EMPTY: Draft = { name: "", code: "", divisionId: "", address: "", aliases: "" };

const selectClass =
  "border-input bg-background h-9 w-full rounded-md border px-3 text-sm shadow-xs focus-visible:ring-[3px] focus-visible:outline-none";

export function SitesEditor({
  sites,
  divisions,
  unmapped,
}: {
  sites: SiteRow[];
  divisions: Array<{ id: string; name: string }>;
  unmapped: Array<{ location: string; people: number }>;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);

  const set = (k: keyof Draft) => (e: { target: { value: string } }) => setDraft({ ...draft, [k]: e.target.value });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    setError(undefined);
    const res = await saveSiteAction({
      id: draft.id,
      name: draft.name,
      code: draft.code,
      divisionId: draft.divisionId,
      address: draft.address,
      officeLocationAliases: draft.aliases
        .split(/\r?\n|,/)
        .map((a) => a.trim())
        .filter(Boolean),
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    setDraft(EMPTY);
    router.refresh();
  }

  async function toggle(site: SiteRow) {
    const res = await setSiteActiveAction({ siteId: site.id, isActive: !site.isActive });
    if (!res.ok) setError(res.error);
    router.refresh();
  }

  function edit(site: SiteRow) {
    setError(undefined);
    setDraft({
      id: site.id,
      name: site.name,
      code: site.code ?? "",
      divisionId: site.division?.id ?? "",
      address: site.address ?? "",
      aliases: site.officeLocationAliases.join("\n"),
    });
  }

  function pickLocation(location: string) {
    if (draft.id || draft.name) {
      const aliases = draft.aliases.trim() ? `${draft.aliases.trim()}\n${location}` : location;
      setDraft({ ...draft, aliases });
    } else {
      setDraft({ ...EMPTY, name: location });
    }
  }

  return (
    <div className="grid gap-6">
      <Table data-testid="sites">
        <TableHeader>
          <TableRow>
            <TableHead>Site</TableHead>
            <TableHead>Division</TableHead>
            <TableHead>Office locations</TableHead>
            <TableHead>People</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {sites.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="text-muted-foreground">
                No sites yet. Add the first one below.
              </TableCell>
            </TableRow>
          )}
          {sites.map((s) => (
            <TableRow key={s.id} className={s.isActive ? undefined : "opacity-60"}>
              <TableCell>
                <span className="font-medium">{s.name}</span>
                {s.code && <span className="text-muted-foreground ml-1 text-xs">({s.code})</span>}
                {!s.isActive && (
                  <Badge variant="outline" className="ml-2">
                    inactive
                  </Badge>
                )}
              </TableCell>
              <TableCell>{s.division?.name ?? "—"}</TableCell>
              <TableCell className="text-muted-foreground max-w-xs text-xs">
                {s.officeLocationAliases.join(", ") || "only its name"}
              </TableCell>
              <TableCell>{s.people}</TableCell>
              <TableCell className="text-right whitespace-nowrap">
                <Button type="button" variant="ghost" size="sm" onClick={() => edit(s)}>
                  Edit
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => toggle(s)}>
                  {s.isActive ? "Deactivate" : "Reactivate"}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <form method="post" onSubmit={save} className="grid max-w-xl gap-4 rounded-lg border p-4" aria-label="Site">
        <h2 className="font-medium">{draft.id ? `Edit ${draft.name}` : "Add a site"}</h2>
        <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
          <div className="grid gap-1.5">
            <Label htmlFor="site-name">Name</Label>
            <Input id="site-name" value={draft.name} onChange={set("name")} placeholder="Celina" required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="site-code">Code (optional)</Label>
            <Input id="site-code" value={draft.code} onChange={set("code")} placeholder="CEL" />
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="site-division">Division</Label>
          <select id="site-division" className={selectClass} value={draft.divisionId} onChange={set("divisionId")}>
            <option value="">None</option>
            {divisions.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="site-address">Address (optional)</Label>
          <Input id="site-address" value={draft.address} onChange={set("address")} />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="site-aliases">Office locations in Entra</Label>
          <Textarea
            id="site-aliases"
            rows={3}
            value={draft.aliases}
            onChange={set("aliases")}
            placeholder="Celina HQ"
          />
          <p className="text-muted-foreground text-xs">
            One per line: the &quot;Office location&quot; values in Entra ID that mean this site. The site&apos;s name
            always counts. People are matched now and at every nightly sync.
          </p>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : draft.id ? "Save site" : "Add site"}
          </Button>
          {(draft.id || draft.name) && (
            <Button type="button" variant="ghost" onClick={() => setDraft(EMPTY)}>
              Cancel
            </Button>
          )}
        </div>
      </form>

      {unmapped.length > 0 && (
        <div className="grid gap-2" data-testid="unmapped-locations">
          <h2 className="font-medium">Office locations from Entra without a site</h2>
          <p className="text-muted-foreground text-sm">
            From the last directory sync. Click one to start a site with that name, or to add it to the site you&apos;re
            editing.
          </p>
          <div className="flex flex-wrap gap-2">
            {unmapped.map((u) => (
              <Button
                key={u.location}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => pickLocation(u.location)}
              >
                {u.location} <span className="text-muted-foreground">({u.people})</span>
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
