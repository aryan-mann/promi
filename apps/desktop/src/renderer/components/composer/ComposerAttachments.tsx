import { Camera, FileText, MousePointer2, Paperclip, PencilLine, Plus, X } from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { documentKindLabel, type ComposerDocumentAttachment } from "../../composer-attachments.js";
import { Button } from "../ui/button.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.js";
import { ComposerCamera } from "./ComposerCamera.js";
import { ComposerSketch } from "./ComposerSketch.js";
import type { ComposerImage } from "./attachment-images.js";

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function ComposerAttachmentChips({ mobile, fileChips, inlineImages, removeDocument, setPreviewImageId }: {
  mobile: boolean;
  fileChips: readonly ComposerDocumentAttachment[];
  inlineImages: readonly { image: ComposerImage; remove(): void }[];
  removeDocument(id: string): void;
  setPreviewImageId(id: string): void;
}) {
  return (
    <>
      {fileChips.length > 0 ? (
        <div className="composer-documents" aria-label="Attached documents">
          {fileChips.map((document) => (
            <div className="composer-document" key={document.id}>
              <FileText aria-hidden="true" />
              <span>
                <strong title={document.name}>{document.name}</strong>
                <small>
                  {documentKindLabel(document.kind)} · {formatFileSize(document.size)}
                  {document.warnings.length > 0 || document.truncated ? " · Limited" : ""}
                </small>
              </span>
              <Button unstyled
                type="button"
                className={mobile ? "mobile-composer-document-remove" : "composer-document-remove"}
                onClick={() => removeDocument(document.id)}
                aria-label={`Remove ${document.name}`}
                title={`Remove ${document.name}`}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      {inlineImages.length > 0 ? (
        <div className="composer-images" aria-label="Attached images">
          {inlineImages.map(({ image, remove }) => (
            <div className="composer-image" key={image.id}>
              <Button unstyled
                type="button"
                className="composer-image-preview"
                onClick={() => setPreviewImageId(image.id)}
                aria-label={`View ${image.name}`}
                title={`View ${image.name}`}
              >
                <img
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt=""
                />
              </Button>
              <Button unstyled
                type="button"
                className={mobile ? "mobile-composer-image-remove" : "composer-image-remove"}
                onClick={remove}
                aria-label={`Remove ${image.name}`}
                title={`Remove ${image.name}`}
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

/** The hidden system file picker behind an attach button. */
function FilePickerInput({ ref, addFiles }: {
  ref: RefObject<HTMLInputElement | null>;
  addFiles(files: readonly File[]): Promise<void>;
}) {
  return (
    <input ref={ref} type="file" multiple hidden tabIndex={-1} aria-hidden="true"
      onChange={(event) => {
        const files = [...(event.currentTarget.files ?? [])];
        event.currentTarget.value = "";
        void addFiles(files);
      }} />
  );
}

export function ComposerAttachmentPicker({ disabled, addFiles, onPick }: {
  onPick?: () => void;
  disabled: boolean;
  addFiles(files: readonly File[]): Promise<void>;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [tool, setTool] = useState<"sketch" | "camera">();
  const close = () => setTool(undefined);
  const save = (file: File) => {
    if (disabled) return;
    close();
    void addFiles([file]);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger ref={trigger} disabled={disabled} aria-label="Add attachment" title="Add attachment"
          render={<Button type="button" size="icon" className="circle attach" data-testid="composer-attach" />}>
          <Plus size={17} strokeWidth={2} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-40" aria-label="Add attachment"
          data-semantic-id="composer-attachment-menu" finalFocus={tool ? false : trigger}>
          {onPick && <DropdownMenuItem disabled={disabled} onClick={onPick}><MousePointer2 />Pick</DropdownMenuItem>}
          <DropdownMenuItem disabled={disabled} onClick={() => setTool("sketch")}><PencilLine />Sketch</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled} onClick={() => setTool("camera")}><Camera />Camera</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled} onClick={() => fileInput.current?.click()}><Paperclip />Files</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <FilePickerInput ref={fileInput} addFiles={addFiles} />
      {tool === "sketch" ? <ComposerSketch onClose={close} onSave={save} finalFocus={trigger} disabled={disabled} /> : null}
      {tool === "camera" ? <ComposerCamera onClose={close} onSave={save} finalFocus={trigger} disabled={disabled} /> : null}
    </>
  );
}

/** Phones: the paperclip in the bar under the composer. The system picker offers photos, the camera and files. */
export function MobileComposerAttachButton({ disabled, addFiles, onPick }: {
  onPick?: () => void;
  disabled: boolean;
  addFiles(files: readonly File[]): Promise<void>;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger disabled={disabled} aria-label="Add attachment" title="Add attachment"
          render={<Button type="button" unstyled className="mobile-composer-action" data-testid="composer-attach" />}>
          <Paperclip aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" sideOffset={8} data-semantic-id="composer-attachment-menu">
          <DropdownMenuItem className="min-h-11" onClick={() => fileInput.current?.click()}><Paperclip />Photos or files</DropdownMenuItem>
          {onPick && <DropdownMenuItem className="min-h-11" onClick={onPick}><MousePointer2 />Pick</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      <FilePickerInput ref={fileInput} addFiles={addFiles} />
    </>
  );
}
