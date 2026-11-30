import { roleLabels } from "@/components/shell/app-header";
import { requireActor } from "@/server/session";

// Home dashboard placeholder; recently updated/viewed, favorites and reviews arrive in §7.5.
export default async function Home() {
  const actor = await requireActor();
  return (
    <main className="mx-auto max-w-screen-xl p-6">
      <h1 className="text-2xl font-semibold" data-testid="welcome">
        Welcome, {actor.displayName}
      </h1>
      <p className="text-muted-foreground mt-1">Signed in as {roleLabels(actor).join(", ")}.</p>
    </main>
  );
}
