import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { EmailReviewList } from "@/features/tickets/components/email-review";
import { listReviewQueue } from "@/features/tickets/email/review";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Email review" };

/** Emails the mailbox couldn't place on its own (PLAN.md §10.2): strangers, the loop guard. */
export default async function EmailReviewPage() {
  const actor = await requireActor();
  if (!can(actor, "tickets.reviewEmail")) notFound();
  const items = await listReviewQueue(actor);
  return (
    <main className="mx-auto grid max-w-3xl gap-6 p-6">
      <div>
        <div className="text-muted-foreground text-sm">
          <Link href="/tickets" className="hover:underline">
            Tickets
          </Link>{" "}
          ›
        </div>
        <h1 className="text-2xl font-semibold">Email review</h1>
        <p className="text-muted-foreground mt-1 text-sm">
          Emails to the help desk that didn&apos;t become a ticket on their own: from people who aren&apos;t in IT Hub
          or the company directory, replies from someone who isn&apos;t on the ticket, and floods held by the loop
          guard.
        </p>
      </div>
      <EmailReviewList
        items={items.map((i) => ({
          id: i.id,
          from: i.from,
          sender: i.sender,
          subject: i.subject,
          bodyHtml: i.bodyHtml,
          reason: i.reason,
          receivedAt: i.receivedAt.toISOString(),
          attachments: i.attachments,
          ticket: i.ticket,
        }))}
      />
    </main>
  );
}
