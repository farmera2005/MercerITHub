import { headers } from "next/headers";
import { breakGlassPolicy } from "@/server/breakglass-policy";
import { clientIp } from "@/server/net";
import { BreakGlassAddressesForm } from "./breakglass-addresses-form";

/** Server wrapper: the current policy and the visitor's own address, for the form. */
export async function BreakGlassAddresses() {
  const [policy, h] = await Promise.all([breakGlassPolicy(), headers()]);
  return (
    <BreakGlassAddressesForm allowed={policy.allowed} onServer={policy.source === "server"} yourAddress={clientIp(h)} />
  );
}
