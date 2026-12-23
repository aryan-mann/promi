import { NodeSqliteDatabase, type NodeSqliteStorageOptions } from "@earendil-works/pi-durable/storage/sqlite/node";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { openPrivateSqliteDatabase } from "./sqlite-file";

/** Real SDK driver, constructed before its mutating configuration (the SDK opener runs PRAGMAs). */
export async function openPrivateNativeDatabase(path: string, options: NodeSqliteStorageOptions = {}) {
  const checkpoint = options.walAutoCheckpointPages ?? 1000;
  if (!Number.isSafeInteger(checkpoint) || checkpoint < 0) throw new Error("Invalid SQLite checkpoint setting");
  const raw = openPrivateSqliteDatabase(path, { timeout: options.busyTimeoutMs });
  const database = new NodeSqliteDatabase(raw);
  try {
    await database.exec("PRAGMA journal_mode = WAL");
    await database.exec("PRAGMA synchronous = FULL");
    await database.exec(`PRAGMA wal_autocheckpoint = ${checkpoint}`);
    return database;
  } catch (error) {
    // Adapter.close checkpoints; avoid that extra mutation on configuration failure.
    raw.close();
    throw error;
  }
}

/** File-backed isolated contracts use the same guarded opener as production. */
export async function openNodeSqliteStorage(path: string, options: NodeSqliteStorageOptions = {}) {
  const database = await openPrivateNativeDatabase(path, options);
  try { return await SqliteStorage.open(database, { prefix: options.prefix }); }
  catch (error) { await database.close().catch(() => undefined); throw error; }
}
