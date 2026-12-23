# UI inside a response

For small native layouts and optional reply forms, write XML directly in an assistant response:

```xml
<promi:ui version="1" id="deploy-plan" title="Deployment plan">
  <html:div class="flex flex-col gap-4">
    <html:div class="flex flex-col gap-1">
      <html:label for="target">Target</html:label>
      <html:select id="target" name="target">
        <html:option value="staging" selected="true">Staging</html:option>
        <html:option value="production">Production</html:option>
      </html:select>
    </html:div>
    <html:div class="flex flex-col gap-1">
      <html:label for="replicas">Replicas</html:label>
      <html:input id="replicas" name="replicas" type="number" min="1" max="8" value="2" />
    </html:div>
    <html:div class="flex flex-row gap-2 items-center">
      <html:input id="notify" name="notify" type="checkbox" checked="true" />
      <html:label for="notify">Notify the team</html:label>
    </html:div>
    <promi:submit label="Send plan" />
  </html:div>
</promi:ui>
```

Put the envelope on its own line, outside Markdown fences. Its id must be unique in the response and stable while streaming. The optional `title` is plain text of at most 120 characters; it heads the form card. Close every element, including self-closing inputs. Prose before and after it remains Markdown. Fenced examples and XML context bodies are not live interfaces.

## What a reply does

Inputs are local drafts. Only an explicit `promi:submit` click sends all declared fields as a visible user reply and starts a normal new turn. It does not run a tool, execute plugin/MCP code, or answer a pending `ask_questions` form. Don't ask for secrets or imply that an operation has already happened.

Submission requires a complete, valid, finalized assistant message on the current conversation branch. The host checks the original XML, current component revision, field types/limits, and one-shot acceptance. Interrupted deliveries remain visible as failed pending work rather than replaying automatically. Other message producers and views without a connected conversation are read-only. Drafts do not persist across reloads.

The reply is one user message containing a host context block, which the transcript shows as a collapsed **Answers submitted** card listing each field and value:

```xml
<promi:ui-reply form="deploy-plan" title="Deployment plan" answer="<sha256 of source entry and form id>">
{
  "target": "staging",
  "replicas": "2",
  "notify": true
}
</promi:ui-reply>
```

The body is plain JSON keyed by field name. `<`, `>`, `&`, backticks and `~` inside values use JSON `\u` escapes, so a value cannot close the block or open a code fence.

Use the `ask_questions` form only when an answer must return to a pending tool in the current turn. Native response UI, sandboxed HTML/plugin pages, and MCP Apps are separate contracts.

## Pages and images

Three host elements show local files. They can sit inside an envelope:

```xml
<promi:ui version="1" id="weekly-results" title="Weekly results">
  <promi:html file="/home/me/.agents/artifacts/weekly/chart.html" title="Score trend" height="320" />
  <promi:images layout="grid" title="Loss curves">
    <promi:image src="/home/me/runs/12/train.png" alt="Training loss" caption="Run 12" />
    <promi:image src="/home/me/runs/12/eval.png" alt="Eval loss" />
  </promi:images>
</promi:ui>
```

A bare `<promi:html …/>`, `<promi:image …/>` or `<promi:images>…</promi:images>` that starts its own line (outside a code fence) is shown the same way, as if wrapped in a display-only envelope with the id `media-<offset>`. Mentions inside a sentence stay text.

- `promi:html` shows an absolute `.html`/`.htm` file in the same sandboxed, display-only frame as the canvas HTML preview: scripts run, but there is no network, no same-origin access and no answer bridge. Write it self-contained (inline CSS and JS, `data:` images). It is limited to 5,000,000 characters; `height` is 80–900 CSS pixels, otherwise it sizes to its content. Users can resize it, open it full screen, or open it in the canvas.
- `promi:image` shows an absolute local image file. `alt` is required and `caption` is optional. Clicking opens the image viewer, which can open it in the canvas. It may stand alone or sit inside `promi:images`, whose only layout today is `grid` (one to three columns).
- `promi:html` also accepts a `promi://` reference to an HTML file that exists in the read-only documentation tree. Core resolves it there, so it works in every chat and also opens in the canvas. Do not assume a named page is installed.
- Other paths must be absolute files in the chat's trusted folders. Core enforces that when the chat view loads them, exactly as for canvas files. Web, `data:` and protocol-relative URLs are rejected, so loading media never sends anything to another server.
- Files are read when the chat is shown, not copied into the transcript: an edited file shows its new content, and a missing or untrusted one shows a short placeholder.

