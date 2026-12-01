"use client";

import { useRouter } from "next/navigation";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Label } from "@/components/ui/label";
import type { ActionResult } from "@/server/actions";
import { cn } from "@/lib/utils";

/** Small pieces shared by the service desk Admin editors. */

export const selectClass =
  "border-input bg-background h-9 w-full rounded-md border px-3 text-sm shadow-xs focus-visible:ring-[3px] focus-visible:outline-none";

export function Select({ className, ...props }: ComponentProps<"select">) {
  return <select className={cn(selectClass, className)} {...props} />;
}

export function Field({
  id,
  label,
  hint,
  children,
  className,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
    </div>
  );
}

export function Check({
  id,
  label,
  checked,
  onChange,
  hint,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: string;
}) {
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-sm">
      <input
        id={id}
        type="checkbox"
        className="accent-primary mt-0.5 size-4"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {label}
        {hint && <span className="text-muted-foreground block text-xs">{hint}</span>}
      </span>
    </label>
  );
}

export function FormError({ error }: { error?: string }) {
  if (!error) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );
}

export function SectionHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div>
      <h2 className="font-medium">{title}</h2>
      {children && <p className="text-muted-foreground mt-0.5 max-w-2xl text-sm">{children}</p>}
    </div>
  );
}

/**
 * Runs a server action, shows its error, refreshes the page on success.
 * `run(action, input, onOk)` returns whether it worked.
 */
export function useAction() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  async function run<I, R>(action: (input: I) => Promise<ActionResult<R>>, input: I, onOk?: (data: R) => void) {
    setPending(true);
    setError(undefined);
    const res = await action(input);
    setPending(false);
    if (!res.ok) {
      setError(res.fieldErrors ? Object.values(res.fieldErrors).join(" ") : res.error);
      return false;
    }
    onOk?.(res.data);
    router.refresh();
    return true;
  }
  return { run, pending, error, setError };
}

/** Minutes ↔ "2 h", "3 business days" (a business day is the calendar's longest day). */
export type DurationUnit = "minutes" | "hours" | "days";

export function splitMinutes(min: number, dayMinutes: number): { value: number; unit: DurationUnit } {
  if (dayMinutes > 0 && min % dayMinutes === 0 && min >= dayMinutes) return { value: min / dayMinutes, unit: "days" };
  if (min % 60 === 0) return { value: min / 60, unit: "hours" };
  return { value: min, unit: "minutes" };
}

export function toMinutes(value: number, unit: DurationUnit, dayMinutes: number): number {
  return Math.round(unit === "days" ? value * dayMinutes : unit === "hours" ? value * 60 : value);
}

export function formatMinutes(min: number | null, dayMinutes: number, business: boolean): string {
  if (min === null) return "best effort";
  const { value, unit } = splitMinutes(min, dayMinutes);
  const word =
    unit === "days"
      ? business
        ? "business day"
        : "day"
      : unit === "hours"
        ? business
          ? "business hour"
          : "hour"
        : "min";
  return unit === "minutes" ? `${value} min` : `${value} ${word}${value === 1 ? "" : "s"}`;
}

/** "08:00" ↔ minutes after midnight. */
export const toTime = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const fromTime = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
