"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ActionResult } from "@/server/actions";

type Option = { id: string; name: string };

export interface EntityFormProps {
  /** Calls a server action with the form values and returns { url } to navigate to. */
  submit: (values: {
    name: string;
    description?: string;
    shelfIds?: string[];
    parentId?: string;
    templateId?: string;
  }) => Promise<ActionResult<{ url: string }>>;
  nameLabel?: string;
  initial?: { name?: string; description?: string | null; shelfIds?: string[]; parentId?: string };
  withDescription?: boolean;
  /** Checkboxes for which shelves a book sits on. */
  shelves?: Option[];
  /** A select (e.g. the chapter a new page goes in). */
  parents?: { label: string; options: Option[]; emptyLabel: string };
  submitLabel: string;
  /** Hide the name field (e.g. move forms). */
  hideName?: boolean;
  /** Page templates to start from. */
  templates?: { options: Option[]; defaultId?: string | null; label?: string; emptyLabel?: string };
}

export function EntityForm(props: EntityFormProps) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  function onSubmit(form: FormData) {
    start(async () => {
      const res = await props.submit({
        name: String(form.get("name") ?? ""),
        description: props.withDescription ? String(form.get("description") ?? "") : undefined,
        shelfIds: props.shelves ? form.getAll("shelfIds").map(String) : undefined,
        parentId: props.parents ? String(form.get("parentId") ?? "") || undefined : undefined,
        templateId: props.templates ? String(form.get("templateId") ?? "") || undefined : undefined,
      });
      if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
      router.push(res.data.url);
      router.refresh();
    });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(new FormData(e.currentTarget));
      }}
      className="grid max-w-xl gap-4"
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!props.hideName && (
        <div className="grid gap-1.5">
          <Label htmlFor="name">{props.nameLabel ?? "Name"}</Label>
          <Input id="name" name="name" defaultValue={props.initial?.name} required maxLength={200} autoFocus />
        </div>
      )}
      {props.withDescription && (
        <div className="grid gap-1.5">
          <Label htmlFor="description">Description</Label>
          <Textarea
            id="description"
            name="description"
            defaultValue={props.initial?.description ?? ""}
            maxLength={2000}
          />
        </div>
      )}
      {props.parents && (
        <div className="grid gap-1.5">
          <Label htmlFor="parentId">{props.parents.label}</Label>
          <select
            id="parentId"
            name="parentId"
            defaultValue={props.initial?.parentId ?? ""}
            className="border-input h-9 rounded-md border bg-transparent px-2 text-sm"
          >
            <option value="">{props.parents.emptyLabel}</option>
            {props.parents.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {props.templates && (
        <div className="grid gap-1.5">
          <Label htmlFor="templateId">{props.templates.label ?? "Start from"}</Label>
          <select
            id="templateId"
            name="templateId"
            defaultValue={props.templates.defaultId ?? ""}
            className="border-input h-9 rounded-md border bg-transparent px-2 text-sm"
          >
            <option value="">{props.templates.emptyLabel ?? "Blank page"}</option>
            {props.templates.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name} template
              </option>
            ))}
          </select>
        </div>
      )}
      {props.shelves && (
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 text-sm font-medium">Shelves</legend>
          {props.shelves.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="shelfIds"
                value={s.id}
                defaultChecked={props.initial?.shelfIds?.includes(s.id)}
              />
              {s.name}
            </label>
          ))}
        </fieldset>
      )}
      <div>
        <Button type="submit" disabled={pending}>
          {props.submitLabel}
        </Button>
      </div>
    </form>
  );
}
