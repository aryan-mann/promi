import { randomUUID } from "node:crypto";
import type { SessionMessage } from "@promi/protocol";

export function content(message: SessionMessage) { return message.images.length ? [{ type: "text" as const, text: message.text }, ...message.images.map(image => ({ type: "image" as const, ...image }))] : message.text; }
export function prefix(text: string, count: number) { return Array.from(text).slice(0, count).join(""); }
export function slug(title: string) { return `${title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48).replace(/-$/g, "") || "thread"}-${randomUUID().slice(0, 8)}`; }
