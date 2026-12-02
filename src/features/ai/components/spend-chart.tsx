"use client";

import { useState } from "react";

/** Dollars; amounts under a cent keep two significant digits (embeddings and the stand-ins cost that little). */
const usd = (n: number) =>
  n === 0 ? "$0" : n >= 100 ? `$${n.toFixed(0)}` : n >= 0.01 ? `$${n.toFixed(2)}` : `$${Number(n.toPrecision(2))}`;
const dayLabel = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** A round top for the axis: 1, 2 or 5 times a power of ten. */
function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * p).find((x) => x >= v * (1 + 1e-9))!;
}

type Day = { day: string; costUsd: number; calls: number; future: boolean };

/**
 * Spend per day over the month: one series, so no legend (the heading names it). Thin bars with
 * rounded tops on the baseline, a 2px gap, a recessive grid, a tooltip per bar, and a table view.
 * Days still to come are empty slots, so the chart also shows how far into the month it is.
 */
export function SpendChart({ days }: { days: Day[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(...days.map((d) => d.costUsd), 0));
  const ticks = [0, max / 2, max];
  const h = hover == null ? null : days[hover];
  const past = days.filter((d) => !d.future);

  return (
    <figure className="grid gap-2" data-testid="spend-chart">
      <div className="relative flex gap-2">
        {/* Y axis */}
        <div className="text-muted-foreground relative w-12 shrink-0 text-right text-[0.7rem]" aria-hidden>
          {ticks.map((t) => (
            <span
              key={t}
              className="absolute right-0 -translate-y-1/2 tabular-nums"
              style={{ top: `${100 - (t / max) * 100}%` }}
            >
              {usd(t)}
            </span>
          ))}
        </div>
        <div className="relative h-40 min-w-0 flex-1" onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <div
              key={t}
              className="border-border/60 absolute inset-x-0 border-t"
              style={{ top: `${100 - (t / max) * 100}%` }}
              aria-hidden
            />
          ))}
          <div className="absolute inset-0 flex items-end gap-[2px]">
            {days.map((d, i) => (
              <button
                key={d.day}
                type="button"
                disabled={d.future}
                className="group relative flex h-full min-w-0 flex-1 items-end focus-visible:outline-none"
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                aria-label={`${dayLabel(d.day)}: ${usd(d.costUsd)}, ${d.calls} calls`}
              >
                <span
                  className="bg-chart-spend mx-auto block w-full max-w-4 rounded-t-[4px] group-focus-visible:ring-2 group-focus-visible:ring-offset-1"
                  style={{
                    height: d.costUsd > 0 ? `max(2px, ${(d.costUsd / max) * 100}%)` : 0,
                    opacity: hover == null || hover === i ? 1 : 0.55,
                  }}
                />
              </button>
            ))}
          </div>
          {h && (
            <div
              className="bg-popover text-popover-foreground pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full rounded-md border px-2 py-1 text-xs whitespace-nowrap shadow-sm"
              style={{ left: `${((hover! + 0.5) / days.length) * 100}%` }}
              role="status"
            >
              <span className="font-medium">{dayLabel(h.day)}</span> · {usd(h.costUsd)} · {h.calls} call
              {h.calls === 1 ? "" : "s"}
            </div>
          )}
        </div>
      </div>
      <div className="text-muted-foreground ml-14 flex justify-between text-[0.7rem]" aria-hidden>
        <span>{dayLabel(days[0]!.day)}</span>
        {days.length > 1 && <span>{dayLabel(days.at(-1)!.day)}</span>}
      </div>
      <details className="text-xs">
        <summary className="text-muted-foreground cursor-pointer">Show as a table</summary>
        <table className="mt-2 w-full max-w-sm text-left">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-0.5 font-medium">Day</th>
              <th className="py-0.5 text-right font-medium">Spend</th>
              <th className="py-0.5 text-right font-medium">Calls</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {past.map((d) => (
              <tr key={d.day}>
                <td className="py-0.5">{dayLabel(d.day)}</td>
                <td className="py-0.5 text-right">{usd(d.costUsd)}</td>
                <td className="py-0.5 text-right">{d.calls}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
