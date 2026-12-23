/** A plugin whose code nobody has approved yet. Settings shows it as off; turning it on there approves it. */
export const AWAITING_CODE_APPROVAL = "Native code activation requires approval: turn this plugin on to allow its code";
/** Before the first load at startup. */
export const STARTING_PLUGIN_CODE = "Native code loads once Promi finishes starting";

/** Only emitted after the replacement was refused and the remaining graph rebound. */
export class RejectedLocalPluginCopy extends Error {}
/** This attempt never acquired the mutation reservation. */
export class PluginMutationBusy extends Error {}
