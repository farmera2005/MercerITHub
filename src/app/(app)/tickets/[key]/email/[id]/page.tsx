import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getEmailOriginal } from "@/features/tickets/email/review";
import { formatDateTime } from "@/lib/format";
import { NotFoundError } from "@/server/errors";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Full email" };

/** The whole email a ticket's reply came from (sanitized), for agents. */
export default async function FullEmailPage({ params }: PageProps<"/tickets/[key]/email/[id]">) {
  const actor = await requireActor();
  const { key, id } = await params;
  let m;
  try {
    m = await getEmailOriginal(actor, id);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <div className="text-muted-foreground text-sm">
        <Link href={`/tickets/${decodeURIComponent(key)}`} className="font-mono hover:underline">
          {decodeURIComponent(key)}
        </Link>{" "}
        › Full email
      </div>
      <div className="grid gap-1 text-sm">
        <h1 className="text-xl font-semibold">{m.subject || "(no subject)"}</h1>
        <p className="text-muted-foreground">
          From {m.fromAddress} · {formatDateTime(m.receivedAt ?? m.createdAt)}
        </p>
        {m.ccAddresses.length > 0 && <p className="text-muted-foreground">Cc {m.ccAddresses.join(", ")}</p>}
      </div>
      <div
        className="rich-text rounded-lg border p-4 text-sm"
        data-testid="full-email"
        dangerouslySetInnerHTML={{ __html: m.bodyHtml ?? "" }}
      />
    </main>
  );
}
