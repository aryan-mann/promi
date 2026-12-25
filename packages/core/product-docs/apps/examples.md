# Display examples

Use these as `promi_ui` arguments, not text in the reply. See [authoring](promi://apps.md).

A temporary interaction, with no file:

```json
{"type":"jsx","title":"Estimate","height":140,"source":"import { Slider, Text, Stack } from '@promi/ui'; export default function App(){ const [n,set]=React.useState(5); return <Stack><Text>{n} hours</Text><Slider aria-label='Hours' min={0} max={20} value={n} onValueChange={set}/></Stack> }"}
```

A sequence with expandable details:

```json
{"type":"preset","name":"timeline","args":{"events":[{"when":"June","title":"Pilot","detail":"Three teams join."},{"when":"July","title":"Launch"}]}}
```

A saved app with a declared image:

```json
{"type":"app","path":"/project/art.tsx","args":{"cover":"/project/cover.webp"},"images":["/project/cover.webp"]}
```

```tsx
import { Image } from "@promi/ui";
export default function Art({ args }) { return <Image path={args.cover} alt="Cover concept" />; }
```
