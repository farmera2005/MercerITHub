"use client";

import { Eye, EyeOff, TriangleAlert } from "lucide-react";
import { useState, type ComponentProps, type KeyboardEvent } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** A password field that can show what was typed, and warns when Caps Lock is on. */
export function PasswordInput({ className, ...props }: Omit<ComponentProps<"input">, "type">) {
  const [visible, setVisible] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const detect = (e: KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState?.("CapsLock") ?? false);
  return (
    <div className="grid gap-1.5">
      <div className="relative">
        <Input
          {...props}
          type={visible ? "text" : "password"}
          className={cn("h-10 pr-10", className)}
          onKeyDown={detect}
          onKeyUp={detect}
          onBlur={() => setCapsLock(false)}
          spellCheck={false}
          autoCapitalize="off"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-pressed={visible}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-md outline-none focus-visible:ring-[3px]"
        >
          {visible ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
          {/* Inner text, not aria-label: the field's own label stays the only one that says "Password". */}
          <span className="sr-only">{visible ? "Hide what you typed" : "Show what you typed"}</span>
        </button>
      </div>
      {capsLock && (
        <p className="text-warning flex items-center gap-1 text-xs" role="status">
          <TriangleAlert className="size-3.5" aria-hidden /> Caps Lock is on
        </p>
      )}
    </div>
  );
}
