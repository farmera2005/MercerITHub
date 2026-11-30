import "server-only";
import { connect, type Socket } from "node:net";
import type { Readable } from "node:stream";
import { config } from "./config";

/** Minimal clamd client over TCP (zINSTREAM / zPING). No extra dependency. */

export type ScanResult = { clean: true } | { clean: false; signature: string };

function open(timeoutMs: number): Promise<Socket> {
  const { CLAMAV_HOST, CLAMAV_PORT } = config();
  return new Promise((resolve, reject) => {
    const socket = connect({ host: CLAMAV_HOST, port: CLAMAV_PORT });
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error("clamd timeout")));
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

function readReply(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    socket.on("data", (c: Buffer) => chunks.push(c));
    socket.once("end", () => resolve(Buffer.concat(chunks).toString("utf8").replace(/\0/g, "").trim()));
    socket.once("error", reject);
    socket.once("close", () => resolve(Buffer.concat(chunks).toString("utf8").replace(/\0/g, "").trim()));
  });
}

export async function clamPing(timeoutMs = 3_000): Promise<boolean> {
  const socket = await open(timeoutMs);
  const reply = readReply(socket);
  socket.end("zPING\0");
  return (await reply) === "PONG";
}

/** Streams data to clamd. clamd's StreamMaxLength must be >= the largest allowed upload. */
export async function clamScan(stream: Readable, timeoutMs = 120_000): Promise<ScanResult> {
  const socket = await open(timeoutMs);
  const reply = readReply(socket);
  socket.write("zINSTREAM\0");
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(buf.length, 0);
    if (!socket.write(Buffer.concat([size, buf]))) {
      await new Promise((r) => socket.once("drain", r));
    }
  }
  socket.end(Buffer.alloc(4)); // zero-length chunk ends the stream
  const text = await reply;
  // "stream: OK" | "stream: Eicar-Test-Signature FOUND" | "INSTREAM size limit exceeded. ERROR"
  if (text.endsWith("OK")) return { clean: true };
  const found = /stream: (.+) FOUND$/.exec(text);
  if (found?.[1]) return { clean: false, signature: found[1] };
  throw new Error(`clamd error: ${text}`);
}
