import { CheckCircle2, Circle, CircleSlash } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { SetupStep } from "@/features/admin/schemas";
import { getSetupState } from "@/features/admin/setup";
import { stepHref, WIZARD_STEPS } from "@/features/admin/setup-steps";
import { cn } from "@/lib/utils";
import { can } from "@/server/authz";
import { requireActor } from "@/server/session";

/** The setup wizard: the steps on the left (with what happened to each), the current one on the right. */
export default async function SetupLayout({ children, params }: LayoutProps<"/setup/[step]">) {
  const { step } = await params;
  const actor = await requireActor();
  if (!can(actor, "admin.settings")) notFound();
  const { steps, completedAt } = await getSetupState();
  return (
    <main className="mx-auto grid max-w-screen-lg gap-8 p-6 md:grid-cols-[13rem_1fr]">
      <nav aria-label="Setup steps">
        <h2 className="text-muted-foreground mb-2 text-xs font-semibold tracking-wide uppercase">Set up IT Hub</h2>
        <ol className="grid gap-0.5 text-sm">
          {WIZARD_STEPS.map((s) => {
            const outcome = steps[s.id as SetupStep];
            const Icon = outcome === "done" ? CheckCircle2 : outcome === "skipped" ? CircleSlash : Circle;
            return (
              <li key={s.id}>
                <Link
                  href={stepHref(s.id)}
                  aria-current={s.id === step ? "step" : undefined}
                  className={cn(
                    "hover:bg-accent flex items-center gap-2 rounded-md px-3 py-1.5",
                    s.id === step && "bg-accent font-medium",
                  )}
                >
                  <Icon
                    className={cn("size-4", outcome === "done" ? "text-green-600" : "text-muted-foreground")}
                    aria-label={outcome ?? "not done"}
                  />
                  {s.title}
                </Link>
              </li>
            );
          })}
        </ol>
        {completedAt && (
          <p className="text-muted-foreground mt-4 px-3 text-xs">
            Setup was finished. You can still change anything here or under Admin.
          </p>
        )}
      </nav>
      <div className="min-w-0">{children}</div>
    </main>
  );
}
