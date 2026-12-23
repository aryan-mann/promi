# Showing things in a reply

Read this before using embeds, images, the canvas, or a layout richer than Markdown. The full rules are in [UI inside a response](promi://features/message-ui.md).

## Pick the surface

| Need | Use |
| --- | --- |
| Text, lists, tables, code | Plain Markdown |
| A chart, report or interactive page in the chat | `<promi:html file="…" />` |
| One or more images in the chat | `<promi:image>` or `<promi:images>` |
| A small layout, or a form whose answers come back as the user's next message | `<promi:ui>` envelope with `html:*` elements |
| Answers you need before this turn can continue | The `ask_questions` form |
| A file the user will read, edit or come back to | Open it in the canvas with the presentation tools, or link it |

Prefer the simplest surface that works. Put explanation in prose before the UI, not inside it.

## Pages

```xml
<promi:html file="/home/me/.agents/artifacts/weekly/chart.html" title="Score trend" height="320" />
```

- Use an absolute `.html`/`.htm` path in a trusted folder. The host also accepts `promi://` references to HTML files that exist in its read-only documentation tree; do not assume a named page is installed.
- Write it self-contained: inline CSS and JS, `data:` images. It runs sandboxed with no network, so CDN scripts and fetches fail.
- It is display-only: nothing the page does reaches the chat or the model.
- Up to 5,000,000 characters. `height` is 80–900; leave it out to size to the content.
- The user can resize it, open it full screen, or open it in the canvas.

## Images

```xml
<promi:images layout="grid" title="Loss curves">
  <promi:image src="/home/me/runs/12/train.png" alt="Training loss" caption="Run 12" />
  <promi:image src="/home/me/runs/12/eval.png" alt="Eval loss" />
</promi:images>
```

- Absolute local paths in trusted folders. `alt` is required; `caption` is optional.
- Web URLs and `data:` URLs are refused. Save the image to the artifacts folder first.
- Clicking opens the image viewer, which can step through the chat's images or open one in the canvas.

## Where tags work

- A media tag (`promi:html`, `promi:image`, `promi:images`) works on its own line, or inside a `<promi:ui>` envelope.
- A tag inside a sentence or inside a code fence stays text. Use a fence to show an example.
- Everything else (`html:*` layout, fields, `promi:submit`) needs an envelope:

```xml
<promi:ui version="1" id="weekly-results" title="Weekly results">
  <promi:html file="/home/me/.agents/artifacts/weekly/chart.html" title="Score trend" height="320" />
  <html:p class="text-muted text-sm">Scores are from Monday's run.</html:p>
</promi:ui>
```

- Give each envelope a unique `id` within the reply and always close it.

## Forms

- Fields: text, number (with `min`/`max`), checkbox, select and textarea. Up to 32 fields.
- End with `<promi:submit label="…" />`. Submitting sends the values as the user's next message; it never runs tools.
- Never ask for passwords, tokens or other secrets in a form.

## When it doesn't show

- "Couldn't show …": the path is missing, not in a trusted folder, or too large. Check the path, or open it in the canvas.
- The tag appears as text: it was in a sentence or a code fence, or (for layouts) missing the envelope.
- The page is blank: it probably loads something from the network. Inline everything.
