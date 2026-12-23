import { terminalTextParts } from "../terminal-text.js";

export function TerminalText({ value }: { value: string }) {
  return (
    <span className="terminal-text">
      {terminalTextParts(value).map((part, index) =>
        part.kind === "link" ? (
          <a href={part.href} target="_blank" rel="noreferrer" key={index}>
            {part.value}
          </a>
        ) : (
          part.value
        ),
      )}
    </span>
  );
}
