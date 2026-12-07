import type { Metadata } from "next";
import Link from "next/link";
import { NotificationSettings } from "@/features/tickets/components/notifications";
import { emailOn } from "@/features/tickets/email/outgoing";
import { audiencesFor, getPreferences } from "@/features/tickets/service/notifications";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Notification settings" };

/** What each person hears about, in the app, by email and in Teams (PLAN.md §10.2 H, §13.1 F). */
export default async function NotificationSettingsPage() {
  const actor = await requireActor();
  const [{ prefs, teams }, mailbox] = await Promise.all([getPreferences(actor), emailOn()]);
  return (
    <main className="mx-auto grid max-w-3xl gap-6 p-6">
      <div>
        <div className="text-muted-foreground text-sm">
          <Link href="/notifications" className="hover:underline">
            Notifications
          </Link>{" "}
          ›
        </div>
        <h1 className="text-2xl font-semibold">Notification settings</h1>
        <p className="text-muted-foreground mt-1 text-sm">What IT Hub tells you about, and how.</p>
      </div>
      <NotificationSettings prefs={prefs} audiences={audiencesFor(actor)} emailOn={!!mailbox} teams={teams} />
    </main>
  );
}
