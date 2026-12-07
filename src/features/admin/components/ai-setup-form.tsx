"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FormError, SectionHeading, useAction } from "@/features/tickets/components/admin/ui";
import type { AiSetupView } from "@/features/ai/setup";
import { modelName } from "@/features/ai/schemas";
import { cn } from "@/lib/utils";
import { checkAiAction, saveAiKeysAction, saveAiSettingsAction, setAiEnabledAction } from "../ai-actions";
import { CheckList, type CheckRow } from "./check-list";

type Features = AiSetupView["features"];
const FEATURES: Array<{ key: keyof Features; name: string; hint: string }> = [
  { key: "ask", name: "Ask the docs", hint: "IT staff ask in search and get answers that cite the paragraphs." },
  {
    key: "triage",
    name: "Triage",
    hint: "Suggested category, service, site, urgency, impact and team on new tickets.",
  },
  { key: "duplicates", name: "Possible duplicates", hint: "Similar new tickets from the last 24 hours." },
  { key: "summaries", name: "Thread summaries", hint: "A one-paragraph summary at the top of long conversations." },
  {
    key: "ticketPanel",
    name: "Ticket panel",
    hint: "Related pages and resolved tickets; Draft a fix and Draft a reply when an agent asks.",
  },
  { key: "kbDrafts", name: "KB drafts", hint: "“Draft KB article” on resolved tickets, for review." },
  { key: "digest", name: "Weekly digest", hint: "Monday email to Knowledge Managers: gaps, repeats, overdue pages." },
  {
    key: "teamsIntake",
    name: "Teams: new tickets",
    hint: "The Teams bot suggests a title, category and urgency for the person to confirm.",
  },
];

const money = (n: number) => `$${n.toFixed(2)}`;

