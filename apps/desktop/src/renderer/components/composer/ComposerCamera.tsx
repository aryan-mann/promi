import { Camera } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "../ui/button.js";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "../ui/dialog.js";

/** No camera access until Camera is chosen. Only an explicitly accepted still goes to the uploader. */
export function ComposerCamera({ disabled, onSave, onClose, finalFocus }: {
  disabled: boolean;
  onSave(file: File): void;
  onClose(): void;
  finalFocus: RefObject<HTMLButtonElement | null>;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  const [captured, setCaptured] = useState(false);
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (captured) return;
    let disposed = false;
    let stream: MediaStream | undefined;
    const stop = () => stream?.getTracks().forEach(track => track.stop());
    const start = async () => {
      // Defer past any development-only effect teardown before asking for permission.
      await Promise.resolve();
      if (disposed) return;
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Camera is unavailable here. Use a secure connection or attach a photo from Files.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        if (disposed || !video.current) { stop(); return; }
        video.current.srcObject = stream;
        await video.current.play();
        if (!disposed) setReady(true);
      } catch (cause) {
        stop();
        if (!disposed) setError(cause instanceof DOMException && cause.name === "NotAllowedError"
          ? "Camera access was denied. Allow camera access or choose Files instead."
          : "Couldn’t start the camera. Check that it’s connected and not in use.");
      }
    };
    void start();
    return () => { disposed = true; stop(); };
  }, [captured]);

  const takePhoto = () => {
    const source = video.current, canvas = still.current, context = canvas?.getContext("2d");
    if (!source?.videoWidth || !source.videoHeight || !canvas || !context) return;
    canvas.width = source.videoWidth;
    canvas.height = source.videoHeight;
    context.drawImage(source, 0, 0);
    setReady(false);
    setCaptured(true);
  };
  const attach = () => {
    const canvas = still.current;
    if (!canvas) return;
    setSaving(true);
    canvas.toBlob(blob => {
      if (still.current !== canvas) return;
      setSaving(false);
      if (blob) onSave(new File([blob], "Photo.jpg", { type: "image/jpeg" }));
      else setError("Couldn’t save the photo. Try taking another one.");
    }, "image/jpeg", 0.92);
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-xl" data-semantic-id="composer-camera" finalFocus={finalFocus}>
        <DialogTitle>Camera</DialogTitle>
        <div className="grid place-items-center overflow-hidden rounded-lg bg-muted">
          {!captured && !error ? <video className="max-h-[55dvh] w-full" ref={video} muted playsInline aria-label="Camera preview" /> : null}
          <canvas hidden={!captured} className="max-h-[55dvh] max-w-full" ref={still} aria-label="Photo preview" />
        </div>
        {error ? <p role="alert">{error}</p> : !captured && !ready ? <p role="status">Waiting for camera…</p> : null}
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          {captured ? <>
            <Button type="button" variant="outline" disabled={saving} onClick={() => { setError(undefined); setCaptured(false); }}>Retake</Button>
            <Button type="button" disabled={disabled || saving} onClick={attach}>Attach photo</Button>
          </> : <Button type="button" disabled={!ready || disabled} onClick={takePhoto}><Camera />Take photo</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
