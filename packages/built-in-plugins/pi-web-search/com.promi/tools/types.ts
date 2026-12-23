// Provider/result logic ported from pi-web-search@1.7.0 (MIT, ttttmr).
export type ProviderKind = "google" | "openai" | "xai" | "anthropic" | "deepseek" | "ollama" | "unsupported";
export interface Source { title: string; url: string }
export interface SearchResultDetail { title?: string; url?: string; query?: string; source?: string; pageAge?: string | null; citedText?: string; status?: string; type?: string; raw?: unknown }
export interface NativeSearchCallDetail { id?: string; provider: ProviderKind; status?: string; actionType?: string; queries?: string[]; urls?: string[]; raw?: unknown }
export interface StreamResult { text: string; sources?: Source[]; providerKind?: ProviderKind; nativeSearchUsed?: boolean; nativeSearchEvents?: string[]; nativeSearchCalls?: NativeSearchCallDetail[]; searchQueries?: string[]; searchResults?: SearchResultDetail[]; citations?: SearchResultDetail[]; groundingMetadata?: unknown; urlContextMetadata?: unknown }
export function isRecord(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === "object" && !Array.isArray(value); }
export function record(value: unknown): Record<string, unknown> { return isRecord(value) ? value : {}; }
export function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
export function text(value: unknown): string | undefined { return typeof value === "string" ? value : undefined; }
export function strings(value: unknown): string[] { return array(value).filter((v): v is string => typeof v === "string"); }
