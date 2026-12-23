import { createHmac, randomBytes } from "node:crypto";
import { ChordError, type Frame, type Link } from "@earendil-works/chord";
import { ZodError } from "zod";
import { AppError } from "../transport/errors.js";

// Only the product guard can authorize an actionable message. A framework ChordError
// (even one with a product-looking reason) is not evidence of that authorization.
// Authenticate the bounded message without retaining a growing table of past errors.
type WireError = Extract<Frame, { t: "gone" }>["error"];
const messageKey = randomBytes(32);
const productCodes = { not_found: "gone", busy: "invalid", invalid_request: "invalid", session_locked: "invalid" } as const;
function signature(reason: string, message: string): string {
  return createHmac("sha256", messageKey).update(JSON.stringify([reason, message])).digest("hex");
}

/** Chord serializes ordinary Error.message. Never let an unexpected product error reach it. */
export function chatWireError(error: unknown, report: (error: unknown) => void): ChordError {
  if (error instanceof ZodError) {
    report(error);
    return new ChordError("invalid", "Invalid conversation request");
  }
  if (error instanceof AppError && error.code !== "internal_error") {
    const message = error.message.slice(0, 1000);
    return new ChordError(productCodes[error.code], message, { reason: `promi.${error.code}.${signature(error.code, message)}` });
  }
  if (error instanceof Error && error.name === "AbortError") return new ChordError("aborted", "Conversation request cancelled");
  report(error);
  return new ChordError("unavailable", "Conversation request failed");
}

// Public Chord reason contracts, not arbitrary strings supplied by an exception.
const frameworkReasons = new Set([
  "args", "input", "result", "state", "token", "placement", "protocol",
  "too_many_calls", "unencodable_response", "expired", "ready_timeout", "unknown_type",
  "host_failed", "gate", "gate_deadline", "deadline", "aborted", "closed", "released",
  "foreign_ctx", "implementation", "read_only", "duplicate", "not_host_lifetime",
  "cycle", "registry_conflict", "reload_running", "not_coordinator", "vote_deadline", "locked",
]);

function safeError(error: WireError): WireError {
  for (const [reason, code] of Object.entries(productCodes)) {
    const prefix = `promi.${reason}.`;
    if (error.code !== code || !error.reason?.startsWith(prefix)) continue;
    const messagePrefix = `${code}/${error.reason}: `;
    if (!error.message.startsWith(messagePrefix)) continue;
    const message = error.message.slice(messagePrefix.length);
    if (message.length <= 1000 && error.reason === `${prefix}${signature(reason, message)}`) {
      return { code, reason, message };
    }
  }
  const reason = error.reason && frameworkReasons.has(error.reason) ? error.reason : undefined;
  const message = error.reason === "unencodable_response" ? "Conversation request failed"
    : error.code === "invalid" ? "Invalid conversation request"
    : error.code === "aborted" ? "Conversation request cancelled"
    : error.reason === "too_many_calls" ? "Too many conversation requests; wait for earlier requests to finish"
    : error.code === "gone" || error.code === "released" ? "Conversation is closed"
    : "Conversation request failed";
  return { code: error.code, message, ...(reason === undefined ? {} : { reason }) };
}

/** Cover framework validation/activation/state failures as well as guarded method errors. */
export function chatWireFrame(frame: Frame, report?: (error: unknown) => void): Frame {
  switch (frame.t) {
    case "gone": return { ...frame, error: reported(frame.error, report) };
    case "result":
    case "state":
    case "vote": return frame.error ? { ...frame, error: reported(frame.error, report) } : frame;
    default: return frame;
  }
}

/**
 * The client only gets the generic message, so keep a framework error's own message (which names
 * the failing member and schema path) in the server log. Guarded product messages already reach
 * the client as written and need no log line.
 */
function reported(error: WireError, report: ((error: unknown) => void) | undefined): WireError {
  const safe = safeError(error);
  const routine = error.code === "aborted" || error.code === "gone" || error.code === "released";
  if (report && !routine && safe.message !== error.message && !error.reason?.startsWith("promi.")) {
    report(new Error(`Conversation ${error.code}${error.reason ? `/${error.reason}` : ""} sent to the client as "${safe.message}": ${error.message.slice(0, 2000)}`));
  }
  return safe;
}

/** One adapter per accepted link; no buffering, retry, validation or lifetime ownership. */
export function chatWireLink(link: Link, report?: (error: unknown) => void): Link {
  return {
    get closed() { return link.closed; },
    send: (frame) => link.send(chatWireFrame(frame, report)),
    receive: (listener) => link.receive(listener),
    onClose: (listener) => link.onClose(listener),
    close: (reason) => link.close(reason),
  };
}
