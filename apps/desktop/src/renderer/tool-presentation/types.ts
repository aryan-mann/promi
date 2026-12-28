export type ToolActivityStatus = "complete" | "error" | "in-progress";

export interface ToolResultPresentation {
  readonly id?: string;
  readonly content: readonly { readonly type: string; readonly text?: string; readonly index?: number }[];
  readonly details?: unknown;
  readonly isError?: boolean;
  readonly status?: string;
}

export interface RawToolActivity {
  readonly id: string;
  readonly toolName: string;
  readonly input: unknown;
  readonly usageHint?: string;
  readonly result?: ToolResultPresentation;
  readonly assistantStatus?: string;
}

export interface NormalizedToolActivity {
  readonly id: string;
  readonly toolName: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly result?: ToolResultPresentation;
  readonly status: ToolActivityStatus;
  readonly sourceToolName: string;
  readonly usageHint?: string;
}

export interface ToolPresentation {
  readonly id: string;
  matches(toolName: string): boolean;
  groupKey?(
    input: Readonly<Record<string, unknown>>,
    result: ToolResultPresentation | undefined,
  ): string;
  shortDescription(
    input: Readonly<Record<string, unknown>>,
    result: ToolResultPresentation | undefined,
    status: ToolActivityStatus,
  ): string;
  longDescription(
    input: Readonly<Record<string, unknown>>,
    result: ToolResultPresentation | undefined,
    status: ToolActivityStatus,
  ): string;
  pluralizedDescription(
    count: number,
    activities: readonly NormalizedToolActivity[],
  ): string;
}

export interface PresentedToolActivity {
  readonly activity: NormalizedToolActivity;
  readonly longDescription: string;
}

export interface ToolActivityPresentation {
  readonly summary: string;
  readonly status: ToolActivityStatus;
  readonly activities: readonly PresentedToolActivity[];
}
