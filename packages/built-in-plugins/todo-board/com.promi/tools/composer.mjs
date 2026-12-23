// Pure completion algorithm; no SDK, storage path, process state or registration.
export function autocomplete(current, findSuggestions) {
  return ((current) => ({
      triggerCharacters: ["@"],
      shouldTriggerFileCompletion: current.shouldTriggerFileCompletion?.bind(current),
      async getSuggestions(lines, line, col, options) {
        const token = /(?:^|\s)(@\S*)$/.exec((lines[line] ?? "").slice(0, col))?.[1];
        const ours = token ? /^@todo(?:#(.*))?$/i.exec(token) : null;
        if (token && ours) {
          try {
            return { prefix: token, items: findSuggestions(ours[1] ?? "") };
          } catch {
            return null;
          }
        }
        const base = await current.getSuggestions(lines, line, col, options);
        // While `@t`…`@tod` is typed, offer `@todo#` above the file matches.
        if (token && token.length >= 2 && "@todo".startsWith(token.toLowerCase())) {
          const hint = { value: "@todo#", label: "@todo#", description: "Reference a Todo board card" };
          if (!base) return { prefix: token, items: [hint] };
          if (base.prefix === token) return { ...base, items: [hint, ...base.items] };
        }
        return base;
      },
      applyCompletion(lines, line, col, item, prefix) {
        if (!item.value.startsWith("@todo#")) return current.applyCompletion(lines, line, col, item, prefix);
        const text = lines[line] ?? "";
        const insert = item.value === "@todo#" || /^\s/.test(text.slice(col)) ? item.value : `${item.value} `;
        const next = [...lines];
        next[line] = text.slice(0, col - prefix.length) + insert + text.slice(col);
        return { lines: next, cursorLine: line, cursorCol: col - prefix.length + insert.length };
      },
    }))(current);
}
