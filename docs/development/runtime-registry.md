# Promi runtime registry

Managed Promi launchers publish enough identity for one running Promi instance to work safely on another. Dynamic facts live in launcher-owned manifests beneath the shared runtime registry.

## Profile and registry topology

Repository development launchers default to the isolated `~/.promi-dev` profile and `~/.agents-dev` workspace/artifact root. Production launchers use `~/.promi` and `~/.agents`.

The profiles do not share chats, transcripts, provider credentials, settings, personalization, trusted directories, plugins, caches, workspace files, or artifacts. They share machine-level `~/.well-known/promi` discovery and, by default, the production-readable runtime registry.

Managed launchers set `PROMI_RUNTIME_MANIFEST` to an absolute JSON path beneath:

```text
~/.promi/runtime/instances/
```

Repository development launchers set `PROMI_RUNTIME_REGISTRY_DIR` to that shared location even though their profile is isolated. An explicit profile override retains self-contained behavior unless it also sets a registry override. The current manifest and resolved instances directory are built-in read-only roots for model tools.

## Instance identity

Each filename is `<instanceId>.json`. The ID is the SHA-256 hash of this NUL-delimited identity:

```text
promi-runtime-v1
<canonical repository root>
<development | production>
<web | electron>
```

Exposure (`local`, `tailscale`, or `desktop`), origin, and port are mutable properties, not identity. Only one live process may own a repository/mode/surface slot.

Native v1 browser/foreground CLI launchers import the minimal compiled `prepare-native-profile` owner before any password/registry/lifecycle/PWA write. The actual factory acquires `core.lock` for strict empty-or-native format admission, overlaps it with the distinct real `launcher.lock`, then releases core ownership before application handoff. The parent retains the actual launcher lease through prompts, all metadata, the core lifetime and final stopped record. Same-process hooks reuse that exact lease only for unchanged resolved paths; a second writer refuses before rotating the password. A bare preparation child remains format-only, never parent authority. SQL-less preexisting password/config/runtime state is not exempt or migrated. The format marker is not readiness or tool authority. Concurrent short format probes can still cause benign core-startup refusal: no launch is queued; allow cleanup and retry. A clean source checkout may build core only (no install); compiled distributions must ship the minimal entry and both launcher helpers. Electron, service activation and archive adoption remain separately unverified.

Runtime-slot ownership and profile ownership are separate. Before opening any profile database, the core atomically claims the resolved profile's `core.lock` directory and refuses a second live owner, including one launched from another repository checkout or mode. A dead owner's lock can be reclaimed; an incomplete or unverifiable lock fails closed. Development launchers additionally refuse an explicit profile that resolves to the normal production `~/.promi` root.

A representative manifest is:

```json
{
  "schemaVersion": 1,
  "instanceId": "<sha256>",
  "identity": {
    "repositoryRoot": "/path/to/promi",
    "mode": "development",
    "surface": "web"
  },
  "state": "running",
  "exposure": "tailscale",
  "launchCommand": "pnpm dev:tailscale",
  "origin": "https://host.example.ts.net:56667",
  "port": 56667,
  "process": {
    "pid": 12345,
    "startedAt": "2026-08-27T08:19:45.000Z",
    "ownerToken": "<per-launch uuid>"
  },
  "processManager": {
    "kind": "herdr",
    "workspaceId": "<id>",
    "tabId": "<id>",
    "paneId": "<id>"
  },
  "updatedAt": "2026-08-27T08:19:46.000Z"
}
```

## Supervised application generations

Repository production browser manifests may additionally carry `lifecycle` with
`supervisorPid`, `applicationPid`, `generation`, and `phase`. `process.pid` remains the
stable outer launcher, not the replaceable application. `applicationPid` is null during
application downtime; `generation` is null before the first successful build is published.
The manifest's `running` state can therefore mean the host endpoint is available while
the application is building, stopped or failed. Inspect both identities and lifecycle phase;
never signal the supervisor when you meant to replace a core generation.

The profile-private supervisor lock serializes slot operations across processes; it does
not replace `core.lock`. Neither PID metadata nor a successful signal proves that the old
writer has exited. See [Application supervisor](promi://dev/supervisor.md).

## Lifecycle and stale state

The launcher writes `starting`, changes it to `running` after its surface is ready, and writes `stopped` with `stoppedAt` and `exitCode` during an orderly shutdown. The deterministic file remains as latest-known state and is overwritten by the next launch of that slot.

A force-killed launcher cannot update its file. Treat `running` as stale when the recorded PID no longer exists. A later launch replaces stale state. `ownerToken` prevents an older launcher from updating a slot after ownership changes. The profile lock has its own PID and token because a runtime manifest is a discovery record rather than the final database-writer lock.

Never infer that a pane is safe to stop from its label. Match the canonical repository, mode, surface, process identity, and live PID from the manifest, and require explicit user approval before stopping the instance hosting the current conversation.
