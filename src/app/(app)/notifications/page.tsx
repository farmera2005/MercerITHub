import type { Metadata } from "next";
import Link from "next/link";
import { NotificationList } from "@/features/tickets/components/notifications";
import { listNotifications } from "@/features/tickets/service/notifications";
import { requireActor } from "@/server/session";

export const metadata: Metadata = { title: "Notifications" };

/** The notification center (PLAN.md §10.2): what happened that concerns you, newest first. */
export default async function NotificationsPage() {
  const actor = await requireActor();
  const items = await listNotifications(actor);
  return (
    <main className="mx-auto grid max-w-3xl gap-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-semibold">Notifications</h1>
        <Link href="/notifications/settings" className="text-sm underline">
          Notification settings
        </Link>
      </div>
      <NotificationList
        items={items.map((i) => ({
          id: i.id,
          title: i.title,
          body: i.body,
          link: i.link,
          read: !!i.readAt,
          createdAt: i.createdAt.toISOString(),
        }))}
      />
    </main>
  );
}
