// The error message the API sent with a failed response.

import { apiErrorSchema } from "@/shared/connections.ts";

const FALLBACK = "Something went wrong. Try again.";

export async function errorOf(res: { json(): Promise<unknown> }) {
  const body = apiErrorSchema.safeParse(await res.json().catch(() => null));
  return body.success ? body.data.error : FALLBACK;
}

// A failed response, with the body field it is about when the API named one, so a form can show
// the message at that field.
export class ApiError extends Error {
  readonly field?: string;

  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
  }
}

export async function apiErrorOf(res: { json(): Promise<unknown> }) {
  const body = apiErrorSchema.safeParse(await res.json().catch(() => null));
  return body.success ? new ApiError(body.data.error, body.data.field) : new ApiError(FALLBACK);
}
