import {
  sessionHttp as session,
  localImageRequestSchema,
  sessionHistoryQuerySchema,
  sessionTrajectorySchema,
} from "@promi/protocol";
import { z, ZodError } from "zod";
import { TRANSCRIPT_DEBUG_CSP } from "../../chats/transcript-debug.js";
import { AppError } from "../errors.js";
import { describeError, image, json, productMutationStatus, readJsonBody, type HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

const debugChatIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);

/** Read-only chat projections: debug transcript, deferred waits, details, history, and images. */
export function handleSessionReadRoutes(context: HttpRouteContext): boolean | Promise<true> {
  const { request, response, url, options } = context;
  const debugMatch = /^\/app\/sessions\/([^/]+)\/debug$/.exec(url?.pathname ?? "");
  if (request.method === "GET" && debugMatch?.[1]) {
    const readTranscript = options.debugTranscript;
    if (!readTranscript) {
      json(response, 404, { error: "Transcript debugging is not enabled" });
      return true;
    }
    const encodedId = debugMatch[1];
    void Promise.resolve().then(async () => {
      const id = debugChatIdSchema.parse(decodeURIComponent(encodedId));
      const html = await readTranscript(id);
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(html)),
        "Cache-Control": "no-store",
        "Content-Security-Policy": TRANSCRIPT_DEBUG_CSP,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
      });
      response.end(html);
    }).catch((error: unknown) => {
      const status = error instanceof ZodError || error instanceof URIError ? 400
        : error instanceof AppError && error.code === "invalid_request" ? 400 : 404;
      json(response, status, {
        error: error instanceof AppError ? error.message : "Could not read the saved transcript",
      });
    });
    return true;
  }
  const { service } = options;
  const run = jsonRoute(context);
  const watches = options.subscriptions;
  if (run(session.subscriptions, 409, (_, id) => watches?.cards(debugChatIdSchema.parse(id)) ?? []) ||
      run(session.pauseSubscription, 409, watches
        ? (input, id) => watches.pauseFromCard(debugChatIdSchema.parse(id), input)
        : { status: 404, error: "Watches are unavailable" }, 1024)) return true;
  const waitStatus = (error: unknown) => error instanceof URIError ? 400 : productMutationStatus(error);
  if (run(session.waits, waitStatus, (_, id) => service.listDeferredWaits(debugChatIdSchema.parse(id)))) return true;
  // Keep the small cancellation limit and ID-before-input validation order.
  const path = url?.pathname;
  const cancelId = session.cancelWait.match(request.method, path)?.[0];
  if (cancelId) {
    void readJsonBody(request, 1_024)
      .catch((error: unknown) => { throw new AppError("invalid_request", describeError(error)); })
      .then(async value => {
        const id = debugChatIdSchema.parse(decodeURIComponent(cancelId));
        const input = session.cancelWait.body.parse(value);
        const result = await service.cancelDeferredWait(id, input.id);
        json(response, session.cancelWait.status, session.cancelWait.result.parse(result));
      })
      .catch(error => json(response, error instanceof AppError && error.code === "invalid_request" ? 400 : waitStatus(error), { error: describeError(error) }));
    return true;
  }
  if (session.waits.match(session.waits.method, path) || session.cancelWait.match(session.cancelWait.method, path)) {
    json(response, 405, { error: "method_not_allowed" });
    return true;
  }
  if (run(session.details, 404, (_, id) => options.service.getChatDetails(id))
    || run(session.compaction, 404, (_, id, marker) => options.service.getCompactionSummary(id, marker))) return true;
  const trajectoryMatch = /^\/app\/sessions\/([^/]+)\/trajectory$/.exec(url?.pathname ?? "");
  if (request.method === "GET" && trajectoryMatch?.[1]) return trajectory(context, trajectoryMatch[1]);
  const historyMatch = /^\/app\/sessions\/([^/]+)\/history$/.exec(url?.pathname ?? "");
  if (request.method === "GET" && historyMatch?.[1]) return history(context, historyMatch[1]);
  const transcriptImage = /^\/app\/sessions\/([^/]+)\/history\/([^/]+)\/images\/(\d+)$/u.exec(url?.pathname ?? "");
  if (request.method === "GET" && transcriptImage?.[1] && transcriptImage[2]) {
    return historyImage(context, transcriptImage[1], transcriptImage[2], Number(transcriptImage[3]));
  }
  const imageMatch = /^\/app\/sessions\/([^/]+)\/images$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && imageMatch?.[1]) {
    void readJsonBody(request)
      .then((value) => {
        const input = localImageRequestSchema.parse(value);
        const id = decodeURIComponent(imageMatch[1] as string);
        image(response, options.service.resolveSessionImage(id, input.path));
      })
      .catch((error) => json(response, 400, { error: describeError(error) }));
    return true;
  }
  return false;
}

