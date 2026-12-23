import { type Static, type TSchema } from "typebox";
import { Value } from "typebox/value";
import { z } from "zod";

/** Zod-facing validator over the actual canonical TypeBox value; no conversion or cloning. */
export function validator<S extends TSchema>(schema: S) {
  return z.custom<Static<S>>((value) => Value.Check(schema, value));
}
