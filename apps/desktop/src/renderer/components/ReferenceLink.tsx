import { PanelsTopLeft } from "lucide-react";
import { useState } from "react";

import { useCoreConnection } from "../app-state-query.js";
import { useOptionalCanvas, type CanvasActions } from "../canvas/actions.js";
import { referencePanel, usePluginReferences, type PluginReference } from "./plugin-references.js";
import { Button } from "./ui/button.js";
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "./ui/popover.js";

type ReferenceProps = { uri: string; label: string };

export function ReferenceLink(props: ReferenceProps) {
  const canvas = useOptionalCanvas();
  return canvas ? <PanelReference {...props} canvas={canvas} /> : <span>{props.label}</span>;
}

function PanelReference({ uri, label, canvas }: ReferenceProps & { canvas: CanvasActions }) {
  const reference = usePluginReferences(useCoreConnection()).get(uri);
  if (!reference) return <span>{label}</span>;
  const { plugin, id, generation } = reference.panel;
  return <ReferencePreview key={JSON.stringify([canvas.sessionId, plugin, id, generation])}
    reference={reference} label={label} canvas={canvas} />;
}

function ReferencePreview({ reference, label, canvas }: {
  reference: PluginReference;
  label: string;
  canvas: CanvasActions;
}) {
  const [open, setOpen] = useState(false);
  const { panel, uri } = reference;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger type="button" className="chat-local-file-link" data-semantic-id="plugin-reference">
        <PanelsTopLeft aria-hidden="true" /><span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      </PopoverTrigger>
      <PopoverContent className="max-h-[min(75dvh,var(--available-height))] max-w-[calc(100vw-2rem)] overflow-y-auto [overflow-wrap:anywhere] motion-reduce:animate-none" data-semantic-id="reference-preview">
        <PopoverTitle>{reference.label}</PopoverTitle>
        <PopoverDescription>{uri} · {panel.plugin}</PopoverDescription>
        {reference.description ? <p>{reference.description}</p> : null}
        <Button type="button" variant="secondary" className="h-auto min-h-8 whitespace-normal py-1"
          onClick={() => { setOpen(false); canvas.open(referencePanel(reference)); }}>
          Open {panel.title}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
