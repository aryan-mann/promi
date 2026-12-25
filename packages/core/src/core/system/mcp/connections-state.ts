import type { McpStatusSnapshot } from "pi-mcp-adapter/types";
import type { NativeConnections } from "./connections.js";
/** Finite public status only. Never serialize definitions, transports, errors or auth plans. */
export function nativeMcpStatus(connections: NativeConnections) {
  const states = connections.snapshot();
  return { version: 1,
    servers: states.map(state => ({ name: state.server, status: state.status, toolCount: state.tools, directToolCount: 0,
      ...(state.status === "failed" && state.failureStage ? { failureStage: state.failureStage } : {}),
      disabled: state.status === "disabled", listenState: state.listenState, resourceCount: state.resources, catalogStale: state.catalogStale })),
    totalTools: states.reduce((n, state) => n + state.tools, 0), totalResources: states.reduce((n, state) => n + state.resources, 0),
    connectedCount: states.filter(state => state.status === "connected").length, disabledCount: states.filter(state => state.status === "disabled").length,
  };
}
