---
title: Strict TypeScript in the renderer
impact: HIGH
---

# TypeScript

`tsconfig.base.json` sets `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`,
`isolatedModules`, and `verbatimModuleSyntax`. Those last two change how you write imports; the
others change how you write code.

## A cast is a bug the compiler already found

A query that narrows a connection with `enabled: Boolean(connection)` and then casts is hiding a
real dependency:

```ts
queryFn: () => fetchCoreStateSection(connection as CoreConnection, "settings"),
```

The cast is load-bearing only because the narrowing happened in a different object property. Narrow
where the value is used instead:

```ts
queryFn: () => {
  if (!connection) throw new Error("Promi is not connected");
  return fetchCoreStateSection(connection, "settings");
},
```

Reserve `as` for the two honest cases: narrowing a literal to a union that the compiler widens
(`as const` is usually better), and describing a value that genuinely comes from outside the type
system, immediately after validating it.

## `noUncheckedIndexedAccess` means indexing yields `T | undefined`

```ts
const next = value[0] ?? ALL_CHATS;
```

Do not silence it with `!`. For tuples and destructuring, prefer `find`, `at`, or an explicit length
check that the compiler can follow.

## Type-only imports are required

`verbatimModuleSyntax` erases imports exactly as written, so a type imported without the `type`
keyword becomes a runtime import of a module that may not exist at runtime.

```ts
import type { ChatMetadata, ProductConfigState } from "@promi/protocol";
import { useMutation } from "@tanstack/react-query";
```

## Model states as discriminated unions

A union with a `kind` field beats a bag of optional fields and booleans, and the compiler enforces
exhaustiveness. Two union branches must never share a discriminator value: Zod rejects duplicate
discriminators at parse time rather than at construction, which looks like messages vanishing instead
of like a schema error.

```ts
type EditDialog =
  | { kind: "rename"; chat: ChatMetadata }
  | { kind: "tags"; chat: ChatMetadata }
  | { kind: "delete"; chat: ChatMetadata };
```

## Validate at the boundary, then trust the type

Zod schemas in `@promi/protocol` validate what crosses a process boundary — the core connection
from preload, state envelopes over HTTP, Socket.IO invalidations, and interaction results posted
back. Parse once at the edge.
Inside the renderer, pass the parsed types around; re-parsing in a component is wasted work and hides
where the real boundary is.

Pi tool parameters are TypeBox, not Zod, and live in the core. Do not import them here.

## Prefer readonly for data you do not own

Props holding server data are `readonly` arrays in this codebase (`readonly ChatMetadata[]`), which
keeps a component from sorting or splicing a cached snapshot in place. Copy before sorting.
