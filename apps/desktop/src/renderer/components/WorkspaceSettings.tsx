import { addTrustedDirectory, removeTrustedDirectory } from "@promi/client";
import type { CoreConnection, CoreStateEnvelope, TrustedDirectoryAccess } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderPlus, X } from "lucide-react";
import { useState } from "react";

import { invalidateCoreState, settingsStateOptions, useCoreConnection } from "../app-state-query.js";
import { DirectoryAccessSelect } from "./DirectoryAccessSelect.js";
import { homePath } from "../display-path.js";
import { FolderPickerButton } from "./FolderPicker.js";
import { SettingsIconButton, SettingsSection } from "./SettingsSection.js";

const selectFilesystem = (envelope: Extract<CoreStateEnvelope, { section: "settings" }>) =>
  envelope.state.filesystem;

/** Keep trust controls pending until authoritative settings have refreshed. */
function useTrustMutation<Variables, Result>(
  request: (connection: CoreConnection, variables: Variables) => Promise<Result>,
) {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (variables: Variables) => {
      if (!connection) throw new Error("Promi is not connected");
      const result = await request(connection, variables);
      await invalidateCoreState(queryClient, connection, "settings");
      return result;
    },
  });
}

const trustDirectoryRequest = (
  connection: CoreConnection,
  { path, access }: { path: string; access: TrustedDirectoryAccess },
) => addTrustedDirectory(connection, path, access);

export function WorkspaceSettings() {
  const connection = useCoreConnection();
  const settingsQuery = useQuery({ ...settingsStateOptions(connection), select: selectFilesystem });
  const [error, setError] = useState<string>();
  const addDirectoryMutation = useTrustMutation(trustDirectoryRequest);
  const removeDirectoryMutation = useTrustMutation(removeTrustedDirectory);
  const trustedDirectories = settingsQuery.data?.trustedDirectories.filter(folder => folder.path !== settingsQuery.data?.workspaceDirectory);
  const includedDirectories = settingsQuery.data?.includedDirectories ?? [];
  const visibleError = error ?? settingsQuery.error?.message;

  const trustDirectory = async (path: string, access: TrustedDirectoryAccess): Promise<boolean> => {
    setError(undefined);
    try {
      await addDirectoryMutation.mutateAsync({ path, access });
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  };
  const untrustDirectory = async (path: string): Promise<void> => {
    setError(undefined);
    try {
      await removeDirectoryMutation.mutateAsync(path);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const addFolder = (path: string) => {
    if (path === settingsQuery.data?.workspaceDirectory || trustedDirectories?.some(folder => folder.path === path)) return;
    void trustDirectory(path, "read");
  };

  return (
    <SettingsSection title="Folders Promi can use" action={
      <FolderPickerButton title="Add a folder" chooseLabel="Add" disabled={!connection || !settingsQuery.data || addDirectoryMutation.isPending}
        onChoose={addFolder}>
        <FolderPlus aria-hidden="true" />{addDirectoryMutation.isPending ? "Adding…" : "Add folder"}
      </FolderPickerButton>
    }>
      <div data-semantic-id="workspace-settings">
        {visibleError ? <p className="text-[var(--danger-text)]" role="alert" data-semantic-id="settings-error">{visibleError}</p> : null}
        {!settingsQuery.data && !settingsQuery.error ? <p role="status">Loading folders…</p> : null}
        {trustedDirectories?.length ? <ul className="settings-folder-list" data-semantic-id="trusted-directories-settings">
          {trustedDirectories.map(folder => <li key={folder.path}>
            <code title={folder.path}>{homePath(folder.path)}</code>
            <DirectoryAccessSelect value={folder.access} onChange={access => void trustDirectory(folder.path, access)} label={`Access for ${folder.path}`} />
            <SettingsIconButton label={`Remove ${folder.path}`} icon={X} disabled={removeDirectoryMutation.isPending} onClick={() => void untrustDirectory(folder.path)} />
          </li>)}
        </ul> : settingsQuery.data ? <p className="settings-folder-empty">No additional folders</p> : null}
        {includedDirectories.length > 0 ? <section className="settings-included-folders" aria-label="Included core folders" data-semantic-id="included-core-folders">
          <h4>Included core folders</h4>
          <ul className="settings-included-folder-list">
            {includedDirectories.map(folder => {
              const access = folder.access === "read-write" ? "Read and write" : "Read only";
              return <li key={folder.path} title={`${folder.path} · ${access}`}>
                <code>{homePath(folder.path)}</code><span className="sr-only"> · {access}</span>
              </li>;
            })}
          </ul>
        </section> : null}
      </div>
    </SettingsSection>
  );
}
