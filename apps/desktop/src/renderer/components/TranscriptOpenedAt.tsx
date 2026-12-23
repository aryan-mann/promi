import { createContext, use, type ReactNode } from "react";

/**
 * The time this transcript was opened. Content newer than this arrived while the user watched, so
 * texting-style bubbles animate in; history that was already there when the chat opened stays still.
 */
const TranscriptOpenedAtContext = createContext(Number.POSITIVE_INFINITY);

export function TranscriptOpenedAtProvider({
  openedAt,
  children,
}: {
  openedAt: number;
  children: ReactNode;
}) {
  return <TranscriptOpenedAtContext value={openedAt}>{children}</TranscriptOpenedAtContext>;
}

export function useArrivedLive(timestamp: number): boolean {
  return timestamp >= use(TranscriptOpenedAtContext);
}
