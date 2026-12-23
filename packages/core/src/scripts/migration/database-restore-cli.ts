/**
 * `promi backups`, `promi restore-backup <name>` and `promi prune-backups [--keep N]`: list, restore and
 * prune the profile database copies Promi makes before schema upgrades (and before a restore).
 * Restoring and pruning run with Promi stopped.
 */
import { createAppPaths } from "@promi/config";

import { DEFAULT_KEPT_BACKUPS, listDatabaseBackups, pruneDatabaseBackups, restoreDatabaseBackup } from "./database-restore.js";

const [command, ...rest] = process.argv.slice(2);
try {
  const paths = createAppPaths();
  if (command === "list" && rest.length === 0) {
    const backups = listDatabaseBackups(paths);
    if (backups.length === 0) {
      process.stdout.write(`No database backups in ${paths.databaseBackupDir}.\n`);
    } else {
      process.stdout.write(`Database backups in ${paths.databaseBackupDir}, newest first:\n`);
      for (const backup of backups) {
        const size = `${(backup.bytes / 1024 / 1024).toFixed(1)} MB`;
        process.stdout.write(`  ${backup.name}  (database version ${String(backup.version)}, ${backup.modifiedAt}, ${size})\n`);
      }
    }
  } else if (command === "restore" && rest.length === 1 && rest[0]) {
    const result = restoreDatabaseBackup(paths, rest[0]);
    process.stdout.write(`Restored ${result.restored.name} as ${paths.databaseFile}.\n`);
    if (result.previous) process.stdout.write(`The database it replaced was saved as ${result.previous}.\n`);
    process.stdout.write(
      "Chat transcript files were not changed, but chats created after this backup are not in the restored chat list.\n" +
      "Promi upgrades the restored database the next time it starts.\n",
    );
  } else if (command === "prune" && rest.length <= 1) {
    const keep = rest[0] === undefined ? DEFAULT_KEPT_BACKUPS : Number(rest[0]);
    const result = pruneDatabaseBackups(paths, keep);
    for (const backup of result.removed) process.stdout.write(`Removed ${backup.name}\n`);
    const freed = `${(result.freedBytes / 1024 / 1024).toFixed(1)} MB`;
    process.stdout.write(
      result.removed.length === 0
        ? `Nothing to remove; ${String(result.kept.length)} backups kept.\n`
        : `Removed ${String(result.removed.length)} older backups (${freed}); kept the newest ${String(result.kept.length)}.\n`,
    );
  } else {
    throw new Error("Usage: database-restore list | restore <backup name> | prune [keep]");
  }
} catch (error) {
  process.stderr.write(`promi: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
