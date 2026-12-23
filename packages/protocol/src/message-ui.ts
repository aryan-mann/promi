import { z } from "zod";

export const MESSAGE_UI_VERSION = 1;
export const MESSAGE_UI_TITLE_MAX_LENGTH = 120;
export const MESSAGE_UI_LIMITS = { bytes: 200_000, nodes: 1_000, depth: 24, attributes: 32, value: 10_000, propsBytes: 32_000, registryBytes: 1_000_000, guideBytes: 64_000, answerBytes: 48_000 } as const;
const identifier = z.string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_.-]*$/u);
export const messageUiPropSchema = z.object({
  type: z.enum(["string", "number", "boolean"]),
  description: z.string().max(500).optional(),
  enum: z.array(z.union([z.string().max(1_000), z.number().finite(), z.boolean()])).min(1).max(50).optional(),
  default: z.union([z.string().max(10_000), z.number().finite(), z.boolean()]).optional(),
  maxLength: z.number().int().min(1).max(10_000).optional(),
  minimum: z.number().finite().optional(),
  maximum: z.number().finite().optional(),
}).strict();
export const messageUiPropsSchema = z.object({
  type: z.literal("object"),
  properties: z.record(identifier, messageUiPropSchema).refine((value) => Object.keys(value).length <= 32, "Too many props"),
  required: z.array(identifier).max(32).default([]),
  additionalProperties: z.literal(false),
}).strict().superRefine((value, ctx) => {
  if (new TextEncoder().encode(JSON.stringify(value)).length > MESSAGE_UI_LIMITS.propsBytes) ctx.addIssue({ code: "custom", message: "Props schema byte limit exceeded" });
  if (new Set(value.required).size !== value.required.length || value.required.some((name) => !Object.hasOwn(value.properties, name))) {
    ctx.addIssue({ code: "custom", message: "Required props must be unique declared properties" });
  }
  for (const [name, prop] of Object.entries(value.properties)) {
    const scalarMatches = (item: string | number | boolean) => typeof item === prop.type;
    if (prop.enum?.some((item) => !scalarMatches(item)) || (prop.default !== undefined && (!scalarMatches(prop.default) || (prop.enum && !prop.enum.includes(prop.default))))) {
      ctx.addIssue({ code: "custom", message: `Invalid enum/default type for ${name}` });
    }
    if ((prop.maxLength !== undefined && prop.type !== "string") || ((prop.minimum !== undefined || prop.maximum !== undefined) && prop.type !== "number") || (prop.minimum !== undefined && prop.maximum !== undefined && prop.minimum > prop.maximum)) {
      ctx.addIssue({ code: "custom", message: `Invalid bounds for ${name}` });
    }
    if (typeof prop.default === "string" && prop.default.length > (prop.maxLength ?? MESSAGE_UI_LIMITS.value)) ctx.addIssue({ code: "custom", message: `Default too long for ${name}` });
    if (typeof prop.default === "number" && (prop.default < (prop.minimum ?? -Infinity) || prop.default > (prop.maximum ?? Infinity))) ctx.addIssue({ code: "custom", message: `Default outside bounds for ${name}` });
  }
});
export const messageComponentSchema = z.object({
  name: z.string().max(130).regex(/^(?!promi:|html:)[a-z][a-z0-9.-]*:[a-z][a-z0-9._-]*$/u),
  description: z.string().min(1).max(500),
  contractVersion: z.literal(1),
  props: messageUiPropsSchema,
  template: z.string().min(1).max(50_000),
  children: z.boolean().default(false),
  generation: z.string().min(1).max(128),
}).strict();
export type MessageComponent = z.infer<typeof messageComponentSchema>;
export type MessageUiProps = z.infer<typeof messageUiPropsSchema>;
export type MessageUiProp = z.infer<typeof messageUiPropSchema>;
export const messageUiRegistrySchema = z.object({
  revision: z.string().min(1).max(128),
  components: z.array(messageComponentSchema).max(200),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.components.map((component) => component.name)).size !== value.components.length) ctx.addIssue({ code: "custom", message: "Duplicate component names" });
  if (new TextEncoder().encode(JSON.stringify(value)).length > MESSAGE_UI_LIMITS.registryBytes) ctx.addIssue({ code: "custom", message: "Registry byte limit exceeded" });
}).transform((value) => freezeJson(value));

/** Validated catalogue snapshots are immutable, so compiled templates can be safely reused. */
function freezeJson<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}
export type MessageUiRegistry = z.infer<typeof messageUiRegistrySchema>;
export interface MessageUiText { readonly kind: "text"; readonly key: string; readonly text: string }
export interface MessageUiElement {
  readonly kind: "element";
  readonly key: string;
  readonly name: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly MessageUiNode[];
  readonly complete: boolean;
}
export type MessageUiNode = MessageUiText | MessageUiElement;
export interface MessageUiDocument {
  readonly id: string;
  /** Optional short heading for the form card; plain text, never markup. */
  readonly title?: string;
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly complete: boolean;
  readonly nodes: readonly MessageUiNode[];
  readonly errors: readonly string[];
}
export interface MessageUiField {
  readonly name: string;
  readonly kind: "text" | "number" | "checkbox" | "select" | "textarea";
  readonly required: boolean;
  readonly maxLength: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly options?: readonly string[];
  readonly initialValue: string | boolean;
}
export const messageUiAnswerSchema = z.object({
  messageId: z.string().min(1).max(256),
  uiId: identifier,
  registryRevision: z.string().min(1).max(128),
  values: z.record(identifier, z.union([z.string().max(MESSAGE_UI_LIMITS.value), z.boolean()])).refine((value) => Object.keys(value).length <= 32, "Too many fields").refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= MESSAGE_UI_LIMITS.answerBytes, "Form reply byte limit exceeded"),
}).strict();
export type MessageUiAnswer = z.infer<typeof messageUiAnswerSchema>;
export const messageUiSubmissionSchema = z.object({ status: z.literal("submitted"), answerId: z.string().min(1).max(256) }).strict();
export type MessageUiSubmission = z.infer<typeof messageUiSubmissionSchema>;
