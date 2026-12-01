import { BookOpen } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The frame around the pages people see before signing in: first visit, sign-in, emergency access. */
export function AuthShell({
  appName,
  children,
  footer,
  wide = false,
}: {
  appName: string;
  children: ReactNode;
  footer?: ReactNode;
  /** For content that needs room side by side (the authenticator QR code and its steps). */
  wide?: boolean;
}) {
  return (
    <main className="bg-muted/40 relative flex min-h-dvh flex-col">
      <div
        aria-hidden
        className="from-primary/12 pointer-events-none absolute inset-x-0 top-0 h-80 bg-linear-to-b to-transparent"
      />
      <header className="relative mx-auto flex w-full max-w-5xl items-center gap-2.5 px-6 py-5">
        <span className="bg-primary text-primary-foreground grid size-8 place-items-center rounded-lg shadow-sm">
          <BookOpen className="size-4" aria-hidden />
        </span>
        <span className="text-sm font-semibold tracking-tight">{appName}</span>
      </header>
      <div className="relative flex flex-1 justify-center px-4 pt-2 pb-10 sm:items-center sm:pb-20">
        <div className={cn("w-full", wide ? "max-w-2xl" : "max-w-md")}>{children}</div>
      </div>
      {footer && <footer className="text-muted-foreground relative px-4 pb-6 text-center text-xs">{footer}</footer>}
    </main>
  );
}
