import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDigest } from "@/features/ai/digest";
import { CreateProblemButton } from "@/features/tickets/components/problem-panel";
import { formatDate } from "@/lib/format";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Docs digest" };

function Section({ title, empty, children }: { title: string; empty: boolean; children: React.ReactNode }) {
  return (
    <section className="grid gap-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      {empty ? <p className="text-muted-foreground text-sm">Nothing this time.</p> : children}
    </section>
  );
}

/** The weekly digest (PLAN.md §12.2), as it stands now; the Monday email links here. */
export default async function DigestPage() {
  const actor = await requireActor();
  if (!can(actor, "ai.docGaps")) notFound();
  const d = await getDigest(actor);
  const agent = can(actor, "tickets.work");
  return (
    <main className="mx-auto grid w-full max-w-4xl gap-8 p-6" data-testid="digest">
      <div>
        <h1 className="text-2xl font-semibold">Docs digest</h1>
        <p className="text-muted-foreground mt-1 max-w-2xl text-sm">
          What to write or check next: questions from the last 7 days, incidents from the last 30. Knowledge Managers
          get this every Monday morning.
        </p>
      </div>

      <Section title="Questions the docs didn't answer" empty={!d.questions.groups.length}>
        <p className="text-muted-foreground text-sm">
          {d.questions.notCovered} not covered · {d.questions.notHelpful} marked not helpful ·{" "}
          <Link href="/reports/doc-gaps" className="text-primary hover:underline">
            All doc gaps
          </Link>
        </p>
        <ul className="grid gap-1 text-sm">
          {d.questions.groups.map((g, i) => (
            <li key={i}>
              &ldquo;{g.title}&rdquo;
              {g.count > 1 && <span className="text-muted-foreground"> · {g.count} times</span>}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Recurring incidents without a problem record" empty={!d.recurring.length}>
        <p className="text-muted-foreground text-sm">
          3 or more similar incidents in 30 days that no problem covers yet: a page or a problem record may help.
        </p>
        <ul className="grid gap-3 text-sm" data-testid="digest-recurring">
          {d.recurring.map((r) => (
            <li key={r.tickets[0]!.id} className="rounded-lg border p-3">
              <p className="font-medium">
                {r.title} <span className="text-muted-foreground font-normal">· {r.count} incidents</span>
              </p>
              <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                {r.tickets.map((t) => (
                  <Link key={t.id} href={`/tickets/${t.key}`} className="font-mono text-xs hover:underline">
                    {t.key}
                  </Link>
                ))}
              </p>
              {agent && (
                <p className="mt-2">
                  <CreateProblemButton incidentIds={r.tickets.map((t) => t.id)} />
                </p>
              )}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Often-cited pages past their review date" empty={!d.stalePages.length}>
        <ul className="grid gap-1 text-sm" data-testid="digest-stale">
          {d.stalePages.map((p) => (
            <li key={p.pageId}>
              <Link href={p.url} className="hover:underline">
                {p.title}
              </Link>
              <span className="text-muted-foreground">
                {" "}
                · cited {p.cites} times · review was due {formatDate(p.reviewDueAt)}
              </span>
            </li>
          ))}
        </ul>
      </Section>
    </main>
  );
}
