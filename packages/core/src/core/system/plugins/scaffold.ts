import { constants, closeSync, lstatSync, mkdirSync, openSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Host capability, NEVER deserialized from tool args. Parent resolves the actual caller's
 * current source-chat write trust. No callback/default based on a supplied boolean. */
export interface NativeScaffoldAuthority {
  readonly directory: string;
  readonly readOnlyRoots: readonly string[];
  assertWrite(path: string): void;
}
export interface NativeScaffoldInput { name: string; displayName?: string; description?: string }
function within(root: string, path: string): boolean {
  const r = relative(resolve(root), path); return r === "" || (r !== ".." && !r.startsWith(`..${sep}`) && !isAbsolute(r));
}
function assertAncestors(path: string): void {
  let current = path;
  for (;;) {
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) throw new Error("Scaffold ancestor must be a symlink-free directory");
    const parent = dirname(current); if (parent === current) return; current = parent;
  }
}
function line(value: string | undefined, fallback: string): string {
  return value?.replace(/\s+/gu, " ").trim().slice(0, 200) || fallback;
}
/** Native contract 1 only. Does not install dependencies, run Git, prepare, import or activate. */
export function scaffoldNativePlugin(input: NativeScaffoldInput, authority: NativeScaffoldAuthority) {
  if (input.name.length > 48 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(input.name)) throw new Error("Use a lowercase plugin name of at most 48 letters/digits joined by single hyphens");
  if (!isAbsolute(authority.directory) || resolve(authority.directory) !== authority.directory) throw new Error("Host must resolve scaffold directory");
  const directory = authority.directory, name = input.name, tool = `${name.replaceAll("-", "_")}_hello`;
  const check = (path: string) => {
    if (!within(directory, path) || authority.readOnlyRoots.some(root => within(root, path))) throw new Error("Scaffold destination is read-only");
    authority.assertWrite(path); assertAncestors(dirname(path));
  };
  check(directory); assertAncestors(directory);
  const existing = lstatSync(directory, { throwIfNoEntry: false });
  if (existing && readdirSync(directory).length) throw new Error("Scaffold directory must be new or empty");
  const displayName = line(input.displayName, name), description = line(input.description, `A ${displayName} plugin for Promi.`);
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const files: ReadonlyArray<readonly [string, string]> = [
    ["plugin.json", json({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, version: "0.1.0", description,
      extensions: { "com.promi": { displayName, defaultEnabled: true, native: { contract: 1, entry: "./com.promi/entry.mjs" },
        tools: { direct: [tool] }, configuration: { schema: { type: "object", properties: {
          greeting: { type: "string", title: "Greeting", description: "Greeting used by the hello tool.", default: "Hello", minLength: 1, maxLength: 40 },
        }, required: [], additionalProperties: false } } } } })],
    ["com.promi/entry.mjs", `// Host-pinned native SDK cohort; no node_modules installation in the source folder.\nimport { defineExtension, defineTool } from ${JSON.stringify(import.meta.resolve("@promi/runtime/plugins"))};\nimport { schema } from ${JSON.stringify(import.meta.resolve("@promi/runtime/native"))};
export default host => defineExtension({
  name: ${JSON.stringify(`plugin.${name}`)},
  tools: [defineTool({
    name: ${JSON.stringify(tool)}, description: "Greet someone using the plugin settings.", replay: "safe",
    parameters: schema.obj({ name: schema.str() }),
    async execute(input) {
      const text = String(host.settings().greeting) + ", " + input.name + "!";
      return { output: [{ type: "text", text }], structuredOutput: { text } };
    }
  })]
});
`],
    ["README.md", `# ${displayName}\n\nNative Promi contract 1. No install or build step.\nEdit, prepare a new immutable copy, then explicitly approve activation.\nSettings are read through host.settings(); no profile files or secrets are read.\n`],
  ];
  function ensureDirectory(path: string): void {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat) { assertAncestors(path); return; }
    const parent = dirname(path);
    // Ancestors outside the destination may exist, but are never created by this operation.
    if (!within(directory, parent)) throw new Error("Scaffold parent must already exist");
    ensureDirectory(parent); check(path); mkdirSync(path); assertAncestors(path);
  }
  if (!existing) { check(directory); mkdirSync(directory); }
  for (const [file, contents] of files) {
    const path = join(directory, file); ensureDirectory(dirname(path)); check(path);
    // O_EXCL refuses any existing leaf, including dangling links. O_NOFOLLOW is additional
    // defense; ancestor checks run on EVERY write, not just the initial request.
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, contents); } finally { closeSync(fd); }
  }
  return { directory, plugin: name, tool, files: files.map(([file]) => file), activated: false as const };
}
