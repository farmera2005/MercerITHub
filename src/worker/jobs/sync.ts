import { createGraphClient, graphConfigured } from "@/features/integrations/entra/graph";
import { syncEntraDirectory } from "@/features/integrations/entra/sync";
import { logger } from "@/server/logger";

/** Nightly Entra directory sync. Skips quietly until Graph credentials are configured. */
export async function entraUsers() {
  if (!(await graphConfigured())) {
    logger.info("Entra sync skipped: Graph is not configured (tenant id, client id, client secret)");
    return { skipped: true };
  }
  return syncEntraDirectory(await createGraphClient());
}
