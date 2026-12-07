import { describe, expect, it } from "vitest";
import { browserPathFor, isTeamsPath } from "./surface";

describe("the Teams tab's paths", () => {
  it("are /teams and below", () => {
    expect(isTeamsPath("/teams")).toBe(true);
    expect(isTeamsPath("/teams/tickets/INC-000001")).toBe(true);
    expect(isTeamsPath("/teamsx")).toBe(false);
    expect(isTeamsPath("/portal")).toBe(false);
  });

  it("open in the browser as the portal's same page", () => {
    expect(browserPathFor("/teams")).toBe("/portal");
    expect(browserPathFor("/teams/tickets")).toBe("/portal");
    expect(browserPathFor("/teams/tickets/INC-000042?created=1")).toBe("/tickets/INC-000042?created=1");
    expect(browserPathFor("/teams/request/new-laptop")).toBe("/portal/request/new-laptop");
    expect(browserPathFor("/teams/something/else")).toBe("/portal");
  });
});
