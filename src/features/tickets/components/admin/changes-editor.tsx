"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteBlackoutWindowAction,
  deleteStandardTemplateAction,
  saveBlackoutWindowAction,
  saveChangeSettingsAction,
  saveRiskQuestionsAction,
  saveStandardTemplateAction,
} from "../../change-actions";
import type { RiskQuestions } from "../../change-rules";
import type { StandardTemplateDefaults } from "../../schemas";
import { Check, Field, FormError, SectionHeading, Select, useAction } from "./ui";

type Ref = { id: string; name: string };

/** Admin → Changes (PLAN.md §13.1 H–J). */

export function ChangeSettingsForm({
  groups,
  books,
  approvalGroupId,
  knownErrorBookId,
}: {
  groups: Array<Ref & { source: string; members: number }>;
  books: Ref[];
  approvalGroupId: string | null;
  knownErrorBookId: string | null;
}) {
  const [group, setGroup] = useState(approvalGroupId ?? "");
  const [book, setBook] = useState(knownErrorBookId ?? "");
  const [saved, setSaved] = useState(false);
  const { run, pending, error } = useAction();
  return (
    <form
      method="post"
      aria-label="Change settings"
      className="grid max-w-xl gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaved(false);
        if (await run(saveChangeSettingsAction, { approvalGroupId: group || null, knownErrorBookId: book || null }))
          setSaved(true);
      }}
    >
      <SectionHeading title="Who approves">
        A directory group (decision 48): its members, synced from AD or Entra, approve Normal and Emergency changes.
        Nobody approves a change they raised or implement.
      </SectionHeading>
      <Field
        id="ch-group"
        label="Change approval group"
        hint={
          groups.length
            ? "Until one is picked, changes can't be sent for approval."
            : "No directory groups yet: register the AD or Entra group in Admin → Groups first."
        }
      >
        <Select id="ch-group" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">Not chosen</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name} ({g.source === "AD" ? "AD" : "Entra"}, {g.members} member{g.members === 1 ? "" : "s"})
            </option>
          ))}
        </Select>
      </Field>
      <Field
        id="ch-book"
        label="Known errors book"
        hint="Where a problem's Known error page goes. IT Hub's own: a book only IT can see, made when it's first needed."
      >
        <Select id="ch-book" value={book} onChange={(e) => setBook(e.target.value)}>
          <option value="">IT Hub’s “Known errors” book</option>
          {books.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </Select>
      </Field>
      <FormError error={error} />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          Save
        </Button>
        {saved && (
          <span className="text-muted-foreground text-sm" role="status">
            Saved.
          </span>
        )}
      </div>
    </form>
  );
}

