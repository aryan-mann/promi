import { fileHttp } from "@promi/protocol";
import { browseFolders } from "../../filesystem/folder-browser.js";
import type { HttpRouteContext } from "../http-helpers.js";
import { jsonRoute } from "./json.js";

/** The folder picker and global trusted directories. */
export function handleFilesystemRoutes(context: HttpRouteContext): boolean {
  const { service } = context.options;
  const run = jsonRoute(context);
  return run(fileHttp.browse, 400, input => browseFolders(input))
    || run(fileHttp.trust, 400, ({ path, access }) => service.addTrustedDirectory(path, access))
    || run(fileHttp.untrust, 400, ({ path }) => service.removeTrustedDirectory(path));
}
