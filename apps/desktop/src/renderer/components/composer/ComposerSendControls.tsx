import { ArrowUp, ListPlus, Square } from "lucide-react";
import type { SessionPhase } from "@promi/protocol";

import type { ComposerSubmitAction, ComposerSubmitMode } from "../../composer-submit.js";
import { Button } from "../ui/button.js";

type SendControls =
  | { kind: "stop"; phase: SessionPhase | undefined; interruptible: boolean; onStop(): void }
  | {
      kind: "submit";
      primary: ComposerSubmitAction;
      alternate: "queue" | "steer" | undefined;
      disabled: boolean;
      submit(mode?: ComposerSubmitMode): Promise<void>;
    };

export function ComposerSendControls({ mobile, action }: {
  mobile: boolean;
  action: SendControls;
}) {
  // When there is one control, retain the button's identity when Send becomes Stop.
  if (action.kind === "stop") {
    const stopLabel =
      action.phase === "compaction"
        ? "Stop compacting"
        : action.phase === "retry"
          ? "Stop retrying"
          : action.interruptible
            ? "Stop current work"
            : "Stop generating";
    return (
      <Button
        type="button"
        size="icon"
        unstyled={mobile}
        className={mobile ? "mobile-composer-stop" : "circle stop"}
        data-testid="composer-stop"
        onClick={action.onStop}
        aria-label={stopLabel}
        title={stopLabel}
      >
        <Square size={15} fill="currentColor" strokeWidth={0} />
      </Button>
    );
  }

  const { primary, alternate, disabled, submit } = action;
  const sendLabel = { command: "Run command", steer: "Send now", queue: "Queue message", send: "Send message" }[primary];
  const alternateLabel = alternate === "steer" ? "Send now" : "Queue for after this reply";
  const sendButton = (
    <Button
      type="button"
      size="icon"
      unstyled={mobile}
      className={mobile ? "mobile-composer-send" : "circle send"}
      data-testid="composer-send"
      data-submit-action={primary}
      onClick={() => void submit()}
      disabled={disabled}
      aria-label={sendLabel}
      title={sendLabel}
    >
      {primary === "queue"
        ? <ListPlus size={17} strokeWidth={2} />
        : <ArrowUp size={17} strokeWidth={2} />}
    </Button>
  );

  // The primary icon matches Enter; the smaller button offers the other action.
  if (!alternate) return sendButton;
  return (
    <div className="composer-send-group" data-semantic-id="composer-send-group">
      <div className="composer-queue-strip">
        <Button unstyled type="button" className="composer-queue-button"
          data-testid={alternate === "steer" ? "composer-steer" : "composer-queue"}
          disabled={disabled} onClick={() => void submit(alternate)}
          aria-label={alternateLabel} title={alternate === "queue" ? `${alternateLabel} (Alt+Enter)` : alternateLabel}>
          {alternate === "steer"
            ? <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
            : <ListPlus size={16} strokeWidth={2} aria-hidden="true" />}
        </Button>
      </div>
      {sendButton}
    </div>
  );
}
