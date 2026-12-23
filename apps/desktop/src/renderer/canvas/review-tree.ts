import type { ReviewComparisonFile } from "@promi/protocol";

import { createReviewFileFilter } from "./review-file-filter.js";

export interface ReviewTreeDirectory {
  name: string;
  path: string;
  directories: ReviewTreeDirectory[];
  files: Array<{ name: string; file: ReviewComparisonFile; parentPath?: string }>;
}

export function buildReviewTree(files: readonly ReviewComparisonFile[], search: string) {
  const filter = createReviewFileFilter(search);
  const matches = files.filter((file) => filter.matches(file.path));
  const root = search.trim() ? flatResults(matches) : sharedDirectory(matches);
  return { root, matches, total: files.length, filterError: filter.error };
}

function flatResults(matches: readonly ReviewComparisonFile[]): ReviewTreeDirectory {
  return {
    name: "",
    path: "",
    directories: [],
    files: matches.map((file) => {
      const slash = file.path.lastIndexOf("/");
      const name = file.path.slice(slash + 1);
      const parentPath = slash < 0 ? "." : file.path.slice(0, slash);
      return { file, name, parentPath };
    }),
  };
}

function sharedDirectory(files: readonly ReviewComparisonFile[]): ReviewTreeDirectory {
  const common = files[0]?.path.split("/").slice(0, -1) ?? [];
  for (const file of files) {
    if (!common.length) break;
    const parts = file.path.split("/");
    let i = 0;
    while (i < common.length && i < parts.length - 1 && common[i] === parts[i]) i++;
    common.length = i;
  }

  interface MutableDirectory {
    name: string;
    path: string;
    directories: Map<string, MutableDirectory>;
    files: Array<{ name: string; file: ReviewComparisonFile }>;
  }
  const root: MutableDirectory = {
    name: common.at(-1) ?? "", path: common.join("/"), directories: new Map(), files: [],
  };
  for (const file of files) {
    const parts = file.path.split("/").slice(common.length);
    const name = parts.pop() ?? file.path;
    let current = root;
    for (const part of parts) {
      const path = current.path ? `${current.path}/${part}` : part;
      let child = current.directories.get(part);
      if (!child) {
        child = { name: part, path, directories: new Map(), files: [] };
        current.directories.set(part, child);
      }
      current = child;
    }
    current.files.push({ name, file });
  }
  const freeze = (directory: MutableDirectory): ReviewTreeDirectory => ({
    name: directory.name,
    path: directory.path,
    directories: [...directory.directories.values()]
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(freeze),
    files: [...directory.files].sort((left, right) => left.name.localeCompare(right.name)),
  });
  return freeze(root);
}
