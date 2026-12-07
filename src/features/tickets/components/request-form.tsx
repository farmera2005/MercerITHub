"use client";

import { Paperclip, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatBytes } from "@/lib/format";
import { isShown, type FieldDef } from "../catalog/forms";
import { submitRequestAction } from "../ticket-actions";
import { uploadTicketFile, type UploadedFile } from "../upload-client";
import { Check, Field, FormError, Select } from "./admin/ui";
import { usePortalLinks } from "./portal-links";
import { PeoplePicker } from "./ticket-form";

type Person = { id: string; name: string; email: string };

/** A catalog item's form, built from its fields (PLAN.md §10.2). */
export function RequestForm({
  item,
  fields,
  sites,
}: {
  item: { slug: string; name: string };
  fields: FieldDef[];
  sites: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const links = usePortalLinks();
  const [data, setData] = useState<Record<string, unknown>>({});
  const [people, setPeople] = useState<Record<string, Person | null>>({});
  const [files, setFiles] = useState<Record<string, UploadedFile[]>>({});
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const set = (key: string, value: unknown) => setData((d) => ({ ...d, [key]: value }));

  async function attach(key: string, list: FileList | null) {
    if (!list?.length) return;
    setUploading(true);
    try {
      for (const f of Array.from(list)) {
        const up = await uploadTicketFile(f, undefined, links.files);
        setFiles((x) => ({ ...x, [key]: [...(x[key] ?? []), up] }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    }
    setUploading(false);
  }

  async function submit() {
    setPending(true);
    setError(undefined);
    const formData = { ...data };
    for (const [k, v] of Object.entries(files)) formData[k] = v.map((f) => f.id);
    const res = await submitRequestAction({ item: item.slug, formData });
    setPending(false);
    if (!res.ok) return setError(res.error);
    router.push(`${links.ticket(res.data.key)}?created=1`);
  }

  const control = (f: FieldDef) => {
    const id = `rf-${f.key}`;
    switch (f.type) {
      case "TEXTAREA":
        return (
          <Textarea
            id={id}
            rows={3}
            value={(data[f.key] as string) ?? ""}
            onChange={(e) => set(f.key, e.target.value)}
          />
        );
      case "SELECT":
        return (
          <Select id={id} value={(data[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)}>
            <option value="">Pick one…</option>
            {(f.options ?? []).map((o) => (
              <option key={o}>{o}</option>
            ))}
          </Select>
        );
      case "MULTI_SELECT": {
        const chosen = (data[f.key] as string[] | undefined) ?? [];
        return (
          <div className="flex flex-wrap gap-3" id={id}>
            {(f.options ?? []).map((o) => (
              <label key={o} className="flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  className="accent-primary size-4"
                  checked={chosen.includes(o)}
                  onChange={(e) => set(f.key, e.target.checked ? [...chosen, o] : chosen.filter((x) => x !== o))}
                />
                {o}
              </label>
            ))}
          </div>
        );
      }
      case "DATE":
        return (
          <Input
            id={id}
            type="date"
            className="w-48"
            value={(data[f.key] as string) ?? ""}
            onChange={(e) => set(f.key, e.target.value)}
          />
        );
      case "SITE":
        return (
          <Select id={id} value={(data[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)}>
            <option value="">Pick a site…</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        );
      case "USER":
        return (
          <PeoplePicker
            id={id}
            value={people[f.key] ?? null}
            onChange={(p) => {
              setPeople((x) => ({ ...x, [f.key]: p }));
              set(f.key, p?.id ?? "");
            }}
          />
        );
      case "ATTACHMENT":
        return (
          <div className="grid gap-1">
            <label className="text-muted-foreground hover:text-foreground flex w-fit cursor-pointer items-center gap-1 text-sm">
              <Paperclip className="size-4" aria-hidden />
              {uploading ? "Uploading…" : "Add files"}
              <input id={id} type="file" multiple className="sr-only" onChange={(e) => attach(f.key, e.target.files)} />
            </label>
            {(files[f.key] ?? []).map((u) => (
              <span key={u.id} className="bg-muted flex w-fit items-center gap-1 rounded px-2 py-1 text-xs">
                {u.filename} <span className="text-muted-foreground">{formatBytes(u.size)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${u.filename}`}
                  onClick={() => setFiles((x) => ({ ...x, [f.key]: x[f.key]!.filter((y) => y.id !== u.id) }))}
                >
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
        );
      default:
        return <Input id={id} value={(data[f.key] as string) ?? ""} onChange={(e) => set(f.key, e.target.value)} />;
    }
  };

  return (
    <form
      method="post"
      className="grid max-w-2xl gap-4"
      aria-label={item.name}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {fields
        .filter((f) => isShown(f, data))
        .map((f) =>
          f.type === "CHECKBOX" ? (
            <Check
              key={f.key}
              id={`rf-${f.key}`}
              label={f.label}
              hint={f.helpText ?? undefined}
              checked={data[f.key] === true}
              onChange={(v) => set(f.key, v)}
            />
          ) : (
            <Field
              key={f.key}
              id={`rf-${f.key}`}
              label={`${f.label}${f.required ? "" : " (optional)"}`}
              hint={f.helpText ?? undefined}
            >
              {control(f)}
            </Field>
          ),
        )}
      <FormError error={error} />
      <div>
        <Button type="submit" size="lg" disabled={pending || uploading} data-testid="submit-request">
          {pending ? "Sending…" : "Send the request"}
        </Button>
      </div>
    </form>
  );
}
