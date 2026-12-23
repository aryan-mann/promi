import { callComputer } from "@promi/client";
import type { ComputerOpened, CoreConnection } from "@promi/protocol";

/** Video only. Signaling uses the approved host session; input never rides a view-only peer. */
export async function connectComputerVideo(connection: CoreConnection, chatId: string, opened: ComputerOpened,
  video: HTMLVideoElement, signal: AbortSignal, failed: () => void): Promise<void> {
  const peer = new RTCPeerConnection({ iceServers: [] });
  const close = () => { peer.close(); video.srcObject = null; };
  signal.addEventListener("abort", close, { once: true });
  peer.ontrack = (event) => {
    if (signal.aborted || event.track.kind !== "video") { failed(); return; }
    video.srcObject = new MediaStream([event.track]);
    void video.play().catch(failed);
  };
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === "failed" || peer.connectionState === "disconnected") failed();
  };
  try {
    signal.throwIfAborted();
    peer.addTransceiver("video", { direction: "recvonly" });
    await peer.setLocalDescription(await peer.createOffer());
    await waitForIce(peer, signal);
    signal.throwIfAborted();
    const sdp = peer.localDescription?.sdp;
    if (!sdp) throw new Error("Video could not connect");
    const result = await callComputer(connection, chatId, opened.session.id, opened.accessToken,
      { operation: "signal", signal: { type: "offer", sdp } }, signal);
    if (result.operation !== "signal" || result.signal.type !== "answer"
      || /(?:^|\r?\n)m=(?:audio|application)\s/u.test(result.signal.sdp)) throw new Error("Only video is supported");
    signal.throwIfAborted();
    await peer.setRemoteDescription(result.signal);
    signal.throwIfAborted();
  } catch (error) { close(); signal.removeEventListener("abort", close); throw error; }
}

async function waitForIce(peer: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  if (peer.iceGatheringState === "complete") return;
  const timeout = AbortSignal.timeout(10_000);
  const combined = AbortSignal.any([signal, timeout]);
  await new Promise<void>((resolve, reject) => {
    const clean = () => { peer.removeEventListener("icegatheringstatechange", changed); combined.removeEventListener("abort", abort); };
    const changed = () => { if (peer.iceGatheringState === "complete") { clean(); resolve(); } };
    const abort = () => { clean(); reject(new Error("Video connection ended")); };
    peer.addEventListener("icegatheringstatechange", changed);
    combined.addEventListener("abort", abort, { once: true });
    if (combined.aborted) abort(); else changed();
  });
}

/** Map the visible contain-fitted image, refusing clicks in the letterbox. */
export function computerPoint(rect: { left: number; top: number; width: number; height: number },
  target: { width: number; height: number }, clientX: number, clientY: number): { x: number; y: number } | undefined {
  const scale = Math.min(rect.width / target.width, rect.height / target.height);
  if (!Number.isFinite(scale) || scale <= 0) return undefined;
  const x = (clientX - rect.left - (rect.width - target.width * scale) / 2) / scale;
  const y = (clientY - rect.top - (rect.height - target.height * scale) / 2) / scale;
  return x >= 0 && x < target.width && y >= 0 && y < target.height ? { x, y } : undefined;
}
