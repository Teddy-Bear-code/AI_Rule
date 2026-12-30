# Security Policy

## What this project does and doesn't promise

The hooks are **best-effort guardrails, not a sandbox**. They match known commands as text, can be bypassed on purpose, and most hooks let commands through when they fail to run themselves (the guard and secret-check hooks block instead on Claude Code 2.1.295+ and Grok Build). See [Known Limitations](README.md#known-limitations). Real protection comes from permissions: read-only database accounts, no production keys on development machines, branch protection.

The same goes for the check that blocks reading secret env files (`block-inline-secrets`): it covers the ways an AI normally writes a read. A command disguised on purpose (shell expansion, command substitution, partial quoting, two-step reads) getting through is a known limitation, listed in [section 4 of ai-agent-security.md](template/.claude/docs/shared/ai-agent-security.md), not a vulnerability. A plain, everyday command that prints a secret env file is worth an issue.

Commands that simply aren't on the list are expected: add them in your own project ([section 7 of ai-agent-security.md](template/.claude/docs/shared/ai-agent-security.md)).

## Reporting a vulnerability

Please report privately if you find something that could harm people using the template, for example:

- a hook or script that executes attacker-controlled input
- the secret scan or a hook printing a secret it was supposed to hide
- the installer overwriting or deleting existing files

Use **Security → Report a vulnerability** on this GitHub repository. If that button isn't available, open an issue that says you have a security report **without any details**, and wait to be contacted.

Never include real secrets in a report. Only the latest version is supported.