export function RiskQuestionsEditor({ value }: { value: RiskQuestions }) {
  const [q, setQ] = useState(value);
  const [saved, setSaved] = useState(false);
  const { run, pending, error } = useAction();
  const update = (i: number, patch: Partial<RiskQuestions["questions"][number]>) =>
    setQ((x) => ({ ...x, questions: x.questions.map((y, j) => (j === i ? { ...y, ...patch } : y)) }));
  const max = q.questions.reduce((sum, x) => sum + Math.max(0, ...x.answers.map((a) => a.points)), 0);

  return (
    <form
      method="post"
      aria-label="Risk questions"
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaved(false);
        if (await run(saveRiskQuestionsAction, q)) setSaved(true);
      }}
    >
      <SectionHeading title="Risk questions">
        Every Normal and Emergency change answers these. The points add up to its risk: Low, Medium from {q.mediumFrom},
        High from {q.highFrom} (the most a change can score is {max}). High-risk Normal changes need two approvals. A
        change keeps the words it was answered with.
      </SectionHeading>
      {q.questions.map((question, i) => (
        <fieldset key={i} className="grid gap-2 rounded-lg border p-3" data-testid="risk-question">
          <div className="flex gap-2">
            <Input
              aria-label={`Question ${i + 1}`}
              value={question.text}
              onChange={(e) => update(i, { text: e.target.value })}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Remove question ${i + 1}`}
              disabled={q.questions.length <= 1}
              onClick={() => setQ((x) => ({ ...x, questions: x.questions.filter((_, j) => j !== i) }))}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
          <div className="grid gap-1.5 pl-3">
            {question.answers.map((a, k) => (
              <div key={k} className="flex items-center gap-2">
                <Input
                  aria-label={`Question ${i + 1}, answer ${k + 1}`}
                  className="h-8"
                  value={a.label}
                  onChange={(e) =>
                    update(i, {
                      answers: question.answers.map((b, m) => (m === k ? { ...b, label: e.target.value } : b)),
                    })
                  }
                />
                <Input
                  aria-label={`Question ${i + 1}, answer ${k + 1} points`}
                  type="number"
                  min={0}
                  max={50}
                  className="h-8 w-20"
                  value={a.points}
                  onChange={(e) =>
                    update(i, {
                      answers: question.answers.map((b, m) => (m === k ? { ...b, points: Number(e.target.value) } : b)),
                    })
                  }
                />
                <span className="text-muted-foreground text-xs">points</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove answer ${k + 1}`}
                  disabled={question.answers.length <= 2}
                  onClick={() => update(i, { answers: question.answers.filter((_, m) => m !== k) })}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-fit"
              disabled={question.answers.length >= 6}
              onClick={() => update(i, { answers: [...question.answers, { label: "", points: 0 }] })}
            >
              <Plus className="size-3.5" /> Answer
            </Button>
          </div>
        </fieldset>
      ))}
      <div className="flex flex-wrap items-end gap-4">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={q.questions.length >= 10}
          onClick={() =>
            setQ((x) => ({
              ...x,
              questions: [
                ...x.questions,
                {
                  id: `q${Date.now().toString(36)}`,
                  text: "",
                  answers: [
                    { label: "No", points: 0 },
                    { label: "Yes", points: 2 },
                  ],
                },
              ],
            }))
          }
        >
          <Plus className="size-4" /> Question
        </Button>
        <Field id="rq-medium" label="Medium from" className="w-32">
          <Input
            id="rq-medium"
            type="number"
            min={1}
            value={q.mediumFrom}
            onChange={(e) => setQ((x) => ({ ...x, mediumFrom: Number(e.target.value) }))}
          />
        </Field>
        <Field id="rq-high" label="High from" className="w-32">
          <Input
            id="rq-high"
            type="number"
            min={1}
            value={q.highFrom}
            onChange={(e) => setQ((x) => ({ ...x, highFrom: Number(e.target.value) }))}
          />
        </Field>
      </div>
      <FormError error={error} />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>
          Save the questions
        </Button>
        {saved && (
          <span className="text-muted-foreground text-sm" role="status">
            Saved.
          </span>
        )}
      </div>
    </form>
  );
}

// ─────────────────────────────────────────────── Standard changes

interface TemplateRow {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
  uses: number;
  defaults: StandardTemplateDefaults;
}

const emptyTemplate = {
  name: "",
  description: "",
  isActive: true,
  title: "",
  reason: "",
  impact: "",
  implementationPlan: "",
  testPlan: "",
  backoutPlan: "",
  serviceIds: [] as string[],
  tasks: "",
};

