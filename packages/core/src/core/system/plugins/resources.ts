import { hostCompletions } from "../../chats/host-commands.js";
import { canonical } from "@promi/runtime";
import type { AppCommand, AppCommandCompletion, ComposerAutocomplete, ComposerCompletionRequest, ComposerCompletion, ComposerSuggestionRequest, ComposerSuggestions } from "@promi/protocol";
import { expandNativeResource, nativeResourceCommands, type NativeResourceCatalogues, type NativeResourceSelection } from "../../chats/resource-composer.js";

/** Service-bound data resource facade. Selection is resolved per actual product principal;
 * never expose every root's files to a child just because they share a profile catalogue. */
export function createNativePluginResources(options: {
  catalogues: NativeResourceCatalogues;
  selection(id: string): NativeResourceSelection;
  commands(id: string): readonly AppCommand[];
}) {
  let nextGeneration = 0;
  const versions = new Map<string, { fingerprint: string; generation: number }>();
  const commands = (id: string) => {
    const selection = options.selection(id), owned = options.commands(id);
    return [...owned, ...nativeResourceCommands(options.catalogues, { ...selection, reservedCommands: new Set([...selection.reservedCommands, ...owned.map(c => c.name)]) })];
  };
  function current(id: string) {
    const list = commands(id);
    // Include revisions: same-name content/source changes invalidate old insertion choices.
    const value = canonical({ id, list, skills: options.catalogues.skills.promptSkills(), templates: options.catalogues.templates.snapshot() });
    let version = versions.get(id);
    if (!version || version.fingerprint !== value) {
      version = { fingerprint: value, generation: ++nextGeneration };
      versions.delete(id); versions.set(id, version);
      if (versions.size > 256) { const oldest = versions.keys().next().value; if (oldest !== undefined) versions.delete(oldest); }
    }
    return { list, generation: version.generation };
  }
  function suggestions(id: string, request: ComposerSuggestionRequest): ComposerSuggestions {
    if (!Number.isInteger(request.cursor) || request.cursor < 0 || request.cursor > request.text.length) throw new RangeError("Cursor outside draft");
    const state = current(id), prefix = request.text.slice(0, request.cursor);
    if (!/^\/[^\s]*$/u.test(prefix)) return { items: [], prefix: "", generation: state.generation };
    return { prefix, generation: state.generation, items: state.list.filter(c => c.name.startsWith(prefix.slice(1))).slice(0, 50)
      .map(c => ({ value: `/${c.name}`, label: `/${c.name}`, description: c.description })) };
  }
  return {
    commands,
    completions(id: string, command: string, prefix: string): AppCommandCompletion[] {
      if (!commands(id).some(c => c.name === command)) return [];
      return hostCompletions(command, prefix);
    },
    autocomplete(id: string): ComposerAutocomplete { return { triggerCharacters: ["/"], generation: current(id).generation }; },
    suggestions,
    complete(id: string, request: ComposerCompletionRequest): ComposerCompletion {
      const now = suggestions(id, request);
      if (!now.prefix || now.generation !== request.generation || now.prefix !== request.prefix || !now.items.some(i => canonical(i) === canonical(request.item))) throw new Error("Resource suggestion changed; request fresh suggestions");
      const insertion = `${request.item.value} `;
      return { text: insertion + request.text.slice(request.cursor), cursor: insertion.length };
    },
    expand(id: string, text: string) {
      const selection = options.selection(id);
      return expandNativeResource(text, options.catalogues, { ...selection, reservedCommands: new Set([...selection.reservedCommands, ...options.commands(id).map(c => c.name)]) });
    },
  };
}
export type NativePluginResources = ReturnType<typeof createNativePluginResources>;
