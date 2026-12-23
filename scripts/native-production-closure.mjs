import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

export const codingAgentPackage = '@earendil-works/pi-coding-agent';
export function assertNoCodingAgent(id) {
  // Match bare specifiers, package subpaths, resolved IDs and pnpm store IDs.
  const normalized = id.replaceAll('\\', '/').split(/[?#]/u)[0];
  if (normalized === codingAgentPackage || normalized.startsWith(codingAgentPackage + '/') ||
      /(?:^|\/)@earendil-works(?:\/|\+)pi-coding-agent(?:@|\/|$)/u.test(normalized)) {
    throw new Error('Coding Agent entered a native execution graph: ' + id);
  }
}

/** Rollup module metadata includes external static AND literal dynamic imports, even
 * when no moduleParsed callback is delivered for the external target. */
export function auditNativeModuleClosure(context, roots = [...context.getModuleIds()]) {
  const pending = [...roots], seen = new Set();
  while (pending.length) {
    const id = pending.pop();
    if (!id || seen.has(id)) continue;
    seen.add(id); assertNoCodingAgent(id);
    const info = context.getModuleInfo(id);
    if (!info) throw new Error('Missing native graph metadata: ' + id);
    for (const dependency of [...info.importedIds, ...info.dynamicallyImportedIds]) {
      assertNoCodingAgent(dependency);
      pending.push(dependency);
    }
  }
}
export function nativeProductionGraph() {
  return { name: 'no-coding-agent-production-graph', generateBundle() { auditNativeModuleClosure(this); } };
}

/** Inspect physical bytes, not just the manifest's logical dependency closure.
 * Includes unused packages in hidden stores, nested dependencies, scopes and links.
 * Does not execute dependency code or follow links outside the artifact. */
export function assertNativePackageClosure(root) {
  const base = realpathSync(root), seen = new Set();
  function visit(path) {
    const canonical = realpathSync(path);
    const offset = relative(base, canonical);
    if (offset === '..' || offset.startsWith('..' + sep) || isAbsolute(offset)) {
      throw new Error('Native package link escapes closure: ' + path);
    }
    if (seen.has(canonical)) return;
    seen.add(canonical);
    const stat = lstatSync(canonical);
    if (stat.isDirectory()) {
      for (const entry of readdirSync(canonical)) visit(join(canonical, entry));
    } else if (stat.isFile() && canonical.endsWith(sep + 'package.json')) {
      const manifest = JSON.parse(readFileSync(canonical, 'utf8'));
      if (manifest.name === codingAgentPackage) throw new Error('Physical Coding Agent package in native closure: ' + path);
    }
  }
  visit(base);
  return { visitedPaths: seen.size };
}

/** asar's parser is supplied by the Electron packaging toolchain, not the app. */
export function assertNativeAsarClosure(archive, asar) {
  for (const entry of asar.listPackage(archive)) {
    if (!entry.replaceAll('\\', '/').endsWith('/package.json')) continue;
    const manifest = JSON.parse(asar.extractFile(archive, entry.replace(/^[/\\]+/u, '')).toString('utf8'));
    if (manifest.name === codingAgentPackage) throw new Error('Physical Coding Agent package in Electron archive: ' + entry);
  }
}
