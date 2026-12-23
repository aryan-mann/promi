import { defineExtension, section, type NativePluginFactory } from "@promi/runtime/plugins";
const factory: NativePluginFactory = host => defineExtension({
  name: `plugin.${host.source.plugin}`,
  sections: [section(`${host.info.sectionPrefix}time_awareness`, () => "## Time Awareness\nSeparate timing context may show local time, a new local day, a timezone change or elapsed time for recent dialogue. It is not dialogue; do not echo or quote its formatting in replies. Assistant times describe completion when measured. Local time is not location; elapsed time is independent of timezone. Use a long gap as a clue, not a rule.")],
});
export default factory;
