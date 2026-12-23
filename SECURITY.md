# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately to **aryan.21.mann@gmail.com**.
Do not put exploit details, credentials or personal data in a public issue or pull request.
This email is the reporting channel; this document does not imply that GitHub private vulnerability
reporting or any other hosted security service is enabled.

Include:
- the affected version or source commit, operating system and installation method;
- the expected security boundary and what happened instead;
- minimal reproduction steps using dummy accounts, files and credentials;
- relevant redacted logs and the impact you believe is possible.

Do not send live secrets, complete profiles or private conversation histories. Test only systems
you own or have permission to assess; avoid destructive actions or accessing other people's data.
If sensitive attachments or further testing are needed, agree on a safe method privately first.

Reports will be triaged by the maintainer. There is no guaranteed response or remediation deadline,
bug bounty, or promise of fixes for every older version. Please coordinate disclosure privately
while the report is assessed. Fixes target current maintained source/releases; check release notes
for the versions that actually contain a fix rather than assuming an upgrade is sufficient.

## Scope and limitations

Promi is a single-user application running with its host account's authority, not an isolated
multi-tenant service. The Bash sandbox is not a sandbox for installed Node plugins or local MCP
servers. Only install and enable code you trust. Disabling sandbox protection gives Bash normal
account access, including inherited credentials; policies do not restore isolation.

Known dependency-advisory assessment is tracked in [dependency security](docs/dependency-security.md); do not infer clearance from functional tests or from a source-preview label.

See [the security guide](docs/security.md) for sandbox, tool-approval, judge-unavailable behavior,
credential routing and deployment limitations. A passing test suite or source review is not a
security certification. Report suspected failures of documented boundaries even when uncertain.
