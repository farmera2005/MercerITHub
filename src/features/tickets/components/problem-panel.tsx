"use client";

import { AlertTriangle, FileText, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { TicketStatus } from "@/generated/prisma/enums";
import type { ActionResult } from "@/server/actions";
import { STATUS_LABELS } from "../state-machines";
import { createProblemAction, linkIncidentAction, unlinkIncidentAction, updateProblemAction } from "../ticket-actions";

export interface KnownErrorPageRef {
  id: string;
  title: string;
  url: string;
  live: boolean;
}

/**
 * A problem's record (PLAN.md §13.1 G): root cause and workaround (the Known error page is made
 * from them), the page once it's a known error, and the incidents it causes.
 */
export function ProblemPanel({
  problemId,
  editable,
  rootCause,
  workaround,
  knownErrorPage,
  incidents,
}: {
  problemId: string;
  editable: boolean;
  rootCause: string | null;
  workaround: string | null;
  knownErrorPage: KnownErrorPageRef | null;
  incidents: Array<{ id: string; key: string; title: string; status: TicketStatus }>;
}) {
  const router = useRouter();
  const [cause, setCause] = useState(rootCause ?? "");
  const [steps, setSteps] = useState(workaround ?? "");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const dirty = cause !== (rootCause ?? "") || steps !== (workaround ?? "");

  async function run(fn: () => Promise<ActionResult<unknown>>) {
    setBusy(true);
    setError(undefined);
    setSaved(false);
    const r = await fn();
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return false;
    }
    router.refresh();
    return true;
  }

  return (
    <section className="grid gap-4 rounded-lg border p-4" aria-label="Problem" data-testid="problem">
      <form
        method="post"
        className="grid gap-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await run(() => updateProblemAction({ id: problemId, rootCause: cause, workaround: steps })))
            setSaved(true);
        }}
      >
        <div className="grid gap-1">
          <Label htmlFor="pr-cause">Root cause</Label>
          <Textarea
            id="pr-cause"
            rows={3}
            value={cause}
            onChange={(e) => setCause(e.target.value)}
            readOnly={!editable}
            placeholder="Why it happens, once you know."
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="pr-workaround">Workaround</Label>
          <Textarea
            id="pr-workaround"
            rows={4}
            value={steps}
            onChange={(e) => setSteps(e.target.value)}
            readOnly={!editable}
            placeholder="What gets people working again, one step per line. Agents see it on every linked incident."
          />
        </div>
        {editable && (
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" disabled={busy || !dirty}>
              Save
            </Button>
            {saved && !dirty && (
              <span className="text-muted-foreground text-sm" role="status">
                Saved.
              </span>
            )}
          </div>
        )}
      </form>

      <div className="grid gap-1 text-sm" data-testid="known-error">
        <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Known error page</h3>
        {knownErrorPage ? (
          <p className="flex flex-wrap items-center gap-2">
            <FileText className="size-4" aria-hidden />
            <Link href={knownErrorPage.url} className="underline">
              {knownErrorPage.title}
            </Link>
            <span className="text-muted-foreground text-xs">
              {knownErrorPage.live ? "Published" : "Waiting for review"}
            </span>
          </p>
        ) : (
          <p className="text-muted-foreground">
            Moving the problem to Known error makes one from the Known Error template, with the root cause and
            workaround above.
          </p>
        )}
      </div>

      <div className="grid gap-2 text-sm" data-testid="problem-incidents">
        <h3 className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">
          Incidents ({incidents.length})
        </h3>
        {incidents.length === 0 && <p className="text-muted-foreground">None linked yet.</p>}
        <ul className="grid gap-1">
          {incidents.map((i) => (
            <li key={i.id} className="flex items-start justify-between gap-2" data-testid="problem-incident">
              <span>
                <Link className="font-mono text-xs underline" href={`/tickets/${i.key}`}>
                  {i.key}
                </Link>{" "}
                {i.title} <span className="text-muted-foreground text-xs">· {STATUS_LABELS[i.status]}</span>
              </span>
              {editable && (
                <button
                  type="button"
                  aria-label={`Take ${i.key} off this problem`}
                  className="text-muted-foreground hover:text-foreground"
                  disabled={busy}
                  onClick={() => run(() => unlinkIncidentAction({ problemId, incidentId: i.id }))}
                >
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
        {editable && (
          <form
            method="post"
            className="flex max-w-sm gap-1"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run(() => linkIncidentAction({ problemId, incident: key }))) setKey("");
            }}
          >
            <Input
              aria-label="Incident to add"
              className="h-8"
              placeholder="INC-000123"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <Button type="submit" size="sm" variant="outline" className="h-8" disabled={busy || !key.trim()}>
              Add incident
            </Button>
          </form>
        )}
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

/** On an incident: the problem behind it and its workaround (agents). */
export function CausedByProblems({
  problems,
}: {
  problems: Array<{
    id: string;
    key: string;
    title: string;
    status: TicketStatus;
    rootCause: string | null;
    workaround: string | null;
    knownErrorPage: KnownErrorPageRef | null;
  }>;
}) {
  if (!problems.length) return null;
  return (
    <>
      {problems.map((p) => (
        <section
          key={p.id}
          className="border-warning/40 bg-warning-muted/40 grid gap-1.5 rounded-lg border p-3 text-sm"
          aria-label={`Problem ${p.key}`}
          data-testid="caused-by-problem"
        >
          <p className="flex flex-wrap items-center gap-x-2">
            <AlertTriangle className="text-warning size-4" aria-hidden />
            <span>Caused by</span>
            <Link href={`/tickets/${p.key}`} className="font-mono text-xs underline">
              {p.key}
            </Link>
            <span className="font-medium">{p.title}</span>
            <span className="text-muted-foreground text-xs">· {STATUS_LABELS[p.status]}</span>
          </p>
          {p.workaround ? (
            <div>
              <span className="text-muted-foreground text-xs font-semibold tracking-wide uppercase">Workaround</span>
              <p className="whitespace-pre-wrap">{p.workaround}</p>
            </div>
          ) : (
            <p className="text-muted-foreground">No workaround yet.</p>
          )}
          {p.knownErrorPage && (
            <p>
              <FileText className="mr-1 inline size-3.5" aria-hidden />
              <Link href={p.knownErrorPage.url} className="underline">
                {p.knownErrorPage.title}
              </Link>
            </p>
          )}
        </section>
      ))}
    </>
  );
}

/** The digest's recurring incidents: a problem behind them, opened for the agent to edit. */
export function CreateProblemButton({ incidentIds }: { incidentIds: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(undefined);
          const r = await createProblemAction({ incidentIds });
          setBusy(false);
          if (!r.ok) return setError(r.error);
          router.push(r.data.url);
        }}
      >
        Create problem
      </Button>
      {error && <span className="text-danger text-xs">{error}</span>}
    </span>
  );
}
