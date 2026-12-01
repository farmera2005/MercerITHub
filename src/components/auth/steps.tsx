import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** The first visit to a new install: /welcome (two steps), then /sign-in/break-glass?first=1. */
export const FIRST_VISIT_STEPS = ["Admin account", "Authenticator", "Sign in"] as const;

/** Where someone is in a short sequence (first visit: account → authenticator → sign in). */
export function Steps({ steps, current }: { steps: readonly string[]; current: number }) {
  return (
    <ol className="flex items-center gap-2 text-xs" aria-label="Progress" data-testid="steps">
      {steps.map((label, i) => {
        const state = i < current ? "done" : i === current ? "current" : "todo";
        return (
          <li
            key={label}
            className={cn("flex items-center gap-2", i < steps.length - 1 && "flex-1")}
            aria-current={state === "current" ? "step" : undefined}
          >
            <span
              className={cn(
                "grid size-6 shrink-0 place-items-center rounded-full border text-[11px] font-semibold",
                state === "done" && "border-primary bg-primary text-primary-foreground",
                state === "current" && "border-primary text-primary ring-primary/15 bg-background ring-4",
                state === "todo" && "bg-background text-muted-foreground",
              )}
            >
              {state === "done" ? <Check className="size-3.5" aria-label="Done" /> : i + 1}
            </span>
            {/* On a phone only the current step is named; the others are numbered dots. */}
            <span
              className={cn(
                "whitespace-nowrap",
                state === "todo" ? "text-muted-foreground" : "font-medium",
                state !== "current" && "sr-only sm:not-sr-only",
              )}
            >
              {label}
            </span>
            {i < steps.length - 1 && (
              <span aria-hidden className={cn("h-px min-w-3 flex-1", i < current ? "bg-primary" : "bg-border")} />
            )}
          </li>
        );
      })}
    </ol>
  );
}
