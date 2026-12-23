/**
 * Profile files written by a newer Promi must not be read as "unknown, use defaults": the next
 * save would overwrite the newer data. Refuse them clearly instead, like the SQLite stores do.
 */
export class ProfileTooNewError extends Error {
  constructor(
    readonly file: string,
    readonly version: number,
    readonly supported: number,
  ) {
    super(
      `${file} was written by a newer Promi (format version ${String(version)}; this Promi reads up to ${String(supported)}). ` +
        "Update Promi to use this profile. The file was left unchanged.",
    );
    this.name = "ProfileTooNewError";
  }
}

/** Throw {@link ProfileTooNewError} when a parsed store document declares a newer `version`. */
export function refuseNewerStore(document: unknown, supported: number, file: string): void {
  if (typeof document !== "object" || document === null || !("version" in document)) return;
  const { version } = document;
  if (typeof version === "number" && Number.isInteger(version) && version > supported) {
    throw new ProfileTooNewError(file, version, supported);
  }
}
