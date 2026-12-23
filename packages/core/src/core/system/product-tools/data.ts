import type { ProductJson, ProductObject, Question } from "./tool-contracts.js";

/** Strict JSON at domain boundaries; no stringify/parse surrogate or secret-bearing context. */
export function isProductJson(value: unknown): value is ProductJson {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isProductJson);
  if (typeof value !== "object" || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) return false;
  return Object.values(value).every(isProductJson);
}
export function productObject(value: unknown): ProductObject {
  if (!isProductJson(value) || value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value;
}
export function validateQuestions(questions: readonly Question[]): void {
  const ids = new Set<string>();
  for (const question of questions) {
    if (ids.has(question.id)) throw new Error("Question ids must be unique");
    ids.add(question.id);
    if ((question.kind === "single" || question.kind === "multi") && !question.options) throw new Error("Choice questions require options");
    if (question.kind === "text" && question.options) throw new Error("Text questions cannot have options");
  }
}
function isChoice(options: readonly string[] | undefined, answer: string): boolean {
  return options?.includes(answer) === true || (answer.length > 0 && answer.length <= 1000 && answer === answer.trim());
}
/** Extracted from ui-tool.ts; only the host's validated answers, never private auth forms. */
export function validateAnswers(questions: readonly Question[], value: unknown): Record<string, string | string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Question answers must be an object");
  const answers: Record<string, unknown> = Object.fromEntries(Object.entries(value));
  if (Object.keys(answers).length !== questions.length) throw new Error("Every question requires an answer");
  const output: Record<string, string | string[]> = Object.create(null);
  for (const question of questions) {
    const answer = answers[question.id];
    if (question.kind === "text") {
      if (typeof answer !== "string" || answer.length > 10000) throw new Error(`Invalid answer for ${question.id}`);
      output[question.id] = answer;
    } else if (question.kind === "single") {
      if (typeof answer !== "string" || !isChoice(question.options, answer)) throw new Error(`Invalid answer for ${question.id}`);
      output[question.id] = answer;
    } else {
      if (!Array.isArray(answer) || answer.length > 51 || !answer.every((item): item is string => typeof item === "string" && isChoice(question.options, item)) || answer.filter(item => !question.options?.includes(item)).length > 1) throw new Error(`Invalid answer for ${question.id}`);
      output[question.id] = [...new Set(answer)];
    }
  }
  return output;
}
