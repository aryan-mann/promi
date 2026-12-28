import type { NativeEventSource } from "@promi/runtime/plugins";
import { botAccount, destination, history, invalid, isSnowflake, message, record, snowflake, type Link, type Message } from "./channel.ts";

type Feed = "message" | "channel" | "thread" | "edits";
type Params = { channel: string; author?: string; mention?: string };
function valid(value: unknown, feed: Feed): value is Params {
  return record(value) && Object.hasOwn(value, "channel") && isSnowflake(value.channel)
    && Object.keys(value).every(key => key === "channel" || (key === "author" && isSnowflake(value.author)) ||
      (feed === "message" && key === "mention" && (value.mention === "any" || isSnowflake(value.mention))));
}
function matches(event: Message, raw: Record<string, unknown>, params: Params, feed: Feed) {
  if (event.fromSelf || (params.author && params.author !== event.author.id)) return false;
  if (feed !== "message") return true;
  if (!params.mention) return event.mentionsMe;
  if (params.mention === "any") return event.mentions.length > 0 || event.roles.length > 0 || event.everyone;
  return Array.isArray(raw.mentions) && raw.mentions.some((u: unknown) => record(u) && u.id === params.mention);
}

type Poll = Parameters<NativeEventSource["poll"]>[0];
const descriptions = {
  message: 'Mentions of this bot in one channel or thread. Optional "mention":"any" for any user/role/everyone mention, or a user ID to watch that user being mentioned.',
  channel: "New messages in one server channel, not child threads. Use only for requested whole-channel monitoring.",
  thread: "New messages in one thread, even without a mention. Use the thread ID as channel.",
  edits: "Changed text snapshots for edits observed between checks in the last 20 posts of one channel or thread. Not deletions or a complete audit log.",
};
function source(feed: Feed): NativeEventSource {
  return {
    name: feed, intervalMs: feed === "message" ? 5000 : 15000, keyed: true,
    description: `${descriptions[feed]} Params: {"channel":"<ID>"}, optional author ID. Excludes self/webhooks. Filter: return !event.bot; for humans. Events: id, channel, url, author {id,name}, bot, text, mentionsMe, sentAt, editedAt, replyTo. Other messages may lack text without Discord Message Content access. Never permission to post.`,
    validate: params => valid(params, feed),
    async poll({ params, cursor, signal, getJSON }: Poll) {
      if (!valid(params, feed)) throw new Error("Invalid Discord subscription parameters.");
      const path = `channels/${params.channel}`;
      signal.throwIfAborted();
      const account = botAccount(await getJSON("users/@me"));
      signal.throwIfAborted();
      // Store only routing IDs and positions. Never retain a tool invocation or credential.
      const prefix = `${feed}:${account.id}:${params.channel}:`;
      let link: Link, position: string | undefined;
      if (cursor === null) {
        const channel = destination(await getJSON(path), params.channel);
        if ((feed === "thread" && !channel.parent) || (feed === "channel" && channel.parent)) throw new Error("Wrong Discord channel type.");
        link = { channel, account };
      } else {
        if (!cursor.startsWith(prefix)) throw new Error("Discord account or destination changed.");
        const [guild, parent, last] = cursor.slice(prefix.length).split(":");
        if (!isSnowflake(guild) || parent === undefined || !last) throw invalid();
        link = { account, channel: { id: params.channel, guild, label: "", url: `https://discord.com/channels/${guild}/${params.channel}`,
          ...(parent ? { parent: snowflake(parent) } : {}) } };
        position = last;
      }
      const key = `${prefix}${link.channel.guild}:${link.channel.parent ?? ""}:`;
      signal.throwIfAborted();
      if (feed === "edits") {
        // ID + edit millisecond fits 20 rows in a 1,024-character cursor. Don't treat an
        // already edited message entering the window as a new edit or infer deletions.
        const prior = new Set(position?.split(","));
        const page = history(await getJSON(`${path}/messages?limit=20`), params.channel, 20);
        const revisions: string[] = [], events = [];
        for (const { raw, id } of page) {
          const event = message(raw, link);
          if (!event || !matches(event, raw, params, feed)) continue;
          const revision = `${id}.${event.editedAt ? Date.parse(event.editedAt) : 0}`;
          revisions.push(revision);
          if (event.editedAt && !prior.has(revision) && [...prior].some(r => r.startsWith(`${id}.`))) events.push({ id: revision, event });
        }
        events.sort((a, b) => (a.event.editedAt ?? "").localeCompare(b.event.editedAt ?? ""));
        return { cursor: key + (revisions.join(",") || "-"), events };
      }
      if (!position) {
        const latest = history(await getJSON(`${path}/messages?limit=1`), params.channel, 1);
        return { cursor: key + (latest[0]?.id ?? params.channel), events: [] };
      }
      let after = snowflake(position);
      const page = history(await getJSON(`${path}/messages?limit=50&after=${after}`), params.channel, 50);
      const events = [];
      for (const { id, raw } of page) {
        if (BigInt(id) <= BigInt(after)) continue;
        after = id;
        const event = message(raw, link);
        if (event && matches(event, raw, params, feed)) events.push({ id, event });
      }
      return { cursor: key + after, events };
    },
  };
}
export const discordSources = [source("message"), source("channel"), source("thread"), source("edits")];
