import type { HttpRouteHandler, IHttpServerAdapter } from "@microsoft/teams.apps";
import type { ILogger, ILoggerOptions, LogLevel } from "@microsoft/teams.common";
import type { Logger } from "pino";

/**
 * The SDK's transport seam (PLAN.md §13.2 "Teams SDK in IT Hub"): the SDK registers its messaging
 * route here instead of on its own Express server, and a Next.js route handler passes each request
 * to it. The SDK keeps the Bot Framework protocol (token checks, invoke responses).
 */
export class NextAdapter implements IHttpServerAdapter {
  private readonly routes = new Map<string, HttpRouteHandler>();

  registerRoute(method: "POST", path: string, handler: HttpRouteHandler): void {
    this.routes.set(`${method} ${path}`, handler);
  }

  /** Runs the SDK's handler for this path; 404 when the SDK registered none. */
  async dispatch(
    path: string,
    body: unknown,
    headers: Record<string, string>,
  ): Promise<{ status: number; body?: unknown }> {
    const handler = this.routes.get(`POST ${path}`);
    if (!handler) return { status: 404 };
    return handler({ body, headers });
  }
}

/** Request headers as the SDK wants them (lower-case names). */
export function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => (out[key.toLowerCase()] = value));
  return out;
}

/**
 * The SDK's logger, writing to IT Hub's. Only text messages and error messages are kept: the SDK
 * logs whole activities (people's messages) at debug level and request details on errors, and
 * IT Hub never logs message bodies or tokens. Debug and trace are dropped.
 */
export function sdkLogger(log: Logger, name = "teams"): ILogger {
  const text = (msg: unknown[]) =>
    msg
      .map((m) => (typeof m === "string" ? m : m instanceof Error ? m.message : null))
      .filter((m): m is string => !!m)
      .join(" ")
      .slice(0, 500);
  const write = (level: LogLevel, msg: unknown[]) => {
    if (level === "debug" || level === "trace") return;
    const t = text(msg);
    if (t) log[level]({ sdk: name }, t);
  };
  const logger: ILogger = {
    loggerOptions: { level: "info" } satisfies ILoggerOptions,
    debug: () => {},
    trace: () => {},
    info: (...msg: unknown[]) => write("info", msg),
    warn: (...msg: unknown[]) => write("warn", msg),
    error: (...msg: unknown[]) => write("error", msg),
    log: (level: LogLevel, ...msg: unknown[]) => write(level, msg),
    child: (child: string) => sdkLogger(log, `${name}/${child}`),
  };
  return logger;
}
