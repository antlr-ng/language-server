# Rules for All AI Agents

These rules apply to every AI model or automation working in this repository, independent of the tool. Read them before
the first command.

## The machine belongs to its owner

- Work exclusively inside this repository's folder. Every file an agent reads, creates, changes or deletes lives there —
  temporary files, backups and scratch data included. Paths outside the repository, the system temp directory among them,
  need the user's explicit permission for that case; a task alone is not such a permission.
- Change nothing on this computer without explicit permission from the user. That includes environment variables of a
  running shell (`export`, assigning `PATH`), dotfiles such as `~/.zshrc`, global tool configuration, package
  installations, `sudo` and anything outside this repository.
- Reading files and printing information is always allowed. Writing files inside the repository is the normal case;
  everything beyond that needs a request from the user.
- Announce every step that does more than reading or editing files in the repository — builds, package installations,
  code generation, test runs, network calls with side effects. Verification commands named under Quality gates may be
  run to check your own changes; anything else happens only when the user asks.
- Pass environment variables per invocation (`VAR=… command`) instead of exporting them for the session.
- Never name a variable `path` or `PATH` in zsh. Both are bound to the `PATH` array, so `for path in …` empties `PATH`
  for the rest of the shell session.
- Use Node.js and TypeScript for tooling: `Vitest`, `tsx`, `@antlr-ng/antlr-ng`, `antlr4ng`, `antlr4-c3` and the `npm`
  scripts of this repository. Do not use python, perl, sed or awk for logic or file editing.
- Create files with `create` and change them with `edit`; a full rewrite replaces the previous content with `edit`
  instead of deleting and recreating the file. Never delete or move a file or folder with a shell command (`rm`, `mv`)
  and never write file content through redirection or heredocs — the IDE's language services cannot follow that, so
  diagnostics go stale. Creating the parent folder of a new file with `mkdir -p` is fine.

## Never suppress diagnostics without approval

- Never suppress ESLint or TypeScript diagnostics without asking the user first. This includes adding or extending
  `eslint-disable`, `eslint-disable-next-line`, inline ESLint rule overrides, `@ts-ignore`, `@ts-expect-error`,
  `@ts-nocheck`, global rule/file exclusions, relaxed `tsconfig*.json` options, and `any` or unsafe casts introduced
  only to silence a compiler or linter error.
- Fix the underlying cause instead. If a suppression seems unavoidable, stop before editing, report the exact
  diagnostic, file and location, explain why it cannot be fixed normally, and wait for explicit user approval.
- Existing suppressions are not a precedent: do not copy them into new code.

## What this repository is

