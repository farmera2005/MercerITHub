import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineEndpoint, handle } from "./api";
import { ConflictError } from "./errors";

// Unit test: no Better Auth or database; every request is anonymous.
vi.mock("./session", () => ({ resolveActor: async () => null }));

const echo = defineEndpoint({
  method: "POST",
  path: "/api/v1/test/{id}",
  summary: "test",
  tags: ["Test"],
  auth: "public",
  params: z.object({ id: z.uuid() }),
  body: z.object({ name: z.string().min(1) }),
  response: z.object({ id: z.string(), name: z.string() }),
  status: 201,
});

const ID = "0193f3b4-1d2e-7c3a-9b1f-2a3b4c5d6e7f";

function post(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`http://localhost:3000/api/v1/test/${ID}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers },
  });
}

const params = (id = ID) => ({ params: Promise.resolve({ id }) });

describe("handle()", () => {
  const route = handle(echo, async ({ params, body }) => ({ id: params.id, name: body.name }));

  it("validates input and returns the declared status", async () => {
    const res = await route(post({ name: "Router" }), params());
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: ID, name: "Router" });
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("returns 422 problem+json for invalid params or body", async () => {
    const res = await route(post({ name: "" }), params("not-a-uuid"));
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    const problem = await res.json();
    expect(problem.title).toBe("Validation failed");
    expect(problem.errors.map((e: { path: string }) => e.path).sort()).toEqual(["id"]);
  });

  it("rejects cross-origin writes made with cookies (CSRF)", async () => {
    const res = await route(post({ name: "x" }, { origin: "https://evil.example" }), params());
    expect(res.status).toBe(403);
  });

  it("rejects non-JSON bodies", async () => {
    const req = new NextRequest(`http://localhost:3000/api/v1/test/${ID}`, {
      method: "POST",
      body: "name=x",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:3000" },
    });
    expect((await route(req, params())).status).toBe(415);
  });

  it("maps AppErrors to their status and hides unexpected errors", async () => {
    const conflict = handle(echo, async () => {
      throw new ConflictError("Someone else saved first.");
    });
    const res1 = await conflict(post({ name: "x" }), params());
    expect(res1.status).toBe(409);
    expect((await res1.json()).detail).toBe("Someone else saved first.");

    const boom = handle(echo, async () => {
      throw new Error("db password is hunter2");
    });
    const res2 = await boom(post({ name: "x" }), params());
    expect(res2.status).toBe(500);
    expect(JSON.stringify(await res2.json())).not.toContain("hunter2");
  });

  it("requires a signed-in actor for non-public endpoints", async () => {
    const privateEcho = defineEndpoint({ ...echo, auth: "user" });
    const res = await handle(privateEcho, async () => ({ id: ID, name: "x" }))(post({ name: "x" }), params());
    expect(res.status).toBe(401);
  });
});
