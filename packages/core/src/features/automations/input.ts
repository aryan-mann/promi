import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { Automation, AutomationTrigger } from "@promi/protocol";

export class AutomationInputError extends Error {
  constructor(message: string) { super(message); this.name = "AutomationInputError"; }
}

const MAX_SCHEMA_BYTES = 16_000;
const MAX_ARGUMENT_BYTES = 16_000;
const MAX_DEPTH = 16;
const MAX_NODES = 512;
const DRAFT_2020 = "https://json-schema.org/draft/2020-12/schema";

function validator(): Ajv2020 {
  const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
  addFormats(ajv);
  return ajv;
}

function boundedJson(value: unknown, label: string, maxBytes: number): string {
  const json = JSON.stringify(value);
  if (!json || Buffer.byteLength(json, "utf8") > maxBytes) {
    throw new AutomationInputError(`${label} must be valid JSON of at most ${maxBytes} bytes.`);
  }
  let nodes = 0;
  const visit = (node: unknown, depth: number): void => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new AutomationInputError(`${label} is too complex.`);
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
    } else if (node !== null && typeof node === "object") {
      for (const [key, item] of Object.entries(node)) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") {
          throw new AutomationInputError(`${label} contains an unsafe property name.`);
        }
        visit(item, depth + 1);
      }
    }
  };
  visit(value, 0);
  return json;
}

/** Compile at definition writes; only a bounded local Draft 2020-12 object schema is accepted. */
export function validateManualInputSchema(schema: Record<string, unknown> | undefined, trigger: AutomationTrigger): void {
  if (schema === undefined) return;
  if (trigger.kind !== "manual") throw new AutomationInputError("Input arguments are available only for manual automations.");
  boundedJson(schema, "Input schema", MAX_SCHEMA_BYTES);
  if (schema.type !== "object") throw new AutomationInputError('Input schema must have top-level "type": "object".');
  if (schema.$schema !== undefined && schema.$schema !== DRAFT_2020 && schema.$schema !== `${DRAFT_2020}#`) {
    throw new AutomationInputError("Input schema must use JSON Schema Draft 2020-12.");
  }
  // No network fetching, recursive references, or user-supplied regex evaluation on run admission.
  const forbidden = new Set(["$ref", "$dynamicRef", "$recursiveRef", "pattern", "patternProperties"]);
  const checkKeywords = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const item of value) checkKeywords(item); return; }
    for (const [key, item] of Object.entries(value)) {
      if (forbidden.has(key)) throw new AutomationInputError(`Input schema keyword ${key} is not supported.`);
      checkKeywords(item);
    }
  };
  checkKeywords(schema);
  const ajv = validator();
  try {
    ajv.compile(schema);
  } catch (error) {
    throw new AutomationInputError(`Invalid input schema: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Refuse missing/extra arguments before creating the durable run or its chat. */
export function validateManualInputArguments(
  automation: Pick<Automation, "trigger" | "inputSchema">,
  inputArguments: Record<string, unknown> | undefined,
): void {
  const schema = automation.inputSchema;
  if (!schema) {
    if (inputArguments !== undefined) throw new AutomationInputError("This automation does not accept input arguments.");
    return;
  }
  if (automation.trigger.kind !== "manual") throw new AutomationInputError("Only manual automations accept input arguments.");
  if (inputArguments === undefined) throw new AutomationInputError("This automation requires input arguments.");
  boundedJson(inputArguments, "Input arguments", MAX_ARGUMENT_BYTES);
  validateManualInputSchema(schema, automation.trigger);
  const ajv = validator();
  const validate = ajv.compile(schema);
  if (!validate(inputArguments)) {
    throw new AutomationInputError(`Invalid input arguments: ${ajv.errorsText(validate.errors, { separator: "; " })}`.slice(0, 1_000));
  }
}
