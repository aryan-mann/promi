import {
  PROMI_APP_CONTRACT_VERSION,
  computerCallSchema, computerCommandResultSchema, computerOpenSchema, computerOpenedSchema,
  computerProvidersSchema, computerSessionsSchema, computerStopSchema, computerTargetRequestSchema, computerTargetsSchema,
  type CoreConnection, type ComputerCommand, type ComputerOpen,
} from "@promi/protocol";
import { coreFetch } from "./index.js";

/** Source/viewer secrets travel in headers/body only; no retry of possibly delivered input. */
async function requestComputer(connection: CoreConnection, path: string, body?: object, signal?: AbortSignal): Promise<unknown> {
  const url = new URL(path, connection.httpOrigin);
  url.searchParams.set("computerProtocol", "1");
  url.searchParams.set("contract", String(PROMI_APP_CONTRACT_VERSION));
  const response = await coreFetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${connection.token}`, "Content-Type": "application/json" },
    cache: "no-store", ...(signal ? { signal } : {}), ...(body ? { body: JSON.stringify(body) } : {}),
  }, 120_000);
  if (!response.ok) throw new Error(response.status === 409 ? "This computer is busy. Give back control and try again." : "Computer access ended or was not approved. Connect again to continue.");
  return response.json();
}
const base = (chatId: string) => `/app/sessions/${encodeURIComponent(chatId)}/computers`;
export async function listComputerProviders(connection: CoreConnection, signal?: AbortSignal) {
  return computerProvidersSchema.parse(await requestComputer(connection, "/app/plugins/computer-providers", undefined, signal)).providers;
}
export async function listComputerSessions(connection: CoreConnection, chatId: string, signal?: AbortSignal) {
  return computerSessionsSchema.parse(await requestComputer(connection, base(chatId), undefined, signal)).sessions;
}
export async function listComputerTargets(connection: CoreConnection, chatId: string, plugin: string, provider: string, signal?: AbortSignal) {
  const input = computerTargetRequestSchema.parse({ plugin, provider });
  return computerTargetsSchema.parse(await requestComputer(connection, `${base(chatId)}/targets`, input, signal)).targets;
}
export async function openComputer(connection: CoreConnection, chatId: string, input: ComputerOpen, signal?: AbortSignal) {
  return computerOpenedSchema.parse(await requestComputer(connection, `${base(chatId)}/open`, computerOpenSchema.parse(input), signal));
}
export async function callComputer(connection: CoreConnection, chatId: string, id: string, accessToken: string, command: ComputerCommand, signal?: AbortSignal) {
  computerStopSchema.parse({ sessionId: id });
  return computerCommandResultSchema.parse(await requestComputer(connection, `${base(chatId)}/${encodeURIComponent(id)}/call`, computerCallSchema.parse({ accessToken, command }), signal));
}
/** Human safety stop does not need a controller's secret and also works for agent-owned access. */
export async function stopComputer(connection: CoreConnection, chatId: string, id: string, signal?: AbortSignal) {
  await requestComputer(connection, `${base(chatId)}/stop`, computerStopSchema.parse({ sessionId: id }), signal);
}
