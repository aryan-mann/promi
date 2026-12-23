# Bash sandbox

The Bash sandbox is part of [Security](promi://configs/security.md). Read and change it through
`core.security` (`set_sandbox`), or with the `settings` (`kind: "update"`) sandbox shortcut.

New settings enable protection without granting credential access; existing explicit choices are
preserved. Unsupported platforms and setup failures refuse Bash commands rather than silently
running them without protection. This is a Bash boundary, not isolation for installed Node plugins
or local MCP servers, which can run with host authority.

With protection on, Bash is limited to trusted filesystem roots and does not receive real host
credentials. Optional protected GitHub access and user-created [credential routes](promi://configs/credentials.md)
let trusted host code inject credentials only into exact authorized HTTPS destinations (and paths
when scoped). Credential values never reach the renderer or sandboxed command environment.
Routes start empty; configuring the judge does not create credential routes.

With protection off, Bash inherits the host home and complete environment unchanged, including
credentials, and has the user's normal filesystem and network access. An inactive judge does not
turn off the sandbox or any non-judge policy.
