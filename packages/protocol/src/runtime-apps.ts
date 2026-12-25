import { z } from "zod";
import { htmlPreviewCapabilitySchema } from "./core/canvas.js";

export const runtimeNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,79}$/u);
const path = z.string().startsWith("/").max(4096).regex(/^\/[^\0\r\n]+$/u);
const tool = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}$/u);
const args = z.record(z.string(), z.json());
const shared = {
  args: args.optional(), title: z.string().trim().min(1).max(120).optional(),
  height: z.number().int().min(80).max(900).optional(),
  images: z.array(path).max(24).optional(), tools: z.array(tool).max(12).optional(),
};
const variants = [
  z.strictObject({ type: z.literal("app"), path: path.regex(/\.(?:tsx|jsx|html?)$/iu), ...shared }),
  z.strictObject({ type: z.literal("jsx"), source: z.string().min(1).max(120_000), ...shared }),
  z.strictObject({ type: z.literal("preset"), name: runtimeNameSchema, ...shared }),
] as const;
const app = z.discriminatedUnion("type", variants);
export type RuntimeApp = z.infer<typeof app>;
const caption = z.string().max(500).optional();
const leaf = z.discriminatedUnion("type", [
  ...variants,
  z.strictObject({ type: z.literal("image"), path, caption }),
  z.strictObject({ type: z.literal("file"), path, caption }),
  z.strictObject({ type: z.literal("markdown"), text: z.string().min(1).max(32_000) }),
]);
export type PromiUiNode = z.infer<typeof leaf> | { type: "row" | "column"; children: PromiUiNode[] };

// Reject adversarial depth before entering recursive schemas, including JSON argument records.
function bounded(value: unknown) {
  let remaining = 8_192;
  function check(item: unknown, depth: number): boolean {
    if (--remaining < 0 || depth > 24) return false;
    return item === null || typeof item !== "object" || Object.values(item).every(child => check(child, depth + 1));
  }
  if (!check(value, 0)) return false;
  try { return JSON.stringify(value)?.length <= 256_000; } catch { return false; }
}
const budget = z.unknown().refine(bounded, "App input is too large or deeply nested");
export const runtimeAppSchema = budget.pipe(app);
const node: z.ZodType<PromiUiNode> = z.lazy(() => z.union([leaf, z.strictObject({
  type: z.enum(["row", "column"]), children: z.array(node).min(1).max(12),
})]));
export const promiUiNodeSchema = budget.pipe(node).superRefine((root, ctx) => {
  let count = 0, apps = 0;
  function visit(item: PromiUiNode, depth: number) {
    if (depth > 5 || ++count > 48) return false;
    if ("children" in item) return item.children.every((child): boolean => visit(child, depth + 1));
    return !(item.type === "app" || item.type === "jsx" || item.type === "preset") || ++apps <= 4;
  }
  if (!visit(root, 1)) ctx.addIssue({ code: "custom", message: "Use at most 48 nodes, 5 levels and 4 apps per display" });
});
export const promiUiInputSchema = z.union([
  z.strictObject({ type: z.literal("list") }),
  z.strictObject({ type: z.literal("describe"), name: runtimeNameSchema }),
  promiUiNodeSchema,
]);
export type PromiUiInput = z.infer<typeof promiUiInputSchema>;

export const runtimeToolCallSchema = budget.pipe(z.strictObject({ name: tool, args }));
export type RuntimeToolCall = z.infer<typeof runtimeToolCallSchema>;
export const runtimeToolResultSchema = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true), value: z.json() }),
  z.strictObject({ ok: z.literal(false), error: z.string().max(4096) }),
]);
export type RuntimeToolResult = z.infer<typeof runtimeToolResultSchema>;
const token = z.string().min(24).max(256);
export const runtimeAppOpenSchema = z.strictObject({ app: runtimeAppSchema, theme: z.enum(["light", "dark"]) });
export const runtimeLibraryDigestSchema = z.string().regex(/^[0-9a-f]{64}$/u);
export const runtimeLibraryPath = (digest: string) => `/app/runtime-libraries/${runtimeLibraryDigestSchema.parse(digest)}`;
export const runtimeAppViewSchema = htmlPreviewCapabilitySchema.extend({ libraries: z.array(runtimeLibraryDigestSchema).max(24), title: z.string().max(256), token: token.optional() });
export const runtimeAppCloseSchema = z.strictObject({ token });
export const runtimeAppInvokeSchema = runtimeAppCloseSchema.extend({ call: runtimeToolCallSchema });
