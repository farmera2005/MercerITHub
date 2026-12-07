"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ChangeType } from "@/generated/prisma/enums";
import { saveChangeAction } from "../change-actions";
import { CHANGE_TYPE_HELP, CHANGE_TYPE_LABELS, RISK_LABELS, scoreRisk, type RiskQuestions } from "../change-rules";
import type { StandardTemplateDefaults } from "../schemas";
import { Field, FormError, Select } from "./admin/ui";

type Ref = { id: string; name: string };

export interface ChangeFormValues {
  id?: string;
  changeType: ChangeType;
  templateId: string | null;
  title: string;
  reason: string;
  riskAnswers: Record<string, number>;
  impact: string;
  implementationPlan: string;
  testPlan: string;
  backoutPlan: string;
  /** datetime-local values in the business time zone */
  plannedStart: string;
  plannedEnd: string;
  serviceIds: string[];
  siteIds: string[];
  assigneeId: string | null;
  assignmentGroupId: string | null;
}

export interface ChangeFormOptions {
  templates: Array<{ id: string; name: string; description: string | null; defaults: StandardTemplateDefaults }>;
  questions: RiskQuestions;
  services: Ref[];
  sites: Ref[];
  agents: Ref[];
  groups: Ref[];
  /** "America/New_York": the window is read in it. */
  timezone: string;
}

const TYPES: ChangeType[] = ["NORMAL", "EMERGENCY", "STANDARD"];

function Picks({
  legend,
  items,
  picked,
  onChange,
  hint,
}: {
  legend: string;
  items: Ref[];
  picked: string[];
  onChange: (ids: string[]) => void;
  hint: string;
}) {
  return (
    <fieldset className="grid gap-1.5">
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="grid max-h-40 grid-cols-1 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2">
        {items.map((i) => (
          <label key={i.id} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-primary size-4"
              checked={picked.includes(i.id)}
              onChange={(e) => onChange(e.target.checked ? [...picked, i.id] : picked.filter((x) => x !== i.id))}
            />
            {i.name}
          </label>
        ))}
        {!items.length && <span className="text-muted-foreground text-sm">None set up yet.</span>}
      </div>
      <p className="text-muted-foreground text-xs">{hint}</p>
    </fieldset>
  );
}

