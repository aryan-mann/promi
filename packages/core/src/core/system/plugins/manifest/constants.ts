export const AGENT_PLUGIN_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
/** Promi's Agent Plugins namespace: `extensions["com.promi"]` and the top-level `com.promi/` folder. */
export const PROMI_NAMESPACE = "com.promi";
/** Every file a plugin gives Promi lives under its namespace folder. */
export const PROMI_FILE_PREFIX = `./${PROMI_NAMESPACE}/`;
/** The optional collection file at a collection's root; it only names the collection. */
export const PROMI_COLLECTION_FILE = `${PROMI_NAMESPACE}/collection.json`;
/** The Settings category of a plugin that does not choose one. */
export const DEFAULT_PLUGIN_CATEGORY = "Other";
/** The Settings source of a plugin placed directly in a plugin root rather than in a collection. */
export const STANDALONE_PLUGIN_SOURCE = "Other plugins";

export const MAX_CONTRIBUTIONS = 20;
export const MAX_CONTRIBUTION_ENTRY_BYTES = 1024 * 1024;
