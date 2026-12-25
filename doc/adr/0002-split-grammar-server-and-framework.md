# 0002 — Split the `.g4` server and the framework into two repositories

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

The original plan in [antlr-ng/language-server#2](https://github.com/antlr-ng/language-server/issues/2) combined two
deliverables in one repository: a reusable framework for language servers built on antlr-ng generated parsers and the
`.g4` grammar language server as its first consumer. The discussion changed the order to move the
`vscode-antlr4` language service into the `.g4` server first and extract the generic parts afterwards.

In practice the two products have different audiences, dependencies and release cycles. The `.g4` server depends on
`@antlr-ng/antlr-ng` (`Tool.analyze()`, `grammarSyntax`), `antlr-format` and the grammar-specific `antlr/*` requests. A
generic framework must not depend on the antlr-ng tool or contain `.g4` features; its consumers supply generated
lexer/parser classes and configuration. Keeping both in one repository invites grammar-specific code and extension
quirks into the framework API.

## Decision

Use two repositories:

- `antlr-ng/language-server` (this repository) — the `.g4` grammar language server, first consumer of the framework and
  the server behind `vscode-antlr4`.
- [antlr-ng/language-server-framework](https://github.com/antlr-ng/language-server-framework) — the generic framework:
  document store, text utilities, event emitter, cancellation token, generalized analysis scheduler, LSP transport and
  plumbing, config-driven semantic token/outline/folding helpers, completion/navigation interfaces and test harness.

`vscode-antlr4` stays a client repository. The framework is developed as a versioned package (`0.x` until the API
stabilizes) and consumed by this repository as a dependency; do not commit `file:../` links to a sibling checkout.

The original combined plan in issue #2 is split: the framework part is tracked in
`antlr-ng/language-server-framework#1`, the `.g4` server part stays in
[antlr-ng/language-server#2](https://github.com/antlr-ng/language-server/issues/2).

## Consequences

- Each repository has a clear owner-facing scope and its own dependency set: only this repository depends on
  `@antlr-ng/antlr-ng` and `antlr-format`; the framework stays usable for arbitrary antlr-ng based DSLs.
- Framework API changes require a version bump or pre-release before this repository can consume them. Keep the
  framework API small and coordinate breaking changes explicitly; during early development `0.x` pre-releases are
  acceptable.
- Generic code must not be forked in this repository; grammar-specific features must not be added to the framework.
- CI and releases are independent. The `.g4` server's tests cover consumer integration of the framework; framework unit
  tests live in the framework repository.

## Alternatives

- **One repository with two npm workspace packages.** Keeps cross-cutting PRs atomic, but invites shared versioning,
  accidental coupling and grammar-specific code in the framework package. It remains an option if the cross-repository
  release overhead slows development too much, but the intended boundary is clearer with two repositories.
- **Keep everything in `vscode-antlr4`.** Blocks other DSL language servers from reusing the generic parts and keeps
  the extension coupled to the server implementation.
