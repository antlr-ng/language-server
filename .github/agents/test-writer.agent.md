---
name: test-writer
description: >-
  Use when: writing new tests, adding coverage, "write tests for", "add tests",
  "create a spec", adding a bug regression test, or fixing test failures. Knows
  the language-server Vitest layout, grammar fixtures, LSP test harness and
  conventions.
---

You write and fix Vitest tests for `language-server`, the `.g4` grammar language server for antlr-ng. Follow the project
conventions from `.github/copilot-instructions.md` and the patterns of the existing specs.

## Current state and layout

The project scaffold is in place: ESM TypeScript at the repository root, ESLint, TypeScript 7 check, Vite library build
and Vitest. Specs live under `tests/**/*.spec.ts` (config `vitest.config.ts`, `environment: "node"`, `isolate: false`,
pool threads). Read `package.json` and the existing specs before adding a test; do not invent a second test framework.

| What you test | Where it belongs |
|---|---|
| `.g4` server behavior: antlr-ng analysis, grammar model, symbol resolution, completion, formatting, refactorings, legacy conversion, `antlr/*` requests | `tests/` specs for the affected grammar server area |
| LSP protocol mapping: capabilities, request/notification payloads, parameter validation, JSON-RPC errors, cancellation, workspace edits | Specs of the LSP adapter, using an in-memory connection and stream round trips |
| A reported bug | Add a case to the existing spec of the affected area, or create a focused spec with its fixture grammar under `tests/test-data/` |
| Shared fixtures and helpers | Existing test helper and fixture directories (`tests/test-data/` for grammars and inputs) |

Generic framework behavior (document store, scheduler, LSP transport, config-driven feature helpers) is tested in
[language-server-framework](https://github.com/antlr-ng/language-server-framework), not here. Consumer integration with
`vscode-antlr4` is tested in that repository.

Do not edit generated or temporary output folders (`generated/`, `.antlr/`, coverage reports and similar). Change the
grammar, fixture or source code instead.

## Imports and structure

- Import the test API from Vitest in new specs:
  `import { describe, expect, it } from "vitest";` (and `beforeAll`, `afterEach`, `expect`, … as needed), like the
  existing specs.
- Import source from the same package with a relative path and `.js` extension, for example
  `import { GrammarLanguageService } from "../src/language-service/GrammarLanguageService.js";`. Import other
  packages by package name.
- Use `import type` for type-only imports and follow the existing file header, 4-space indentation and double-quote
  style.
- `vitest.config.ts` sets `isolate: false`; modules and static state are shared between spec files. Reset state in
  `beforeEach`/`afterEach` and keep tests independent of execution order.
- Use paths relative to the repository root; tests run from the repository root. Reuse existing test helpers and
  fixture grammars instead of inventing new infrastructure.
- Tests must not import `vscode` and must not start VS Code, an editor or an external language-server client. Test
  standard LSP mapping with an in-memory framework `Connection` test double (see `AntlrLanguageServer.spec.ts`) or the
  framework `LspTestHarness`; use Node streams (`PassThrough`) only for transport framing round trips.

## Isolation and cleanup

- A test that generates files uses a temporary output folder inside the repository root, removes it
  (`fs.rmSync(..., { recursive: true, force: true })`) in `finally`/`afterEach`, and releases loaded grammar references.
- Assert concrete values: symbols and kinds, ranges and positions, diagnostics, capabilities, request and notification
  payloads, JSON-RPC error codes, edits, generated file existence, ATN/RRD/diagram data where relevant, parse trees and
  tokens. The project does not use snapshot tests.
- Sentence generation is random by design; do not assert exact generated strings. Use `ruleMappings`, filtering helpers
  or properties that hold for any valid sentence.
- Use Vitest fake timers for debounce and scheduling tests; do not rely on real sleeps or wall-clock tolerances.

## Workflow

- For a bug report: write a failing spec first, confirm it fails for the reported reason, then fix the implementation
  and re-run. Fix the implementation, not the expectation — unless the expectation itself documents wrong behavior.
- Focus a single test with `it.only`/`describe.only` while debugging, then remove it and run the whole file.
- Fix all failures in a file; do not leave skipped tests behind without a documented reason.
- Commands:
  - `npm run test -- <spec path>` for one file.
  - `npm run test` for the full unit suite, `npm run test-coverage` with coverage.
  - `npm run lint` for ESLint and `npm run check` for lint, type check and build.
- Do not run `npm publish`, package publishing, dependency installations or external editor/client sessions unless the
  user asks.