function KeyField({
  id,
  label,
  set,
  fromServer,
  value,
  onChange,
}: {
  id: string;
  label: string;
  set: boolean;
  fromServer: boolean;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <Field
      id={id}
      label={label}
      hint={
        fromServer
          ? "Set on the server (a Docker secret); that one is used."
          : set
            ? "Saved. Leave empty to keep it."
            : "Stored encrypted, never shown again."
      }
    >
      <Input id={id} type="password" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

/** Admin → AI, and the wizard's AI step (`compact`: keys, check and the switch only). */
export function AiSetupForm({ view, compact = false }: { view: AiSetupView; compact?: boolean }) {
  const keys = useAction();
  const settings = useAction();
  const toggle = useAction();
  const [anthropicKey, setAnthropicKey] = useState("");
  const [voyageKey, setVoyageKey] = useState("");
  const [checks, setChecks] = useState<CheckRow[]>();
  const [checking, setChecking] = useState(false);
  const [features, setFeatures] = useState(view.features);
  const [models, setModels] = useState(view.models);
  const [budget, setBudget] = useState(String(view.budgetUsd));
  const [autoApply, setAutoApply] = useState(view.autoApplyCategory);
  const [threshold, setThreshold] = useState(String(Math.round(view.autoApplyThreshold * 100)));
  const [prices, setPrices] = useState(view.prices);
  const priced = [...new Set([...Object.values(models), ...Object.keys(prices)])];
  const price = (m: string) => prices[m] ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const setPrice = (m: string, k: "input" | "output" | "cacheRead" | "cacheWrite", v: string) =>
    setPrices((p) => ({ ...p, [m]: { ...price(m), [k]: Number(v) || 0 } }));

  return (
    <div className="grid max-w-3xl gap-10">
      <section className="grid gap-2" aria-label="Status" data-testid="ai-status">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "rounded px-2 py-0.5 text-xs font-medium",
              view.active ? "bg-primary text-primary-foreground" : "bg-muted",
            )}
          >
            AI is {view.active ? "on" : "off"}
          </span>
          <span className="text-muted-foreground text-sm">
            This month: {money(view.budget.spentUsd)} of {money(view.budgetUsd)}
            {view.budget.blocked && " · the budget is spent: Claude calls are paused"}
          </span>
        </div>
        <div
          className="bg-muted h-1.5 max-w-sm overflow-hidden rounded"
          role="meter"
          aria-label="Budget used this month"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.min(100, Math.round(view.budget.ratio * 100))}
        >
          <div
            className={cn("h-full", view.budget.ratio >= 0.8 ? "bg-warning" : "bg-primary")}
            style={{ width: `${Math.min(100, view.budget.ratio * 100)}%` }}
          />
        </div>
      </section>

      <form
        method="post"
        className="grid gap-4"
        aria-label="API keys"
        onSubmit={(e) => {
          e.preventDefault();
          void keys.run(saveAiKeysAction, { anthropicKey, voyageKey }, () => {
            setAnthropicKey("");
            setVoyageKey("");
          });
        }}
      >
        <SectionHeading title="API keys">
          Claude (Anthropic) writes answers and suggestions; Voyage AI turns text into embeddings for search. Create a
          key in each provider&apos;s console. Text is masked before it&apos;s sent, and Sensitive pages never are. The
          deployment guide (docs/deploy/ai.md) lists exactly what is and isn&apos;t sent.
        </SectionHeading>
        <div className="grid gap-4 sm:grid-cols-2">
          <KeyField
            id="ai-anthropic-key"
            label="Anthropic API key"
            set={view.anthropicKeySet}
            fromServer={view.anthropicKeyFromServer}
            value={anthropicKey}
            onChange={setAnthropicKey}
          />
          <KeyField
            id="ai-voyage-key"
            label="Voyage AI API key"
            set={view.voyageKeySet}
            fromServer={view.voyageKeyFromServer}
            value={voyageKey}
            onChange={setVoyageKey}
          />
        </div>
        <FormError error={keys.error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={keys.pending} data-testid="save-ai-keys">
            {keys.pending ? "Saving…" : "Save the keys"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={checking || !view.configured}
            data-testid="check-ai"
            onClick={async () => {
              setChecking(true);
              const res = await checkAiAction({});
              setChecking(false);
              setChecks(res.ok ? res.data : [{ label: "The check ran", status: "fail", detail: res.error }]);
            }}
          >
            {checking ? "Checking…" : "Check the connection"}
          </Button>
        </div>
        {checks && <CheckList rows={checks} testId="ai-checks" />}
      </form>

      <section className="grid gap-3" aria-label="Switch">
        <SectionHeading title={view.active ? "AI is on" : "Turn AI on"}>
          {view.active
            ? "IT staff get Ask the docs and the ticket panel; new tickets get triage. Turning it off stops every call to Anthropic and Voyage AI."
            : "The check runs again first. Nothing is sent to Anthropic or Voyage AI before AI is on."}
        </SectionHeading>
        <FormError error={toggle.error} />
        <div>
          {view.active ? (
            <Button
              type="button"
              variant="outline"
              disabled={toggle.pending}
              onClick={() => void toggle.run(setAiEnabledAction, { enabled: false })}
            >
              Turn AI off
            </Button>
          ) : (
            <Button
              type="button"
              disabled={toggle.pending || !view.configured}
              data-testid="ai-on"
              onClick={() => void toggle.run(setAiEnabledAction, { enabled: true })}
            >
              {toggle.pending ? "Checking…" : "Turn AI on"}
            </Button>
          )}
        </div>
      </section>

      {!compact && (
        <form
          method="post"
          className="grid gap-6"
          aria-label="Settings"
          onSubmit={(e) => {
            e.preventDefault();
            void settings.run(saveAiSettingsAction, {
              features,
              models,
              prices,
              budgetUsd: Number(budget),
              autoApplyCategory: autoApply,
              autoApplyThreshold: Number(threshold) / 100,
            });
          }}
        >
          <div className="grid gap-3">
            <SectionHeading title="Features">Each one can be turned off on its own.</SectionHeading>
            <div className="grid gap-2">
              {FEATURES.map((f) => (
                <label key={f.key} className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4"
                    checked={features[f.key]}
                    onChange={(e) => setFeatures((x) => ({ ...x, [f.key]: e.target.checked }))}
                    data-testid={`ai-feature-${f.key}`}
                  />
                  <span>
                    {f.name} <span className="text-muted-foreground">{f.hint}</span>
                  </span>
                </label>
              ))}
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked={autoApply}
                onChange={(e) => setAutoApply(e.target.checked)}
                data-testid="ai-auto-apply"
              />
              <span>
                Let triage set the category by itself when it&apos;s at least{" "}
                <Input
                  aria-label="Confidence needed, in percent"
                  className="inline-block h-7 w-16 px-2 text-sm"
                  type="number"
                  min={50}
                  max={100}
                  value={threshold}
                  onChange={(e) => setThreshold(e.target.value)}
                />{" "}
                % confident.{" "}
                <span className="text-muted-foreground">The change shows on the ticket and can be undone.</span>
              </span>
            </label>
          </div>

          <div className="grid gap-3">
            <SectionHeading title="Budget">
              Admins get an alert at 80% of the month&apos;s budget. At 100%, Claude calls stop until the 1st or until
              the budget is raised.
            </SectionHeading>
            <Field id="ai-budget" label="Monthly budget (USD)">
              <Input
                id="ai-budget"
                type="number"
                min={1}
                className="w-40"
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
              />
            </Field>
          </div>

          <div className="grid gap-3">
            <SectionHeading title="Models">
              Change them only after checking the provider&apos;s model list.
            </SectionHeading>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field id="ai-model-answer" label="Answers and drafts" hint={modelName(models.answer)}>
                <Input
                  id="ai-model-answer"
                  value={models.answer}
                  onChange={(e) => setModels((m) => ({ ...m, answer: e.target.value }))}
                />
              </Field>
              <Field id="ai-model-fast" label="Triage and summaries" hint={modelName(models.fast)}>
                <Input
                  id="ai-model-fast"
                  value={models.fast}
                  onChange={(e) => setModels((m) => ({ ...m, fast: e.target.value }))}
                />
              </Field>
              <Field id="ai-model-embedding" label="Embeddings" hint="Changing it re-indexes everything.">
                <Input
                  id="ai-model-embedding"
                  value={models.embedding}
                  onChange={(e) => setModels((m) => ({ ...m, embedding: e.target.value }))}
                />
              </Field>
            </div>
          </div>

          <div className="grid gap-3">
            <SectionHeading title="Prices">
              USD per million tokens, for the cost log and the budget. Check them against each provider&apos;s price
              list.
            </SectionHeading>
            <div className="overflow-x-auto">
              <table className="text-sm">
                <thead>
                  <tr className="text-muted-foreground text-left text-xs">
                    <th className="pr-3 pb-1 font-medium">Model</th>
                    <th className="pr-3 pb-1 font-medium">Input</th>
                    <th className="pr-3 pb-1 font-medium">Output</th>
                    <th className="pr-3 pb-1 font-medium">Cache read</th>
                    <th className="pb-1 font-medium">Cache write</th>
                  </tr>
                </thead>
                <tbody>
                  {priced.map((m) => (
                    <tr key={m}>
                      <td className="py-1 pr-3 whitespace-nowrap">{modelName(m)}</td>
                      {(["input", "output", "cacheRead", "cacheWrite"] as const).map((k) => (
                        <td key={k} className="py-1 pr-3">
                          <Input
                            aria-label={`${modelName(m)} ${k}`}
                            type="number"
                            min={0}
                            step="any"
                            className="h-8 w-24"
                            value={String(price(m)[k] ?? 0)}
                            onChange={(e) => setPrice(m, k, e.target.value)}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <FormError error={settings.error} />
          <div>
            <Button type="submit" disabled={settings.pending} data-testid="save-ai-settings">
              {settings.pending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
