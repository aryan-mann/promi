import { openPrivateNativeDatabase } from "./private-sqlite-storage";
export { openPrivateSqliteDatabase, prepareSqliteFile, vacuumPrivateSqliteBackup } from "./sqlite-file";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { acquireProfileLock } from "./profile-lock";
import { PromiRuntime, type RuntimeOptions } from "./runtime";
export { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
/** Actual SDK storage API for isolated native contracts; application startup uses openPromiRuntime. */
export { openNodeSqliteStorage } from "./private-sqlite-storage";

/** Host passes paths from AppPaths. A single profile claim precedes any SQLite open. */
export async function openPromiRuntime(
  paths: { databaseFile: string; lockDirectory: string },
  options: RuntimeOptions,
) {
  const lock = acquireProfileLock(paths.lockDirectory);
  let database: Awaited<ReturnType<typeof openPrivateNativeDatabase>> | undefined;
  try {
    database = await openPrivateNativeDatabase(paths.databaseFile);
    const storage = await SqliteStorage.open(database);
    const runtime = await PromiRuntime.open(storage, options);
    const closed = runtime.engine.closed.finally(() => lock.release());
    // Ensure spontaneous runtime failure also releases ownership; await close for explicit settlement.
    void closed.catch(() => undefined);
    return { runtime, async close() { await runtime.close(); await closed; } };
  } catch (error) {
    await database?.close().catch(() => undefined);
    lock.release();
    throw error;
  }
}
