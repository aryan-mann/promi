import type { ChatTagDefinition } from "@promi/protocol";
import type { z } from "zod";
import type { sessionKindSchema, storedSessionSchema } from "./stored-session.js";

export type SessionKind = z.infer<typeof sessionKindSchema>;
export type StoredSession = z.infer<typeof storedSessionSchema>;
export type StoredSessionInput = z.input<typeof storedSessionSchema>;

export interface StoreSnapshot {
  sessions: StoredSession[];
  tags: ChatTagDefinition[];
}

export interface UnreadRepliesRow {
  chat_id: string;
  count: number;
  first_unread_at: number;
}

export interface SubthreadRow {
  chat_id: string;
  relation: string;
  archived_by_chat_id: string | null;
}

export interface ChatRow {
  id: string;
  surface_id: string | null;
  target_label: string | null;
  provider: string | null;
  page: string | null;
  reference: Uint8Array | null;
  source: string | null;
  session_file: string;
  automation_run: number;
  visibility: string | null;
  visibility_set_by: string | null;
  cwd: string | null;
  title: string;
  user_managed_title: number;
  kind: string;
  created_at: number;
  updated_at: number;
  last_message_at: number;
  message_count: number;
  last_completed_at: number | null;
  last_notification_at: number | null;
  last_viewed_at: number | null;
  import_source: string | null;
  model_ref: string | null;
  archived: number;
  pinned: number;
  snoozed_till: number | null;
  temporary: number;
  parent_chat_id: string | null;
  emoji: string | null;
  emoji_set_by: string | null;
  display_mode: string | null;
  snooze_set_by: string | null;
}
export interface ChatInfoRow {
  chat_id: string;
  title: string;
  description: string;
  created_at: number;
}
export interface ChatTagRow {
  chat_id: string;
  tag_id: string;
}
export interface TrustedDirectoryRow {
  chat_id: string;
  path: string;
  access: string;
}
export interface ChatResourceRow {
  chat_id: string;
  title: string;
  description: string;
  uri: string;
}
export interface ProjectRow {
  id: string;
  name: string;
  directory: string;
  coordinator_chat_id: string;
  created_at: number;
  updated_at: number;
  position: number | null;
  snoozed_till: number | null;
  archived: number;
}
export interface ProjectThreadRow {
  project_id: string;
  chat_id: string;
  name: string;
  goal: string;
  created_at: number;
  previous_cwd?: string | null;
  added_grant?: number;
}

export interface TagRow {
  id: string;
  name: string;
  description: string;
  color: string;
}
