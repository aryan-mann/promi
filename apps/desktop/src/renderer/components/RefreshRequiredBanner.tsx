import { ComposerRecovery } from "./ComposerRecovery.js";
import { RefreshCw } from "lucide-react";
import { useRef, useState } from "react";
import { saveDraftsBeforeRefresh } from "../refresh-drafts.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog.js";
import "./refresh-required-banner.css";

export function RefreshRequiredBanner() {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const keepPageOpenRef = useRef<HTMLButtonElement>(null);
  const loadUpdate = () => {
    setError(undefined);
    try {
      saveDraftsBeforeRefresh();
      window.location.reload();
    } catch (cause) {
      setError(`The page was not refreshed. ${cause instanceof Error ? cause.message : "Drafts could not be saved."} Copy or save your work before trying again.`);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <ComposerRecovery message="Refresh Promi to continue.">
        <DialogTrigger render={<Button type="button" variant="outline" size="sm" />}>Refresh</DialogTrigger>
      </ComposerRecovery>
      <DialogContent className="update-ready-dialog" data-semantic-id="load-update-confirmation" initialFocus={keepPageOpenRef}>
        <div className="update-ready-icon" aria-hidden="true"><RefreshCw /></div>
        <DialogTitle className="update-ready-title">An update is ready</DialogTitle>
        <DialogDescription className="update-ready-description">
          Load the latest Promi to continue.
          <span className="update-ready-note">Unsaved file edits and forms aren’t saved.</span>
        </DialogDescription>
        {error ? <p className="update-ready-error" role="alert">{error}</p> : null}
        <div className="update-ready-actions">
          <Button type="button" onClick={loadUpdate}>Save and Load</Button>
          <Button ref={keepPageOpenRef} type="button" variant="outline" onClick={() => setOpen(false)}>Keep Page Open</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
