# Development and release

## Requirements

- Node.js 24 or newer (the CI matrix also runs Node.js 26).
- npm.
- TypeScript 7 is run through the `typescript-native` alias; TypeScript 6 remains installed because
  `typescript-eslint` uses its API.

## Setup

```sh
npm ci
```

## Commands

| Purpose | Command |
|---|---|
| Lint sources and tests | `npm run lint` |
| Type-check only | `npm run tsc:native -- -b` |
| Lint, type-check and build debug bundle | `npm run check` |
| Unit and integration tests | `npm test` |
| One test file | `npm run test -- <spec path>` |
| Unit tests with coverage | `npm run test-coverage` |
| Build debug bundle (inline source maps) | `npm run build` / `npm run bundle` |
| Build production bundle (no source maps) | `npm run build:package` |
| Start the server over stdio | `npm start` |
| Create an npm tarball (runs the production build) | `npm pack` |

`npm run build` writes the self-contained `out/server.mjs` artifact. The build keeps the shebang on `out/server.mjs`
and marks it executable. `npm run bundle` is an alias for the debug build; `npm run bundle:package` is the production
build used by `prepack` and `npm pack`.

## Project layout

```
src/
  server.ts                         stdio entry point and process-level error logging
  index.ts                          source-level exports for tests (not part of the packaged artifact)
  language-service/
    GrammarLanguageService.ts       orchestration and feature implementation
    api/                            public DTOs, enums and IAntlrLanguageService
    analysis/                       AntlrNgAnalyzer, GrammarModelBuilder, AnalysisInterpreter,
                                    SentenceGenerator, ATNGraphBuilder, unicode data
    conversion/                     legacy grammar converter, lexer and parser
    lsp/                            AntlrLanguageServer and grammar-specific LspTypes
    refactoring/                    GrammarRefactorer and individual refactoring classes
    symbols/                        GrammarSymbolIndex, GrammarSymbolTable, GrammarSymbolListener,
                                    GrammarSymbol, GrammarCompletionProvider
    syntax/                         GrammarSyntaxParser/Lexer, GrammarSyntaxFeatures, RailroadDiagramBuilder
tests/
  backend/                          Vitest specs and fixtures under test-data/
doc/                                user and contributor documentation, ADRs, logo
out/                                generated build output (ignored)
```

Fixture grammars used by the tests live under [tests/backend/test-data](../tests/backend/test-data). The historical
`tests/backend` folder name contains the current service and integration specs; it is kept to avoid breaking existing
references.

## Testing

The framework is Vitest (`vitest.config.ts`, Node environment, `isolate: false`, threads pool). Tests run from the
repository root and use relative fixture paths. The suite covers:

- the grammar service features (`GrammarLanguageService.spec.ts`, symbol, completion, formatting, refactoring,
  conversion, unicode and syntax specs);
- the LSP adapter (`AntlrLanguageServer.spec.ts`, using an in-memory framework `Connection` test double);
- workspace lifecycle, scheduling and process startup (`WorkspaceLifecycle.spec.ts`,
  `LanguageServerProcess.spec.ts`);
- packaging: `LanguageServerProcess.spec.ts` also packs the package, installs the tarball into a temporary folder and
  starts the installed executable to verify the self-contained distribution.

Tests use Node streams (`PassThrough`) with the official protocol readers/writers or an in-memory connection and
spawn the server only through its stdio entry point. They never start VS Code or an external language server client.
Tests assert concrete values and never use snapshot tests. Temporary test output stays inside the repository and is
removed with `fs.rmSync(..., { recursive: true, force: true })` in `finally`/`afterEach`. Because `isolate` is false,
shared module or static state must be reset and tests must stay order-independent.

For a focused debug run:

```sh
npm run test -- tests/backend/LanguageServerProcess.spec.ts
```

## Packaging and the self-contained bundle

