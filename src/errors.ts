/** The only error codes a tool may return (see ASSIGNMENT.md §3). */
export type ErrorCode = "forbidden" | "not_found" | "invalid_request" | "needs_clarification";

export class ToolError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Throw a ToolError. Typed `never` so callers can use it in expressions. */
export function fail(code: ErrorCode, message: string): never {
  throw new ToolError(code, message);
}