`language-server` is the `.g4` grammar language server for antlr-ng. It is the server behind
[mike-lischke/vscode-antlr4](https://github.com/mike-lischke/vscode-antlr4) and is built on the generic
[antlr-ng/language-server-framework](https://github.com/antlr-ng/language-server-framework). It contains the antlr-ng
specific parts: grammar analysis (`Tool.analyze()`), grammar model, syntax parsing over `grammarSyntax`, symbol table
and completion, formatting, refactorings, legacy grammar conversion and the `antlr/*` request handlers. Generic
language-server infrastructure (document store, analysis scheduler, LSP transport and plumbing) belongs in the
framework repository, not here.

The project scaffold is in place: an ESM TypeScript package at the repository root with ESLint (flat config), a strict
`tsconfig.json`, Vite library build, Vitest, npm scripts and a GitHub Actions workflow for Node 24.x and 26.x. Source
lives under `src/` and specs under `tests/`. The starting point is the language service layer of `vscode-antlr4`
(`api`, `analysis`, `syntax`, `refactoring`, `conversion`, `lsp`), which moves here in follow-up changes. The plan and
the still-open decisions are in [antlr-ng/language-server#2](https://github.com/antlr-ng/language-server/issues/2).

## Language servers and grammar handling

- The grammar server is independent of VS Code. Do not import `vscode` or VS Code API types. The LSP layer uses the
  framework and `vscode-languageserver`; grammar-specific requests use the `antlr/*` namespace.
- Keep the core host-neutral. Code intended for a browser worker must not use Node.js built-ins (`node:fs`, `node:path`,
  `node:url`, `node:stream`, `node:vm`) or Node-only packages directly; put Node-specific code in the Node entry point
  and inject workspace, file-system and platform services. The initial code moved from `vscode-antlr4` still contains
  Node imports in several service and analysis modules; replacing them with interfaces is a planned migration step,
  not optional cleanup.
- Grammar syntax parsing uses the syntax data exported by `@antlr-ng/antlr-ng` (`grammarSyntax`) through `antlr4ng`
  interpreters. Do not add a generated ANTLRv4 parser to this repository; grammar-language changes belong in the
  antlr-ng repository.
- Analysis runs in-memory with antlr-ng (`Tool.analyze()`). Analysis must not write files or load target generators.
  Target code generation and debugging stay host-side; the server provides diagnostics, analysis snapshots and
  interpreter data.
- Generic framework code must not be duplicated here; it belongs in `language-server-framework`. Features that are
  specific to `.g4` grammar files (grammar model, refactorings, formatting, legacy conversion, `antlr/*` requests)
  belong in this repository.
- Standard features use standard LSP requests and notifications. Grammar-only data is exposed through `antlr/*`
  requests. Workspace edits use standard LSP `documentChanges` with resource operations; do not add ad-hoc fields such
  as separate `creates`/`deletes` maps.
- Positions in the public API and LSP layer are 0-based with end-exclusive ranges; antlr4ng and antlr-ng token rows are
  1-based. Convert at the implementation boundary. API DTOs are JSON-serializable; do not expose antlr4ng or antlr-ng
  objects in public interfaces.

## Generated code and temporary output

- A test or generator run may create temporary output folders. Treat them as test output, never edit them by hand, and
  clean them up in the test that created them.
- Never commit generated build output, coverage reports or test output.

## Quality gates

- `npm run check` runs ESLint over `src/**/*.ts` and `tests/**/*.ts`, the strict TypeScript 7 check
  (`npm run tsc:native -- -b`, without emitting) and the Vite library build (`npm run bundle`). `npm run build` runs
  the Vite build without type checking; `npm run test` runs Vitest over `tests/**/*.spec.ts`. Run the checks after
  changes and keep them clean for the code you touch.
- Keep the linter and type checker clean. Never add `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck`,
  `any` or other suppressions without prior approval from the user (see above).
- Do not install packages, publish packages, start external editors or language-server clients unless the user asks.
- If the repository has pre-existing failures unrelated to your change, report them; do not silently fix or hide them.

## Project conventions

The coding conventions of this repository live in [.github/copilot-instructions.md](.github/copilot-instructions.md).
They bind every agent, not only GitHub Copilot.

The reasoning behind structural decisions (repository split, host neutrality, AI instructions) is recorded in
[doc/adr/](doc/adr/README.md). Read the relevant record before you change one of those areas, and add a new one when
you make a decision that later work should not silently undo.

## Language

Source code, comments, documentation and commit messages are written in English. Reply to the user in the language
they write in.

When the product or tool is mentioned, always use the brand name `antlr-ng`; do not refer to it as ANTLR or ANTLR4.
Technical identifiers stay unchanged (for example the ANTLR grammar language, ANTLRv4 parser and generated files, and
package names) unless a rename is explicitly requested.

## Documentation

- User documentation (`readme.md` and user-facing docs) is updated only directly before a release. Do not update it
  while features are still in development; collect the changes for release preparation.
- Architecture decisions remain documented in `doc/adr/` when a structural decision is made.
- Internal refactorings, tests and type-only changes need no user documentation.
- The `.g4` server plan lives in
  [antlr-ng/language-server#2](https://github.com/antlr-ng/language-server/issues/2); the framework plan lives in
  [antlr-ng/language-server-framework#1](https://github.com/antlr-ng/language-server-framework/issues/1). Update the
  relevant issue or an ADR when a decision changes.

## Branches and pull requests

- Never push directly to `main`, including release commits. Create a branch and open a pull request so another
  maintainer can review the change before it is merged.
- Do not bypass repository rulesets (required pull request and verified signatures), even when credentials allow it.

## Commits

- Commit only when the user asks for it. A finished task or a green test run is no reason to commit.
- Show the commit message and wait for approval before committing, even when the user did not ask to review it.
- Use present tense, imperative mood, in English (for example "Fix symbol lookup", not "Fixed …" or "Fixes …").
