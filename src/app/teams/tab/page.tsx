import type { Metadata } from "next";
import { TabSignIn } from "@/features/integrations/teams/components/tab-sign-in";
import { config } from "@/server/config";
import { browserPathFor } from "@/lib/surface";
import { linkUrl } from "@/server/site";

export const metadata: Metadata = { title: "Teams" };

/** Only pages of the tab: never send someone elsewhere after signing in. */
function safeNext(raw: unknown): string {
  const next = typeof raw === "string" ? raw : "";
  return /^\/teams(\/(?!\/)[^\s\\]*)?(\?[^\s\\]*)?$/.test(next) && !next.startsWith("/teams/tab") ? next : "/teams";
}

/** The Teams stand-in (development and tests) hosts the tab too. */
function standinOrigins(): string[] {
  try {
    const url = config().TEAMS_CLOUD_URL;
    return url ? [new URL(url).origin] : [];
  } catch {
    return [];
  }
}

/** The tab's content address (the app package's contentUrl): Teams single sign-on, then the page. */
export default async function TeamsTabPage({ searchParams }: PageProps<"/teams/tab">) {
  const next = safeNext((await searchParams).next);
  return (
    <main className="mx-auto grid max-w-3xl gap-4 p-6">
      <TabSignIn
        next={next}
        hostOrigins={standinOrigins()}
        browserUrl={`${(await linkUrl()) ?? ""}${browserPathFor(next)}`}
      />
    </main>
  );
}
