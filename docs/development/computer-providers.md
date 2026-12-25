# Computer provider host hooks

Promi owns computer-session authority, the canvas and its transport client. Independently packaged
plugins supply desktop backends. The optional Computer use package offers a supervised assistant tool.
No helper binary is bundled. Discovery and enabling alone do not install anything or capture a screen.

## Contract and discovery

Declare plugin host API **4** and a `computerProvider` contribution under the ordinary
`extensions["com.promi"].contributions` list. Example metadata (not a bundled implementation):

```json
{
  "apiVersion": 4,
  "defaultEnabled": false,
  "native": { "contract": 1, "entry": "./com.promi/tools/main.mjs", "hostTools": ["example_computer_driver"] },
  "contributions": [{
    "kind": "computerProvider", "id": "desktop", "label": "My computer",
    "description": "Connect using a separately installed desktop adapter",
    "protocolVersion": 1,
    "capabilities": ["stream", "observe", "input"],
    "tool": "example_computer_driver"
  }]
}
```

`enabledBy` may name a boolean configuration property. Declare only implemented capabilities;
stream-only and observation/input-only plugins are valid. Discovery is metadata-only, not a helper
startup, OS prompt, source enumeration or capture probe. Use the native host service below for provider discovery. Disabled plugins supply
no adapters or launchers. No plugin ID/platform list is hardcoded in the renderer.

The canonical runtime schemas/types are in `packages/protocol/src/computers.ts`, exported by the
protocol workspace package. They are the host contract, not a promise that external plugins can
import an unpublished workspace package. Independent packages use the documented wire format and
ordinary supplied Pi/TypeBox APIs; do not import Promi internal source files. The protocol number is
separate from the plugin host API version and the application build generation.

## Backend handler

Declare the backend in `native.hostTools` with `callers: ["tools"]`. The host invokes that
exact source in an owned, model-free native task. A matching name alone grants no authority.
The handler returns `{ output: [], structuredOutput: ... }`; never put secrets into these tasks.
The protocol workspace defines the allowed requests and results.

| Request `operation` | Extra fields | `structuredOutput` |
| --- | --- | --- |
| `targets` | none | `{ targets: ComputerTarget[] }`, passive metadata only |
| `open` | `session` | The exact approved `ComputerSession`, unchanged |
| `signal` | `session`, `signal: { type, sdp }` | `{ operation: "signal", signal: { type: "answer", sdp } }` |
| `status` | `session` | `{ operation: "status", session }`, or a failure if source/permission/geometry changed |
| `observe` | `session` | `{ operation: "observe", observation }` |
| `input` | `session`, `sequence`, `generation`, optional `observationId`, `input` | `{ operation: "input", accepted: true }` |
| `close` | `session` | `{ operation: "close", closed: true }` |

Status, signaling, observation and input are serialized per session, including heartbeat status.
Backend target metadata is validated before and after the host's approval; caller-supplied labels,
device IDs and geometry cannot override current provider discovery. Opening may wait up to the
lease deadline for an OS picker; viewer heartbeats are not required until open acknowledges.

The exact bounded fields/limits and image/input unions belong to the canonical schema; do not
invent extra URLs, generic command/eval methods or raw transport credentials. Validate requests in
the backend as well. Return failures rather than silently widening scope or pretending input ran.
Host-called driver handlers cannot recursively use the computer host service to become an agent.

A target names a paired `deviceId`, `displayId`, target `id`, label, pixel-coordinate width/height and
geometry `generation`. These identify a specific agreed coordinate space, not a hostname supplied
by the model. If display selection/crop/rotation/scale or source identity changes, stop/refuse the
session and request a fresh connection. A session supplies the host ID, exact target, granted scopes
and hard expiry. Backend must recheck them before every actual capture/input and enforce local expiry
independently of the viewer. Serialize physical input and release only the keys/buttons held by that
session during stop; don't let one closing session release a replacement controller's input.

## Transport and human controls

