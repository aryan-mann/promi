import type { PasswordGate } from "./password-auth.mjs";
import type { IncomingMessage, ServerResponse } from "node:http";
export class PasskeyLogin {
  constructor(root: string, cliGate?: PasswordGate, confirm?: (origin: string) => Promise<boolean>);
  readonly enrolling: boolean;
  openEnrollment(origin: string): string;
  cancelEnrollment(): void;
  list(origin: string | null): { site: string; created: number | null; current: boolean; tag: string }[];
  remove(tag: string): void;
  activate(gate: PasswordGate, owner: string, password: boolean): void;
  stop(): void;
  count(): number;
  reset(): void;
  pair(): { code: string; expires: number };
  exchange(origin: string, body: unknown, address: string): Promise<{ id?: string; options?: unknown; session?: string; registered?: boolean; password?: boolean; pairing?: boolean }>;
}
type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
export function withPasskeys(middleware: Middleware, passkeys: PasskeyLogin | undefined, origin: () => string,
  setCookie: (session: string, secure: boolean, origin: string) => string): Middleware;
