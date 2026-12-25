/** Exact adjacent launcher API; structural I/O contracts match the implementation's injectable interfaces. */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
export interface PasswordVerifier { version: 1; salt: string; hash: string }
export interface PasswordOutput { write(text: string): unknown }
export type PasswordInput = { isTTY?: false } | {
  isTTY: boolean; isRaw?: boolean;
  setRawMode(raw: boolean): unknown; setEncoding(encoding: string): unknown;
  on(event: string, listener: (data: string) => void): unknown;
  off(event: string, listener: (data: string) => void): unknown;
  pause(): unknown; resume(): unknown;
};
export function passwordProfileRoot(env?: Readonly<NodeJS.ProcessEnv>): string;
export function preparePasswordVerifier(env?: Readonly<NodeJS.ProcessEnv>): PasswordVerifier | undefined;
export function consumePasswordVerifier(env?: NodeJS.ProcessEnv): PasswordVerifier | undefined;
export function hasPasswordVerifier(env?: Readonly<NodeJS.ProcessEnv>): boolean;
export function requirePasswordVerifier(env?: NodeJS.ProcessEnv, options?: { input?: PasswordInput; output?: PasswordOutput }): Promise<PasswordVerifier | undefined>;
export function replacePasswordVerifier(env?: NodeJS.ProcessEnv, options?: { input?: PasswordInput; output?: PasswordOutput }): Promise<PasswordVerifier>;
export function remotePasswordGate(password: string): PasswordGate;
export class PasswordGate {
  constructor(verifier: PasswordVerifier | undefined);
  readonly enabled: boolean;
  readonly verifierId: string | undefined;
  verify(password: unknown, address?: string): true | undefined;
  issueSession(): string;
  authenticate(password: unknown, address?: string): string | undefined;
  authorized(token: string | undefined): boolean;
  protectSocket(token: string | undefined, socket: Duplex, disconnect: () => void): void;
}
export function sessionCookieName(secure: boolean, origin: string): string;
export function sessionCookie(request: Pick<IncomingMessage, "headers">, secure: boolean, origin: string): string | undefined;
export function setSessionCookie(token: string, secure: boolean, origin: string): string;
export interface PasswordRequest {
  headers: IncomingMessage["headers"]; url?: string; method?: string; socket: { remoteAddress?: string };
  on(event: "data", listener: (chunk: { toString(): string }) => void): unknown;
  on(event: "end", listener: () => void): unknown;
}
export interface PasswordResponse { writeHead(status: number, headers: Record<string, string>): unknown; end(value?: string): unknown }
export function createBrowserPasswordMiddleware(gate: PasswordGate, options: { secure: boolean; origin: () => string }): (request: PasswordRequest, response: PasswordResponse, next: () => void) => void;
