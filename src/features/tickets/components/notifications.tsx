"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { markReadAction, savePreferencesAction } from "../notification-actions";
import { FormError } from "./admin/ui";

type Item = { id: string; title: string; body: string | null; link: string | null; read: boolean; createdAt: string };

/** The notification center's list: opening one marks it read. */
export function NotificationList({ items }: { items: Item[] }) {
  const router = useRouter();
  const unread = items.filter((i) => !i.read).length;
  if (!items.length) return <p className="text-muted-foreground text-sm">Nothing yet.</p>;
  return (
    <div className="grid gap-3">
      {unread > 0 && (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="mark-all-read"
            onClick={async () => {
              await markReadAction({ all: true });
              router.refresh();
            }}
          >
            Mark all as read
          </Button>
        </div>
      )}
      <ul className="grid gap-1" data-testid="notifications">
        {items.map((i) => {
          const content = (
            <>
              <span className="flex items-center gap-2">
                {!i.read && <span className="bg-primary size-2 shrink-0 rounded-full" aria-label="Unread" />}
                <span className={cn(!i.read && "font-medium")}>{i.title}</span>
              </span>
              {i.body && <span className="text-muted-foreground line-clamp-2 text-xs">{i.body}</span>}
              <span className="text-muted-foreground text-xs">{formatDateTime(i.createdAt)}</span>
            </>
          );
          const cls = cn(
            "hover:bg-accent/50 grid gap-0.5 rounded-md border px-3 py-2 text-sm",
            !i.read && "bg-primary/5",
          );
          return (
            <li key={i.id} data-unread={!i.read || undefined}>
              {i.link ? (
                <Link
                  href={i.link}
                  className={cls}
                  onClick={() => {
                    if (!i.read) void markReadAction({ ids: [i.id] });
                  }}
                >
                  {content}
                </Link>
              ) : (
                <div className={cls}>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type Channel = "IN_APP" | "EMAIL" | "TEAMS";
type Pref = { event: string; label: string; audience: string } & Record<Channel, boolean>;

const CHANNEL_NAMES: Record<Channel, { column: string; label: string }> = {
  IN_APP: { column: "In IT Hub", label: "in IT Hub" },
  EMAIL: { column: "Email", label: "email" },
  TEAMS: { column: "Teams", label: "Teams" },
};

/** Notification settings: per event, in the app, by email and (once it's on) in Teams. */
export function NotificationSettings({
  prefs,
  audiences,
  emailOn,
  teams,
}: {
  prefs: Pref[];
  audiences: Array<{ id: string; title: string }>;
  emailOn: boolean;
  /** Teams is on in IT Hub; reachable: the app is installed for this person. */
  teams: { reachable: boolean } | null;
}) {
  const channels: Channel[] = teams ? ["IN_APP", "EMAIL", "TEAMS"] : ["IN_APP", "EMAIL"];
  const router = useRouter();
  const [state, setState] = useState(prefs);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const toggle = (event: string, channel: Channel) => {
    setSaved(false);
    setState((s) => s.map((p) => (p.event === event ? { ...p, [channel]: !p[channel] } : p)));
  };
  return (
    <form
      method="post"
      aria-label="Notification settings"
      className="grid gap-8"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError(undefined);
        const res = await savePreferencesAction({
          prefs: state.flatMap((p) => channels.map((channel) => ({ event: p.event, channel, enabled: p[channel] }))),
        });
        setPending(false);
        if (!res.ok) return setError(res.error);
        setSaved(true);
        router.refresh();
      }}
    >
      {!emailOn && (
        <p className="text-muted-foreground text-sm">
          IT Hub isn&apos;t sending email yet; your email choices apply once it does.
        </p>
      )}
      {teams && !teams.reachable && (
        <p className="text-muted-foreground text-sm" data-testid="teams-not-installed">
          Teams messages come from IT Hub&apos;s app in Teams: open it there once (or ask IT to add it for you), and
          your Teams choices apply from then on.
        </p>
      )}
      {audiences.map((a) => {
        const rows = state.filter((p) => p.audience === a.id);
        if (!rows.length) return null;
        return (
          <section key={a.id} className="grid gap-2" aria-label={a.title}>
            <h2 className="font-medium">{a.title}</h2>
            <table className="w-full max-w-2xl text-sm">
              <thead>
                <tr className="text-muted-foreground text-xs">
                  <th className="py-1 text-left font-normal">When</th>
                  {channels.map((c) => (
                    <th key={c} className="w-20 py-1 font-normal">
                      {CHANNEL_NAMES[c].column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.event} className="border-t">
                    <td className="py-1.5">{p.label}</td>
                    {channels.map((c) => (
                      <td key={c} className="text-center">
                        <input
                          type="checkbox"
                          className="accent-primary size-4"
                          aria-label={`${p.label}: ${CHANNEL_NAMES[c].label}`}
                          checked={p[c]}
                          onChange={() => toggle(p.event, c)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      <FormError error={error} />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending} data-testid="save-notification-settings">
          {pending ? "Saving…" : "Save"}
        </Button>
        {saved && <span className="text-primary text-sm">Saved.</span>}
      </div>
    </form>
  );
}
