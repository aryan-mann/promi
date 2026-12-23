import { copyFilePath } from "../clipboard.js";
import { Button } from "../components/ui/button.js";

export function CanvasFileName({ name, path }: { name: string; path: string }) {
  return (
    <Button unstyled
      type="button"
      className="canvas-file-name"
      aria-label={`Copy full path for ${name}`}
      title={`${path}\nClick to copy full path`}
      onClick={() => void copyFilePath(path)}
    >
      {name}
    </Button>
  );
}
