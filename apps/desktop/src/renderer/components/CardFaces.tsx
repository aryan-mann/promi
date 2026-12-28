import { Info, X } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { Button } from "./ui/button.js";
import "./card-faces.css";

/** One decision, two views. Keep the front mounted but neither clickable nor tabbable behind details. */
export function CardFaces({ label, details, children }: { label: string; details: ReactNode; children: ReactNode }) {
  const [back, setBack] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  return <div className="card-faces" data-view={back ? "details" : "summary"} onKeyDown={event => {
    if (!back || event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    setBack(false);
    toggle.current?.focus();
  }}>
    <Button ref={toggle} unstyled type="button" className="card-mode" aria-controls={id} aria-expanded={back}
      aria-label={back ? `Back to ${label}` : `Show details for ${label}`} title={back ? "Back" : "Details"}
      onClick={() => setBack(value => !value)}>
      {back ? <X aria-hidden="true" /> : <Info aria-hidden="true" />}
    </Button>
    <div className="card-front" inert={back} aria-hidden={back}>{children}</div>
    <div className="card-back" id={id} inert={!back} aria-hidden={!back} tabIndex={back ? 0 : -1}
      role="region" aria-label={`${label} details`}>{details}</div>
  </div>;
}
