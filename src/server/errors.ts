import type { z } from "zod";

/** Errors that map to RFC 9457 problem+json responses. Anything else becomes a 500. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    detail?: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(detail ?? title);
    this.name = new.target.name;
  }

  get type(): string {
    return `https://ithub.invalid/problems/${this.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  }

  toProblem(instance?: string) {
    return {
      type: this.type,
      title: this.title,
      status: this.status,
      detail: this.message !== this.title ? this.message : undefined,
      instance,
      ...this.extra,
    };
  }
}

export class BadRequestError extends AppError {
  constructor(detail?: string) {
    super(400, "Bad request", detail);
  }
}

export class UnauthorizedError extends AppError {
  constructor(detail = "Sign in to continue.") {
    super(401, "Unauthorized", detail);
  }
}

export class ForbiddenError extends AppError {
  constructor(detail = "You don't have permission to do that.") {
    super(403, "Forbidden", detail);
  }
}

/** Also used when the caller may not know a resource exists (hidden shelves return 404). */
export class NotFoundError extends AppError {
  constructor(detail = "Not found.") {
    super(404, "Not found", detail);
  }
}

export class ConflictError extends AppError {
  constructor(detail?: string, extra?: Record<string, unknown>) {
    super(409, "Conflict", detail, extra);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(detail?: string) {
    super(413, "Payload too large", detail);
  }
}

export class ValidationError extends AppError {
  constructor(issues: z.core.$ZodIssue[]) {
    super(422, "Validation failed", "One or more fields are invalid.", {
      errors: issues.map((i) => ({ path: i.path.join("."), message: i.message, code: i.code })),
    });
  }
}

/** Raised by mutate() when a write transaction finished without an audit event. */
export class AuditMissingError extends Error {
  constructor() {
    super("mutate(): the transaction wrote no audit event. Call audit(tx, …) for every change.");
    this.name = "AuditMissingError";
  }
}
