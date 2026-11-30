import "server-only";
import pino from "pino";
import { getRequestContext } from "./request-context";

/**
 * Structured JSON logs (one object per line) for SolarWinds and `docker compose logs`.
 * Never log secrets, tokens, or page/ticket bodies; the redact list is a safety net.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === "test" ? "silent" : "info"),
  base: { service: process.env.ITHUB_SERVICE ?? "web" },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
  redact: {
    paths: [
      "password",
      "*.password",
      "token",
      "*.token",
      "secret",
      "*.secret",
      "authorization",
      "*.authorization",
      "headers.cookie",
      "*.headers.cookie",
      "req.headers.authorization",
      "req.headers.cookie",
    ],
    censor: "[redacted]",
  },
  mixin() {
    const ctx = getRequestContext();
    return ctx ? { requestId: ctx.requestId } : {};
  },
});

export type Logger = typeof logger;
