---
name: update-dependencies
description: Use when proposing, applying, or reviewing dependency updates in Promi. Check each candidate release for upstream features that can replace a private import, patch, or workaround.
---

# Update dependencies

Before changing a manifest or lockfile, match the packages moving from their locked versions to the checklist below. Include transitive updates when a listed package moves. Inspect the exact published candidate, including its export map, runtime exports, and shipped types. An unreleased change on the upstream main branch does not establish availability.

## Pre-update checklist

### `pi-mcp-adapter` — public interactive OAuth for headless hosts

- [ ] Check whether `pi-mcp-adapter/oauth` or another documented entry point now exports `authenticate` or an equivalent browser sign-in flow. Promi needs to display the authorization link, accept a pasted full callback URL on a remote device, cancel an attempt, and use the same credential store as the connection manager. Token read, inspect, and update helpers alone do not start sign-in.
- [ ] If the candidate exposes that contract, switch the caller in [the MCP adapter bridge](../../../packages/core/src/native-mcp-adapter.ts) to the public import and remove the private OAuth-flow import and its upgrade note. Otherwise verify that `dist/mcp-auth-flow.js` and its declarations still supply the hooks Promi uses. Also check the adjacent private manager and credential imports while inspecting the export map.
- [ ] Run the [core MCP sign-in and tool-call workflows](../../../packages/core/test/upstream-mcp.e2e.test.ts) against the candidate. Record the version, export checked, and outcome in the update summary. Keep the entry for the next update while any private dependency remains.

### `pi-mcp-adapter` or `@modelcontextprotocol/client` — request ownership for elicitation

- [ ] Check whether the candidate exposes the originating tool call to a form handler for legacy Streamable HTTP callbacks and modern `input_required` results. If available, replace the [transport hooks](../../../packages/core/src/native-mcp-elicitation.ts) with the supported API. Also check for a public tool-call helper that pauses the timeout while the user answers.
- [ ] Run the [concurrent form workflow](../../../packages/core/test/native-mcp-elicitation.e2e.mjs). Two chats must receive only their own prompts, cancellation must release the correct call, and a server push without an owner must never open a form.

### `pi-mcp-adapter` — public MCP Apps resource and visibility helpers

- [ ] Check for public exports for the UI resource reader, tool resource URI, and tool visibility helpers used in [the adapter bridge](../../../packages/core/src/native-mcp-adapter.ts). Switch to public exports when available. Verify the [core app workflow](../../../packages/core/test/native-connections.e2e.mjs) and [renderer bridge](../../../apps/desktop/src/renderer/canvas/McpAppCanvas.test.ts) with the locked SDK.

## Adding a check

Add a subsection named for the exact package. Identify the upstream feature to look for, the local caller or workaround it would replace, the action when the feature ships, and the workflow that verifies either outcome.
