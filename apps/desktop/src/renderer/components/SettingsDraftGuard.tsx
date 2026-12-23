import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createSettingsDraftRegistry } from "../settings-drafts.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";

interface SettingsDraftGuard {
  register(): () => void;
  requestLeave(action: () => void): void;
  /** Number of editors holding unsaved drafts right now. */
  dirtyCount: number;
}
const DraftContext = createContext<SettingsDraftGuard | undefined>(undefined);

export function SettingsDraftProvider({ children }: { children: ReactNode }) {
  const [registry] = useState(createSettingsDraftRegistry);
  const [pending, setPending] = useState<{ action(): void }>();
  const requestLeave = useCallback((action: () => void) => {
    if (registry.hasUnsavedChanges()) setPending({ action });
    else action();
  }, [registry]);
  const [dirtyCount, setDirtyCount] = useState(0);
  const register = useCallback(() => {
    const release = registry.register();
    setDirtyCount((count) => count + 1);
    let released = false;
    return () => { if (released) return; released = true; release(); setDirtyCount((count) => count - 1); };
  }, [registry]);
  const guard = useMemo(() => ({ register, requestLeave, dirtyCount }), [register, requestLeave, dirtyCount]);
  return <DraftContext value={guard}>
    {children}
    <Dialog open={pending !== undefined} onOpenChange={(open) => { if (!open) setPending(undefined); }}>
      <DialogContent data-semantic-id="discard-settings-draft">
        <DialogTitle>Discard unsaved changes?</DialogTitle>
        <DialogDescription>You have unsaved changes on this settings page. Discard them to leave?</DialogDescription>
        <div className="dialog-actions">
          <Button type="button" variant="outline" onClick={() => setPending(undefined)}>Keep editing</Button>
          <Button type="button" variant="destructive" onClick={() => {
            const action = pending?.action;
            setPending(undefined);
            action?.();
          }}>Discard changes</Button>
        </div>
      </DialogContent>
    </Dialog>
  </DraftContext>;
}

/** Editors can also render outside Settings; in that case the local navigation guard is absent. */
export function useSettingsDraft(dirty: boolean): void {
  const register = use(DraftContext)?.register;
  useEffect(() => {
    if (dirty && register) return register();
  }, [dirty, register]);
}

export function useSettingsLeaveGuard(): SettingsDraftGuard["requestLeave"] {
  const guard = use(DraftContext);
  if (!guard) throw new Error("Settings draft guard is unavailable");
  return guard.requestLeave;
}

/** True while any settings editor holds an unsaved draft. */
export function useSettingsDirty(): boolean {
  return (use(DraftContext)?.dirtyCount ?? 0) > 0;
}
