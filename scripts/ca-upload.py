#!/usr/bin/env python3
"""A one-time web page that takes a TLS-inspecting firewall's CA certificate during install.

install.sh starts it only when it can't find the CA itself (decision 25: nothing is typed in the
terminal). Each upload is checked with the verify command, which only accepts a certificate that
validates what this server sees from the firewall; once one does, the page says so and this exits 0.

    ca-upload.py <port> <file to write> <verify command...>
"""
import base64
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT, OUT, VERIFY = int(sys.argv[1]), sys.argv[2], sys.argv[3:]
MAX_BYTES = 256 * 1024

PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>IT Hub: firewall certificate</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; background: #f6f7f6; color: #1c1c1c; margin: 0; }
  main { max-width: 34rem; margin: 3rem auto; background: #fff; border: 1px solid #ddd; border-radius: 12px; padding: 1.5rem 2rem; }
  h1 { font-size: 1.25rem; margin-top: 0; } .muted { color: #666; font-size: .9rem; }
  button { background: #245c3a; color: #fff; border: 0; border-radius: 6px; padding: .55rem 1rem; font-size: 1rem; cursor: pointer; }
  #msg { margin-top: 1rem; white-space: pre-wrap; } .ok { color: #1e7b3c; } .err { color: #b3261e; }
</style></head><body><main>
<h1>IT Hub needs your firewall's certificate</h1>
<p>The firewall inspects HTTPS, so IT Hub has to trust the certificate authority it signs with before it can
download what it's built from (and, later, reach Microsoft sign-in).</p>
<p><strong>FortiGate:</strong> System &rarr; Certificates &rarr; the CA certificate used for SSL inspection
(often <code>Fortinet_CA_SSL</code>) &rarr; Download. Use the top (root) certificate if there are several.</p>
<form id="f"><p><input type="file" id="file" accept=".pem,.crt,.cer,.der" required></p>
<button type="submit">Upload and check</button></form>
<div id="msg" role="status"></div>
<p class="muted">Only a certificate that matches what this server sees from the firewall is accepted. The install
continues by itself afterwards; the terminal shows its progress.</p>
<script>
document.getElementById("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const msg = document.getElementById("msg");
  const file = document.getElementById("file").files[0];
  if (!file) return;
  msg.className = ""; msg.textContent = "Checking\\u2026";
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
  try {
    const res = await fetch("/upload", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: btoa(bin) }) });
    const r = await res.json();
    msg.className = r.ok ? "ok" : "err"; msg.textContent = r.message;
  } catch { msg.className = "err"; msg.textContent = "Couldn't reach the installer. Is it still running?"; }
});
</script></main></body></html>"""


class Handler(BaseHTTPRequestHandler):
    done = False

    def log_message(self, *args):  # quiet: the installer prints its own progress
        pass

    def send(self, status, body, content_type):
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.send(200, PAGE, "text/html; charset=utf-8")

    def do_POST(self):
        if self.path != "/upload":
            return self.send(404, "{}", "application/json")
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BYTES:
            return self.reply(False, "That file is too big to be a certificate.")
        try:
            raw = base64.b64decode(json.loads(self.rfile.read(length))["data"], validate=True)
        except Exception:
            return self.reply(False, "The upload didn't arrive intact; try again.")
        if b"-----BEGIN CERTIFICATE-----" not in raw:  # DER (.cer) → PEM
            conv = subprocess.run(["openssl", "x509", "-inform", "DER"], input=raw, capture_output=True)
            if conv.returncode != 0:
                return self.reply(False, "That isn't a certificate (PEM or DER).")
            raw = conv.stdout
        with open(OUT, "wb") as f:
            f.write(raw)
        check = subprocess.run([*VERIFY, OUT], capture_output=True, text=True)
        lines = (check.stdout or check.stderr).strip().splitlines()
        detail = lines[-1] if lines else ""
        if check.returncode == 0:
            self.reply(True, "That's the one. The install carries on now; you can close this page.")
            Handler.done = True
            threading.Thread(target=self.server.shutdown, daemon=True).start()
        else:
            self.reply(False, detail or "That certificate doesn't validate what the firewall sends.")

    def reply(self, ok, message):
        self.send(200, json.dumps({"ok": ok, "message": message}), "application/json")


if __name__ == "__main__":
    server = HTTPServer(("", PORT), Handler)
    server.serve_forever()
    sys.exit(0 if Handler.done else 1)
