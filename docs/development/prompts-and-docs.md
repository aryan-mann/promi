# Prompts and documentation

Change the source that owns a decision. For example, a new option belongs in the
setting definition. If choosing it affects what a user shares, explain that consequence
in the product guide. If applying it needs a different lifecycle action, update the
development guide too.

## Prompt changes

Start in `packages/core/src/core/prompts/`. Keep the system prompt byte-stable across
ordinary turns with unchanged durable inputs. Compose named sections in `prompts.ts`;
use namespaced sections for plugin contributions and deterministic ordering. Never
search rendered text for delimiters or rewrite the whole string. Send turn-specific
guidance after the cached prefix, not timestamps, counters or temporary availability
in the prefix.

- **Main Chat:** `main-chat-prompt.ts` and `prompts.ts` set behavior. The opening message
  comes from `packages/core/src/core/chats/service/notifications.ts` for an empty Main
  Chat with an available model. Edit [onboarding](promi://onboarding.md) for the first
  conversation, not the greeting code. Keep Main Chat general-purpose. Speak to the
  user without narrating tools or instructions.
- **Personalization:** user notes are context, not permission. Current requests prevail.
  Save only explicitly requested, confirmed information through `core.personalization`
  in Main Chat; preserve unrelated user text and require approval for every change.
  Never search the web for the person, infer facts or retain sensitive details or document
  bodies. Consult their connected accounts only with consent; confirm findings before
  saving. Don't change connected services during onboarding.
- **Skills:** edit managed sources here, including `managed-skills/`, not regenerated
  profile copies. The host inventory establishes core ownership, not frontmatter.
  Don't follow disabled skills or let a profile editor rewrite externally managed shared
  or package skills. Preserve canonical root checks and revision-safe edits.
  For switchable defaults, follow `design.ts`: keep the managed file outside ordinary
  discovery, register it as non-core, and carry the disabled flag forward on upgrade.
  The catalogue resolves it only after installed, shared and package skills.

## Which guide should change?

| Reader's question | Source of truth |
| --- | --- |
| What's available now? What arguments are valid? | Live discovery, schemas, skill metadata and plugin manifests. Don't duplicate inventories, defaults or exact call schemas in guides. |
| How should Promi help someone use the product? | `packages/core/product-docs/`, starting at [Product guide](promi://start.md). Explain behavior, safety and workflows without architecture. Independent plugins own their detailed docs. |
| Where and how should someone change Promi itself? | `docs/development/`, starting at [Development](promi://dev/start.md). Correct wrong file, lifecycle, safety or verification decisions in the same change. Don't record current processes, origins or other live state. |
| What's specific to the checkout? | Repository-wide constraints and pointers in `AGENTS.md`; implementation detail in focused `docs/` pages. These aren't packaged automatically. |

Audit affected pages before finishing. Skip churn for internal changes that don't alter
the reader's decisions. Keep entry points short, link new pages and split long guides by
task rather than appending history.

## Check both documentation roots

Use lowercase Markdown filenames. The core build copies product docs to
`dist/product-docs/` and development docs into its `dev/` subtree. Link virtual pages
with complete `promi://` URIs, without fragments, queries or traversal. Use plain code
paths for checkout-only references inside packaged pages.

Check relative links and resolve virtual targets through
`packages/core/src/core/prompts/product-docs.ts`. Keep resolver tests and package asset
checks aligned when mounts or required entry points change. A source check doesn't prove
a built bundle contains the files. See [Verification](promi://dev/verification.md).