The published package has no runtime `dependencies`. The antlr-ng runtime packages, the framework package and the
official `vscode-languageserver` packages are listed under `devDependencies` because Vite bundles them into `out/`
during the build. Node.js built-ins stay external and are imported as `node:*` at runtime.

- [vite.config.ts](../vite.config.ts) builds the `server` entry as a self-contained ESM artifact, bundles all
  non-built-in imports, adds a `createRequire` banner so bundled CommonJS dependencies can load Node built-ins, and
  chmods `out/server.mjs` to `0755` after writing. Resolve conditions include `node` for the official LSP Node API
  and `browser` for browser-safe asset modules such as the `unicode-properties` trie.
- Production builds omit source maps; debug builds use inline source maps for debuggers.
- The production bundle is a few megabytes (currently about 3.8 MB uncompressed). The packaging test asserts a 10 MB
  upper bound so accidental dependency growth is noticed.
- `package.json` `files` limits the tarball to `out/`, `doc/`, `README.md`, `THIRD_PARTY_NOTICES.md` and
  `release-notes.md` (plus the files npm always includes).
- `prepack` runs the production build. Inspect the package with `npm pack --dry-run`; create a tarball with `npm pack`.

When a runtime dependency changes, update the versions in `devDependencies`, regenerate/update the lockfile, and update
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) with the new package and license text. Bundled packages currently
include `@antlr-ng/antlr-ng`, `@antlr-ng/language-server-framework`, `antlr4ng` (two versions through nested
dependencies), `antlr4-c3`, `antlr-format`, `vscode-languageserver`, `vscode-languageserver-protocol`,
`vscode-languageserver-types`, `vscode-jsonrpc`, `@unicode/unicode-18.0.0`, `unicode-properties`, `unicode-trie` and
`fflate`.

## Debugging

- Build with `npm run build` to get inline source maps and start the server with `npm start` or `node --inspect-brk
  ./out/server.mjs`.
- `$/setTrace` changes the trace level and messages are logged through `window/logMessage`; process-level errors also
  go to stderr.
- The LSP adapter tests can be run individually with the Vitest command above; use `it.only` locally while debugging
  and remove it before finishing.

## Coding conventions

Follow [AGENTS.md](../AGENTS.md) and [.github/copilot-instructions.md](../.github/copilot-instructions.md). In
particular:

- 4-space indentation, double quotes, semicolons, maximum line width 120; braces for every block with each block on
  its own line.
- One class per TypeScript file and the file name matches the class name. Group related interfaces in existing type
  modules instead of adding small interface-only files.
- Explicit accessibility modifiers on members; no leading underscore identifiers; getters for parameterless state
  accessors.
- `import type` for type-only imports; combine imports from the same package and keep value and type imports
  sorted/grouped; relative imports inside the package use `.js` extensions.
- Do not use `any`; use `unknown` and narrow it. Never add ESLint or TypeScript suppressions without explicit user
  approval.
- No `vscode` imports and no new Node built-in imports in code that is intended to be host-neutral. Generic
  infrastructure belongs to `language-server-framework`; `.g4`-specific logic belongs here.
- Public API has JSDoc with `@param`/`@returns` (types omitted); comments explain why, not what.

## Release checklist

1. Update [release-notes.md](../release-notes.md) and the version in `package.json` (and the lockfile).
2. Keep user-facing docs current for the release; internal refactorings need no user documentation.
3. Run `npm ci`, `npm run check` and `npm test`.
4. Run `npm pack --dry-run` and verify that only the intended files are included, that `out/server.mjs` has the
   shebang and executable bit, and that `out/` contains no external package imports.
5. Verify `THIRD_PARTY_NOTICES.md` covers all bundled dependencies.
6. Commit and tag the release, then publish manually with `npm publish` (the package is configured with
   `publishConfig.access: "public"`). Publication is a maintainer action; it is not run by the development scripts.
7. Create the matching GitHub release with the notes from `release-notes.md`.
