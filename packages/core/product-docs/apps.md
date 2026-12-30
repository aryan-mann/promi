# Writing Promi apps

For editable design boards and visual controls in Canvas, use a [single `.artifact.tsx` design](promi://apps/designs.md) instead of an inline app.

Use [native nodes](promi://features/message-ui.md) for simple content. Check `promi_ui` with `{"type":"list"}` and prefer an existing [preset](promi://apps/presets.md). For a one-off interaction, use inline `jsx` source or write a trusted `.tsx` or `.jsx` file and present it with `{"type":"app","path":"/project/counter.tsx","height":180}`. Canvas can preview the same files alongside their source. No project setup, dependencies or dev server needed.

```tsx
import { useState } from "react";
import { Row, Button, Text } from "@promi/ui";

export default function Counter({ args }) {
  const [count, setCount] = useState(args.start ?? 0);
  return <Row><Text>{count} visits</Text>
    <Button onClick={() => setCount(n => n + 1)}>Add visit</Button>
  </Row>;
}
```

Export one default React component. Pass JSON as `args`. State lasts for the mounted view only. Source is transpiled, not fully type-checked. Fix compiler, schema or resource errors and retry. Runtime failures can still surface inside the app.

Use the [component and library reference](promi://apps/libraries.md) and [examples](promi://apps/examples.md). Extract useful pieces into [local components](promi://apps/components.md). No package installation, dynamic imports, direct filesystem access or remote resources. For local images declare `images` and use `Image`, not file URLs. See [tool access](promi://apps/tools.md) before adding any calls.

An HTML file is also supported as `app`: inline all CSS, scripts and data images. HTML gets no app arguments, libraries or tool bridge. Never put secrets in source, display data or tool input.
