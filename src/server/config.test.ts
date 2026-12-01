import { afterEach, describe, expect, it } from "vitest";
import { config, resetConfigForTests } from "./config";

describe("config()", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    resetConfigForTests();
  });

  it("treats empty variables (as Compose passes them) as unset", () => {
    process.env.OIDC_DISCOVERY_URL = "";
    process.env.BREAKGLASS_ALLOWED_CIDRS = "";
    process.env.LOG_LEVEL = "";
    const c = config();
    expect(c.OIDC_DISCOVERY_URL).toBeUndefined();
    expect(c.BREAKGLASS_ALLOWED_CIDRS).toEqual([]);
    expect(c.LOG_LEVEL).toBe("info");
  });

  it("parses booleans and CIDR lists", () => {
    process.env.BREAKGLASS_ENABLED = "true";
    process.env.BREAKGLASS_ALLOWED_CIDRS = "10.0.0.0/8, 192.168.1.5";
    const c = config();
    expect(c.BREAKGLASS_ENABLED).toBe(true);
    expect(c.BREAKGLASS_ALLOWED_CIDRS).toEqual(["10.0.0.0/8", "192.168.1.5"]);
  });

  it("rejects an invalid URL", () => {
    process.env.APP_URL = "not a url";
    expect(() => config()).toThrow(/APP_URL/);
  });
});