## Native composition

An envelope that declares fields or a submit button renders as a collapsible card, like the `ask_questions` form. Its heading is the envelope `title`, or "Reply form" without one. It starts open and folds to its heading with a **Reply sent** tag after a successful submission; drafts stay in place if it is reopened. Accepting a reply also appends a hidden `promi.message-ui-answer` session entry, which never enters model context. Core reads those receipts when it sends the transcript and marks the source message's `answeredMessageUi`, so after a reload, in another window or on mobile an answered form starts folded and locked with **Reply sent**. Its chosen values are shown in the **Answers submitted** card rather than restored into the form. Display-only layouts stay inline with the prose. Labels are small captions that sit next to the following control in any `flex-col` gap, controls share one height, and `promi:submit` is a primary button aligned to the end. The model prompt asks for short labels, context in prose before the envelope, `flex flex-col gap-1` label/control groups separated by `gap-4`, numeric inputs for numbers, and the submit button last.

Use ordinary `html:*` nesting: layout sections/divs, text, lists, tables, details/summary, labels, text/number/checkbox inputs, select/options, and textarea. Classes are a fixed UI-scoped utility set; `flex gap-2`, `grid grid-cols-2`, `border rounded p-3`, and `text-muted` are examples. Boolean attributes are quoted `"true"` or `"false"`.

The current registry generates the exact element, attribute, class and plugin-prop guide in the model prompt. Unknown elements/attributes, malformed nesting, unsafe values, duplicate identifiers and excessive sizes fail closed with escaped source. No scripts, raw HTML insertion, event handlers, URL/resource attributes, generated CSS or expressions are accepted. Ordinary `html:button type="button"` is inert; only `promi:submit` has a host action.

Field names are unique local identifiers. Replies contain strings and booleans; numeric strings must be finite and satisfy declared bounds, select values must be declared enabled options, and required text/checkbox constraints are checked again server-side. All fields must be included, including empty optional values. Total reply data is limited to 48 KB. UI source/expansion is limited to 200 KB, 1,000 nodes and depth 24 per envelope.

## Reusable plugin widgets

Plugin host API 3 adds declarative `messageComponent` contributions. A plugin named `reading-list` can register `reading-list:card`, then the model composes it inside the envelope with ordinary HTML layout. See [building a plugin](promi://plugins/building.md) and the native component section of [plugin pages](promi://plugins/pages.md).

Templates are bounded, canonical regular XML files. Typed scalar `{{prop}}` bindings substitute values structurally, never markup. Components accept no children unless declaring one `promi:children` slot. Composition within a plugin is allowed without cycles; cross-plugin references inside templates are refused. Plugins contribute no ambient file/network/tool authority through these widgets.

Registry snapshots are immutable and content-revisioned. Disabled plugins and disabled component settings are excluded. Template/schema edits become active only through an explicit Reload or lifecycle activation; ordinary reads do not watch files. Schemas, registry size and generated model documentation have aggregate limits.

## Host XML context

Host context tags are `promi:skill`, `promi:attachment`, `promi:review-set`, `promi:deferred-wait`, and `promi:ui-reply`. Their registry entries declare attributes, descriptions and opaque/reference body handling. Context bodies never become nested native UI.

Notification presentation and authority still come from host metadata, not text shaped like `promi:model-message` or `promi:notification-review`. Quick messages retain their separate delivery path. There are no legacy host-tag aliases: old names use generic XML presentation, without reference actions.
