// A tiny clamd stand-in for tests: answers zPING / zINSTREAM over TCP like ClamAV does.
// It reports a virus when the stream contains the marker below (the tail of the EICAR test
// string; the full EICAR string is deliberately not in the repo, so real scanners don't flag it).
// Run directly for Playwright: node tests/fake-clamd.mjs [port]
import { createServer } from "node:net";
import { pathToFileURL } from "node:url";

export const VIRUS_MARKER = "EICAR-STANDARD-ANTIVIRUS-TEST-FILE";

function handle(socket) {
  let buf = Buffer.alloc(0);
  let mode = "command";
  let data = [];
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (mode === "command") {
        const end = buf.findIndex((b) => b === 0 || b === 10);
        if (end < 0) return;
        const cmd = buf.subarray(0, end).toString().replace(/^[zn]/, "");
        buf = buf.subarray(end + 1);
        if (cmd === "PING") return socket.end("PONG\0");
        if (cmd === "VERSION") return socket.end("ClamAV 1.4.0/fake\0");
        if (cmd === "INSTREAM") {
          mode = "stream";
          continue;
        }
        return socket.end("UNKNOWN COMMAND\0");
      }
      if (buf.length < 4) return;
      const size = buf.readUInt32BE(0);
      if (size === 0) {
        const content = Buffer.concat(data).toString("latin1");
        return socket.end(content.includes(VIRUS_MARKER) ? "stream: Eicar-Test-Signature FOUND\0" : "stream: OK\0");
      }
      if (buf.length < 4 + size) return;
      data.push(buf.subarray(4, 4 + size));
      buf = buf.subarray(4 + size);
    }
  });
  socket.on("error", () => {});
}

/** Starts the server; resolves with its port (pass 0 for a free one). */
export function startFakeClamd(port = 3310, host = "127.0.0.1") {
  const server = createServer(handle);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve({ port: server.address().port, close: () => server.close() }));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { port } = await startFakeClamd(Number(process.argv[2] ?? process.env.CLAMAV_PORT ?? 3310));
  console.log(`fake clamd listening on ${port}`);
}
