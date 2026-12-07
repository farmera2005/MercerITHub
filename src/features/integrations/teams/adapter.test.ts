import pino from "pino";
import { describe, expect, it } from "vitest";
import { NextAdapter, headerRecord, sdkLogger } from "./adapter";

describe("NextAdapter", () => {
  it("passes requests to the route the SDK registered", async () => {
    const a = new NextAdapter();
    expect(await a.dispatch("/api/teams/messages", {}, {})).toEqual({ status: 404 });
    a.registerRoute("POST", "/api/teams/messages", async (req) => ({
      status: 200,
      body: { got: req.body, auth: req.headers.authorization },
    }));
    expect(await a.dispatch("/api/teams/messages", { type: "message" }, { authorization: "Bearer x" })).toEqual({
      status: 200,
      body: { got: { type: "message" }, auth: "Bearer x" },
    });
    expect((await a.dispatch("/other", {}, {})).status).toBe(404);
  });

  it("lower-cases header names", () => {
    const h = new Headers({ Authorization: "Bearer y", "X-Thing": "1" });
    expect(headerRecord(h)).toEqual({ authorization: "Bearer y", "x-thing": "1" });
  });
});

describe("sdkLogger", () => {
  function capture() {
    const lines: Array<Record<string, unknown>> = [];
    const log = pino(
      { level: "trace" },
      { write: (s: string) => lines.push(JSON.parse(s) as Record<string, unknown>) },
    );
    return { log, lines };
  }

  it("keeps text and error messages, never objects (people's messages, request details)", () => {
    const { log, lines } = capture();
    const l = sdkLogger(log);
    l.warn("token check failed:", new Error("jwt expired"), { activity: { text: "my password is hunter2" } });
    l.error({ headers: { authorization: "Bearer secret" } });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 40, sdk: "teams", msg: "token check failed: jwt expired" });
    expect(JSON.stringify(lines)).not.toContain("hunter2");
    expect(JSON.stringify(lines)).not.toContain("Bearer");
  });

  it("drops debug and trace, cuts long messages and names children", () => {
    const { log, lines } = capture();
    const l = sdkLogger(log).child("http");
    l.debug("activity in");
    l.trace("…");
    l.log("debug", "x");
    l.info("x".repeat(800));
    l.log("error", "boom");
    expect(lines.map((x) => x.level)).toEqual([30, 50]);
    expect(lines[0]!.sdk).toBe("teams/http");
    expect((lines[0]!.msg as string).length).toBe(500);
  });
});
