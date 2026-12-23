// Deterministic provider boundary for real-runtime tests; no environment credentials are read.
export { BACKGROUND_CONTEXT as nativeContext } from "@earendil-works/chord/context";
export { createModels } from "@earendil-works/pi-ai/models";
export { fauxProvider, fauxAssistantMessage, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";
export { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
export { obj, str } from "@earendil-works/pi-schema";
