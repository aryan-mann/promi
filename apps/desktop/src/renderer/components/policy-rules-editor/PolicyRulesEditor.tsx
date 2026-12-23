import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useEffectEvent, useRef } from "react";

import { policyRulesExtensions } from "./policy-rules-language.js";

/** A JSON editor for a policy's rules, with validation, completion and hover docs. */
export function PolicyRulesEditor({ value, onChange, readOnly = false, disabled = false, labelledBy }: {
  value: string;
  onChange(value: string): void;
  readOnly?: boolean;
  disabled?: boolean;
  labelledBy: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const editable = useRef(new Compartment());
  const changed = useEffectEvent(onChange);
  const locked = readOnly || disabled;

  useEffect(() => {
    if (!host.current) return;
    const created = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          policyRulesExtensions(),
          editable.current.of(EditorState.readOnly.of(locked)),
          EditorView.contentAttributes.of({ "aria-labelledby": labelledBy, spellcheck: "false" }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) changed(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = created;
    return () => {
      created.destroy();
      view.current = undefined;
    };
    // The editor owns its document after creation; later values arrive through the effect below.
  }, []);

  useEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure(EditorState.readOnly.of(locked)) });
  }, [locked]);

  useEffect(() => {
    const current = view.current;
    if (current && current.state.doc.toString() !== value) {
      current.dispatch({ changes: { from: 0, to: current.state.doc.length, insert: value } });
    }
  }, [value]);

  return <div ref={host} className="policy-rules-editor" data-read-only={readOnly ? "true" : undefined} />;
}
