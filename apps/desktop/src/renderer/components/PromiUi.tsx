import type { PromiUiNode } from "@promi/protocol";
import { FileText } from "lucide-react";
import { useOptionalCanvas } from "../canvas/actions.js";
import { ChatMarkdown } from "./ChatMarkdown.js";
import { LocalMessageImage } from "./MessageUiMedia.js";
import { RuntimeAppView } from "./RuntimeAppView.js";
import { Button } from "./ui/button.js";
import "./runtime-app-view.css";

export function PromiUi({ node, sessionId }: { node: PromiUiNode; sessionId: string }) {
  const canvas = useOptionalCanvas();
  switch (node.type) {
    case "row": case "column":
      return <div className={`presented-${node.type}`}>{node.children.map((child, index) =>
        <PromiUi key={index} node={child} sessionId={sessionId} />)}</div>;
    case "markdown": return <div className="markdown"><ChatMarkdown>{node.text}</ChatMarkdown></div>;
    case "image": return <div className="message-ui"><LocalMessageImage path={node.path} sessionId={sessionId}
      alt={node.caption ?? node.path.split("/").at(-1) ?? "Image"} caption={node.caption} /></div>;
    case "file": return <Button type="button" variant="outline" className="max-w-full justify-start" disabled={!canvas}
      onClick={() => canvas?.openPath(node.path)} title={node.path}><FileText /><span className="truncate">{node.caption ?? node.path.split("/").at(-1)}</span></Button>;
    default: return <RuntimeAppView app={node} sessionId={sessionId} />;
  }
}
