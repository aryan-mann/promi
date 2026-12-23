import { z } from "zod";
import { credentialKeyHintsSchema } from "./credential-config.js";
import { credentialEndpointSchema, vaultReferenceSchema } from "./vault.js";

const field = z.string().min(1).max(120);
const headerName = z.string().regex(/^[!#$%&'*+.^_`|~A-Za-z0-9-]{1,64}$/u);
const plainHeader = z.string().max(4096).refine(value => !/[\r\n\u0000]/u.test(value));
const fields = z.record(z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/u), z.string().max(4096))
  .refine(value => Object.keys(value).length <= 32);
const encoded = z.string().min(1).max(22_369_624);

/** Private host-service data. There is intentionally no secret-value or arbitrary reference input. */
export const credentialFieldRequestSchema = z.object({
  field,
  endpoint: credentialEndpointSchema.optional(),
  keyHints: credentialKeyHintsSchema.optional(),
  purpose: z.string().max(300).optional(),
}).strict();

export type CredentialFieldRequest = z.infer<typeof credentialFieldRequestSchema>;

export const credentialHttpRequestSchema = z.object({
  field,
  /** Consistency check only; Core always uses the current source-declared destination. */
  endpoint: credentialEndpointSchema,
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]),
  auth: z.discriminatedUnion("type", [
    z.object({ type: z.literal("header"), name: headerName, prefix: z.string().max(128).refine(value => !/[\r\n\u0000]/u.test(value)).default("") }).strict(),
    z.object({ type: z.literal("query"), name: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/u) }).strict(),
  ]),
  headers: z.record(headerName, plainHeader).refine(value => Object.keys(value).length <= 32).optional(),
  query: fields.optional(),
  body: z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string().max(16 * 1024 * 1024), contentType: plainHeader.optional() }).strict(),
    z.object({ type: z.literal("base64"), data: encoded, contentType: plainHeader }).strict(),
    z.object({ type: z.literal("multipart"), fields, file: z.object({
      field: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/u), filename: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/u),
      contentType: plainHeader, data: encoded,
    }).strict().optional() }).strict(),
  ]).optional(),
  timeoutMs: z.number().int().min(1000).max(60_000).optional(),
}).strict().superRefine((request, context) => {
  if ((request.method === "GET" || request.method === "HEAD") && request.body) {
    context.addIssue({ code: "custom", path: ["body"], message: "This HTTP method has no body." });
  }
});
export type CredentialHttpRequest = z.infer<typeof credentialHttpRequestSchema>;

export const credentialConsumerResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), reference: vaultReferenceSchema, endpoint: credentialEndpointSchema, keyHints: z.array(z.string()), hasMatchingKeys: z.boolean() }).strict(),
  z.object({ status: z.literal("selected"), reference: vaultReferenceSchema, endpoint: credentialEndpointSchema }).strict(),
  z.object({ status: z.literal("ok"), code: z.number().int(), body: z.string() }).strict(),
  z.object({ status: z.literal("upstream-error"), code: z.number().int() }).strict(),
  z.object({ status: z.enum(["locked", "not-configured", "selection-required", "approval-required"]),
    keyHints: z.array(z.string()).optional(), hasMatchingKeys: z.boolean().optional() }).strict(),
  z.object({ status: z.enum(["cancelled", "unavailable", "invalid-request", "invalid-response", "invalid-credential", "destination-required"]) }).strict(),
]);
export type CredentialConsumerResult = z.infer<typeof credentialConsumerResultSchema>;

/** An invocation-local adapter over ctx.invokeHostService; no raw-value method exists. */
export interface PrivateCredentialConsumer {
  check(input: CredentialFieldRequest): Promise<CredentialConsumerResult>;
  select(input: CredentialFieldRequest): Promise<CredentialConsumerResult>;
  request(input: CredentialHttpRequest): Promise<CredentialConsumerResult>;
}
