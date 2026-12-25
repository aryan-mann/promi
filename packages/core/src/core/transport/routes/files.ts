import {
  fileHttp as file,
  MAX_CANVAS_TABLE_FILE_BYTES,
  MAX_HTML_PREVIEW_BYTES,
  canvasFileReadRequestSchema,
  htmlPreviewCapabilitySchema,
  htmlPreviewCreateSchema,
} from "@promi/protocol";
import { describeError, download, image, json, readJsonBody, type HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

// JSON escaping can grow text sixfold. One patch can still replace the whole file.
const SAVE_BYTES = 6 * MAX_CANVAS_TABLE_FILE_BYTES + 16 * 1024;

/** Canvas files, HTML preview capabilities, and per-chat trusted directories. */
export function handleFileRoutes(context: HttpRouteContext): boolean {
  const { request, response, url, options } = context;
  const { service } = options;
  const run = jsonRoute(context);
  if (run(file.list, 400, ({ path, offset }, id) => service.listSessionFiles(id, path, offset))
    || run(file.read, 400, ({ path }, id) => service.readSessionFile(id, path))
    || run(file.resolve, 400, ({ path }, id) => service.resolveSessionFile(id, path))
    || run(file.rename, 409, ({ path, name }, id) => service.renameSessionFile(id, path, name))
    || run(file.delete, 409, ({ path }, id) => service.deleteSessionFile(id, path))
    || run(file.write, 400, ({ path, content, revision }, id) =>
      service.writeSessionFile(id, path, content, revision), SAVE_BYTES)
    || run(file.patch, 400, ({ path, edits, revision, length }, id) =>
      service.patchSessionFile(id, path, edits, revision, length), SAVE_BYTES)) return true;

  const fileDownloadMatch = /^\/app\/sessions\/([^/]+)\/files\/download$/.exec(
    url?.pathname ?? "",
  );
  if (request.method === "POST" && fileDownloadMatch?.[1]) {
    void readJsonBody(request)
      .then((value) => {
        const input = canvasFileReadRequestSchema.parse(value);
        const id = decodeURIComponent(fileDownloadMatch[1] as string);
        const file = options.service.resolveSessionFile(id, input.path);
        if (file.kind !== "file" || file.size === undefined) throw new Error("Path is not a file");
        download(response, { name: file.name, path: file.path, size: file.size });
      })
      .catch((error) => json(response, 400, { error: describeError(error) }));
    return true;
  }
  const fileImageMatch = /^\/app\/sessions\/([^/]+)\/files\/image$/.exec(
    url?.pathname ?? "",
  );
  if (request.method === "POST" && fileImageMatch?.[1]) {
    void readJsonBody(request)
      .then((value) => {
        const input = canvasFileReadRequestSchema.parse(value);
        const id = decodeURIComponent(fileImageMatch[1] as string);
        image(response, options.service.resolveSessionFileImage(id, input.path));
      })
      .catch((error) => json(response, 400, { error: describeError(error) }));
    return true;
  }
  const htmlPreviewCreateMatch = /^\/app\/sessions\/([^/]+)\/html-previews$/.exec(
    url?.pathname ?? "",
  );
  if (request.method === "POST" && htmlPreviewCreateMatch?.[1]) {
    void readJsonBody(request, 6 * MAX_HTML_PREVIEW_BYTES + 16 * 1024)
      .then((value) => {
        const input = htmlPreviewCreateSchema.parse(value);
        const id = decodeURIComponent(htmlPreviewCreateMatch[1] as string);
        json(
          response,
          201,
          htmlPreviewCapabilitySchema.parse(context.htmlPreviews.create(id, input.html)),
        );
      })
      .catch((error) => json(response, 400, { error: describeError(error) }));
    return true;
  }
  return run(file.chatTrust, 400, (mutation, id) => service.modifyChatTrustedDirectories(id, mutation));
}
