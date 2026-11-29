// A request the service refuses, with the HTTP status, the message to show and, for a refusal a
// page explains in its own words, a reason it can tell apart; or, for one about a single body
// field, that field, so a form shows the message at it.

export class ServiceError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 410 | 413 | 415 | 502;
  readonly reason?: string;
  readonly field?: string;

  constructor(
    status: ServiceError["status"],
    message: string,
    reason?: string | { field: string },
  ) {
    super(message);
    this.status = status;
    if (typeof reason === "string") this.reason = reason;
    else this.field = reason?.field;
  }
}
