import type { AppInteraction, AppInteractionResponse } from "@promi/protocol";
import { Check } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "./ui/button.js";
import { Checkbox } from "./ui/checkbox.js";
import { Input } from "./ui/input.js";
import { Label } from "./ui/label.js";
import { RadioGroup, RadioGroupItem } from "./ui/radio-group.js";
import { Textarea } from "./ui/textarea.js";

type UiInteraction = Extract<AppInteraction, { kind: "ui" }>;
type UiQuestion = Extract<UiInteraction["presentation"], { kind: "questions" }>["questions"][number];
type QuestionAnswer = string | string[];

const OTHER_VALUE = "\u0000other";

/** The model's own option list may already include an Other choice. */
function offersOther(question: UiQuestion): boolean {
  return question.kind !== "text" &&
    !question.options?.some((option) => option.trim().toLowerCase() === "other");
}

/** The submitted answer, or undefined while the question still needs input. */
function resolveAnswer(
  question: UiQuestion,
  answer: QuestionAnswer | undefined,
  other: string | undefined,
): QuestionAnswer | undefined {
  if (other === undefined || question.kind === "text") return answer;
  const text = other.trim();
  if (!text) return undefined;
  if (question.kind === "single") return text;
  const choices = Array.isArray(answer) ? answer : [];
  return choices.includes(text) ? choices : [...choices, text];
}

interface UiQuestionInteractionProps {
  interaction: UiInteraction;
  title: string;
  onRespond(response: AppInteractionResponse): Promise<void>;
}

