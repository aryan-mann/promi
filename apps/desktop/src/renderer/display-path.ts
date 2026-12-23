const MAX_DISPLAY_PATH_LENGTH = 30;

/** Collapse a user-home root to `~` without shortening the rest: for places with room for the whole path. */
export function homePath(path: string): string {
  return path.trim().replaceAll("\\", "/")
    .replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, "~")
    .replace(/^[A-Za-z]:\/Users\/[^/]+(?=\/|$)/i, "~");
}

/** Collapse a user-home root and bound a filesystem path for compact UI copy. */
export function displayPath(path: string): string {
  const rooted = homePath(path);
  if (rooted.length <= MAX_DISPLAY_PATH_LENGTH) return rooted;
  return `...${rooted.slice(-(MAX_DISPLAY_PATH_LENGTH - 3))}`;
}
