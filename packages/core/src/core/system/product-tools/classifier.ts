import { schema as s } from "@promi/runtime/native";
const text = (max: number) => s.str({ minLength: 1, maxLength: max });
const instructions = text(4000);
export const classifyParameters = s.union([
  s.obj({ kind: s.lit("list") }),
  s.obj({ kind: s.lit("classify"), model: s.opt(s.str({ minLength: 3, maxLength: 500 })), state: s.map(s.unknown()),
    questions: s.map(s.union([
      s.obj({ type: s.lit("choice"), instructions, criteria: s.map(text(1000)) }),
      s.obj({ type: s.lit("score"), instructions, criteria: s.arr(text(1000), { minItems: 2, maxItems: 20 }) }),
      s.obj({ type: s.lit("bool"), instructions, criteria: s.obj({ true: text(1000), false: text(1000) }) }),
    ])), temperature: s.opt(s.num({ exclusiveMinimum: 0, maximum: 10 })),
  }),
]);
export function validateClassifierQuestions(input: s.Static<typeof classifyParameters>) {
  if (input.kind === "list") return;
  const entries = Object.entries(input.questions);
  if (entries.length < 1 || entries.length > 20) throw new Error("Ask between 1 and 20 questions");
  for (const [key, question] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) throw new Error("Invalid question name");
    if (question.type === "choice") {
      const choices = Object.keys(question.criteria);
      if (choices.length < 2 || choices.length > 20 || choices.some(name => !name.length || name.length > 100)) throw new Error("Choice questions need 2–20 named choices");
    }
  }
}
