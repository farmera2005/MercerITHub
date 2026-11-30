import "server-only";
import { config } from "./config";

/** Gotenberg (HTML → PDF) client. Conversion helpers arrive with exports (§7.10). */
export async function gotenbergHealthy(timeoutMs = 3_000): Promise<boolean> {
  const res = await fetch(new URL("/health", config().GOTENBERG_URL), { signal: AbortSignal.timeout(timeoutMs) });
  return res.ok;
}
