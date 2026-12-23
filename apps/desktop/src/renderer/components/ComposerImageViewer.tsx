import { ChevronLeft, ChevronRight } from "lucide-react";
import type { KeyboardEvent } from "react";

import { Button } from "./ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "./ui/dialog.js";

export interface ComposerImagePreview {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly data: string;
}

export function adjacentImageId(
  images: readonly ComposerImagePreview[],
  selectedId: string,
  direction: -1 | 1,
): string | undefined {
  if (images.length === 0) return undefined;
  const selectedIndex = images.findIndex((image) => image.id === selectedId);
  if (selectedIndex < 0) return images[0]?.id;
  return images[(selectedIndex + direction + images.length) % images.length]?.id;
}

export function ComposerImageViewer({
  images,
  selectedId,
  onSelectedIdChange,
}: {
  images: readonly ComposerImagePreview[];
  selectedId: string | undefined;
  onSelectedIdChange(id: string | undefined): void;
}) {
  const selectedIndex = selectedId
    ? images.findIndex((image) => image.id === selectedId)
    : -1;
  const selectedImage = selectedIndex >= 0 ? images[selectedIndex] : undefined;
  const multipleImages = images.length > 1;

  const move = (direction: -1 | 1) => {
    if (!selectedImage) return;
    onSelectedIdChange(adjacentImageId(images, selectedImage.id, direction));
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" && multipleImages) {
      event.preventDefault();
      move(-1);
    } else if (event.key === "ArrowRight" && multipleImages) {
      event.preventDefault();
      move(1);
    }
  };

  return (
    <Dialog
      open={Boolean(selectedImage)}
      onOpenChange={(open) => {
        if (!open) onSelectedIdChange(undefined);
      }}
    >
      <DialogContent
        className="composer-image-viewer"
        overlayClassName="composer-image-viewer-overlay"
        data-semantic-id="composer-image-viewer"
        onKeyDown={handleKeyDown}
      >
        <DialogTitle className="sr-only">
          {selectedImage?.name ?? "Attached image"}
        </DialogTitle>
        <DialogDescription className="sr-only">
          Attached image preview. Use the left and right arrow keys to move between images.
        </DialogDescription>
        {selectedImage ? (
          <div className="composer-image-viewer-stage">
            {multipleImages ? (
              <Button
                type="button"
                variant="secondary"
                size="icon"
                className="composer-image-viewer-previous"
                onClick={() => move(-1)}
                aria-label="Previous attached image"
              >
                <ChevronLeft aria-hidden="true" />
              </Button>
            ) : null}
            <img
              src={`data:${selectedImage.mimeType};base64,${selectedImage.data}`}
              alt={selectedImage.name}
            />
            {multipleImages ? (
              <Button
                type="button"
                variant="secondary"
                size="icon"
                className="composer-image-viewer-next"
                onClick={() => move(1)}
                aria-label="Next attached image"
              >
                <ChevronRight aria-hidden="true" />
              </Button>
            ) : null}
            {multipleImages ? (
              <span className="composer-image-viewer-count">
                {selectedIndex + 1} / {images.length}
              </span>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
