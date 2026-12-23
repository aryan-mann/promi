import { Dialog } from "@base-ui/react/dialog";
import { Eraser, Pen, PencilLine } from "lucide-react";
import { type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";

import { Button } from "../ui/button.js";
import { inkBounds } from "./sketch-ink.js";
import { toast } from "../ui/toast.js";

type SketchTool = "pen" | "eraser";

const PEN_WIDTH = 3;
const ERASER_WIDTH = 28;
/** The saved image's longest side; a phone canvas at device resolution is far larger than a model needs. */
const MAX_EXPORT_SIDE = 1600;
/** Space kept around the drawing when the saved image is cropped to it, in CSS pixels. */
const SAVE_MARGIN = 24;


/**
 * Phones: the sketch button in the bar under the composer. It opens a full-height drawing sheet;
 * Save attaches the drawing to the message as an image, Cancel throws it away.
 */
export function ComposerSketchButton({ disabled, onSave }: {
  disabled: boolean;
  onSave(file: File): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger render={<Button unstyled />} className="mobile-composer-action" data-testid="composer-sketch"
        disabled={disabled} aria-label="Sketch" title="Sketch">
        <PencilLine aria-hidden="true" />
      </Dialog.Trigger>
      <SketchSheet onSave={(file) => { onSave(file); setOpen(false); }} disabled={disabled} />
    </Dialog.Root>
  );
}

type SketchProps = { disabled: boolean; onSave(file: File): void; finalFocus?: RefObject<HTMLButtonElement | null> };

export function ComposerSketch({ onClose, ...props }: SketchProps & { onClose(): void }) {
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <SketchSheet {...props} />
  </Dialog.Root>;
}

function SketchSheet({ finalFocus, ...props }: SketchProps) {
  return (
    <Dialog.Portal>
      <Dialog.Popup className="composer-sketch-sheet" data-testid="composer-sketch-sheet" finalFocus={finalFocus}>
        <SketchPad {...props} />
      </Dialog.Popup>
    </Dialog.Portal>
  );
}

function SketchPad({ onSave, disabled }: SketchProps) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stroke = useRef<{ pointerId: number; x: number; y: number }>(undefined);
  const [tool, setTool] = useState<SketchTool>("pen");
  const [drawn, setDrawn] = useState(false);
  const [saving, setSaving] = useState(false);

  // Match the canvas to its frame at device resolution, keeping what is already drawn.
  useEffect(() => {
    const element = canvas.current;
    const container = frame.current;
    if (!element || !container) return;
    const resize = () => {
      const scale = window.devicePixelRatio || 1;
      const width = Math.round(container.clientWidth * scale);
      const height = Math.round(container.clientHeight * scale);
      if (width === element.width && height === element.height) return;
      const previous = document.createElement("canvas");
      previous.width = element.width;
      previous.height = element.height;
      if (element.width > 0 && element.height > 0) previous.getContext("2d")?.drawImage(element, 0, 0);
      element.width = width;
      element.height = height;
      element.getContext("2d")?.drawImage(previous, 0, 0);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const point = (event: { clientX: number; clientY: number }) => {
    const element = canvas.current;
    if (!element) return undefined;
    const bounds = element.getBoundingClientRect();
    const scale = element.width / Math.max(bounds.width, 1);
    return { x: (event.clientX - bounds.left) * scale, y: (event.clientY - bounds.top) * scale, scale };
  };

  const drawSegment = (from: { x: number; y: number }, to: { x: number; y: number }, scale: number) => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    context.globalCompositeOperation = tool === "eraser" ? "destination-out" : "source-over";
    context.strokeStyle = getComputedStyle(element).color;
    context.lineWidth = (tool === "eraser" ? ERASER_WIDTH : PEN_WIDTH) * scale;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
  };

  const startStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    if (stroke.current) return;
    const at = point(event);
    if (!at) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    stroke.current = { pointerId: event.pointerId, x: at.x, y: at.y };
    // A tap leaves a dot.
    drawSegment(at, at, at.scale);
    if (tool === "pen") setDrawn(true);
  };

  const continueStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    const current = stroke.current;
    if (current?.pointerId !== event.pointerId) return;
    const samples = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const sample of samples.length > 0 ? samples : [event.nativeEvent]) {
      const at = point(sample);
      if (!at) continue;
      drawSegment(current, at, at.scale);
      current.x = at.x;
      current.y = at.y;
    }
  };

  const endStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    if (stroke.current?.pointerId === event.pointerId) stroke.current = undefined;
  };

  const save = () => {
    const element = canvas.current;
    if (!element || element.width === 0 || element.height === 0) return;
    const scale = element.width / Math.max(element.getBoundingClientRect().width, 1);
    const area = inkBounds(element, Math.round(SAVE_MARGIN * scale));
    if (!area) {
      toast.add({ title: "The sketch is empty", description: "Draw something, or tap Cancel." });
      return;
    }
    const fit = Math.min(1, MAX_EXPORT_SIDE / Math.max(area.width, area.height));
    const output = document.createElement("canvas");
    output.width = Math.max(1, Math.round(area.width * fit));
    output.height = Math.max(1, Math.round(area.height * fit));
    const context = output.getContext("2d");
    if (!context) return;
    // The drawing surface's own colour, so the image looks like what was drawn.
    context.fillStyle = getComputedStyle(element).backgroundColor;
    context.fillRect(0, 0, output.width, output.height);
    context.drawImage(element, area.x, area.y, area.width, area.height, 0, 0, output.width, output.height);
    setSaving(true);
    output.toBlob((blob) => {
      setSaving(false);
      if (!blob) {
        toast.add({ title: "Couldn't save the sketch", description: "Try again.", type: "error" });
        return;
      }
      onSave(new File([blob], "Sketch.png", { type: "image/png" }));
    }, "image/png");
  };

  return (
    <>
      <Dialog.Title className="sr-only">Sketch</Dialog.Title>
      <div className="composer-sketch-header">
        <Dialog.Close render={<Button type="button" variant="outline" />} data-testid="composer-sketch-cancel">Cancel</Dialog.Close>
        <Button type="button" data-testid="composer-sketch-save" disabled={disabled || !drawn || saving} onClick={save}>Save</Button>
      </div>
      <div ref={frame} className="composer-sketch-frame">
        <canvas
          ref={canvas}
          className="composer-sketch-canvas"
          data-testid="composer-sketch-canvas"
          aria-label="Drawing area"
          onPointerDown={startStroke}
          onPointerMove={continueStroke}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
        />
      </div>
      <div className="composer-sketch-tools" role="radiogroup" aria-label="Drawing tool">
        <Button type="button" unstyled className="composer-sketch-tool" role="radio" aria-checked={tool === "pen"}
          aria-label="Pen" title="Pen" data-testid="composer-sketch-pen" onClick={() => setTool("pen")}>
          <Pen aria-hidden="true" />
        </Button>
        <Button type="button" unstyled className="composer-sketch-tool" role="radio" aria-checked={tool === "eraser"}
          aria-label="Eraser" title="Eraser" data-testid="composer-sketch-eraser" onClick={() => setTool("eraser")}>
          <Eraser aria-hidden="true" />
        </Button>
      </div>
    </>
  );
}
