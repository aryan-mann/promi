import type { ComposerAction } from "@promi/protocol";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { ComposerActions } from "../composer-actions/use-composer-actions.js";

const HOLD_MS = 250;
const CANCEL_DISTANCE = 65;
interface Press {
  id: number;
  x: number;
  y: number;
  timer: number;
  held: boolean;
}

/** A tap still belongs to the ordinary click handler (including keyboard activation).
 * A hold owns the pointer until release, even when it leaves the button. */
export function useDictationHold(sessionId: string | undefined, action: ComposerAction | undefined, composer: ComposerActions) {
  const press = useRef<Press | undefined>(undefined);
  const suppressClick = useRef(false);
  const [discard, setDiscard] = useState(false);
  const enabled = !!sessionId && !!action;
  const { cancel, dictate, finish, phase, dictating } = composer;
  const clear = useCallback(() => {
    window.clearTimeout(press.current?.timer);
    press.current = undefined;
    setDiscard(false);
  }, []);
  const abandon = useCallback(() => {
    if (!press.current) return;
    suppressClick.current = true;
    if (press.current.held) cancel();
    clear();
  }, [cancel, clear]);

  // A delayed hold must not start in a different chat, with another provider, or after unmount.
  useLayoutEffect(() => abandon, [abandon, sessionId, action?.plugin, action?.id]);
  useEffect(() => {
    if (!enabled) return;
    const hide = () => { if (document.hidden) abandon(); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") abandon(); };
    window.addEventListener("blur", abandon);
    window.addEventListener("pagehide", abandon);
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("blur", abandon);
      window.removeEventListener("pagehide", abandon);
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("keydown", escape);
    };
  }, [enabled, abandon]);

  useEffect(() => {
    if (dictating && phase === "recording" && press.current?.held) navigator.vibrate?.(12);
  }, [dictating, phase]);

  function down(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || press.current) return;
    suppressClick.current = false;
    if (!enabled || !action || phase !== "idle") return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const current: Press = { id: event.pointerId, x: event.clientX, y: event.clientY, held: false,
      timer: window.setTimeout(() => {
        if (press.current !== current) return;
        current.held = true;
        suppressClick.current = true;
        dictate(action);
      }, HOLD_MS),
    };
    press.current = current;
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = press.current;
    if (current?.id !== event.pointerId) return;
    if (current.held) setDiscard(current.x - event.clientX >= CANCEL_DISTANCE);
    else if (Math.hypot(current.x - event.clientX, current.y - event.clientY) > 16) abandon();
  }
  function up(event: PointerEvent<HTMLButtonElement>) {
    const current = press.current;
    if (current?.id !== event.pointerId) return;
    if (current.held) {
      // Releasing during the permission prompt must never start a late recording.
      if (current.x - event.clientX >= CANCEL_DISTANCE || phase === "starting" || phase === "idle") cancel();
      else if (phase === "recording") finish();
    } else move(event);
    clear();
  }
  function lost(event: PointerEvent<HTMLButtonElement>) {
    if (press.current?.id === event.pointerId) abandon();
  }
  return {
    enabled, discard,
    handlers: { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: lost, onLostPointerCapture: lost,
      onKeyDown: () => { if (!press.current) suppressClick.current = false; },
    },
    consumeClick() {
      const consumed = suppressClick.current || !!press.current;
      suppressClick.current = false;
      return consumed;
    },
  };
}
export type DictationHold = ReturnType<typeof useDictationHold>;
