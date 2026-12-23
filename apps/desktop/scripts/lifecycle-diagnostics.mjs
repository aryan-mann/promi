const linesLimit = 60;
const lineLimit = 1024;
const compiler = /error TS\d+|\bTS\d+:|SyntaxError:|Transform failed|Could not resolve|Module not found|RollupError:|\[ERROR\]|\bERROR:|✘.*ERROR/i;

export function lifecycleLog(key, initial = []) {
  const secrets = new Set([key, ...Object.entries(process.env)
    .filter(([name, value]) => /token|secret|password|credential|api.?key|auth|cookie|private.?key/i.test(name) && value?.length >= 4)
    .map(([, value]) => value)]);
  const lines = [];
  const streams = new Map();
  let firstCompilerLine;
  function sanitize(text) {
    let safe = String(text).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x1f\x7f]/g, " ");
    if (/promi-core-ready|-----BEGIN .*PRIVATE KEY-----/.test(safe)) return "[redacted]";
    for (const secret of secrets) safe = safe.replaceAll(secret, "[redacted]");
    return safe
      .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1[redacted]@")
      .replace(/([?&][\w%-]+=)[^&\s'"]+/g, "$1[redacted]")
      .replace(/\b(?:Authorization|Proxy-Authorization|Cookie|Set-Cookie)\s*:\s*.*$/i, "[redacted]")
      .replace(/\b(?:Bearer|Basic)\s+[\w./+~=-]+/gi, "[redacted]")
      .replace(/(["']?[\w-]*(?:token|secret|password|credential|api[_-]?key|authorization|cookie)[\w-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|\S+)/gi, "$1[redacted]")
      .replace(/\b(?:gh[pousr]_|github_pat_|xox[baprs]-|sk-)[\w-]+/g, "[redacted]")
      .replace(/\b[A-Za-z0-9+/_=-]{32,}\b/g, "[redacted]")
      .trim().slice(0, lineLimit);
  }
  function push(line) {
    // Drop rather than split pathological lines, which could split a credential.
    const safe = line.length > 8192 ? "[oversized diagnostic omitted]" : sanitize(line);
    if (!safe) return;
    if (!firstCompilerLine && compiler.test(safe)) firstCompilerLine = safe;
    lines.push(safe);
    if (lines.length > linesLimit) lines.shift();
  }
  for (const line of initial) push(line);
  return {
    sanitize, push,
    secret(value) { if (value) secrets.add(value); },
    write(chunk, stream = "build") {
      const saved = streams.get(stream) ?? "";
      const parts = (saved + String(chunk)).split("\n");
      const tail = parts.pop() ?? "";
      for (const line of parts) push(line);
      streams.set(stream, tail.length > 8192 ? " ".repeat(8193) : tail);
    },
    finish() { for (const tail of streams.values()) push(tail); streams.clear(); },
    tail: () => lines.map(sanitize),
    firstCompilerLine: () => firstCompilerLine,
  };
}
