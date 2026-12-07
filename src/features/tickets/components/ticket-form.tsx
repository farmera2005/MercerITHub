"use client";

import { Paperclip, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { RichTextEditor } from "@/components/rich-text-editor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { createTicketAction, searchPeopleAction } from "../ticket-actions";
import { uploadTicketFile, type UploadedFile } from "../upload-client";
import { Check, Field, FormError, Select } from "./admin/ui";
import { usePortalLinks } from "./portal-links";

type Ref = { id: string; name: string };
type Person = { id: string; name: string; email: string; jobTitle?: string | null; site?: { name: string } | null };

/** Finds a person by name or email (agents). */
export function PeoplePicker({
  id,
  value,
  onChange,
  placeholder = "Name or email",
}: {
  id: string;
  value: Person | null;
  onChange: (p: Person | null) => void;
  placeholder?: string;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Person[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return;
    const timer = setTimeout(async () => {
      const res = await searchPeopleAction({ q });
      if (res.ok) setResults(res.data);
    }, 200);
    return () => clearTimeout(timer);
  }, [q]);
  if (value) {
    return (
      <div
        className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-sm"
        data-testid="picked-person"
      >
        <span>
          <span className="font-medium">{value.name}</span>{" "}
          <span className="text-muted-foreground text-xs">
            {value.email}
            {value.site?.name && ` · ${value.site.name}`}
          </span>
        </span>
        <button type="button" aria-label="Clear" onClick={() => onChange(null)}>
          <X className="size-4" />
        </button>
      </div>
    );
  }
  return (
    <div className="relative">
      <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} autoComplete="off" />
      {results.length > 0 && (
        <ul
          className="bg-popover absolute z-10 mt-1 grid w-full gap-0.5 rounded-md border p-1 shadow-md"
          role="listbox"
        >
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                className="hover:bg-accent w-full rounded px-2 py-1 text-left text-sm"
                onClick={() => {
                  onChange(p);
                  setQ("");
                }}
              >
                {p.name} <span className="text-muted-foreground text-xs">{p.email}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface TicketFormOptions {
  sites: Ref[];
  services?: Ref[];
  categories?: Array<Ref & { children: Ref[] }>;
  groups?: Ref[];
  agents?: Ref[];
  resolutionCodes?: string[];
  /** The requester's own site, preselected. */
  mySiteId?: string | null;
}

const URGENCY = [
  { value: "HIGH", label: "It stops me working", agent: "High" },
  { value: "MEDIUM", label: "It slows me down", agent: "Medium" },
  { value: "LOW", label: "It can wait", agent: "Low" },
] as const;

/**
 * A new ticket. `mode="agent"`: quick-create for IT (who it's from, how it came in, impact,
 * routing, solved on first contact). `mode="portal"`: the simple form for everyone.
 */
export function TicketForm({
  mode,
  o,
  initialTitle = "",
  onCreated,
}: {
  mode: "agent" | "portal";
  o: TicketFormOptions;
  initialTitle?: string;
  onCreated?: (t: { id: string; key: string }) => void;
}) {
  const router = useRouter();
  const links = usePortalLinks();
  const agent = mode === "agent";
  const [type, setType] = useState<"INCIDENT" | "SERVICE_REQUEST" | "PROBLEM">("INCIDENT");
  // A problem is IT's own record (PLAN §13.1 G): nobody it's "from", no channel.
  const problem = type === "PROBLEM";
  const [requester, setRequester] = useState<Person | null>(null);
  const [channel, setChannel] = useState<"PHONE" | "WALK_UP" | "EMAIL" | "PORTAL">("PHONE");
  const [title, setTitle] = useState(initialTitle);
  const [html, setHtml] = useState("");
  const [urgency, setUrgency] = useState<"HIGH" | "MEDIUM" | "LOW">("MEDIUM");
  const [impact, setImpact] = useState<"HIGH" | "MEDIUM" | "LOW">("LOW");
  const [siteId, setSiteId] = useState(o.mySiteId ?? "");
  const [serviceId, setServiceId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [subcategoryId, setSubcategoryId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [solved, setSolved] = useState(false);
  const [code, setCode] = useState("");
  const [notes, setNotes] = useState("");
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [uploading, setUploading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  // A new requester: their site, if they have one.
  const pickRequester = (p: Person | null) => {
    setRequester(p);
    const match = p?.site ? o.sites.find((s) => s.name === p.site!.name) : undefined;
    if (match) setSiteId(match.id);
  };

  const subcats = o.categories?.find((c) => c.id === categoryId)?.children ?? [];

  async function attach(list: FileList | null) {
    if (!list?.length) return;
    setUploading(true);
    setError(undefined);
    try {
      for (const f of Array.from(list)) {
        const up = await uploadTicketFile(f, undefined, links.files);
        setFiles((x) => [...x, up]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    }
    setUploading(false);
  }

  async function submit() {
    if (agent && !problem && !requester) return setError("Pick who it's from.");
    setPending(true);
    setError(undefined);
    const res = await createTicketAction({
      type,
      title,
      descriptionHtml: html,
      urgency,
      siteId: siteId || null,
      attachmentIds: files.map((f) => f.id),
      ...(agent
        ? {
            ...(problem ? {} : { requesterId: requester!.id, channel }),
            impact,
            serviceId: serviceId || null,
            categoryId: categoryId || null,
            subcategoryId: subcategoryId || null,
            assignmentGroupId: groupId || null,
            assigneeId: assigneeId || null,
            resolvedOnFirstContact: solved && !problem ? { code, notes } : undefined,
          }
        : {}),
    });
    setPending(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    onCreated?.(res.data);
    router.push(`${links.ticket(res.data.key)}${agent ? "" : "?created=1"}`);
  }

  return (
    <form
      method="post"
      className="grid max-w-3xl gap-4"
      aria-label={agent ? "New ticket" : "Describe your problem to IT"}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      {agent && (
        <div className={cn("grid gap-3", problem ? "sm:grid-cols-[1fr_2fr]" : "sm:grid-cols-[2fr_1fr_1fr]")}>
          {!problem && (
            <Field id="tf-requester" label="From">
              <PeoplePicker id="tf-requester" value={requester} onChange={pickRequester} />
            </Field>
          )}
          {!problem && (
            <Field id="tf-channel" label="Came in by">
              <Select id="tf-channel" value={channel} onChange={(e) => setChannel(e.target.value as typeof channel)}>
                <option value="PHONE">Phone</option>
                <option value="WALK_UP">Walk-up</option>
                <option value="EMAIL">Email</option>
                <option value="PORTAL">Other</option>
              </Select>
            </Field>
          )}
          <Field
            id="tf-type"
            label="Type"
            hint={
              <>
                A change has its own form:{" "}
                <Link href="/changes/new" className="underline">
                  new change
                </Link>
                .
              </>
            }
          >
            <Select id="tf-type" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
              <option value="INCIDENT">Incident</option>
              <option value="SERVICE_REQUEST">Service request</option>
              <option value="PROBLEM">Problem</option>
            </Select>
          </Field>
          {problem && (
            <p className="text-muted-foreground self-end text-sm">
              The cause behind one or more incidents. Link the incidents on the problem once it&apos;s created.
            </p>
          )}
        </div>
      )}
      <Field
        id="tf-title"
        label={agent ? "Title" : "What's wrong?"}
        hint={agent ? undefined : 'A few words, e.g. "Can\'t print in the Celina office".'}
      >
        <Input
          id="tf-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          minLength={3}
          maxLength={200}
        />
      </Field>
      <Field
        id="tf-description"
        label={agent ? "Description" : "Details"}
        hint={agent ? undefined : "What happened, any error message, what you've tried."}
      >
        <RichTextEditor
          id="tf-description"
          value={html}
          onChange={setHtml}
          minHeight="md"
          aria-label={agent ? "Description" : "Details"}
        />
      </Field>
      <div className={cn("grid gap-3", agent ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
        <Field id="tf-urgency" label={agent ? "Urgency" : "How urgent is it?"}>
          <Select id="tf-urgency" value={urgency} onChange={(e) => setUrgency(e.target.value as typeof urgency)}>
            {URGENCY.map((u) => (
              <option key={u.value} value={u.value}>
                {agent ? u.agent : u.label}
              </option>
            ))}
          </Select>
        </Field>
        {agent && (
          <Field id="tf-impact" label="Impact">
            <Select id="tf-impact" value={impact} onChange={(e) => setImpact(e.target.value as typeof impact)}>
              <option value="HIGH">High: a site, division or company</option>
              <option value="MEDIUM">Medium: a department or several people</option>
              <option value="LOW">Low: one person</option>
            </Select>
          </Field>
        )}
        <Field id="tf-site" label={agent ? "Site" : "Where are you?"}>
          <Select id="tf-site" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
            <option value="">{agent ? "None" : "Not at a site"}</option>
            {o.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {agent && (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field id="tf-service" label="Service">
              <Select id="tf-service" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
                <option value="">None</option>
                {o.services?.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="tf-category" label="Category">
              <Select
                id="tf-category"
                value={categoryId}
                onChange={(e) => {
                  setCategoryId(e.target.value);
                  setSubcategoryId("");
                }}
              >
                <option value="">None</option>
                {o.categories?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="tf-subcategory" label="Subcategory">
              <Select
                id="tf-subcategory"
                value={subcategoryId}
                disabled={!subcats.length}
                onChange={(e) => setSubcategoryId(e.target.value)}
              >
                <option value="">None</option>
                {subcats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="tf-group" label="Group" hint="Empty: the category's group, else Service Desk.">
              <Select id="tf-group" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                <option value="">Automatic</option>
                {o.groups?.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field id="tf-assignee" label="Assignee">
              <Select id="tf-assignee" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
                <option value="">Nobody yet</option>
                {o.agents?.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className={cn("grid gap-2 rounded-md border p-3", problem && "hidden")}>
            <Check
              id="tf-solved"
              label="Solved while they were on the phone (resolved on first contact)"
              checked={solved}
              onChange={setSolved}
            />
            {solved && (
              <div className="grid gap-2 sm:grid-cols-[1fr_2fr]">
                <Select aria-label="Resolution code" value={code} onChange={(e) => setCode(e.target.value)} required>
                  <option value="">Resolution code…</option>
                  {o.resolutionCodes?.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </Select>
                <Input
                  aria-label="What fixed it"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="What fixed it"
                  required
                />
              </div>
            )}
          </div>
        </>
      )}
      <div className="grid gap-2">
        <label className="text-muted-foreground hover:text-foreground flex w-fit cursor-pointer items-center gap-1 text-sm">
          <Paperclip className="size-4" aria-hidden />
          {uploading ? "Uploading…" : agent ? "Attach files" : "Add a screenshot or file"}
          <input type="file" multiple className="sr-only" onChange={(e) => attach(e.target.files)} />
        </label>
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-2 text-xs">
            {files.map((f) => (
              <li key={f.id} className="bg-muted flex items-center gap-1 rounded px-2 py-1">
                {f.filename} <span className="text-muted-foreground">{formatBytes(f.size)}</span>
                <button
                  type="button"
                  aria-label={`Remove ${f.filename}`}
                  onClick={() => setFiles((x) => x.filter((y) => y !== f))}
                >
                  <X className="size-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <FormError error={error} />
      <div>
        <Button type="submit" size="lg" disabled={pending || uploading} data-testid="create-ticket">
          {pending ? "Sending…" : agent ? "Create ticket" : "Send to IT"}
        </Button>
      </div>
    </form>
  );
}
