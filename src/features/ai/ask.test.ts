import { beforeEach, describe, expect, it, vi } from "vitest";
import { testActor } from "../../../tests/actors";
import { NotFoundError } from "@/server/errors";
import { askStream } from "./ask";
import { retrieveChunks } from "./retrieval";
import { sseStream, STREAM_FAILED } from "./sources";

const logged = vi.hoisted(() => [] as Array<{ err: unknown; msg: string }>);
vi.mock("@/server/logger", () => ({
  logger: {
    error: (o: { err: unknown }, msg: string) => logged.push({ err: o.err, msg }),
    warn: () => {},
    info: () => {},
    debug: () => {},
  },
}));
vi.mock("@/server/db", () => ({ db: {} }));
vi.mock("./settings", () => ({ loadAiSettings: async () => ({}), featureOn: () => true }));
vi.mock("./retrieval", () => ({ retrieveChunks: vi.fn() }));

/** The events a stream sent, in order. */
async function events(stream: ReadableStream<Uint8Array>) {
  return (await new Response(stream).text())
    .split("\n\n")
    .filter(Boolean)
    .map((raw) => ({
      event: /^event: (.+)$/m.exec(raw)![1]!,
      data: JSON.parse(/^data: (.+)$/m.exec(raw)![1]!) as { message: string; reason: string },
    }));
}

const PRISMA_ERROR =
  'Invalid `prisma.$executeRawUnsafe()` invocation: Raw query failed. Code: `42602`. Message: `invalid configuration parameter name "hnsw.iterative_scan"`';

beforeEach(() => {
  logged.length = 0;
  vi.mocked(retrieveChunks).mockReset();
});

describe("Ask the docs, when something fails", () => {
  it("shows a plain message for a database error, and logs the details instead", async () => {
    vi.mocked(retrieveChunks).mockRejectedValue(new Error(PRISMA_ERROR));
    const sent = await events(askStream(testActor(["AGENT"]), { question: "How do I restart the scale indicator?" }));

    expect(sent).toEqual([{ event: "error", data: { message: STREAM_FAILED, reason: "error" } }]);
    expect(JSON.stringify(sent)).not.toContain("prisma");
    expect(logged).toEqual([{ err: expect.objectContaining({ message: PRISMA_ERROR }), msg: "Ask the docs failed" }]);
  });

  it("tells someone who may not ask why, without logging it", async () => {
    const sent = await events(askStream(testActor([]), { question: "How do I restart the scale indicator?" }));
    expect(sent).toEqual([{ event: "error", data: { message: "Ask the docs is for IT staff.", reason: "forbidden" } }]);
    expect(retrieveChunks).not.toHaveBeenCalled();
    expect(logged).toEqual([]);
  });
});

describe("a stream that fails", () => {
  it("passes on messages written for people (an AppError), and nothing else", async () => {
    const fail = (err: Error) =>
      events(
        sseStream<{ event: "error"; data: { message: string; reason: string } }>(async () => {
          throw err;
        }, "draft"),
      );
    expect(await fail(new NotFoundError("No such ticket."))).toEqual([
      { event: "error", data: { message: "No such ticket.", reason: "error" } },
    ]);
    expect(await fail(new TypeError("Cannot read properties of undefined (reading 'title')"))).toEqual([
      { event: "error", data: { message: STREAM_FAILED, reason: "error" } },
    ]);
    expect(logged.map((l) => l.msg)).toEqual(["draft failed"]);
  });
});