export function StandardTemplatesEditor({ templates, services }: { templates: TemplateRow[]; services: Ref[] }) {
  const [draft, setDraft] = useState<(typeof emptyTemplate & { id?: string }) | null>(null);
  const { run, pending, error, setError } = useAction();
  const set = <K extends keyof typeof emptyTemplate>(k: K, v: (typeof emptyTemplate)[K]) =>
    setDraft((d) => (d ? { ...d, [k]: v } : d));

  return (
    <section className="grid gap-3">
      <SectionHeading title="Standard changes">
        Low-risk changes done the same way every time, approved once here: a change made from one needs no approval and
        goes straight onto the calendar. Saving one counts as your approval of it.
      </SectionHeading>
      {templates.length === 0 ? (
        <p className="text-muted-foreground text-sm">None yet: every change is Normal or Emergency (decision 49).</p>
      ) : (
        <Table data-testid="standard-templates">
          <TableHeader>
            <TableRow>
              <TableHead>Standard change</TableHead>
              <TableHead>Checklist</TableHead>
              <TableHead>Used</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {templates.map((t) => (
              <TableRow key={t.id}>
                <TableCell>
                  <span className="font-medium">{t.name}</span>
                  {!t.isActive && (
                    <Badge variant="outline" className="ml-2">
                      off
                    </Badge>
                  )}
                  {t.description && <span className="text-muted-foreground block text-xs">{t.description}</span>}
                </TableCell>
                <TableCell>{t.defaults.tasks.length} steps</TableCell>
                <TableCell>{t.uses}</TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setError(undefined);
                      setDraft({
                        id: t.id,
                        name: t.name,
                        description: t.description ?? "",
                        isActive: t.isActive,
                        ...t.defaults,
                        tasks: t.defaults.tasks.join("\n"),
                      });
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => run(deleteStandardTemplateAction, { id: t.id })}
                  >
                    Delete
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {!draft && (
        <Button type="button" variant="outline" className="w-fit" onClick={() => setDraft(emptyTemplate)}>
          <Plus className="size-4" /> Standard change
        </Button>
      )}
      {draft && (
        <form
          method="post"
          aria-label="Standard change"
          className="grid gap-3 rounded-lg border p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(saveStandardTemplateAction, {
              ...draft,
              tasks: draft.tasks
                .split("\n")
                .map((x) => x.trim())
                .filter(Boolean),
            });
            if (ok) setDraft(null);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="st-name" label="Name">
              <Input id="st-name" value={draft.name} onChange={(e) => set("name", e.target.value)} required />
            </Field>
            <Field id="st-title" label="Change title" hint="What a change from it is called, to start with.">
              <Input id="st-title" value={draft.title} onChange={(e) => set("title", e.target.value)} />
            </Field>
          </div>
          <Field id="st-description" label="When to use it">
            <Input id="st-description" value={draft.description} onChange={(e) => set("description", e.target.value)} />
          </Field>
          <Field id="st-reason" label="Why it's needed">
            <Textarea id="st-reason" rows={2} value={draft.reason} onChange={(e) => set("reason", e.target.value)} />
          </Field>
          <Field id="st-impact" label="Impact">
            <Textarea id="st-impact" rows={2} value={draft.impact} onChange={(e) => set("impact", e.target.value)} />
          </Field>
          <Field id="st-implementation" label="Implementation plan">
            <Textarea
              id="st-implementation"
              rows={3}
              value={draft.implementationPlan}
              onChange={(e) => set("implementationPlan", e.target.value)}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field id="st-test" label="Test plan">
              <Textarea
                id="st-test"
                rows={2}
                value={draft.testPlan}
                onChange={(e) => set("testPlan", e.target.value)}
              />
            </Field>
            <Field id="st-backout" label="Backout plan">
              <Textarea
                id="st-backout"
                rows={2}
                value={draft.backoutPlan}
                onChange={(e) => set("backoutPlan", e.target.value)}
              />
            </Field>
          </div>
          <ServicePicks services={services} picked={draft.serviceIds} onChange={(ids) => set("serviceIds", ids)} />
          <Field id="st-tasks" label="Checklist" hint="One step per line; each change from it starts with them.">
            <Textarea id="st-tasks" rows={3} value={draft.tasks} onChange={(e) => set("tasks", e.target.value)} />
          </Field>
          <Check id="st-active" label="In use" checked={draft.isActive} onChange={(v) => set("isActive", v)} />
          <FormError error={error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={pending}>
              Save
            </Button>
            <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {!draft && <FormError error={error} />}
    </section>
  );
}

function ServicePicks({
  services,
  picked,
  onChange,
  hint,
}: {
  services: Ref[];
  picked: string[];
  onChange: (ids: string[]) => void;
  hint?: string;
}) {
  return (
    <fieldset className="grid gap-1.5">
      <legend className="text-sm font-medium">Services</legend>
      <div className="grid max-h-36 grid-cols-1 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-3">
        {services.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary size-4"
              checked={picked.includes(s.id)}
              onChange={(e) => onChange(e.target.checked ? [...picked, s.id] : picked.filter((x) => x !== s.id))}
            />
            {s.name}
          </label>
        ))}
      </div>
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
    </fieldset>
  );
}

// ─────────────────────────────────────────────── Blackout windows

interface BlackoutRow {
  id: string;
  name: string;
  /** datetime-local values in the business time zone */
  startsAt: string;
  endsAt: string;
  blocking: boolean;
  reason: string | null;
  services: Ref[];
  /** "Jan 30, 2027, 12:00 AM – Feb 2, 2027, 12:00 AM" */
  when: string;
}

const emptyBlackout = { name: "", startsAt: "", endsAt: "", blocking: false, reason: "", serviceIds: [] as string[] };

export function BlackoutWindowsEditor({
  blackouts,
  services,
  timezone,
}: {
  blackouts: BlackoutRow[];
  services: Ref[];
  timezone: string;
}) {
  const [draft, setDraft] = useState<(typeof emptyBlackout & { id?: string }) | null>(null);
  const { run, pending, error, setError } = useAction();
  const set = <K extends keyof typeof emptyBlackout>(k: K, v: (typeof emptyBlackout)[K]) =>
    setDraft((d) => (d ? { ...d, [k]: v } : d));
  return (
    <section className="grid gap-3">
      <SectionHeading title="Blackout windows">
        Times no change should happen in (month-end, an audit, harvest’s busiest weeks). <strong>Warn</strong> flags a
        change in one; <strong>Block</strong> stops a Normal or Standard change being scheduled in it. Emergency changes
        can’t wait, so they’re only warned. They show on the change calendar.
      </SectionHeading>
      {blackouts.length === 0 ? (
        <p className="text-muted-foreground text-sm">None yet.</p>
      ) : (
        <Table data-testid="blackouts">
          <TableHeader>
            <TableRow>
              <TableHead>Window</TableHead>
              <TableHead>When</TableHead>
              <TableHead>Services</TableHead>
              <TableHead>Effect</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {blackouts.map((b) => (
              <TableRow key={b.id}>
                <TableCell className="font-medium">
                  {b.name}
                  {b.reason && <span className="text-muted-foreground block text-xs font-normal">{b.reason}</span>}
                </TableCell>
                <TableCell>{b.when}</TableCell>
                <TableCell>{b.services.map((s) => s.name).join(", ") || "All"}</TableCell>
                <TableCell>{b.blocking ? <Badge variant="destructive">Block</Badge> : <Badge>Warn</Badge>}</TableCell>
                <TableCell className="text-right whitespace-nowrap">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setError(undefined);
                      setDraft({
                        id: b.id,
                        name: b.name,
                        startsAt: b.startsAt,
                        endsAt: b.endsAt,
                        blocking: b.blocking,
                        reason: b.reason ?? "",
                        serviceIds: b.services.map((s) => s.id),
                      });
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => run(deleteBlackoutWindowAction, { id: b.id })}
                  >
                    Delete
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {!draft && (
        <Button type="button" variant="outline" className="w-fit" onClick={() => setDraft(emptyBlackout)}>
          <Plus className="size-4" /> Blackout window
        </Button>
      )}
      {draft && (
        <form
          method="post"
          aria-label="Blackout window"
          className="grid gap-3 rounded-lg border p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await run(saveBlackoutWindowAction, draft)) setDraft(null);
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <Field id="bw-name" label="Name">
              <Input id="bw-name" value={draft.name} onChange={(e) => set("name", e.target.value)} required />
            </Field>
            <Field id="bw-start" label="Starts">
              <Input
                id="bw-start"
                type="datetime-local"
                value={draft.startsAt}
                onChange={(e) => set("startsAt", e.target.value)}
                required
              />
            </Field>
            <Field id="bw-end" label="Ends">
              <Input
                id="bw-end"
                type="datetime-local"
                value={draft.endsAt}
                onChange={(e) => set("endsAt", e.target.value)}
                required
              />
            </Field>
          </div>
          <p className="text-muted-foreground -mt-1 text-xs">Times are {timezone.replace(/_/g, " ")} time.</p>
          <Field id="bw-reason" label="Why (optional)">
            <Input id="bw-reason" value={draft.reason} onChange={(e) => set("reason", e.target.value)} />
          </Field>
          <ServicePicks
            services={services}
            picked={draft.serviceIds}
            onChange={(ids) => set("serviceIds", ids)}
            hint="None ticked: every service."
          />
          <Check
            id="bw-blocking"
            label="Block"
            hint="No Normal or Standard change may be scheduled in it (Emergency changes are only warned)."
            checked={draft.blocking}
            onChange={(v) => set("blocking", v)}
          />
          <FormError error={error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={pending}>
              Save
            </Button>
            <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {!draft && <FormError error={error} />}
    </section>
  );
}