async function trajectory(context: HttpRouteContext, encodedId: string): Promise<true> {
  const { response, options } = context;
  const startedAt = performance.now();
  try {
    const id = decodeURIComponent(encodedId);
    const trajectory = sessionTrajectorySchema.parse(
      await options.service.getSessionTrajectory(id),
    );
    response.setHeader("Server-Timing", `trajectory;dur=${(performance.now() - startedAt).toFixed(1)}`);
    json(response, 200, trajectory);
  } catch (error) {
    json(response, 404, { error: describeError(error) });
  }
  return true;
}

async function history(context: HttpRouteContext, encodedId: string): Promise<true> {
  const { response, url, options } = context;
  try {
    const id = decodeURIComponent(encodedId);
    const query = sessionHistoryQuerySchema.parse({
      before: url?.searchParams.get("before") ?? undefined,
      limit: url?.searchParams.has("limit")
        ? Number(url.searchParams.get("limit"))
        : undefined,
    });
    json(
      response,
      200,
      await options.service.listSessionHistory(id, query.before, query.limit),
    );
  } catch (error) {
    json(response, 409, { error: describeError(error) });
  }
  return true;
}

async function historyImage(context: HttpRouteContext, id: string, messageId: string, index: number): Promise<true> {
  const { response, options } = context;
  try {
    const result = await options.service.readTranscriptImage(decodeURIComponent(id), decodeURIComponent(messageId), index);
    response.writeHead(200, {
      "Content-Type": result.contentType,
      "Content-Length": String(result.bytes.byteLength),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
    });
    response.end(result.bytes);
  } catch (error) {
    json(response, 404, { error: describeError(error) });
  }
  return true;
}

/** Attention, temporary visibility, branch moves, links, and chat metadata. */
export function handleSessionRoutes(context: HttpRouteContext): boolean {
  const { service } = context.options;
  const run = jsonRoute(context);
  if (run(session.viewed, 409, (_, id) => service.markSessionViewed(id))
    || run(session.unread, 409, (_, id) => service.markSessionUnread(id))
    || run(session.temporary, 409, (_, id) => service.markSessionTemporary(id))) return true;
  if (run(session.resetDisplay, 409, () => service.clearChatDisplayModes())
    || run(session.rewind, 409, async ({ messageId, retainImages }, id) => {
      const result = await service.rewindSession(id, messageId, retainImages);
      return typeof result === "string" ? { text: result } : result;
    })
    || run(session.replay, 409, async ({ messageId, model }, id) => {
      await service.replaySession(id, messageId, model);
      return { id };
    })) return true;
  const resourceStatus = (error: unknown) => error instanceof ZodError ? 400
    : error instanceof AppError && error.code === "not_found" ? 404 : 409;
  return run(session.removeResource, resourceStatus, ({ uri }, id) => {
    service.removeChatResource(id, uri);
    return { id };
  }) || run(session.update, 409, async (update, id) => {
    await service.updateChat(id, update);
    return { id };
  }) || run(session.delete, 409, async (_, id) => {
    await service.deleteSession(id);
    return { id };
  });
}
