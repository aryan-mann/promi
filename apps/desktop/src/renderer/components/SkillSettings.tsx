import { fetchSkillDocument, updateSkill } from "@promi/client";
import { MAX_SKILL_DOCUMENT_BYTES, type CoreConnection, type CoreStateEnvelope, type SkillState, type SkillUpdate } from "@promi/protocol";
import { useMutation, useQuery, useQueryClient, queryOptions } from "@tanstack/react-query";
import { useState } from "react";

import {
  coreStateKey,
  settingsStateOptions,
  useCoreConnection,
} from "../app-state-query.js";
import { Switch } from "./ui/switch.js";
import { Eye, Lock, Pencil, Sparkles } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";

import { SettingsIconButton } from "./SettingsSection.js";
import { useSettingsDraft, useSettingsLeaveGuard } from "./SettingsDraftGuard.js";
import { Button } from "./ui/button.js";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog.js";
import { Textarea } from "./ui/textarea.js";

export type SkillCategory = "user" | "packages" | "extras" | "core";

export const SKILL_CATEGORIES: ReadonlyArray<{ value: SkillCategory; label: string }> = [
  { value: "user", label: "User" },
  { value: "packages", label: "Packages" },
  { value: "extras", label: "Optional" },
  { value: "core", label: "Core" },
];

const selectSkills = (
  envelope: Extract<CoreStateEnvelope, { section: "settings" }>,
): SkillState[] => envelope.state.skills;

export function SkillSettings() {
  const connection = useCoreConnection();
  const [category, setCategory] = useState<SkillCategory>("user");
  const [selected, setSelected] = useState<{ skill: SkillState; connection: CoreConnection }>();
  const queryClient = useQueryClient();
  const { data: skills = [] } = useQuery({
    ...settingsStateOptions(connection),
    select: selectSkills,
  });
  const mutation = useMutation({
    mutationFn: ({ id, update }: { id: string; update: SkillUpdate }) => {
      if (!connection) throw new Error("Promi is not connected");
      return updateSkill(connection, id, update);
    },
    onSuccess: () => {
      if (connection) {
        void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
      }
    },
  });
  const pendingId = mutation.isPending ? mutation.variables?.id : undefined;
  const visibleSkills = skillsInCategory(skills, category);

  const counts = Object.fromEntries(SKILL_CATEGORIES.map(({ value }) => [value, skillsInCategory(skills, value).length]));

  return (
    <div className="skills-page" data-semantic-id="skills-settings">
      <div className="skills-tabs" role="tablist" aria-label="Filter skills" data-semantic-id="skill-category-tabs">
        {SKILL_CATEGORIES.map((option) => (
          <button key={option.value} type="button" role="tab" aria-selected={category === option.value}
            className="skills-tab" onClick={() => setCategory(option.value)}>
            {category === option.value ? <motion.span layoutId="skills-tab-pill" className="skills-tab-pill" aria-hidden="true"
              transition={{ type: "spring", stiffness: 520, damping: 40 }} /> : null}
            <span className="skills-tab-label">{option.label}</span>
            <span className="skills-tab-count">{counts[option.value]}</span>
          </button>
        ))}
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={category} className="skills-grid" role="tabpanel"
          initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.16, ease: [0.32, 0.72, 0, 1] }}>
          {visibleSkills.length === 0 ? (
            <SkillCategoryEmpty category={category} />
          ) : visibleSkills.map((skill) => {
            const locked = skill.core || skill.source === "package" || skill.source === "shared";
            const editable = !skill.core && skill.source === "installed";
            return (
              <article className="skill-tile" data-semantic-id="skill-settings-row" data-enabled={skill.enabled} key={skill.id}>
                <div className="skill-tile-head">
                  <span className="skill-tile-icon" aria-hidden="true">{locked ? <Lock /> : <Sparkles />}</span>
                  <strong title={skill.title}>{skill.title}</strong>
                  <Switch
                    checked={skill.enabled}
                    disabled={locked || !connection || mutation.isPending}
                    aria-label={skill.core
                      ? `${skill.title} is always enabled`
                      : skill.source === "package"
                        ? `${skill.title} is managed by its add-on`
                        : locked ? `${skill.title} is managed outside these settings`
                          : `${skill.enabled ? "Disable" : "Enable"} ${skill.title}`}
                    onCheckedChange={(enabled) => {
                      mutation.mutate({ id: skill.id, update: { enabled } });
                    }}
                  />
                  <SettingsIconButton label={`${editable ? "Edit" : "View"} ${skill.title}`} icon={editable ? Pencil : Eye}
                    disabled={!connection} onClick={() => { if (connection) setSelected({ skill, connection }); }} />
                </div>
                <p title={skill.description}>{skill.description}</p>
                {skill.source === "package" ? <span className="skill-tile-note">Managed by its add-on</span>
                  : skill.core ? <span className="skill-tile-note">Always on</span>
                    : locked ? <span className="skill-tile-note">Managed outside these settings</span> : null}
              </article>
            );
          })}
        </motion.div>
      </AnimatePresence>

      {selected ? <SkillDocumentEditor key={selected.skill.id} {...selected} onClose={() => setSelected(undefined)} /> : null}

      {mutation.isError ? (
        <p className="settings-result error" role="alert">
          {mutation.error.message}
        </p>
      ) : pendingId ? (
        <p className="settings-result">Updating {pendingId}…</p>
      ) : null}
    </div>
  );
}

