# Contribute a local change to Promi

Use this when someone asks to send a customization upstream, for example: “Make a PR for the sidebar fix, but leave my theme out.” For a how-to question, explain the process without changing Git or GitHub. For a contribution request, prepare a local review first. A working local build is not a pull request.

## Choose what to share

1. Follow [Development](promi://dev/start.md). Confirm the source checkout, its starting commit and the intended upstream. The canonical repository is `aryan-mann/promi` on GitHub; `origin` may be a fork. Verify the upstream default branch rather than assuming the current branch is the target. Never print credentials or authenticated URLs.
2. Read the target’s `AGENTS.md`, `CONTRIBUTING.md` and `.github/pull_request_template.md`. Discuss substantial features first. For a suspected vulnerability, follow `SECURITY.md` privately instead of drafting a public PR.
3. Identify the requested behavior and its dependencies. Compare local commits with the common base, then inspect staged, unstaged and untracked changes by path. Select relevant hunks, not whole files by default. Chat history is a clue, not proof of authorship. If two changes overlap and the boundary matters, ask which behavior belongs in the PR.

## Prepare a reviewable candidate

- Preserve the user’s running checkout, branch, index, dependencies and local edits. Don’t stash, reset or switch branches there. For submission, use an authorized separate clean copy of current upstream and a new topic branch. If only a patch is wanted, prepare that instead. A packaged app needs the original source changes or a patch; never extract a contribution from its profile.
- Apply only the selected edits, including necessary tests, docs, dependency locks and notices. If upstream already fixed it, explain the difference before proceeding. Check the complete prospective diff **and commit history** against the target. Never publish private intermediate commits, profiles, transcripts, secrets, local paths, unrelated work or content without redistribution rights. Check the commit author and email that would become public.
- Follow [Verification](promi://dev/verification.md) and the target’s submission checks. Run focused checks first, then [full verification](promi://dev/verification-cli.md) on the exact clean candidate before pushing. A pass on the user’s mixed checkout doesn’t count. Stop on missing permission, failed checks or source drift. Offer a local patch and explain any remaining checks if publication is blocked.

## Review, then publish

Show the proposed title, body, included and excluded changes, reviewable diff, verification results and privacy implications. Name the account, fork, head branch, exact commit, upstream base and visibility. Ask for explicit approval before creating a fork, pushing or opening a PR, including a draft. These are separate effects; one confirmation can cover all three if it names them. Keep sign-in in the host’s own flow.

After approval, use an available GitHub integration or authenticated CLI. Check for an existing fork, branch and PR first. Push only the reviewed commit to the approved branch, never force-push or write directly to upstream main. Verify the remote head, PR base and URL. If delivery is uncertain, check GitHub before retrying. Report what actually happened, including a pushed branch without a PR. Don’t merge, rebuild the user’s app or delete the user’s copy as part of submission.
