import type { CoreConnection } from "@promi/protocol";
import { describe, expect, it } from "vitest";

import {
  fileContentOptions,
  fileListOptions,
  sessionFilesKey,
} from "./file-queries.js";

const connection: CoreConnection = {
  httpOrigin: "http://127.0.0.1:34567",
  serverId: "00000000-0000-4000-8000-000000000001",
  webSocketUrl: "ws://127.0.0.1:34567/pi",
  token: "test-token-that-is-deliberately-long-enough",
};

describe("canvas file query keys", () => {
  it("does not reuse file snapshots from an earlier core process at the same origin", () => {
    const restarted = {
      ...connection,
      serverId: "00000000-0000-4000-8000-000000000002",
    };

    expect(fileContentOptions(restarted, "chat-1", "/workspace/notes.md").queryKey)
      .not.toEqual(fileContentOptions(connection, "chat-1", "/workspace/notes.md").queryKey);
    expect(fileListOptions(restarted, "chat-1", "/workspace").queryKey)
      .not.toEqual(fileListOptions(connection, "chat-1", "/workspace").queryKey);
  });

  it("uses the same process-scoped prefix for file invalidation", () => {
    const prefix = sessionFilesKey(connection, "chat-1");
    const contentKey = fileContentOptions(connection, "chat-1", "/workspace/notes.md").queryKey;
    const listKey = fileListOptions(connection, "chat-1", "/workspace").queryKey;

    expect(contentKey.slice(0, prefix.length)).toEqual(prefix);
    expect(listKey.slice(0, prefix.length)).toEqual(prefix);
  });
});
