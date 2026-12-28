import { CredentialUnavailableError, type NativeCredentialFetchInit } from "@promi/runtime/plugins";
import { summary } from "./attachments.ts";
import { address, afterTime, botAccount, destination, history, invalid, label, message, record, snowflake,
  type Account, type Link, type Message, type Post, type ReadPage } from "./channel.ts";

type RequestDiscord = (url: string, init: NativeCredentialFetchInit) => Promise<Response>;
const base = "https://discord.com/api/v10";
const unknownDelivery = "Delivery is uncertain. Check Discord before sending again; do not retry automatically.";
function named(data: unknown): Account {
  if (!record(data)) throw invalid();
  return { id: snowflake(data.id), name: label(data.name) };
}
async function json(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > 2_000_000) throw invalid();
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally { await reader.cancel().catch(() => {}); }
}

export class Discord {
  private readonly request: RequestDiscord;
  constructor(request: RequestDiscord) { this.request = request; }

  private async call(path: string, method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET", body?: FormData | string) {
    let response: Response;
    try {
      response = await this.request(base + path, {
        method, body, signal: AbortSignal.timeout(15_000),
        headers: { "User-Agent": "DiscordBot (https://github.com/aryan-mann/promi, 0.0.1)",
          ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}) },
      });
    } catch (error) {
      if (error instanceof CredentialUnavailableError) throw error;
      throw new Error(method === "GET" ? "Could not reach Discord. Check your connection and Vault access." : unknownDelivery);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      switch (response.status) {
        case 401: throw new Error("Discord rejected the bot token. Check the raw token in Vault, without a Bot prefix.");
        case 413: throw new Error("Discord rejected the upload size. Reduce the attachments before sending.");
        case 403: throw new Error(body instanceof FormData
          ? "Check Send Messages and Attach Files permissions in this Discord destination."
          : "Discord refused access. Check the bot's channel permissions.");
        case 404: throw new Error("Discord couldn't find that server, channel or message for this bot.");
        case 429: throw new Error("Discord is rate limiting this bot. Wait before trying again.");
        default: throw new Error(method !== "GET" && response.status >= 500 ? unknownDelivery : `Discord request failed (HTTP ${response.status}).`);
      }
    }
    if (response.status === 204) return null;
    try { return await json(response); }
    catch { throw new Error(method === "GET" ? "Could not read the Discord response." : unknownDelivery); }
  }

  async account(): Promise<Account> {
    return botAccount(await this.call("/users/@me"));
  }
  async list(server?: string) {
    const result = await this.call(server ? `/guilds/${snowflake(server)}/channels` : "/users/@me/guilds?limit=100");
    if (!Array.isArray(result)) throw invalid();
    if (!server) return { servers: result.map(named) };
    const channels = result.filter(row => record(row) && (row.type === 0 || row.type === 5) && row.guild_id === server);
    return { server, channels: channels.slice(0, 100).map(row => ({ ...named(row), url: `https://discord.com/channels/${server}/${snowflake(row.id)}` })) };
  }
  async resolve(input: string, expected?: Link): Promise<Link> {
    const { id, guild } = address(input);
    const account = await this.account();
    if (expected && account.id !== expected.account.id) throw new Error("Bot identity changed. Link this chat again.");
    const channel = destination(await this.call(`/channels/${id}`), id, guild);
    if (expected && channel.url !== expected.channel.url) throw new Error("Destination changed. Link this chat again.");
    return { account, channel };
  }

  private async single(link: Link, id: string) {
    const row = await this.call(`/channels/${link.channel.id}/messages/${snowflake(id)}`);
    if (!record(row) || row.id !== id || row.channel_id !== link.channel.id) throw invalid();
    const item = message(row, link);
    if (!item) throw new Error("Expected an ordinary message, not a webhook or system post.");
    return item;
  }
  async read(link: Link, input: ReadPage, mentionsOnly = false) {
    const { channel } = link;
    const { limit = 10, before, after, around, since } = input;
    if ([before, after, around, since, input.message].filter(v => v !== undefined).length > 1) throw new Error("Choose one position: message, before, after, around or since.");
    if (input.message) return { channel, messages: [await this.single(link, input.message)] };
    const query = new URLSearchParams({ limit: String(limit) });
    if (before) query.set("before", snowflake(before));
    if (after) query.set("after", snowflake(after));
    if (around) query.set("around", snowflake(around));
    if (since) query.set("after", afterTime(since));
    const page = history(await this.call(`/channels/${channel.id}/messages?${query}`), channel.id, limit);
    // Keep the leading edge in the direction of travel. A size-limited result must not
    // advance its continuation past an omitted row, including when reading backwards.
    const forward = Boolean(after || since);
    const messages: Message[] = [];
    let size = 0, scanned = 0, edge: string | undefined;
    for (const { raw, id } of forward ? page : page.reverse()) {
      const item = message(raw, link);
      if (item && (!mentionsOnly || (item.mentionsMe && !item.fromSelf))) {
        if (messages.length === 10 && mentionsOnly) break;
        if ((size += JSON.stringify(item).length) > 24000) break;
        messages.push(item);
      }
      edge = id; scanned++;
    }
    if (!forward) messages.reverse();
    return { channel, messages, scanned, next: edge ? (forward ? { after: edge } : { before: edge }) : null,
      mayHaveMore: page.length === limit || scanned < page.length, latestId: forward ? edge : page[0]?.id };
  }

  private writable({ channel }: Link) {
    if (channel.archived || channel.locked) throw new Error("This thread is archived or locked. No change made.");
  }
  private receipt({ channel, account }: Link, receipt: unknown, expectedId?: string) {
    if (!record(receipt) || receipt.channel_id !== channel.id || !record(receipt.author) || receipt.author.id !== account.id ||
        (expectedId && receipt.id !== expectedId)) throw new Error(unknownDelivery);
    try {
      const id = snowflake(receipt.id);
      return { id, channel: channel.id, url: `${channel.url}/${id}` };
    } catch { throw new Error(unknownDelivery); }
  }
  async send(link: Link, post: Post) {
    this.writable(link);
    const channel = link.channel;
    const files = post.attachments;
    const payload = JSON.stringify({ content: post.text, flags: 4,
      allowed_mentions: { parse: [], replied_user: false, users: post.mention ? [snowflake(post.mention)] : [] },
      ...(post.replyTo ? { message_reference: { type: 0, channel_id: channel.id, message_id: snowflake(post.replyTo), fail_if_not_exists: true } } : {}),
      ...(files.length ? { attachments: files.map(({ filename, description }, id) => ({ id, filename, description })) } : {}) });
    let body: FormData | string = payload;
    if (files.length) {
      body = new FormData(); body.set("payload_json", payload);
      for (const [i, { filename, data }] of files.entries()) body.set(`files[${i}]`, data, filename);
    }
    const receipt = await this.call(`/channels/${channel.id}/messages`, "POST", body);
    if (post.replyTo && (!record(receipt) || !record(receipt.message_reference) || receipt.message_reference.message_id !== post.replyTo)) throw new Error(unknownDelivery);
    const message = this.receipt(link, receipt);
    if (!files.length) return message;
    const confirmed = record(receipt) ? receipt.attachments : undefined;
    if (!Array.isArray(confirmed) || confirmed.length !== files.length || !files.every(({ filename, data }) =>
      confirmed.some((a: unknown) => record(a) && a.filename === filename && a.size === data.size))) {
      throw new Error(`Posted ${message.url}, but could not verify all attachments. Check Discord; do not resend automatically.`);
    }
    return { ...message, files: files.map(summary) };
  }
  async edit(link: Link, id: string, text: string) {
    this.writable(link);
    if (!(await this.single(link, id)).fromSelf) throw new Error("Only the connected bot's own posts can be updated.");
    const receipt = await this.call(`/channels/${link.channel.id}/messages/${id}`, "PATCH",
      JSON.stringify({ content: text, allowed_mentions: { parse: [], replied_user: false } }));
    return this.receipt(link, receipt, id);
  }
  async threads(link: Link) {
    const { guild, id } = link.channel;
    if (link.channel.parent) throw new Error("List active threads from the parent channel.");
    const page = await this.call(`/guilds/${guild}/threads/active`);
    if (!record(page) || !Array.isArray(page.threads)) throw invalid();
    const found = page.threads.filter(t => record(t) && t.parent_id === id && t.guild_id === guild);
    return { threads: found.slice(0, 100).map(t => destination(t, snowflake(t.id), guild)), truncated: found.length > 100 };
  }
  async startThread(link: Link, id: string, name: string) {
    const { channel } = link;
    if (channel.parent || !name.trim()) throw new Error("Use a parent channel and nonempty thread name.");
    const data = await this.call(`/channels/${channel.id}/messages/${snowflake(id)}/threads`, "POST", JSON.stringify({ name: name.trim() }));
    try {
      const thread = destination(data, id, channel.guild);
      if (thread.parent !== channel.id) throw invalid();
      return { thread };
    } catch { throw new Error(unknownDelivery); }
  }
  async joinThread(link: Link) {
    this.writable(link);
    if (!link.channel.parent) throw new Error("Use a thread ID to join.");
    await this.call(`/channels/${link.channel.id}/thread-members/@me`, "PUT");
    return { joined: link.channel.id };
  }
  async signal(link: Link, action: "typing" | "react" | "unreact", id?: string, emoji?: string) {
    this.writable(link);
    const path = `/channels/${link.channel.id}`;
    if (action === "typing") {
      if (id || emoji) throw new Error("Typing only needs the channel.");
      await this.call(`${path}/typing`, "POST");
    } else {
      if (!emoji || !/^(?:[A-Za-z0-9_]{2,32}:[1-9]\d{15,19}|[\p{Emoji}\uFE0F\u200D\u20E3\p{Emoji_Modifier}]+)$/u.test(emoji)) throw new Error("Use a Unicode emoji or custom name:id.");
      await this.call(`${path}/messages/${snowflake(id)}/reactions/${encodeURIComponent(emoji)}/@me`, action === "react" ? "PUT" : "DELETE");
    }
    return { channel: link.channel.id, action, message: id };
  }
}
