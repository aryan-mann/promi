/** Each unsaved editor owns one registration; leaving one must not clear another's draft. */
export function createSettingsDraftRegistry() {
  const drafts = new Set<object>();
  return {
    hasUnsavedChanges: () => drafts.size > 0,
    register() {
      const token = {};
      drafts.add(token);
      return () => { drafts.delete(token); };
    },
  };
}
