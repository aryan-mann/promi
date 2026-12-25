import { CoreHttpError, updateUserInfo } from "@promi/client";
import type { UserInfoFile } from "@promi/protocol";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { useUserInfoQuery } from "../user-info-query.js";
import { Button } from "./ui/button.js";
import { useSettingsDraft } from "./SettingsDraftGuard.js";
import { SettingsInfo } from "./SettingsSection.js";
import { Textarea } from "./ui/textarea.js";

export function UserPreferencesSettings() {
  const connection = useCoreConnection();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<{ core: string; initial: UserInfoFile }>();
  const core = `${connection?.serverId}:${connection?.httpOrigin}`;
  const { query, key } = useUserInfoQuery(connection);

  const value = query.data ?? (editing?.core === core ? editing.initial : undefined);
  if (value) {
    return (
      <UserPreferencesEditor
        key={core}
        value={value}
        refreshing={!query.data || query.isPlaceholderData || query.isError}
        onDirty={() => setEditing({ core, initial: value })}
        onClose={() => setEditing(undefined)}
        onSaved={(updated) => {
          queryClient.setQueryData(key, updated);
          setEditing(undefined);
        }}
      />
    );
  }

  if (query.isPending) {
    return (
      <div className="settings-row settings-row-stack user-preferences-settings">
        <div>
          <strong>Personalization</strong>
          <p>Loading what Promi knows about you…</p>
        </div>
      </div>
    );
  }
  if (query.error || !query.data) {
    const unavailable = query.error instanceof CoreHttpError && query.error.status === 404;
    return (
      <div className="settings-row settings-row-stack user-preferences-settings">
        <div>
          <strong>Personalization</strong>
          <p className={unavailable ? undefined : "settings-result error"}>
            {unavailable
              ? "Personalization is unavailable right now. Reopen Promi, then try again."
              : "Could not load your preferences."}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

}

function UserPreferencesEditor({
  value,
  refreshing,
  onDirty,
  onClose,
  onSaved,
}: {
  value: UserInfoFile;
  refreshing: boolean;
  onDirty(): void;
  onClose(): void;
  onSaved(value: UserInfoFile): void;
}) {
  const connection = useCoreConnection();
  const [edit, setEdit] = useState<{ text: string; base: UserInfoFile }>();
  const draft = edit?.text ?? value.content;
  const conflict = edit !== undefined && edit.base.revision !== value.revision;
  useSettingsDraft(edit !== undefined);
  const mutation = useMutation({
    mutationFn: async ({ text, base }: NonNullable<typeof edit>) => {
      if (!connection) throw new Error("Promi is not connected");
      return updateUserInfo(connection, { content: text, revision: base.revision });
    },
    onSuccess: (updated) => { setEdit(undefined); onSaved(updated); },
  });

  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!edit || conflict || refreshing) return;
    onDirty();
    mutation.mutate(edit);
  };

  return (
    <form className="settings-row settings-row-stack user-preferences-settings" onSubmit={save}>
      <div className="settings-line-head">
        <label className="settings-line-title" htmlFor="profile-notes">Personalization</label>
        <SettingsInfo title="Personalization">These notes guide Promi in every chat. Include preferences like tone or response length. Leave out passwords and other secrets.</SettingsInfo>
      </div>
      <Textarea
        id="profile-notes"
        placeholder="What should Promi know about you? How should it respond?"
        className="user-preferences-editor"
        value={draft}
        onChange={(event) => {
          const text = event.target.value;
          const base = edit?.base ?? value;
          setEdit(text === value.content ? undefined : { text, base });
          onDirty();
          mutation.reset();
        }}
        aria-label="Personalization preferences"
        spellCheck
        disabled={mutation.isPending}
      />
      {conflict ? <p className="settings-result" role="status">Personalization changed while you were editing. Your draft is still here to copy before you cancel.</p> : null}
      {edit ? <div className="user-preferences-actions">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={mutation.isPending}
          onClick={() => { setEdit(undefined); mutation.reset(); onClose(); }}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={!edit || conflict || refreshing || mutation.isPending || !connection}
        >
          {mutation.isPending ? "Saving…" : "Save"}
        </Button>
      </div> : null}
      {mutation.error ? (
        <p className="settings-result error">
          {mutation.error instanceof Error
            ? mutation.error.message
            : "Could not save your preferences."}
        </p>
      ) : null}
    </form>
  );
}
