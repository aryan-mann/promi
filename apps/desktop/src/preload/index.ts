import { contextBridge, ipcRenderer } from "electron";

import {
  CORE_CONNECTION_CHANNEL,
  coreConnectionSchema,
  type CoreConnection,
} from "@promi/protocol";

/**
 * Electron exposes one capability: where the standalone core is listening.
 *
 * Every chat operation goes directly through ChatClient, so adding a future web
 * client does not require recreating an Electron IPC API.
 */
const api = {
  async coreConnection(password?: string): Promise<CoreConnection> {
    return coreConnectionSchema.parse(await ipcRenderer.invoke(CORE_CONNECTION_CHANNEL, password));
  },
};

export type PromiApi = typeof api;

contextBridge.exposeInMainWorld("promi", api);
