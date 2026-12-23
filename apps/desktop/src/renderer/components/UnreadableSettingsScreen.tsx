import { reloadApp, resetUnreadableSettingsFile } from "@promi/client";
import type { CoreStateEnvelope, UnreadableSettingsFile } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bootstrapStateOptions, coreStateKey, useCoreConnection } from "../app-state-query.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";

const selectUnreadableFiles = (envelope: Extract<CoreStateEnvelope, { section: "bootstrap" }>) =>
  envelope.state.unreadableSettingsFiles;

const fileLabels: Record<UnreadableSettingsFile["file"], { name: string; reset: string }> = {
  config: {
    name: "settings",
    reset: "Promi settings return to their defaults, with command protection on.",
  },
  "trusted-directories": {
    name: "trusted folders",
    reset: "Folders you trusted for every chat are removed; you can add them again in Settings.",
  },
};

/** Blocks the app while a hand-edited settings file is broken, rather than silently replacing it. */
export function UnreadableSettingsScreen() {
  const connection = useCoreConnection();
  const { data: files = [] } = useQuery({
    ...bootstrapStateOptions(connection),
    select: selectUnreadableFiles,
  });
  const file = files[0];
  if (!file) return null;
  return <UnreadableSettingsDialog key={file.path} file={file} />;
}

function UnreadableSettingsDialog({ file }: { file: UnreadableSettingsFile }) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const refreshState = () => {
    if (!connection) return;
    for (const section of ["bootstrap", "settings", "models"] as const) {
      void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, section) });
    }
  };
  const retry = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      return reloadApp(connection);
    },
    onSuccess: refreshState,
  });
  const reset = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Promi is not connected");
      return resetUnreadableSettingsFile(connection, file.file);
    },
    onSuccess: refreshState,
  });
  const pending = retry.isPending || reset.isPending;
  const error = retry.error ?? reset.error;
  const label = fileLabels[file.file];

  return (
    <Dialog open disablePointerDismissal>
      <DialogContent showCloseButton={false} data-semantic-id="unreadable-settings-file">
        <DialogTitle>Your {label.name} file can’t be read</DialogTitle>
        <DialogDescription>
          Promi won’t use or overwrite it until it’s fixed. Correct the file and try again, or reset it.
        </DialogDescription>
        <code className="unreadable-settings-path">{file.path}</code>
        <p className="maintenance-error" role="alert">{file.message}</p>
        <p className="maintenance-note">
          {label.reset} The current file is kept next to it as a <code>.corrupt-</code> copy.
        </p>
        {error ? <p className="maintenance-error" role="alert">{error.message}</p> : null}
        <div className="dialog-actions">
          <Button type="button" variant="outline" disabled={!connection || pending} onClick={() => reset.mutate()}>
            {reset.isPending ? "Resetting…" : "Reset to defaults"}
          </Button>
          <Button type="button" disabled={!connection || pending} onClick={() => retry.mutate()}>
            {retry.isPending ? "Checking…" : "Try again"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