export function UiQuestionInteraction({
  interaction,
  title,
  onRespond,
}: UiQuestionInteractionProps) {
  const headingId = useId();
  const [answers, setAnswers] = useState<Record<string, QuestionAnswer>>({});
  const [others, setOthers] = useState<Record<string, string | undefined>>({});
  const [step, setStep] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  if (interaction.presentation.kind !== "questions") return null;
  const questions = interaction.presentation.questions;
  const index = Math.min(step, questions.length - 1);
  const current = questions[index];
  if (!current) return null;
  const resolved = Object.fromEntries(questions.flatMap((question) => {
    const answer = resolveAnswer(question, answers[question.id], others[question.id]);
    return answer === undefined ? [] : [[question.id, answer] as const];
  }));
  const isAnswered = (question: UiQuestion): boolean => resolved[question.id] !== undefined;
  const answeredCount = questions.filter(isAnswered).length;
  const complete = answeredCount === questions.length;
  const last = index === questions.length - 1;
  const multiple = questions.length > 1;

  const respond = (response: AppInteractionResponse): void => {
    if (submitting) return;
    setSubmitting(true);
    void onRespond(response).finally(() => setSubmitting(false));
  };

  return (
    <form
      className="interaction-card ui-question-card"
      aria-labelledby={headingId}
      onSubmit={(event) => {
        event.preventDefault();
        if (complete) {
          respond({ kind: "ui", interactionId: interaction.id, value: resolved });
          return;
        }
        const unanswered = questions.findIndex((question) => !isAnswered(question));
        setStep(unanswered === -1 ? index : unanswered);
      }}
    >
      <div className="interaction-heading ui-question-heading">
        <strong id={headingId}>{title}</strong>
        {multiple ? (
          <span className="ui-question-count">
            {index + 1} of {questions.length}
          </span>
        ) : null}
      </div>
      {multiple ? (
        <nav className="ui-question-steps" aria-label="Questions">
          {questions.map((question, position) => {
            const answered = isAnswered(question);
            return (
              <Button
                unstyled
                type="button"
                key={question.id}
                className={answered ? "ui-question-step answered" : "ui-question-step"}
                aria-current={position === index ? "step" : undefined}
                disabled={submitting}
                onClick={() => setStep(position)}
              >
                <span className="ui-question-step-marker" aria-hidden="true">
                  {answered ? <Check /> : position + 1}
                </span>
                <span className="ui-question-step-label">
                  {question.header ?? `Question ${position + 1}`}
                </span>
              </Button>
            );
          })}
        </nav>
      ) : null}
      <QuestionStep
        key={current.id}
        interactionId={interaction.id}
        question={current}
        answer={answers[current.id]}
        other={others[current.id]}
        eyebrow={multiple ? undefined : current.header}
        disabled={submitting}
        onAnswer={(answer, advance) => {
          setAnswers((existing) => ({ ...existing, [current.id]: answer }));
          if (current.kind === "single") setOthers((existing) => ({ ...existing, [current.id]: undefined }));
          if (advance && !last) setStep(index + 1);
        }}
        onOther={(other) => {
          setOthers((existing) => ({ ...existing, [current.id]: other }));
          if (current.kind === "single" && other !== undefined) {
            setAnswers(({ [current.id]: _cleared, ...existing }) => existing);
          }
        }}
      />
      <div className="ui-question-footer">
        <span className="ui-question-progress" aria-live="polite">
          {multiple
            ? complete
              ? "All answered"
              : `${answeredCount} of ${questions.length} answered`
            : null}
        </span>
        <div className="interaction-actions">
          <Button
            type="button"
            variant="ghost"
            className="interaction-cancel"
            disabled={submitting}
            onClick={() => respond({ kind: "cancel", interactionId: interaction.id })}
          >
            Cancel
          </Button>
          {index > 0 ? (
            <Button
              type="button"
              variant="ghost"
              className="interaction-cancel"
              disabled={submitting}
              onClick={() => setStep(index - 1)}
            >
              Back
            </Button>
          ) : null}
          {complete || last ? (
            <Button type="submit" className="interaction-submit" disabled={submitting || !complete}>
              {submitting ? "Submitting…" : "Submit"}
            </Button>
          ) : (
            <Button
              type="button"
              className="interaction-submit"
              disabled={submitting}
              onClick={() => setStep(index + 1)}
            >
              Next
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}

function QuestionStep({
  interactionId,
  question,
  answer,
  other,
  eyebrow,
  disabled,
  onAnswer,
  onOther,
}: {
  interactionId: string;
  question: UiQuestion;
  answer: QuestionAnswer | undefined;
  other: string | undefined;
  eyebrow: string | undefined;
  disabled: boolean;
  onAnswer(answer: QuestionAnswer, advance: boolean): void;
  onOther(other: string | undefined): void;
}) {
  const optionId = (index: number): string => `question-${interactionId}-${question.id}-${index}`;
  const otherId = `question-${interactionId}-${question.id}-other`;
  const selected = Array.isArray(answer) ? answer : [];
  const otherChosen = other !== undefined;
  const otherChoice = offersOther(question) ? (
    <div className="ui-question-other">
      <Label
        htmlFor={otherId}
        className={otherChosen ? "ui-question-option selected" : "ui-question-option"}
      >
        {question.kind === "single" ? (
          <RadioGroupItem id={otherId} value={OTHER_VALUE} disabled={disabled} />
        ) : (
          <Checkbox
            id={otherId}
            checked={otherChosen}
            disabled={disabled}
            onCheckedChange={(checked) => onOther(checked ? other ?? "" : undefined)}
          />
        )}
        <span>Other</span>
      </Label>
      {otherChosen ? (
        <Input
          className="ui-question-other-input"
          aria-label={`Other answer for ${question.header ?? question.question}`}
          value={other}
          maxLength={1_000}
          autoFocus
          placeholder="Type your answer"
          disabled={disabled}
          onChange={(event) => onOther(event.target.value)}
        />
      ) : null}
    </div>
  ) : null;
  return (
    <fieldset className="ui-question" disabled={disabled}>
      <legend className="ui-question-prompt">
        {eyebrow ? <span className="ui-question-eyebrow">{eyebrow}</span> : null}
        <span>{question.question}</span>
      </legend>
      {question.description ? (
        <p className="ui-question-description">{question.description}</p>
      ) : null}
      {question.kind === "text" ? (
        <Textarea
          className="ui-question-textarea"
          value={typeof answer === "string" ? answer : ""}
          rows={3}
          placeholder={question.placeholder ?? "Type your answer"}
          onChange={(event) => onAnswer(event.target.value, false)}
        />
      ) : question.kind === "single" ? (
        <RadioGroup
          className="ui-question-options"
          value={otherChosen ? OTHER_VALUE : typeof answer === "string" ? answer : ""}
          disabled={disabled}
          onValueChange={(option) => {
            if (option === OTHER_VALUE) onOther(other ?? "");
            else onAnswer(option, true);
          }}
        >
          {question.options?.map((option, index) => (
            <Label
              htmlFor={optionId(index)}
              className={!otherChosen && answer === option ? "ui-question-option selected" : "ui-question-option"}
              key={option}
            >
              <RadioGroupItem id={optionId(index)} value={option} disabled={disabled} />
              <span>{option}</span>
            </Label>
          ))}
          {otherChoice}
        </RadioGroup>
      ) : (
        <div className="ui-question-options">
          <span className="ui-question-hint">Select all that apply</span>
          {question.options?.map((option, index) => {
            const checked = selected.includes(option);
            return (
              <Label
                htmlFor={optionId(index)}
                className={checked ? "ui-question-option selected" : "ui-question-option"}
                key={option}
              >
                <Checkbox
                  id={optionId(index)}
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={(nextChecked) =>
                    onAnswer(
                      nextChecked
                        ? [...selected, option]
                        : selected.filter((value) => value !== option),
                      false,
                    )
                  }
                />
                <span>{option}</span>
              </Label>
            );
          })}
          {otherChoice}
        </div>
      )}
    </fieldset>
  );
}
