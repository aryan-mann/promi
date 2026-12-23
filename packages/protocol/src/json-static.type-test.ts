// Compiled by the package tsconfig (not a .d.ts: skipLibCheck must not hide these assertions).
import type { JsonValue } from "@earendil-works/chord";
import type { Static } from "typebox";
import type { AssistantTranscriptItem, ToolTranscriptItem } from "./chat.js";
import type { JsonValueSchema } from "./transcript.js";

type ToolInput = ToolTranscriptItem["input"];
type ToolDetails = Exclude<ToolTranscriptItem["details"], undefined>;
type CallInput = Extract<AssistantTranscriptItem["content"][number], { type: "toolCall" }>["input"];
type Assert<T extends true> = T;
type IsAny<T> = 0 extends 1 & T ? true : false;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

// Exact equality to an unbounded recursive alias, not a finite-depth approximation.
export type JsonIsRecursive = Assert<Equal<Static<typeof JsonValueSchema>, JsonValue>>;
export type InputIsRecursive = Assert<Equal<ToolInput, JsonValue>>;
export type DetailsAreRecursive = Assert<Equal<ToolDetails, JsonValue>>;
export type CallInputIsRecursive = Assert<Equal<CallInput, JsonValue>>;
export type InputIsNotAny = Assert<Equal<IsAny<ToolInput>, false>>;

// Inspect actual inferred schema descendants instead of assigning one recursively generated
// source type to another. TypeScript's recursive assignability heuristic can accept Nest<Bad,N>
// against even the ordinary JsonValue alias, so that is not a reliable negative test.
type ObjectValue<T> = T extends { [key: string]: infer V } ? V : never;
type ArrayElement<T> = T extends (infer V)[] ? V : never;
type LeafAt<T, Depth extends number, Level extends 0[] = []> =
  Level["length"] extends Depth ? T : LeafAt<ArrayElement<ObjectValue<T>>, Depth, [...Level, 0]>;
type Depths = 3 | 8 | 16 | 32;
type AnyAtDepths<T> = { [D in Depths]: IsAny<LeafAt<T, D>> };
type JsonAtDepths<T> = { [D in Depths]: Equal<LeafAt<T, D>, JsonValue> };
export type InputLeavesNotAny = Assert<Equal<AnyAtDepths<ToolInput>, { [D in Depths]: false }>>;
export type DetailsLeavesNotAny = Assert<Equal<AnyAtDepths<ToolDetails>, { [D in Depths]: false }>>;
export type CallLeavesNotAny = Assert<Equal<AnyAtDepths<CallInput>, { [D in Depths]: false }>>;
export type InputLeavesStayJson = Assert<Equal<JsonAtDepths<ToolInput>, { [D in Depths]: true }>>;
export type DetailsLeavesStayJson = Assert<Equal<JsonAtDepths<ToolDetails>, { [D in Depths]: true }>>;
export type CallLeavesStayJson = Assert<Equal<JsonAtDepths<CallInput>, { [D in Depths]: true }>>;

// Concrete inferred literals, with no generic Nest source, type annotations or casts.
// Each layer is an object containing an array. References below preserve those concrete types.
const at3 = {
  valid: { value: [{ value: [{ value: [{ text: "ok", count: 1, enabled: true, empty: null }] }] }] },
  fn: { value: [{ value: [{ value: [() => undefined] }] }] },
  missing: { value: [{ value: [{ value: [undefined] }] }] },
  bigint: { value: [{ value: [{ value: [1n] }] }] },
};
const at8 = {
  valid: { value: [{ value: [{ value: [{ value: [{ value: [at3.valid] }] }] }] }] },
  fn: { value: [{ value: [{ value: [{ value: [{ value: [at3.fn] }] }] }] }] },
  missing: { value: [{ value: [{ value: [{ value: [{ value: [at3.missing] }] }] }] }] },
  bigint: { value: [{ value: [{ value: [{ value: [{ value: [at3.bigint] }] }] }] }] },
};
const at16 = {
  valid: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at8.valid] }] }] }] }] }] }] }] },
  fn: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at8.fn] }] }] }] }] }] }] }] },
  missing: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at8.missing] }] }] }] }] }] }] }] },
  bigint: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at8.bigint] }] }] }] }] }] }] }] },
};
const at24 = {
  valid: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at16.valid] }] }] }] }] }] }] }] },
  fn: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at16.fn] }] }] }] }] }] }] }] },
  missing: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at16.missing] }] }] }] }] }] }] }] },
  bigint: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at16.bigint] }] }] }] }] }] }] }] },
};
const at32 = {
  valid: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at24.valid] }] }] }] }] }] }] }] },
  fn: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at24.fn] }] }] }] }] }] }] }] },
  missing: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at24.missing] }] }] }] }] }] }] }] },
  bigint: { value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [{ value: [at24.bigint] }] }] }] }] }] }] }] },
};

// Positive checks at the same depths distinguish rejection from a compiler depth-limit failure.
at3.valid satisfies ToolInput;
at8.valid satisfies ToolDetails;
at16.valid satisfies CallInput;
at32.valid satisfies ToolInput;
at32.valid satisfies ToolDetails;
at32.valid satisfies CallInput;

// @ts-expect-error Concrete function leaf at depth 3 is not JSON.
at3.fn satisfies ToolInput;
// @ts-expect-error Concrete undefined leaf at depth 8 is not JSON.
at8.missing satisfies ToolInput;
// @ts-expect-error Concrete bigint leaf at depth 16 is not JSON.
at16.bigint satisfies ToolInput;
// @ts-expect-error Concrete function leaf at depth 8 is not JSON details.
at8.fn satisfies ToolDetails;
// @ts-expect-error Concrete undefined leaf at depth 16 is not JSON details.
at16.missing satisfies ToolDetails;
// @ts-expect-error Concrete bigint leaf at depth 3 is not JSON details.
at3.bigint satisfies ToolDetails;
// @ts-expect-error Concrete function leaf at depth 16 is not a JSON tool-call input.
at16.fn satisfies CallInput;
// @ts-expect-error Concrete undefined leaf at depth 3 is not a JSON tool-call input.
at3.missing satisfies CallInput;
// @ts-expect-error Concrete bigint leaf at depth 8 is not a JSON tool-call input.
at8.bigint satisfies CallInput;

// All three prohibited leaf kinds, at depth 32, for every inferred transcript JSON field.
// @ts-expect-error Deep function input.
at32.fn satisfies ToolInput;
// @ts-expect-error Deep undefined input.
at32.missing satisfies ToolInput;
// @ts-expect-error Deep bigint input.
at32.bigint satisfies ToolInput;
// @ts-expect-error Deep function details.
at32.fn satisfies ToolDetails;
// @ts-expect-error Deep undefined details.
at32.missing satisfies ToolDetails;
// @ts-expect-error Deep bigint details.
at32.bigint satisfies ToolDetails;
// @ts-expect-error Deep function call input.
at32.fn satisfies CallInput;
// @ts-expect-error Deep undefined call input.
at32.missing satisfies CallInput;
// @ts-expect-error Deep bigint call input.
at32.bigint satisfies CallInput;
