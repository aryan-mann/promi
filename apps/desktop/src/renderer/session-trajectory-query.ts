import { fetchSessionTrajectory, type CoreResponseProfile } from "@promi/client";
import type { CoreConnection, SessionTrajectory, SessionSnapshot } from "@promi/protocol";
import { queryOptions, skipToken, useQuery } from "@tanstack/react-query";

import { markChatBootstrapPhase } from "./chat-open-profiler.js";

/** No command authority or model state enters the preview cache. */
export function previewFromAttachment(
  connection: CoreConnection,
  attachment: { serverId: string; sessionId: string; attachmentId: string },
  snapshot: SessionSnapshot,
): SessionTrajectory | undefined {
  if (connection.serverId !== attachment.serverId || snapshot.id !== attachment.sessionId) return;
  const revision = `${attachment.attachmentId}/${snapshot.revision}`;
  if (revision.length > 128 || snapshot.id.length > 256 || !Number.isInteger(snapshot.updatedAt) || snapshot.updatedAt < 0) return;
  return {
    sessionId: snapshot.id, title: snapshot.name?.slice(0, 120) || "Chat", updatedAt: snapshot.updatedAt,
    revision, items: snapshot.transcript,
  };
}

export function sessionTrajectoryOptions(
  connection: CoreConnection | undefined,
  sessionId: string | undefined,
) {
  return queryOptions({
    queryKey: [
      "core",
      connection?.serverId ?? "pending",
      connection?.httpOrigin ?? "pending",
      "session-trajectory",
      sessionId ?? "pending",
    ] as const,
    // A warm return can paint the recent preview and go directly to authoritative attachment.
    staleTime: 5_000,
    gcTime: 60_000,
    queryFn:
      connection && sessionId
        ? async ({ signal }) => {
            const startedAt = performance.now();
            let responseProfile: CoreResponseProfile | undefined;
            const trajectory = await fetchSessionTrajectory(
              connection,
              sessionId,
              signal,
              (profile) => {
                responseProfile = profile;
              },
            );
            const serverMs = Number(responseProfile?.serverTiming?.match(/trajectory;dur=([0-9.]+)/)?.[1]);
            markChatBootstrapPhase("trajectory", performance.now() - startedAt, {
              items: trajectory.items.length,
              sessionId,
              ...(responseProfile?.bytes === undefined ? {} : { bytes: responseProfile.bytes }),
              ...(responseProfile?.traceId === undefined ? {} : { traceId: responseProfile.traceId }),
              ...(responseProfile?.bodyReadMs === undefined ? {} : { bodyReadMs: responseProfile.bodyReadMs }),
              ...(responseProfile?.validationMs === undefined ? {} : { validationMs: responseProfile.validationMs }),
              ...(Number.isFinite(serverMs) ? { serverMs } : {}),
            });
            return trajectory;
          }
        : skipToken,
  });
}

export function matchingTrajectory(
  trajectory: SessionTrajectory | undefined,
  sessionId: string | undefined,
): SessionTrajectory | undefined {
  return trajectory?.sessionId === sessionId ? trajectory : undefined;
}

export function useSessionTrajectory(
  connection: CoreConnection | undefined,
  sessionId: string | undefined,
) {
  return useQuery(sessionTrajectoryOptions(connection, sessionId));
}
