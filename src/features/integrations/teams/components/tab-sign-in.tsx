"use client";

import { app, authentication } from "@microsoft/teams-js";
import { Loader2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

/** A Teams deep link to a ticket carries its key as the tab's sub-page (13.3.7's notifications). */
const TICKET_KEY = /^(INC|REQ|PRB|CHG)-\d{6,}$/;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}

type State = { kind: "signing-in" } | { kind: "outside" } | { kind: "refused"; message: string };

const noSubscription = () => () => {};
/** Opened on its own, not in a frame (Teams shows the tab in one). False while rendering on the server. */
const useOutsideAFrame = () =>
  useSyncExternalStore(
    noSubscription,
    () => window.parent === window,
    () => false,
  );

/**
 * The tab's front door (PLAN.md §13.2 "The tab"): asks Teams who's signed in (single sign-on, no
 * prompt), sends the token to IT Hub, and opens the page asked for. Outside Teams it says so.
 */
export function TabSignIn({
  next,
  hostOrigins,
  browserUrl,
}: {
  /** The /teams page to open afterwards. */
  next: string;
  /** Extra Teams hosts TeamsJS should trust: the stand-in in development and tests. */
  hostOrigins: string[];
  browserUrl: string;
}) {
  const outside = useOutsideAFrame();
  const [signIn, setState] = useState<State>({ kind: "signing-in" });
  const state: State = outside ? { kind: "outside" } : signIn;

  useEffect(() => {
    if (outside) return;
    let cancelled = false;
    (async () => {
      try {
        await withTimeout(app.initialize(hostOrigins.length ? hostOrigins : undefined), 15_000);
        let target = next;
        const sub = (await app.getContext().catch(() => null))?.page.subPageId;
        if (sub && TICKET_KEY.test(sub) && target === "/teams") target = `/teams/tickets/${sub}`;
        const token = await authentication.getAuthToken();
        const res = await fetch("/teams/api/session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
        });
        if (cancelled) return;
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          setState({ kind: "refused", message: body?.error ?? "IT Hub couldn't sign you in." });
          return;
        }
        window.location.replace(target);
      } catch (err) {
        if (cancelled) return;
        const message = (err as Error).message;
        setState(
          message === "timeout"
            ? { kind: "outside" }
            : {
                kind: "refused",
                message:
                  "Teams couldn't sign you in to IT Hub. Your IT team may still be setting up Teams sign-on for it.",
              },
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [next, hostOrigins, outside]);

  if (state.kind === "signing-in")
    return (
      <p className="text-muted-foreground flex items-center gap-2 text-sm" role="status" data-testid="tab-signing-in">
        <Loader2 className="size-4 animate-spin" aria-hidden /> Signing you in…
      </p>
    );
  return (
    <div className="grid gap-2 text-sm" role="alert" data-testid="tab-refused">
      <p className="font-medium">
        {state.kind === "outside" ? "This page is IT Hub’s tab in Microsoft Teams." : state.message}
      </p>
      <p className="text-muted-foreground">
        {state.kind === "outside" ? "Open IT Hub in Teams, or " : "You can still "}
        <a href={browserUrl} target="_blank" rel="noreferrer" className="underline">
          use IT Hub in your browser
        </a>
        .
      </p>
    </div>
  );
}
