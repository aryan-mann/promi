import { uploadChatFile } from "@promi/client";
import { MAX_SESSION_IMAGES, sessionImageSchema, type CoreConnection } from "@promi/protocol";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { z } from "zod";

import { MAX_COMPOSER_DOCUMENTS, MAX_COMPOSER_FILE_BYTES, type ComposerDocumentAttachment } from "../../composer-attachments.js";
import { flushComposerDrafts, saveComposerDraftForRefresh, type ComposerDraft } from "../../composer-draft.js";
import { registerRefreshDraftSaver } from "../../refresh-drafts.js";
import { SessionDraftStore } from "../../session-memory-cache.js";
import { toast } from "../ui/toast.js";
import { applyComposerImageDraft, composerImagePayload, isSupportedImageType, readImage, type ComposerImage } from "./attachment-images.js";

// Unsent attachments are user-authored work, so they are never silently evicted.
const composerImagesSchema = z.array(sessionImageSchema.extend({ id: z.string(), name: z.string() }));
const composerDocumentsSchema = z.array(z.object({
  id: z.string(), name: z.string(),
  kind: z.enum(["file", "text", "pdf", "word", "spreadsheet", "presentation", "open-document", "ebook"]),
  size: z.number(), path: z.string().optional(), text: z.string(), images: z.array(sessionImageSchema),
  warnings: z.array(z.string()), truncated: z.boolean(),
}));
const composerImageDrafts = new SessionDraftStore<readonly ComposerImage[]>({
  key: "promi-composer-images", parse: (value) => composerImagesSchema.parse(value),
});
const composerDocumentDrafts = new SessionDraftStore<readonly ComposerDocumentAttachment[]>({
  key: "promi-composer-documents", parse: (value) => composerDocumentsSchema.parse(value),
});
registerRefreshDraftSaver(() => {
  composerImageDrafts.saveForRefresh();
  composerDocumentDrafts.saveForRefresh();
});

function readComposerImages(sessionId: string | undefined): ComposerImage[] {
  return sessionId ? [...(composerImageDrafts.get(sessionId) ?? [])] : [];
}

const emptyDocuments: readonly ComposerDocumentAttachment[] = [];
function readComposerDocuments(sessionId: string | undefined): readonly ComposerDocumentAttachment[] {
  return (sessionId && composerDocumentDrafts.get(sessionId)) || emptyDocuments;
}