V1 streaming uses the host's **video-only WebRTC** receiver. The viewer creates a receive-only video
offer, gathers ICE, then forwards it through the authorized `signal` operation. The provider answers
using its separately approved native/remote media implementation. No third-party ICE servers are
configured by the host. No audio/data-channel/file/clipboard authority is negotiated. Media does not
pass through Pi/Chord, generic page tools or activity snapshots. HTTP handles signaling, bounded input
and status; no new public WebSocket path or arbitrary network proxy is added.

VNC/RDP providers need to adapt to this transport or a later explicitly supported host transport;
these hooks do **not** include a VNC/RDP decoder, server, codec or native media stack. NoVNC cannot
simply be placed in a generic plugin iframe, because its network access is intentionally unavailable
there. The existing iframe sandbox, CSP and device policy are unchanged.

Canvas configurations contain only the provider reference, not viewer credentials. They are not
pinnable. Starting human access needs a separate host confirmation, with optional human-input scope.
A source-side OS/helper indicator and emergency stop remain the adapter's responsibility; the host's
canvas chrome is not a substitute. Human input is serialized with bounded queues, coalesced pointer
moves and coordinate conversion through letterboxing. Browser-reserved shortcuts, layout/IME behavior
and real-device input need backend/platform verification; source tests are not that evidence.

## Agent-facing plugin tools

An independent plugin may expose its own ordinary model tools. Those calls retain normal discovery,
validation, policy and cancellation. From a **genuine registered tool invocation** they may call:

```typescript
await host.call(api, "promi.computers.v1", {
  operation: "present", provider: "desktop"
}, ctx);
```

Without `plugin`, this presents an owned provider; supplying `plugin` selects a provider from another
package. Presentation does not capture or grant control. `operation: "providers"` returns public
adapter metadata, and `operation: "targets"` with `{ request: { plugin, provider } }` requests passive
target discovery. This lets a separate agent-tool plugin select an installed backend rather than
copy its driver. For agent access, `operation: "open"` takes `request` matching `computerOpenSchema`. The host
sets agent/chat/source identity, allows only agent scopes, asks for independent human approval and
returns `{ status: "opened", session }`—never a viewer access token. `operation: "call"` takes the
session ID and a bounded computer command, returning `{ status: "done", result }`.

The requesting tool must come from one uniquely identified enabled Agent Plugin package; it may
use a different plugin's backend after explicit approval naming both. Driver execution still checks
the backend's exact source, while the lease binds the requesting source and originating chat. One
consumer cannot reuse another consumer's lease ID. Disabling/changing either package revokes access.
Factory/event/source-less contexts, settled tool contexts and automation-run requests cannot obtain
this agent service. After each await, invocation, both sources and session authority are revalidated. `observe` requires its
own grant; `input` requires control, matching geometry and a recent observation ID. A specific agent
input also needs human confirmation showing the exact pointer/button/action, key or text payload;
approving an observation is not permission to click. Agent pixel input requires observation scope
on that adapter and consumes one recent observation per action. Screenshots
returned by an agent plugin may enter the selected provider request and durable history: this is
explicitly disclosed by the host confirmation, **not** an ephemeral screenshot/no-recording guarantee.
A model change invalidates that grant; it cannot recall exported screenshots, and retained chat
history may be sent to a subsequently selected model under ordinary chat behavior. The adapter must
not log image bytes or keystrokes.

The optional plugin exposes one `computer` tool, not an autonomous agent. The plugin decides how to
present observations/results, while the host owns authority. Raw backend credentials never go to the
model or browser. Native/backend pairing and secret entry require a deliberate private host consumer;
existing transcription-only Vault support is not a generic credential getter/proxy.

### Semantic controls (agent only)

An interactive provider plugin can obtain its source-specific cache directory and resolved chat
via `context`. It may propose a private target and request `start` instead of pixel `open`.
The host resolves that identifier through backend `resolve` (`targetId` → `{ targets }`) before and
after approval. Do not publish private proposals through viewer `targets`. No viewer token or new
HTTP operation is involved. The target describes a logical surface, not pixel input coordinates.

