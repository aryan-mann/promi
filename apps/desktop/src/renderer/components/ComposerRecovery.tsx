import type { ReactNode } from "react";

export function ComposerRecovery({ message, children }: { message: string; children?: ReactNode }) {
  return (
    <div className="composer-area">
      <div className="flex min-h-16 flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
        <span className="text-sm text-muted-foreground" role="status">{message}</span>
        {children ? <div className="flex flex-wrap items-center gap-2">{children}</div> : null}
      </div>
    </div>
  );
}
