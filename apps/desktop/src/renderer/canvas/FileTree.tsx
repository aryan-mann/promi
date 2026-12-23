import {
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { Button } from "../components/ui/button.js";

export function FileTreeRow({
  name,
  path,
  depth,
  kind,
  expanded = false,
  active = false,
  prefix,
  suffix,
  onClick,
}: {
  name: ReactNode;
  path: string;
  depth: number;
  kind: "directory" | "file";
  expanded?: boolean;
  active?: boolean;
  prefix?: ReactNode;
  suffix?: ReactNode;
  onClick(): void;
}): ReactElement {
  const directory = kind === "directory";
  return (
    <Button unstyled
      type="button"
      role="treeitem"
      aria-expanded={directory ? expanded : undefined}
      className={`canvas-tree-row${directory ? "" : " file"}${active ? " active" : ""}`}
      style={{
        paddingInlineStart: `calc(${directory ? "8px" : "var(--tree-file-offset, 30px)"} + ${depth} * var(--tree-indent, 14px))`,
      }}
      title={path}
      onClick={onClick}
    >
      {directory ? (
        <>
          {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          {expanded ? <FolderOpen aria-hidden="true" /> : <Folder aria-hidden="true" />}
        </>
      ) : (
        <FileText aria-hidden="true" />
      )}
      {prefix}
      <span className="canvas-tree-row-label">{name}</span>
      {suffix}
    </Button>
  );
}

export function FileTreeState({
  children,
  depth = 0,
  tone,
}: {
  children: ReactNode;
  depth?: number;
  tone?: "error";
}) {
  return (
    <p
      className={tone === "error" ? "canvas-tree-state error" : "canvas-tree-state"}
      style={{ paddingInlineStart: `${12 + depth * 14}px` }}
    >
      {children}
    </p>
  );
}
