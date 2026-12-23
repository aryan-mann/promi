import {
  pluginHttp, VOXNEXUS_BYTES, VOXNEXUS_PATH, VOXNEXUS_DOWNLOAD_PATH, voxNexusDownloadSchema, voxNexusProgressSchema,
  MAX_COMPOSER_ACTION_REQUEST_BYTES,
  MAX_SPEECH_TEXT_CHARS,
  composerActionOutcomeSchema,
  composerActionRunSchema,
  speechRequestSchema,
  voiceModeStateSchema,
  type ComposerActionRun,
} from "@promi/protocol";
import { AppError } from "../errors.js";
import { BodyTooLargeError, describeError, json, readJsonBody, readRawBody, type HttpRouteContext } from "../http-helpers.js";

/** A sentence for voice mode, as JSON, with room for escapes. */
const MAX_SPEECH_REQUEST_BYTES = MAX_SPEECH_TEXT_CHARS * 12 + 1_024;

/** Plugin composer actions, voice mode, and speech output. */
export function handleComposerActionRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  const download = url?.pathname === VOXNEXUS_DOWNLOAD_PATH;
  if (download && request.method === "GET") {
    json(response, 200, voxNexusProgressSchema.parse({ bytes: options.service.voxNexusProgress?.() ?? null }));
    return true;
  }
  if (request.method === "POST" && (url?.pathname === VOXNEXUS_PATH || download)) {
    const abandoned = new AbortController();
    response.once("close", () => { if (!response.writableEnded) abandoned.abort(); });
    const source = download ? readJsonBody(request, 512).then(body => voxNexusDownloadSchema.parse(body))
      .catch(() => { throw new Error("Check the selected Hugging Face key and try again."); })
      : readRawBody(request, VOXNEXUS_BYTES);
    void source.then(async input => {
      if (!options.service.importVoxNexus) throw new Error("Voice is unavailable.");
      await options.service.importVoxNexus(input, abandoned.signal);
      if (abandoned.signal.aborted) return;
      response.writeHead(204, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }).end();
    }).catch(error => {
      if (!abandoned.signal.aborted) json(response, error instanceof BodyTooLargeError ? 413 : 400, { error: describeError(error) });
    });
    return true;
  }
  if (pluginHttp.actions.match(request.method, url?.pathname)) {
    void Promise.resolve().then(() => options.service.listComposerActions?.() ?? { actions: [] })
      .then((result) => json(response, 200, result))
      .catch(() => json(response, 500, { error: "Could not check which composer actions are available." }));
    return true;
  }
  if (pluginHttp.voices.match(request.method, url?.pathname)) {
    json(response, 200, options.service.listSpeechOutputs?.() ?? { outputs: [] });
    return true;
  }
  const voiceModeMatch = /^\/app\/sessions\/([^/]+)\/voice-mode$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && voiceModeMatch?.[1]) {
    void readRawBody(request, 1_024).then((body) => {
      if (!options.service.setVoiceMode) throw new Error("Voice mode unavailable");
      let parsed: unknown;
      try { parsed = JSON.parse(body.toString("utf8")); }
      catch { throw new AppError("invalid_request", "That request could not be read. Try again."); }
      const checked = voiceModeStateSchema.safeParse(parsed);
      if (!checked.success) throw new AppError("invalid_request", "Say whether voice mode is on.");
      options.service.setVoiceMode(decodeURIComponent(voiceModeMatch[1] ?? ""), checked.data.on);
      response.writeHead(204, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }).end();
    }).catch((error) => {
      const status = error instanceof BodyTooLargeError || (error instanceof AppError && error.code === "invalid_request") ? 400
        : error instanceof AppError && error.code === "not_found" ? 404 : 500;
      json(response, status, { error: describeError(error) });
    });
    return true;
  }
  const speechMatch = /^\/app\/sessions\/([^/]+)\/speech\/([^/]+)\/([^/]+)$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && speechMatch?.[1] && speechMatch[2] && speechMatch[3]) {
    // Voice mode drops queued sentences when the user interrupts; stop the tool too.
    const abandoned = new AbortController();
    response.once("close", () => { if (!response.writableEnded) abandoned.abort(); });
    const started = performance.now();
    void readRawBody(request, MAX_SPEECH_REQUEST_BYTES).then(async (body) => {
      if (!options.service.speak) throw new Error("Voice mode unavailable");
      let parsed: unknown;
      try { parsed = JSON.parse(body.toString("utf8")); }
      catch { throw new AppError("invalid_request", "That request could not be read. Try again."); }
      const checked = speechRequestSchema.safeParse(parsed);
      if (!checked.success) throw new AppError("invalid_request", `Voice mode says at most ${String(MAX_SPEECH_TEXT_CHARS)} characters at a time.`);
      const result = await options.service.speak(
        decodeURIComponent(speechMatch[1] ?? ""),
        decodeURIComponent(speechMatch[2] ?? ""),
        decodeURIComponent(speechMatch[3] ?? ""),
        checked.data,
        abandoned.signal,
      );
      const timing = `tool;dur=${(performance.now() - started).toFixed(0)}`;
      if (!result.wav) {
        response.writeHead(204, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "Server-Timing", "Server-Timing": timing }).end();
        return;
      }
      response.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": String(result.wav.byteLength),
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Server-Timing",
        "Server-Timing": timing,
      }).end(result.wav);
    }).catch((error) => {
      if (abandoned.signal.aborted) return;
      const status = error instanceof BodyTooLargeError ? 413
        : error instanceof AppError && error.code === "invalid_request" ? 400
          : error instanceof AppError && error.code === "not_found" ? 404 : 502;
      json(response, status, { error: error instanceof BodyTooLargeError ? `Voice mode says at most ${String(MAX_SPEECH_TEXT_CHARS)} characters at a time.` : describeError(error) });
    });
    return true;
  }
  if (request.method === "GET" && url?.pathname === "/app/plugins/composer-send-approvals") {
    json(response, 200, options.service.composerSendApprovals?.() ?? { approvals: [] });
    return true;
  }
  const sendApprovalMatch = /^\/app\/plugins\/composer-send-approvals\/([^/]+)$/.exec(url?.pathname ?? "");
  if ((request.method === "POST" || request.method === "DELETE") && sendApprovalMatch?.[1]) {
    try {
      const plugin = decodeURIComponent(sendApprovalMatch[1]);
      if (request.method === "POST") {
        if (!options.service.allowComposerSend) throw new Error("Composer actions unavailable");
        options.service.allowComposerSend(plugin);
      } else {
        if (!options.service.revokeComposerSend) throw new Error("Composer actions unavailable");
        options.service.revokeComposerSend(plugin);
      }
      response.writeHead(204, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }).end();
    } catch (error) {
      json(response, error instanceof AppError && error.code === "not_found" ? 404 : 409, { error: describeError(error) });
    }
    return true;
  }
  const actionMatch = /^\/app\/sessions\/([^/]+)\/composer-actions\/([^/]+)\/([^/]+)$/.exec(url?.pathname ?? "");
  if (request.method === "POST" && actionMatch?.[1] && actionMatch[2] && actionMatch[3]) {
    // Cancelling in the composer aborts its fetch; stop the tool too.
    const abandoned = new AbortController();
    response.once("close", () => { if (!response.writableEnded) abandoned.abort(); });
    void readRawBody(request, MAX_COMPOSER_ACTION_REQUEST_BYTES).then(async (body) => {
      if (!options.service.runComposerAction) throw new Error("Composer actions unavailable");
      let parsed: unknown;
      try { parsed = JSON.parse(body.toString("utf8")); }
      catch { throw new AppError("invalid_request", "That request could not be read. Try again."); }
      const checked = composerActionRunSchema.safeParse(parsed);
      if (!checked.success) {
        const oversized = checked.error.issues.some((issue) => issue.code === "too_big" && issue.path.join(".") === "input.data");
        const audio = typeof parsed === "object" && parsed !== null && "input" in parsed
          && typeof parsed.input === "object" && parsed.input !== null && "kind" in parsed.input && parsed.input.kind === "audio";
        throw new AppError("invalid_request", !oversized ? "That request could not be read. Try again."
          : audio ? "Recordings can be up to 5 minutes long." : "Files can be up to 20 MB.");
      }
      const run: ComposerActionRun = checked.data;
      const outcome = await options.service.runComposerAction(
        decodeURIComponent(actionMatch[1] ?? ""),
        decodeURIComponent(actionMatch[2] ?? ""),
        decodeURIComponent(actionMatch[3] ?? ""),
        run,
        abandoned.signal,
      );
      json(response, 200, composerActionOutcomeSchema.parse(outcome));
    }).catch((error) => {
      if (abandoned.signal.aborted) return;
      const status = error instanceof BodyTooLargeError ? 413
        : error instanceof AppError && error.code === "invalid_request" ? 400
          : error instanceof AppError && error.code === "not_found" ? 404 : 502;
      json(response, status, { error: error instanceof BodyTooLargeError ? "That is too large to send. Recordings can be up to 5 minutes and files up to 20 MB." : describeError(error) });
    });
    return true;
  }
  return false;
}
