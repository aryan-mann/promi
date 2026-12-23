// Test-only transparent filesystem observation, not an admission/Owner/codec substitute.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
export function installDefaultAudit(root, record) {
  const restore = [];
  const observe = (operation, arg) => {
    const path = arg instanceof URL ? fileURLToPath(arg) : Buffer.isBuffer(arg) ? arg.toString() : arg;
    if (typeof path !== "string") return;
    const rel = relative(root, path);
    if (rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))) record(operation, rel === "");
  };
  for (const [object, names] of [[fs, ["openSync", "lstatSync", "statSync", "realpathSync", "readFileSync", "readdirSync", "mkdirSync", "writeFileSync", "renameSync", "unlinkSync", "rmdirSync", "rmSync", "chmodSync", "linkSync", "symlinkSync", "existsSync"]],
    [fs.promises, ["open", "lstat", "stat", "realpath", "readFile", "readdir", "mkdir", "writeFile", "rename", "unlink", "rmdir", "rm", "chmod", "link", "symlink"]]]) {
    for (const name of names) {
      const original = object[name];
      const wrapper = function(...args) {
        observe(name, args[0]);
        if (["renameSync", "rename", "linkSync", "link", "symlinkSync", "symlink"].includes(name)) observe(name, args[1]);
        return Reflect.apply(original, this, args);
      };
      Object.assign(wrapper, original);
      if (typeof original.native === "function") wrapper.native = function(...args) {
        observe(name, args[0]); return Reflect.apply(original.native, this, args);
      };
      object[name] = wrapper;
      restore.push(() => { object[name] = original; });
    }
  }
  syncBuiltinESMExports();
  return () => { for (const undo of restore.reverse()) undo(); syncBuiltinESMExports(); };
}
if (process.env.PROMI_TEST_DEFAULT_AUDIT_ROOT && process.env.PROMI_TEST_DEFAULT_AUDIT_FILE) {
  const write = fs.appendFileSync.bind(fs), destination = process.env.PROMI_TEST_DEFAULT_AUDIT_FILE;
  installDefaultAudit(process.env.PROMI_TEST_DEFAULT_AUDIT_ROOT, (operation, rootOnly) =>
    write(destination, (rootOnly && operation === "realpathSync" ? "canonical-root-metadata:" : "profile-io:") + operation + "\n"));
}
