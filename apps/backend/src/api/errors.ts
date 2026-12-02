import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export class ApiError extends Error {
  constructor(public readonly status: ContentfulStatusCode, public readonly code: string, message: string, public readonly details?: unknown) {
    super(message);
    this.name = "ApiError";
  }
}

export const errorBody = (code: string, message: string, details?: unknown) => ({
  error: { code, message, ...(details !== undefined ? { details } : {}) },
});

export function sendError(c: Context, e: unknown) {
  if (e instanceof ApiError) return c.json(errorBody(e.code, e.message, e.details), e.status);
  console.error("[api] unhandled", e);
  return c.json(errorBody("internal", "internal error"), 500);
}
