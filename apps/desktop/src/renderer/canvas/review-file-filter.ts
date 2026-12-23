import { Minimatch } from "minimatch";

const GLOB_OPTIONS = {
  dot: true,
  matchBase: true,
  magicalBraces: true,
  nocomment: true,
  nonegate: true,
} as const;

export interface ReviewFileFilter {
  matches(path: string): boolean;
  error?: string;
}

/** Compile comma-separated include/exclude globs for Git paths. */
export function createReviewFileFilter(source: string): ReviewFileFilter {
  const tokens = source.split(",").map((token) => token.trim()).filter(Boolean);
  const includePatterns: Minimatch[] = [];
  const excludePatterns: Minimatch[] = [];

  try {
    for (const token of tokens) {
      const excluded = token.startsWith("!");
      const pattern = excluded ? token.slice(1).trim() : token;
      if (!pattern) return { matches: () => true, error: "Add a pattern after !" };
      const compiled = new Minimatch(pattern, GLOB_OPTIONS);
      // Single plain searches match anywhere in the path. Preserve explicit
      // globs, escaped literals and comma-separated include/exclude lists.
      if (tokens.length === 1 && !excluded && !compiled.hasMagic() && !pattern.includes("\\")) {
        const needle = pattern.toLowerCase();
        return { matches: (path) => path.toLowerCase().includes(needle) };
      }
      (excluded ? excludePatterns : includePatterns).push(compiled);
    }
  } catch (error) {
    return {
      matches: () => true,
      error: error instanceof Error ? error.message : "Invalid file glob",
    };
  }

  return {
    matches: (path) => {
      const included = includePatterns.length === 0
        || includePatterns.some((pattern) => pattern.match(path));
      return included && !excludePatterns.some((pattern) => pattern.match(path));
    },
  };
}
