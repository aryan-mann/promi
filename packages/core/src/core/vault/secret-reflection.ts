/** Ordinary direct, URL, base64 and JSON reflections only; not arbitrary DLP. */
export function reflected(text: string, value: string): boolean {
  const formEncoded = new URLSearchParams([["k", value]]).toString().slice(2);
  const variants = [...new Set([value, encodeURIComponent(value), formEncoded, Buffer.from(value).toString("base64")])];
  const contains = (input: string) => variants.some(needle => needle.length > 0 && input.includes(needle));
  if (contains(text)) return true;
  try { if (contains(decodeURIComponent(text))) return true; } catch { /* not URL-encoded text */ }
  const queue: { value: unknown; depth: number }[] = [];
  try { queue.push({ value: JSON.parse(text), depth: 0 }); } catch { return false; }
  let count = 0;
  while (queue.length) {
    const next = queue.pop();
    if (!next || ++count > 20_000 || next.depth > 32) return true;
    if (typeof next.value === "string") {
      if (contains(next.value)) return true;
      try { queue.push({ value: JSON.parse(next.value), depth: next.depth + 1 }); } catch { /* ordinary string */ }
    } else if (Array.isArray(next.value)) {
      for (const item of next.value) queue.push({ value: item, depth: next.depth + 1 });
    } else if (next.value && typeof next.value === "object") {
      for (const [key, item] of Object.entries(next.value)) {
        if (contains(key)) return true;
        queue.push({ value: item, depth: next.depth + 1 });
      }
    }
  }
  return false;
}
