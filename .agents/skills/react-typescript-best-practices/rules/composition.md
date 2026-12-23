---
title: Compose components instead of drilling props
impact: HIGH
---

# Composition

## A long prop list is a missing component

`ChatList` took nineteen props. Nine of them — `workspaceDirectory`, `trustedDirectories`, `config`,
`onTrustDirectory`, `onUntrustDirectory`, `onSetGithubTokenInSandbox`, `theme`, `onThemeChange`, and
the archived slice of `chats` — existed only to feed a Settings dialog that happened to be rendered
inside the chat list because its trigger icon sat in the sidebar header.

The fix is not a props object or a context. It is a separate component that reads what it needs.

Incorrect:

```tsx
<ChatList
  chats={chatRecords}
  activeChatId={activeSessionId}
  onSelect={selectChat}
  workspaceDirectory={appState?.filesystem.workspaceDirectory}
  trustedDirectories={appState?.filesystem.trustedDirectories ?? []}
  config={appState?.config}
  onTrustDirectory={trustDirectory}
  onSetGithubTokenInSandbox={setGithubTokenInSandbox}
  theme={theme}
  onThemeChange={setTheme}
/>
```

Correct:

```tsx
<ChatList chats={chatRecords} activeChatId={activeSessionId} onSelect={selectChat} />
// Settings renders in the sidebar footer and reads app state itself.
<Settings />
```

Group props that always travel together into the component that owns them, rather than bundling them
into a `settings={{ … }}` object. An object prop hides the same coupling behind one name.

## Do not collapse unrelated conditions into one boolean

`busy={!server || loadingSession || protocolReconnecting}` disables the new-chat button for three
different reasons, and the user cannot tell which. Model the states, then let each control decide.

Incorrect:

```tsx
<Button disabled={busy}>New chat</Button>
```

Correct:

```tsx
// A discriminated status the UI can explain, not a fused boolean.
type ChatAvailability =
  | { kind: "ready" }
  | { kind: "connecting" }
  | { kind: "switching-chat" }
  | { kind: "reconnecting" };

<Button disabled={availability.kind !== "ready"} title={availabilityHint(availability)}>
  New chat
</Button>
```

Booleans that select behaviour (`isThread`, `isEditing`, `compact`) are worse: each one doubles the
states the component must handle. Prefer distinct components that share internals.

## Children over render props

Pass elements, not element factories. `SidebarLayout` already does this correctly with its `sidebar`
slot, which is a `ReactNode`, so the layout knows nothing about chats.

Incorrect: `renderHeader={() => <ChatHeader … />}`.
Correct: `header={<ChatHeader … />}`, or `children`.

## Compound components for repeated rows

A list whose rows each own a context menu and dialogs should not keep that state in the list. Give
the row its own component and let it hold its dialog state, so the list stays a list. Share only what
is genuinely common through one provider, exposing `state`, `actions`, and `meta` rather than a
grab-bag of setters.

## Where to draw the line

A component in this codebase should fit one screen and one job. When it does not, split along the
seam the user sees: the chat list, one chat row, the settings dialog, the per-chat access dialog.
Splitting by technical layer instead — a hooks file, a handlers file — moves the mess without
reducing it.
