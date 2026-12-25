# 0001 — Agent instructions live in the repository

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

AI coding agents work in this repository. Without repository-level instructions, every agent invents its own rules for
commits, file edits, package boundaries, protocol changes and quality gates, and those rules contradict each other.
Editor- or vendor-specific configuration alone would also tie the rules to one tool and would not cover the
`.g4` server as it is extracted from `vscode-antlr4`.

The extension repository already follows a layered instruction structure; this repository adopts the same structure for
a grammar server project instead of inventing a different one.

## Decision

Keep the rules in the repository, in tools-neutral and tool-specific layers:

- `AGENTS.md` — machine and process rules that bind every agent (scope, file editing, permissions, host neutrality,
  grammar handling, quality gates, commits).
- `.github/copilot-instructions.md` — architecture, coding conventions, package boundaries, testing and commands; the
  reference for the project's conventions, linked from `AGENTS.md`.
- `.github/agents/*.agent.md` and `.github/skills/*/SKILL.md` — narrower roles and repeatable workflows (review, test
  authoring, "fix all").
- `.vscode/settings.json` — auto-approval for the read-only and gate commands, so routine checks do not interrupt.
- `doc/adr/` — the reasoning behind the rules (this folder).

The rules are adapted from `vscode-antlr4` and the plan in
[antlr-ng/language-server#2](https://github.com/antlr-ng/language-server/issues/2). The scaffold uses the same tooling
(ESM TypeScript, ESLint flat config, TypeScript 7 native check, Vite, Vitest) as the framework repository
[antlr-ng/language-server-framework](https://github.com/antlr-ng/language-server-framework); the instructions must be
updated in the same change that changes the package layout, commands or quality gates.

## Consequences

- Conventions are reviewable and versioned like code, and a new agent picks them up without being told.
- The documents must be updated with the code: when a command, a folder layout, a package boundary or a gate changes,
  the affected document changes in the same change.
- Rules are addressed to humans as well; contributors get the same conventions as the agents.
- The language-server-specific rules (no VS Code imports, host-neutral core, standard LSP edits, in-memory analysis)
  become part of the edit and review checklist from the first commit.

## Alternatives

- **Only vendor-specific configuration (for example a single `copilot-instructions.md`).** Other agents and tools would
  miss the rules, and nothing would be reusable across editors.
- **Implicit conventions ("look at the code").** Ambiguous for process rules like host boundaries, protocol changes,
  commit approval or file deletion, which are exactly where agents go wrong.
