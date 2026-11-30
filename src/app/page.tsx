import { BookOpen } from "lucide-react";

// Placeholder home page until sign-in (§7.3) and the docs module (§7.5) land.
export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col items-center justify-center gap-4 p-8 text-center">
      <BookOpen className="text-primary size-10" aria-hidden />
      <h1 className="text-2xl font-semibold">{process.env.APP_NAME ?? "Mercer Landmark IT Hub"}</h1>
      <p className="text-muted-foreground">IT documentation and service desk. Setup in progress.</p>
    </main>
  );
}