/** Keep unsent attachments tied to the chat, including uploads that finish after navigation. */
export function useComposerAttachments(
  connection: CoreConnection | undefined,
  sessionId: string | undefined,
  sendingDisabled: boolean,
  textRef: RefObject<string>,
) {
  const [attachmentPending, setAttachmentPending] = useState(false);
  const attachmentOperation = useRef(false);
  const disabled = sendingDisabled || attachmentPending;
  const [images, setImages] = useState<ComposerImage[]>(() => readComposerImages(sessionId));
  const documents = useSyncExternalStore(
    useCallback(listener => sessionId ? composerDocumentDrafts.subscribe(sessionId, listener) : () => {}, [sessionId]),
    useCallback(() => readComposerDocuments(sessionId), [sessionId]),
    () => emptyDocuments,
  );
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const documentsRef = useRef(documents);
  documentsRef.current = documents;

  useEffect(() => registerRefreshDraftSaver(() => {
    if (attachmentOperation.current) throw new Error("Wait for attachments to finish loading.");
    saveComposerDraftForRefresh(sessionId, textRef.current);
    if (!sessionId && (imagesRef.current.length || documentsRef.current.length)) {
      throw new Error("Save your attachments before loading the update.");
    }
    if (sessionId) {
      composerImageDrafts.set(sessionId, imagesRef.current);
    }
    composerImageDrafts.saveForRefresh();
    composerDocumentDrafts.saveForRefresh();
  }), [sessionId, textRef]);

  // A browser reload does not run React unmount cleanup. Persist committed
  // attachment changes while this session-keyed composer is still mounted.
  useEffect(() => {
    if (!sessionId) return;
    if (images.length > 0) composerImageDrafts.set(sessionId, images);
    else composerImageDrafts.delete(sessionId);
  }, [sessionId, images]);

  useEffect(
    () => () => {
      flushComposerDrafts(sessionId);
      if (!sessionId) return;
      if (imagesRef.current.length > 0) composerImageDrafts.set(sessionId, imagesRef.current);
      else composerImageDrafts.delete(sessionId);
    },
    [sessionId],
  );

  const showAttachmentError = useCallback((message: string): void => {
    toast.add({ title: "Could not attach file", description: message, type: "error" });
  }, []);

  const addFiles = useCallback(
    async (files: readonly File[]): Promise<void> => {
      if (disabled || files.length === 0 || attachmentOperation.current) return;
      if (!connection || !sessionId) { showAttachmentError("Open a chat to attach a file"); return; }
      if (documentsRef.current.length + files.length > MAX_COMPOSER_DOCUMENTS) {
        showAttachmentError(`You can attach up to ${MAX_COMPOSER_DOCUMENTS} files`);
        return;
      }
      if (files.some(file => file.size > MAX_COMPOSER_FILE_BYTES)) {
        showAttachmentError("Files must be 20 MB or smaller");
        return;
      }
      attachmentOperation.current = true;
      setAttachmentPending(true);
      let imageCount = imagesRef.current.length
        + documentsRef.current.reduce((count, document) => count + document.images.length, 0);
      try {
        for (const file of files) {
          // Vision is optional; the original is saved even if preview preparation fails.
          const upload = await uploadChatFile(connection, sessionId, file);
          const image = imageCount < MAX_SESSION_IMAGES && isSupportedImageType(file.type)
            ? await readImage(file).catch(() => undefined) : undefined;
          if (image) imageCount++;
          const attachment: ComposerDocumentAttachment = {
            ...upload, id: upload.path, kind: "file", text: "",
            images: image ? [composerImagePayload(image)] : [], warnings: [], truncated: false,
          };
          // Save each successful upload immediately, even if a later upload fails or the
          // user switches away while a request is in flight.
          composerDocumentDrafts.set(sessionId, [...readComposerDocuments(sessionId), attachment]);
        }
      } catch (error) {
        showAttachmentError(error instanceof Error ? error.message : "Could not attach this file");
      } finally {
        attachmentOperation.current = false;
        setAttachmentPending(false);
      }
    },
    [connection, sessionId, disabled, showAttachmentError],
  );

  const restoreImages = useCallback((draft: ComposerDraft): void => {
    const restored = applyComposerImageDraft(imagesRef.current, draft);
    imagesRef.current = restored;
    setImages(restored);
  }, []);

  const clearSent = (sentDocuments: readonly ComposerDocumentAttachment[]): void => {
    if (sessionId) {
      composerImageDrafts.delete(sessionId);
      const sent = new Set(sentDocuments.map(document => document.id));
      const remaining = readComposerDocuments(sessionId).filter(document => !sent.has(document.id));
      if (remaining.length) composerDocumentDrafts.set(sessionId, remaining);
      else composerDocumentDrafts.delete(sessionId);
    }
    imagesRef.current = [];
    documentsRef.current = readComposerDocuments(sessionId);
    setImages([]);
  };

  const removeDocument = useCallback((id: string): void => {
    if (!sessionId) return;
    const remaining = readComposerDocuments(sessionId).filter(item => item.id !== id);
    if (remaining.length) composerDocumentDrafts.set(sessionId, remaining);
    else composerDocumentDrafts.delete(sessionId);
  }, [sessionId]);
  const fileChips = useMemo(() => documents.filter(document => !document.path || document.images.length === 0), [documents]);
  const inlineImages = useMemo(() => [
    ...images.map(image => ({ image, remove: () => setImages(current => current.filter(item => item.id !== image.id)) })),
    ...documents.flatMap(document => document.path ? document.images.map((image, index) => ({
      image: { ...image, id: JSON.stringify([document.id, index]), name: document.name },
      remove: () => removeDocument(document.id),
    })) : []),
  ], [documents, images, removeDocument]);
  const previewImages = useMemo(() => inlineImages.map(({ image }) => image), [inlineImages]);

  return {
    attachmentPending, images, documents, addFiles, restoreImages, clearSent, showAttachmentError,
    fileChips, inlineImages, previewImages, removeDocument,
  };
}
