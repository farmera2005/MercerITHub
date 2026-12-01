"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

/** A value to paste somewhere else (Entra admin center, a terminal), with a copy button. */
export function CopyValue({ value, label }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="bg-muted inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 align-middle">
      <code className="truncate text-xs" data-testid={label ? `copy-${label}` : undefined}>
        {value}
      </code>
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground shrink-0"
        aria-label={`Copy ${label ?? value}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          } catch {
            // Clipboard blocked (http, permissions): the value stays selectable.
          }
        }}
      >
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </span>
  );
}
