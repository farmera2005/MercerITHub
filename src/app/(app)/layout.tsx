import { AppHeader } from "@/components/shell/app-header";
import { config } from "@/server/config";
import { requireActor } from "@/server/session";
import { reviewQueue } from "@/features/docs/service/revisions";

/** Every page in (app) requires a signed-in, active user. */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const actor = await requireActor();
  return (
    <div className="min-h-dvh">
      <AppHeader actor={actor} appName={config().APP_NAME} reviewCount={(await reviewQueue(actor)).length} />
      {children}
    </div>
  );
}
