import { defineExtension, registerNativePluginChannels } from "@promi/runtime/plugins";

const hello = new TextEncoder().encode("Connected to the plugin.");

export default host => {
  registerNativePluginChannels(host, [
    { name: "echo", async open({ messages, send, signal, args }) {
      const once = args === true;
      if (args !== null && !once) throw new Error("Echo takes no arguments except one-shot mode");
      for await (const bytes of messages) {
        signal.throwIfAborted();
        await send(bytes);
        if (once) return;
      }
    } },
    { name: "welcome", async open({ send, args }) {
      if (args !== null) throw new Error("Welcome takes no arguments");
      await send(hello);
    } },
  ]);
  return defineExtension({ name: "plugin.canvas-channels-demo" });
};
