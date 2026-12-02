import { createGraphClient, graphConfigured } from "@/features/integrations/entra/graph";
import { syncEntraDirectory } from "@/features/integrations/entra/sync";
import { adActive, loadAdSettings } from "@/features/integrations/ad/settings";
import { syncAdDirectory } from "@/features/integrations/ad/sync";
import { logger } from "@/server/logger";

/**
 * Nightly directory sync: from Active Directory while AD sign-in is on (decision 34d), else from
 * Entra ID. Skips quietly until one of them is set up.
 */
export async function entraUsers() {
  if (adActive(await loadAdSettings())) return syncAdDirectory();
  if (!(await graphConfigured())) {
    logger.info("Entra sync skipped: Graph is not configured (tenant id, client id, client secret)");
    return { skipped: true };
  }
  return syncEntraDirectory(await createGraphClient());
}
