import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const publicDocs = [
  "README.md", "CONTRIBUTING.md", "SECURITY.md", "AGENTS.md",
  "docs/public-release.md", "docs/platforms.md", "docs/dependency-security.md",
  "docs/open-source-checklist.md", "docs/development/verification.md", "docs/development/release-verification.md",
];

/** Check inline relative link paths in the public entry guides, not anchors or web availability. */
export function checkPublicDocs(root, documents = publicDocs) {
  const canonicalRoot = realpathSync(root);
  const failures = [];
  for (const document of documents) {
    const path = resolve(canonicalRoot, document);
    const source = readFileSync(path, "utf8").replace(/```[^]*?```/g, "");
    for (const match of source.matchAll(/\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
      const link = match[1];
      if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(link)) continue;
      try {
        const target = decodeURIComponent(link.split("#")[0]);
        if (isAbsolute(target)) throw new Error("absolute local path");
        const destination = resolve(dirname(path), target);
        const offset = relative(canonicalRoot, existsSync(destination) ? realpathSync(destination) : destination);
        if (offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset)) throw new Error("outside repository");
        if (!existsSync(destination)) throw new Error("missing target");
      } catch (error) {
        failures.push({ document, link, reason: error.message });
      }
    }
  }
  return failures;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const failures = checkPublicDocs(resolve(import.meta.dirname, ".."));
  if (failures.length) {
    console.error(JSON.stringify(failures, null, 2));
    process.exitCode = 1;
  } else console.log(`Public documentation paths pass (${publicDocs.length} guides; anchors/external links not checked).`);
}
