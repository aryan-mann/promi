import { fetchSessionFileImage } from "@promi/client";
import type { CanvasImageFileContent, CoreConnection } from "@promi/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { Button } from "../components/ui/button.js";
import { useCanvas } from "./actions.js";
import { CanvasFileName } from "./CanvasFileName.js";
import { fileContentOptions } from "./file-queries.js";
import { CanvasContentHead } from "./CanvasContentHead.js";

type ImageLoad =
  | { status: "loading" }
  | { status: "ready"; source: string }
  | { status: "error"; message: string };

export function ImageCanvas({
  file,
  headerAction,
}: {
  file: CanvasImageFileContent;
  headerAction?: ReactNode;
}) {
  const connection = useCoreConnection();
  const { sessionId } = useCanvas();
  const queryClient = useQueryClient();
  const contentOptions = fileContentOptions(connection, sessionId, file.path);
  const [reloadKey, setReloadKey] = useState(0);

  return (
    <section className="canvas-file">
      <CanvasContentHead className="canvas-file-head" title={<CanvasFileName name={file.name} path={file.path} />}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh image"
          title="Refresh"
          disabled={!connection}
          onClick={() => {
            setReloadKey((current) => current + 1);
            void queryClient.invalidateQueries({ queryKey: contentOptions.queryKey });
          }}
        >
          <RefreshCw aria-hidden="true" />
        </Button>
        {headerAction}
      </CanvasContentHead>
      {connection ? (
        <ImagePreview
          key={`${connection.httpOrigin}:${file.revision}:${String(reloadKey)}`}
          connection={connection}
          file={file}
          sessionId={sessionId}
        />
      ) : (
        <div className="canvas-image-preview" data-semantic-id="image-file-preview">
          <p className="canvas-file-state">Reconnecting…</p>
        </div>
      )}
    </section>
  );
}

function ImagePreview({
  connection,
  file,
  sessionId,
}: {
  connection: CoreConnection;
  file: CanvasImageFileContent;
  sessionId: string;
}) {
  const [load, setLoad] = useState<ImageLoad>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetchSessionFileImage(connection, sessionId, file.path, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setLoad({ status: "ready", source: objectUrl });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoad({
          status: "error",
          message: error instanceof Error ? error.message : "Unable to load image",
        });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [connection, file.path, sessionId]);

  return (
    <div className="canvas-image-preview" data-semantic-id="image-file-preview">
      {load.status === "ready" ? (
        <img src={load.source} alt={file.name} draggable={false} />
      ) : (
        <p className={load.status === "error" ? "canvas-file-state error" : "canvas-file-state"}>
          {load.status === "error" ? load.message : "Loading image…"}
        </p>
      )}
    </div>
  );
}