function skillDocumentOptions(connection: CoreConnection, id: string) {
  return queryOptions({ queryKey: ["skill-document", connection.serverId, id] as const,
    queryFn: () => fetchSkillDocument(connection, id), gcTime: 0, refetchOnMount: "always", retry: false });
}

function SkillDocumentEditor({ skill, connection, onClose }: { skill: SkillState; connection: CoreConnection; onClose(): void }) {
  const requestLeave = useSettingsLeaveGuard();
  const queryClient = useQueryClient();
  const options = skillDocumentOptions(connection, skill.id);
  const document = useQuery(options);
  const [draft, setDraft] = useState<{ content: string; original: string; revision: string }>();
  const dirty = draft !== undefined && draft.content !== draft.original;
  useSettingsDraft(dirty);
  const save = useMutation({
    mutationFn: (input: { content: string; revision: string }) => fetchSkillDocument(connection, skill.id, input),
    onSuccess: (next) => {
      queryClient.setQueryData(options.queryKey, next);
      void queryClient.invalidateQueries({ queryKey: coreStateKey(connection, "settings") });
      onClose();
    },
  });
  const close = () => { if (!save.isPending) requestLeave(onClose); };
  const current = document.data;
  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className="sm:max-w-xl" showCloseButton={false} data-semantic-id="skill-document-editor">
      <DialogTitle>{skill.title} · SKILL.md</DialogTitle>
      <DialogDescription>{current?.editable ? "Edit this skill’s main file. Reference files aren’t changed." : "This is the skill’s main file."}</DialogDescription>
      <form className="grid min-w-0 gap-3" onSubmit={(event) => {
        event.preventDefault();
        if (current?.editable && draft && dirty && !save.isPending) save.mutate({ content: draft.content, revision: draft.revision });
      }}>
        {current ? <Textarea aria-label="SKILL.md" className="h-[min(45dvh,22rem)] field-sizing-fixed resize-none font-mono"
          value={draft?.content ?? current.content} readOnly={!current.editable || save.isPending}
          maxLength={MAX_SKILL_DOCUMENT_BYTES} spellCheck={false}
          onChange={(event) => {
            const content = event.currentTarget.value;
            setDraft(draft ? { ...draft, content } : { content, original: current.content, revision: current.revision });
            save.reset();
          }} /> : document.isPending ? <p role="status">Opening SKILL.md…</p> : null}
        {save.error || document.error ? <p className="settings-result error" role="alert">{(save.error ?? document.error)?.message}</p> : null}
        <div className="dialog-actions">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>{current?.editable ? "Cancel" : "Close"}</Button>
          {current?.editable ? <Button type="submit" disabled={!dirty || save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button> : null}
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

export function skillCategory(skill: SkillState): SkillCategory {
  if (skill.source === "package") return "packages";
  if (skill.core) return "core";
  if (skill.source === "built-in") return "extras";
  return "user";
}

export function skillsInCategory(
  skills: readonly SkillState[],
  category: SkillCategory,
): SkillState[] {
  return skills
    .filter((skill) => skillCategory(skill) === category)
    .sort((left, right) => left.title.localeCompare(right.title));
}

function SkillCategoryEmpty({ category }: { readonly category: SkillCategory }) {
  const content = category === "packages"
    ? {
        title: "No package skills available",
        description: "Enable an add-on that includes skills to make them available here.",
      }
    : category === "extras"
      ? {
          title: "No extras available",
          description: "Optional built-in skills appear here when they are installed.",
        }
    : category === "core"
      ? {
          title: "No core skills available",
          description: "Core skills appear here when they are installed.",
        }
      : {
          title: "No user skills installed",
          description: "Add a folder containing a SKILL.md file to the skills directory.",
        };
  return (
    <div className="skills-empty">
      <Sparkles aria-hidden="true" />
      <strong>{content.title}</strong>
      <p>{content.description}</p>
    </div>
  );
}
