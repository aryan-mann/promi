// Discord identifiers are strings throughout. Neither links nor event payloads grant authority.
export type Destination = { id: string; label: string; url: string; guild: string; parent?: string; archived?: boolean; locked?: boolean };
export type Account = { id: string; name: string };
export type Link = { channel: Destination; account: Account };
export type Post = { text?: string; mention?: string; attachments: readonly import("./attachments.ts").Attachment[]; replyTo?: string };
export type ReadPage = { limit?: number; before?: string; after?: string; around?: string; message?: string; since?: string };

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
export function isSnowflake(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{15,19}$/u.test(value) && BigInt(value) <= 0xffffffffffffffffn;
}
export function snowflake(value: unknown): string {
  if (!isSnowflake(value)) throw new Error("Expected a numeric Discord ID.");
  return value;
}
export const invalid = () => new Error("Discord returned unexpected data.");
export function label(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw invalid();
  return value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").slice(0, 100);
}
export function botAccount(user: unknown): Account {
  if (!record(user) || user.bot !== true) throw new Error("Use a Discord bot, not a personal account.");
  return { id: snowflake(user.id), name: label(user.username) };
}
export function destination(data: unknown, id: string, expectedGuild?: string): Destination {
  if (!record(data) || data.id !== id || (expectedGuild && data.guild_id !== expectedGuild)) throw invalid();
  const guild = snowflake(data.guild_id);
  const channel = { id, label: label(data.name), guild, url: `https://discord.com/channels/${guild}/${id}` };
  if (data.type === 0 || data.type === 5) return channel;
  if ((data.type === 10 || data.type === 11 || data.type === 12) && record(data.thread_metadata)) {
    return { ...channel, parent: snowflake(data.parent_id), archived: data.thread_metadata.archived === true, locked: data.thread_metadata.locked === true };
  }
  throw new Error("Choose a server text channel or accessible thread, not a DM or forum parent.");
}
export function address(input: string) {
  const parts = /^https:\/\/discord\.com\/channels\/(\d+)\/(\d+)\/?$/u.exec(input);
  return { id: snowflake(parts ? parts[2] : input), guild: parts ? snowflake(parts[1]) : undefined };
}

const epoch = 1420070400000;
export function afterTime(input: string) {
  const time = Date.parse(input);
  if (!/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/u.test(input) || !Number.isFinite(time) || time <= epoch || time > Date.now()) {
    throw new Error("Use an ISO timestamp with timezone after 2015-01-01 and no later than now.");
  }
  return String((BigInt(time - epoch) << 22n) - 1n);
}
function timestamp(value: unknown) {
  if (value == null) return null;
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw invalid();
  return new Date(value).toISOString();
}
export function history(data: unknown, channel: string, limit: number) {
  if (!Array.isArray(data) || data.length > limit) throw invalid();
  return data.map((raw: unknown) => {
    if (!record(raw) || raw.channel_id !== channel) throw invalid();
    return { id: snowflake(raw.id), raw };
  }).sort((a, b) => Number(BigInt(a.id) - BigInt(b.id)));
}

/** Share a small event shape between live intake and on-demand catch-up. No signed CDN URLs,
 * quoted bodies, embeds or unbounded user lists are copied into durable history. */
export function message(raw: Record<string, unknown>, link: Link) {
  const { account, channel } = link;
  if (raw.webhook_id || (raw.type !== 0 && raw.type !== 19)) return;
  if (raw.channel_id !== channel.id || !record(raw.author) || !Array.isArray(raw.mentions) || typeof raw.content !== "string") throw invalid();
  const id = snowflake(raw.id);
  const author = { id: snowflake(raw.author.id), name: label(raw.author.username) };
  const users = raw.mentions.map((u: unknown) => snowflake(record(u) && u.id));
  const roles = Array.isArray(raw.mention_roles) ? raw.mention_roles.map(snowflake) : [];
  const reply = record(raw.message_reference) && raw.type === 19 ? raw.message_reference : undefined;
  const attachments = Array.isArray(raw.attachments) ? raw.attachments : [];
  const event = {
    id, channel: channel.id, ...(channel.parent ? { parent: channel.parent } : {}), guild: channel.guild, url: `${channel.url}/${id}`,
    sentAt: timestamp(raw.timestamp) ?? new Date(epoch + Number(BigInt(id) >> 22n)).toISOString(), editedAt: timestamp(raw.edited_timestamp),
    author, bot: raw.author.bot === true, fromSelf: author.id === account.id, mentionsMe: users.includes(account.id),
    mentions: users.slice(0, 20), roles: roles.slice(0, 20), everyone: raw.mention_everyone === true,
    ...(reply && isSnowflake(reply.message_id) ? { replyTo: reply.message_id } : {}),
    ...(record(raw.thread) && isSnowflake(raw.thread.id) ? { thread: raw.thread.id } : {}),
    text: raw.content.slice(0, 4000), truncated: raw.content.length > 4000,
    attachmentCount: attachments.length,
    files: attachments.slice(0, 5).flatMap((a: unknown) => record(a) && typeof a.filename === "string" ? [label(a.filename)] : []),
    ...(raw.content === "" ? { note: "Empty or hidden by Discord. Check Message Content access." } : {}),
  };
  while (JSON.stringify(event).length > 8192 && event.text.length) {
    event.text = event.text.slice(0, Math.floor(event.text.length / 2)); event.truncated = true;
  }
  return event;
}
export type Message = NonNullable<ReturnType<typeof message>>;