`step` takes `sessionId` and a `computerStepSchema` value. The backend receives `session` and
`step` and returns a bounded view with text, control references and labels, plus an optional PNG
or JPEG only on explicit screenshot inspection. The broker checks encoded size, signature and
pixel budget. Each input consumes the most recent view, needs control and a separate confirmation,
and must be revalidated against the live control by the backend. End with `call` / `close`.
These leases are limited to the initiating interactive root, source, chat and model, for at most
five minutes. Do not mix semantic input with physical commands or add generic driver passthrough.

## Authority and lifecycle

Human view, human input, agent observation and agent input are separate scopes. One controller holds
the device at a time, even across displays; a second controller is refused until control is returned.
Pixel leases are volatile, expire after one minute and cannot be silently renewed. Human status heartbeats
are required. Host checks current provider generation/source/enablement on every operation and during
its watchdog. Plugin configuration participates in the generation. Global Reload, runtime reload,
chat detach/disposal and host shutdown revoke access; model settlement revokes its agent leases.
A human can stop agent access without holding the agent's authority. Agent opening presents the
host's status/Stop canvas without starting a view; approved access also appears in the chat status. Closing/hiding a viewer or a
lost browser heartbeat ends its human connection; this does not itself grant/revoke unrelated agent
observation, which has its own lifecycle.

Revocation removes host authority synchronously and aborts pending work; backend close is attempted
with a bounded deadline, after outstanding driver work settles. A device/controller reservation is
not released until actual cleanup acknowledges; an uncooperative/failed close quarantines that target
instead of permitting backend reuse. Stop the source helper and restart the host before recovering
an unconfirmed stop; there is no silent timeout-based restoration. Plugin configuration/reload and
runtime detachment await bounded close attempts before replacing handlers.

The host cannot undo an already injected action or force arbitrary trusted
JavaScript/native code to obey cancellation. Enforce helper-side expiry and OS-local stop. Plugins run
with Promi's permissions and are **not** made safe against malicious code by this API; use narrow IPC,
trusted distribution and OS/process isolation where stronger containment is required.

Independent viewing and agent providers may target the same paired device; the broker arbitrates by
that device identity. V1 does not pass a live stream frame's authority into another observation adapter:
agent pixel actions use that adapter's own fresh observation. Arbitrary unverified cross-provider
coordinate/identity aliasing is unsupported.

Session lists distinguish `active`, `stopping` and `stop-unconfirmed`. A host `close` response means
local authority ended, not proof that remote capture stopped; only successful backend cleanup removes
the stopping row. Stop failures remain visible in chat/canvas status without exposing native errors.
Observation MIME, base64, encoded size, pixel budget and PNG/JPEG dimensions must agree with the
approved coordinate space. Atomic pointer `click` and key `press` allow one approved action without
requiring separate press/release grants. Window capture does not prove window-confined input: adapters
must disclose their actual scope and refuse unenforceable confinement claims.

## Verification and maintenance

`packages/core/test/computers.test.ts` checks broker authorization, expiry and races with fake adapters.
`apps/desktop/src/main/computer-transport.test.ts` checks the browser ingress guard. These tests do
not exercise a real device or the complete plugin/canvas workflow. Public-origin guards run before
browser proxies rewrite Origin; viewer/control credentials use headers or bodies, never URLs.

Keep `apps/desktop/scripts/computer-wire.mjs` in CLI import/resource copies. The optional plugin ships separately from the platform driver. For bundled plugin source changes (including the Mac setup documented in
`packages/built-in-plugins/computer-use/README.md`), production adoption requires a separately
approved Rebuild. Independently installed adapters use the normal plugin lifecycle/Reload. Physical-device,
actual WebRTC media and OS permission acceptance remain separate authorized tests, not established by
mocked driver results or passing typecheck.
