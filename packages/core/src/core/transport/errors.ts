/** Product failures shared by HTTP handlers and the chat service boundary. */
export class AppError extends Error {
  constructor(
    readonly code: "not_found" | "busy" | "invalid_request" | "session_locked" | "internal_error",
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}
