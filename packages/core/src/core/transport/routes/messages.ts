import {
  sessionHttp as session,
  MAX_CHAT_UPLOAD_BYTES,
  MAX_SESSION_IMAGE_BYTES,
  MAX_SESSION_IMAGES,
  chatUploadSchema,
  messageUiAnswerSchema,
  messageUiRegistrySchema,
  messageUiSubmissionSchema,
} from "@promi/protocol";
import { z } from "zod";
import { BodyTooLargeError, describeError, json, readJsonBody, readRawBody, type HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

// Two bounded 60k-character strings, including worst-case JSON escaping.
const MAX_EDIT_BYTES = 1024 * 1024;
const MAX_SESSION_MESSAGE_BODY_BYTES =
  Math.ceil(MAX_SESSION_IMAGE_BYTES / 3) * 4 * MAX_SESSION_IMAGES + 64 * 1024;

/** The pending message queue, message UI replies, uploads, and message admission. */
export function handleMessageRoutes(context: HttpRouteContext): boolean | Promise<true> {
  const { request, response, url, options } = context;
  const { service } = options;
  const run = jsonRoute(context);
  if (run(session.send, 409, async ({ ids }, id) => {
    await service.sendQueuedMessages(id, ids);
    return { id };
  }) || run(session.order, 409, async ({ ids }, id) => {
    await service.reorderPendingWork(id, ids);
    return { id };
  }) || run(session.edit, 409, async (input, sessionId, itemId) => {
    const id = z.uuid().parse(itemId);
    await service.editQueuedMessage(sessionId, id, input);
    return { id };
  }, MAX_EDIT_BYTES) || run(session.remove, 409, async (_, sessionId, itemId) => {
    const id = z.uuid().parse(itemId);
    await service.removeQueuedMessage(sessionId, id);
    return { id };
  })) return true;
  if (request.method === "GET" && url?.pathname === "/app/message-ui") {
    try {
      if (!options.service.messageUiRegistry) throw new Error("Message UI registry is unavailable");
      json(response, 200, messageUiRegistrySchema.parse(options.service.messageUiRegistry()));
    } catch (error) { json(response, 409, { error: describeError(error) }); }
    return true;
  }
  const messageUiMatch = /^\/app\/sessions\/([^/]+)\/message-ui\/answers$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && messageUiMatch?.[1]) {
    void readJsonBody(request, 64 * 1024).then(async (value) => {
      if (!options.service.submitMessageUiAnswer) throw new Error("Message UI replies are unavailable");
      const result = await options.service.submitMessageUiAnswer(
        decodeURIComponent(messageUiMatch[1]!), messageUiAnswerSchema.parse(value),
      );
      json(response, 200, messageUiSubmissionSchema.parse(result));
    }).catch((error) => json(response, 409, { error: describeError(error) }));
    return true;
  }
  const uploadMatch = /^\/app\/sessions\/([^/]+)\/uploads$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && uploadMatch?.[1]) return upload(context, uploadMatch[1]);
  return run(session.submit, 409, async (input, id) => {
    await service.submitSessionMessage(id, input);
    return { id };
  }, MAX_SESSION_MESSAGE_BODY_BYTES) || run(session.interrupt, 409, async ({ text, images, timezone }, id) => {
    await service.interruptSession(id, text, images, timezone);
    return { id };
  }, MAX_SESSION_MESSAGE_BODY_BYTES);
}

async function upload(context: HttpRouteContext, encodedId: string): Promise<true> {
  const { request, response, options } = context;
  const uploads = options.uploads;
  if (!uploads) { json(response, 404, { error: "File uploads are unavailable" }); return true; }
  const filename = request.headers["x-promi-upload-name"];
  if (request.headers["content-type"] !== "application/octet-stream" || typeof filename !== "string" || filename.length > 4096) {
    request.resume(); json(response, 400, { error: "Send a file and its name" }); return true;
  }
  if (context.uploadSlots.active >= 4) {
    request.resume(); json(response, 429, { error: "Too many simultaneous uploads. Wait and try again." }); return true;
  }
  context.uploadSlots.active++;
  try {
    const id = decodeURIComponent(encodedId);
    const name = decodeURIComponent(filename);
    uploads.assertChat(id);
    const bytes = await readRawBody(request, MAX_CHAT_UPLOAD_BYTES, true);
    uploads.assertChat(id);
    json(response, 201, chatUploadSchema.parse(await uploads.save(id, name, bytes)));
  } catch (error) {
    request.resume();
    json(response, error instanceof BodyTooLargeError ? 413 : 409, { error: error instanceof BodyTooLargeError ? "This file is larger than 20 MB." : "Could not save the upload." });
  } finally { context.uploadSlots.active--; }
  return true;
}