/** The change form (PLAN.md §13.2 "Changes"): new, or a change in Draft or Assessment. */
export function ChangeForm({ initial, o }: { initial: ChangeFormValues; o: ChangeFormOptions }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const set = <K extends keyof ChangeFormValues>(k: K, value: ChangeFormValues[K]) =>
    setV((x) => ({ ...x, [k]: value }));
  const standard = v.changeType === "STANDARD";
  const risk = useMemo(() => scoreRisk(o.questions, v.riskAnswers), [o.questions, v.riskAnswers]);

  function pickTemplate(id: string) {
    const t = o.templates.find((x) => x.id === id);
    if (!t) return set("templateId", null);
    const d = t.defaults;
    setV((x) => ({
      ...x,
      templateId: id,
      title: x.title || d.title || t.name,
      reason: d.reason || x.reason,
      impact: d.impact || x.impact,
      implementationPlan: d.implementationPlan || x.implementationPlan,
      testPlan: d.testPlan || x.testPlan,
      backoutPlan: d.backoutPlan || x.backoutPlan,
      serviceIds: d.serviceIds.length ? d.serviceIds : x.serviceIds,
    }));
  }

  async function submit() {
    setBusy(true);
    setError(undefined);
    const res = await saveChangeAction({ ...v, templateId: standard ? v.templateId : null });
    setBusy(false);
    if (!res.ok) return setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
    router.push(res.data.url);
    router.refresh();
  }

  return (
    <form
      method="post"
      aria-label={v.id ? "Edit change" : "New change"}
      className="grid gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Type</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {TYPES.map((type) => {
            const off = type === "STANDARD" && !o.templates.length;
            return (
              <label
                key={type}
                className="has-[:checked]:border-primary has-[:checked]:bg-primary/5 flex gap-2 rounded-md border p-3 text-sm has-[:disabled]:opacity-60"
              >
                <input
                  type="radio"
                  name="change-type"
                  value={type}
                  className="accent-primary mt-0.5"
                  checked={v.changeType === type}
                  disabled={off}
                  onChange={() => set("changeType", type)}
                />
                <span>
                  <span className="font-medium">{CHANGE_TYPE_LABELS[type]}</span>
                  <span className="text-muted-foreground block text-xs">
                    {off ? "No Standard changes yet: an Admin adds them in Admin → Changes." : CHANGE_TYPE_HELP[type]}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {standard && (
        <Field id="c-template" label="Standard change">
          <Select id="c-template" value={v.templateId ?? ""} onChange={(e) => pickTemplate(e.target.value)} required>
            <option value="">Pick one…</option>
            {o.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
      )}

      <Field id="c-title" label="Title">
        <Input id="c-title" value={v.title} onChange={(e) => set("title", e.target.value)} required maxLength={200} />
      </Field>
      <Field id="c-reason" label="Why it's needed">
        <Textarea id="c-reason" rows={3} value={v.reason} onChange={(e) => set("reason", e.target.value)} required />
      </Field>

      {!standard && (
        <fieldset className="grid gap-3 rounded-lg border p-4" data-testid="risk">
          <legend className="px-1 text-sm font-medium">Risk</legend>
          {o.questions.questions.map((q) => (
            <Field key={q.id} id={`c-risk-${q.id}`} label={q.text}>
              <Select
                id={`c-risk-${q.id}`}
                value={v.riskAnswers[q.id] ?? ""}
                onChange={(e) => {
                  const next = { ...v.riskAnswers };
                  if (e.target.value === "") delete next[q.id];
                  else next[q.id] = Number(e.target.value);
                  set("riskAnswers", next);
                }}
              >
                <option value="">Pick an answer…</option>
                {q.answers.map((a, i) => (
                  <option key={i} value={i}>
                    {a.label}
                  </option>
                ))}
              </Select>
            </Field>
          ))}
          <p className="text-sm" role="status" data-testid="risk-level">
            {risk.level ? (
              <>
                Risk: <strong>{RISK_LABELS[risk.level]}</strong> (score {risk.score})
                {v.changeType === "NORMAL" && risk.level === "HIGH" && " · needs two approvals"}
              </>
            ) : (
              <span className="text-muted-foreground">
                {risk.missing} question{risk.missing === 1 ? "" : "s"} to answer before it can go for approval.
              </span>
            )}
          </p>
        </fieldset>
      )}

      <Field id="c-impact" label="Impact" hint="Who notices, and what they'll see while it's happening.">
        <Textarea id="c-impact" rows={2} value={v.impact} onChange={(e) => set("impact", e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Picks
          legend="Services"
          items={o.services}
          picked={v.serviceIds}
          onChange={(ids) => set("serviceIds", ids)}
          hint="Checked against other changes and blackout windows."
        />
        <Picks
          legend="Sites"
          items={o.sites}
          picked={v.siteIds}
          onChange={(ids) => set("siteIds", ids)}
          hint="None if it's not about particular sites."
        />
      </div>

      <Field id="c-implementation" label="Implementation plan">
        <Textarea
          id="c-implementation"
          rows={4}
          value={v.implementationPlan}
          onChange={(e) => set("implementationPlan", e.target.value)}
        />
      </Field>
      <Field id="c-test" label="Test plan" hint="How you'll know it worked.">
        <Textarea id="c-test" rows={2} value={v.testPlan} onChange={(e) => set("testPlan", e.target.value)} />
      </Field>
      <Field id="c-backout" label="Backout plan" hint="How you'll undo it if it goes wrong.">
        <Textarea id="c-backout" rows={3} value={v.backoutPlan} onChange={(e) => set("backoutPlan", e.target.value)} />
      </Field>

      <fieldset className="grid gap-2">
        <legend className="text-sm font-medium">Window</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="c-start" label="Starts">
            <Input
              id="c-start"
              type="datetime-local"
              value={v.plannedStart}
              onChange={(e) => set("plannedStart", e.target.value)}
            />
          </Field>
          <Field id="c-end" label="Ends">
            <Input
              id="c-end"
              type="datetime-local"
              value={v.plannedEnd}
              onChange={(e) => set("plannedEnd", e.target.value)}
            />
          </Field>
        </div>
        <p className="text-muted-foreground text-xs">
          Times are {o.timezone.replace(/_/g, " ")} time. A change needs its window before it goes for approval.
        </p>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="c-implementer" label="Implementer">
          <Select
            id="c-implementer"
            value={v.assigneeId ?? ""}
            onChange={(e) => set("assigneeId", e.target.value || null)}
          >
            <option value="">Me</option>
            {o.agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="c-group" label="Group">
          <Select
            id="c-group"
            value={v.assignmentGroupId ?? ""}
            onChange={(e) => set("assignmentGroupId", e.target.value || null)}
          >
            <option value="">None</option>
            {o.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <FormError error={error} />
      <div className="flex gap-2">
        <Button type="submit" disabled={busy} data-testid="save-change">
          {v.id ? "Save" : "Create change"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => router.back()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
