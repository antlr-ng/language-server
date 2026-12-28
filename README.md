[![GitHub Workflow Status (with event)](https://img.shields.io/github/actions/workflow/status/antlr-ng/language-server/nodejs.yml?branch=main&style=for-the-badge&color=green&logo=github)](https://github.com/antlr-ng/language-server/actions/workflows/nodejs.yml)
![License](https://img.shields.io/github/license/antlr-ng/language-server?style=for-the-badge&color=lightgreen)
[![Weekly Downloads](https://img.shields.io/npm/dw/@antlr-ng/language-server?style=for-the-badge&color=blue)](https://www.npmjs.com/package/@antlr-ng/language-server)
[![npm version](https://img.shields.io/npm/v/@antlr-ng/language-server?style=for-the-badge&color=yellow)](https://www.npmjs.com/package/@antlr-ng/language-server)

<p align="center">
<img src="doc/antlr-ng-logo.png" title="ANTLR Next Generation" alt="antlr-ng the parser generator" height="200"/><br/>
<label style="font-size: 90%">Part of the Next Generation ANTLR Project</label>
</p>
<hr />

# antlr-ng language server

The antlr-ng language server provides language support for antlr-ng grammar files (`.g4`) over the Language Server
Protocol. It is the server behind [vscode-antlr4](https://github.com/mike-lischke/vscode-antlr4) and is built on the
generic [language-server-framework](https://github.com/antlr-ng/language-server-framework).

Grammar analysis runs in memory with `@antlr-ng/antlr-ng`. The server reports syntax and semantic diagnostics, answers
navigation and completion requests and exposes grammar-specific data (symbols, analysis snapshots, railroad diagram
models, lexer and parser tests, sentence generation, refactorings and legacy grammar conversion) through `antlr/*`
requests. Target code generation, debugging and editor UI are not part of the server.

## Status

The current release is `1.0.0`. The package is published as `@antlr-ng/language-server` and is self-contained: its
runtime dependencies are bundled into `out/` and it has no runtime `dependencies`.

Current and planned work is tracked in [antlr-ng/language-server#3](https://github.com/antlr-ng/language-server/issues/3).
The VS Code extension still hosts the language service in-process; switching it to an LSP client is tracked in
[mike-lischke/vscode-antlr4#379](https://github.com/mike-lischke/vscode-antlr4/issues/379).

## Documentation

| Document | Contents |
|---|---|
| [Getting Started](doc/getting-started.md) | Install, build, start, first requests and troubleshooting |
| [Configuration](doc/configuration.md) | Initialization options, settings, workspace folders and import resolution |
| [Protocol](doc/protocol.md) | Standard LSP capabilities, `antlr/*` requests, lifecycle, errors and types |
| [Client integration](doc/clients.md) | Client responsibilities, launch configuration and editor examples |
| [Architecture](doc/architecture.md) | Layers, analysis pipeline, symbol model, feature modules and framework split |
| [Development](doc/development.md) | Project layout, commands, tests, packaging, debugging and release checklist |
| [Release notes](release-notes.md) | Versioned release notes |
| [ADRs](doc/adr/README.md) | Architecture decision records |

## Features

- Diagnostics from antlr-ng grammar analysis, published with `textDocument/publishDiagnostics` and available through
  pull diagnostics (`textDocument/diagnostic`), including tags for unnecessary constructs and related information.
- Two-phase, debounced analysis: a fast diagnostics phase and a deferred grammar model/interpreter-data phase with
  request cancellation and stale-version filtering.
- Incremental document synchronization (`textDocument/didOpen`, `textDocument/didChange`, `textDocument/didSave`,
  `textDocument/didClose`), workspace folders and watched grammar/token files.
- Document symbols, go to definition, references, hover, completion, rename and code actions.
- Document links for grammar imports, grammar file paths and `tokenVocab` options.
- Folding ranges for rules, options blocks and action blocks, plus selection ranges.
- Workspace symbols across open and loaded grammars.
- Document and range formatting with `antlr-format`.
- Grammar information: grammar metadata and vocabulary, referenced dependencies, analysis snapshots, symbols and
  occurrences, reference counts, enclosing symbols and the rule at a position.
- Grammar authoring aids: railroad diagram models, action and predicate queries, lexer and parser test input,
  sentence generation, refactorings, legacy grammar conversion, improvements, left recursion predicates and
  precedence tables. Workspace edits are sent as LSP `documentChanges` with resource operations.

Semantic tokens are planned for a later release.

## Requirements

- Node.js 24 or newer (see `engines` in `package.json`).
- npm for installing the package or building from source.

## Getting Started

The full installation, startup, first-request and troubleshooting guide is in [doc/getting-started.md](doc/getting-started.md).

### Install from a package

Install the package in a grammar project or globally:

```sh
npm install --save-dev @antlr-ng/language-server
```

```sh
npm install --global @antlr-ng/language-server
antlr-ng-language-server
```

The package installs the executable `antlr-ng-language-server` (the `out/server.mjs` entry point) and has no runtime
dependencies.

### Build and start from source

```sh
npm ci
npm run build:package
npm start
```

`npm run build:package` creates the production bundle in `out/`; `npm run build` creates a debug bundle with inline
source maps. `npm start` runs `node ./out/server.mjs`. The server is not interactive: it speaks LSP JSON-RPC over
stdin/stdout, stdout is reserved for protocol frames and log output goes to stderr. The build keeps the shebang and
marks `out/server.mjs` executable.

### Connect an LSP client

Configure the client to spawn `antlr-ng-language-server` (or `node <path-to-checkout>/out/server.mjs`) as a stdio
language server for `.g4` files with the `antlr` language ID:

```json
{
    "command": "antlr-ng-language-server",
    "args": [],
    "transport": "stdio",
    "languageId": "antlr",
    "rootUri": "file:///path/to/grammar/project",
    "initializationOptions": {
        "baseDir": "/path/to/grammar/project",
        "importDir": "grammars"
    }
}
```

Positions use 0-based lines and characters with end-exclusive ranges. All parameters and results of the custom
requests are JSON-serializable and documented by the TypeScript types in
[src/language-service/api/types.ts](src/language-service/api/types.ts) and [doc/protocol.md](doc/protocol.md). See
[doc/clients.md](doc/clients.md) for client responsibilities and examples.

### Initialization options

Passed in `initialize` under `initializationOptions`:

| Option | Type | Description |
|--------|------|-------------|
| `baseDir` | string | Base folder for relative grammar paths and file URIs. Defaults to `rootUri`, then `rootPath`, then the first workspace folder, then the server working directory. |
| `importDir` | string | Directory for imported grammars, relative to the document's base folder or absolute. Defaults to the base folder. |

### Settings

The server reads its settings from `workspace/didChangeConfiguration`:

```json
{
    "settings": {
        "antlr": {
            "importDir": "grammars",
            "diagnosticsDebounce": 100,
            "modelDebounce": 300
        }
    }
}
```

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `importDir` | string | `""` | Directory for imported grammars, relative to the base folder or absolute. Changing it invalidates cached analyses. |
| `diagnosticsDebounce` | number | `100` | Delay in milliseconds before the fast diagnostics analysis starts after an edit. |
| `modelDebounce` | number | `300` | Delay in milliseconds before the deferred grammar model analysis starts after an edit. |

The `antlr4` section name is accepted as a compatibility alias and flat settings objects are accepted too.
Configuration comes from client settings only; there is no workspace configuration file. See
[doc/configuration.md](doc/configuration.md) for validation, resolution and the effect of changes.

## Language Server Protocol support

### Standard LSP

| Method | Support |
|--------|---------|
| `initialize`, `shutdown`, `exit` | Lifecycle handling with standard state errors; workspace folders are used for document resolution |
| `$/cancelRequest` | Request cancellation with `RequestCancelled` (`-32800`) errors |
| `$/setTrace` | Enables basic request and notification tracing via `window/logMessage` |
| `textDocument/didOpen`, `didChange`, `didSave`, `didClose` | Document synchronization with incremental changes and save notifications |
| `workspace/didChangeWatchedFiles` | Watched grammar and token file changes; watchers are registered dynamically when supported |
| `workspace/didChangeConfiguration` | Settings listed above |
| `textDocument/documentSymbol` | Document symbols for rules, tokens, modes, channels, imports and actions |
| `textDocument/documentLink` | Links to imported grammars, grammar file paths and `tokenVocab` targets |
| `textDocument/foldingRange` | Folding ranges for rules, options blocks and action blocks |
| `textDocument/selectionRange` | Selection ranges from the token to the grammar |
| `textDocument/definition` | Go to definition, including imported grammars and `tokenVocab` |
| `textDocument/references` | Find references |
| `textDocument/completion` | Context-aware completion |
| `textDocument/hover` | Symbol information at the cursor |
| `textDocument/rename` | Rename symbols and rules |
| `textDocument/codeAction` | Grammar refactorings and quick fixes |
| `textDocument/formatting`, `textDocument/rangeFormatting` | Formatting with `antlr-format` |
| `textDocument/diagnostic` | Pull diagnostics; results are also pushed via `textDocument/publishDiagnostics` |
| `workspace/symbol` | Grammar symbols across open and loaded grammars |

The server sends `antlr/analysisChanged` notifications when the analysis state of a document changes. It follows the
LSP lifecycle: requests before `initialize` fail with `-32002`, `initialize` is accepted once, `shutdown` is
idempotent, and requests after shutdown fail with `-32600`. The `exit` notification terminates the server process with
exit code `0` when `shutdown` was requested and `1` otherwise.

Server errors and status messages are reported through `window/logMessage` and additionally written to standard error
when the server runs as a process. Notification handler failures are logged rather than silently dropped.

Workspace folders are the resolution and watcher frame: each document uses the workspace folder containing it as its
base directory, falling back to `rootUri`/`rootPath` (or the configured `baseDir`). The analysis unit remains the
grammar with its `import`/`tokenVocab` graph. Only open documents are analyzed proactively; dependencies are loaded
from disk on demand. `textDocument/didSave` re-analyzes the saved document and its dependent grammars, and external
changes reported through `workspace/didChangeWatchedFiles` invalidate dependencies and re-analyze affected open
documents. When the client advertises dynamic registration for watched files, the server registers watchers for
`**/*.g4` and `**/*.tokens` in each workspace folder (or the root folder) after the `initialized` notification.

Not yet supported: `textDocument/semanticTokens` and pull workspace diagnostics (`workspace/diagnostic`). These are
tracked in [antlr-ng/language-server#3](https://github.com/antlr-ng/language-server/issues/3).

### antlr/* requests

Grammar-only data is exposed through requests in the `antlr/` namespace. All requests take a JSON object whose `uri`
identifies the grammar document; `position` is an LSP position (`{ "line": 0, "character": 0 }`) and optional fields
are marked with `?`.

| Request | Parameters | Result |
|---------|------------|--------|
| `antlr/getGrammarInfo` | `uri` | Grammar metadata, rules, tokens, channels, modes and vocabulary |
| `antlr/getDependencies` | `uri` | Referenced grammar files (imports, token vocabulary and lexer grammar) |
| `antlr/getAnalysisSnapshot` | `uri` | Analysis state, diagnostics, grammar info and interpreter data |
| `antlr/getSymbolInfo` | `uri`, `symbolName` | Symbol details |
| `antlr/getSymbolAtPosition` | `uri`, `position` | Symbol at the position |
| `antlr/getEnclosingSymbol` | `uri`, `position`, `ruleScope` | Enclosing symbol, optionally limited to rule scope |
| `antlr/getSymbolOccurrences` | `uri`, `symbolName` | All occurrences of a symbol |
| `antlr/getReferenceCount` | `uri`, `symbolName` | Number of references to a symbol |
| `antlr/getRuleAtPosition` | `uri`, `position` | Rule name and index at the position |
| `antlr/getRailroadDiagram` | `uri`, `rule`, `options?` | Railroad diagram model for a rule |
| `antlr/getActions` | `uri`, `type?` | Actions and predicates, optionally filtered by type |
| `antlr/lexTestInput` | `uri`, `input`, `actionFile?` | Token names and lexer errors for test input |
| `antlr/parseTestInput` | `uri`, `input`, `startRule`, `actionFile?` | Parser errors for test input |
| `antlr/generateSentences` | `uri`, `rule`, `options?` | Generated sentences for a rule |
| `antlr/getRefactoringEdits` | `uri`, `request` | Workspace edit, warnings and optional reason |
| `antlr/convertLegacyGrammar` | `uri`, `options?` | Converted grammar files and optional name/split options |
| `antlr/getImprovements` | `uri` | Improvement suggestions, possibly with edits |
| `antlr/getLeftRecursionPredicates` | `uri` | Generated left recursion predicates |
| `antlr/getPrecedenceTable` | `uri`, `position` | Precedence table at the position |

## Out of scope

The following stays outside the server:

- target code generation and parser generation; the client or host generates code with antlr-ng;
- the debugger and debug adapter (DAP);
- VS Code-specific features such as tree views, webviews and the parser generation panel;
- an in-process API for embedding the server; the package ships only the standalone server.

## Development

| Purpose | Command |
|---------|---------|
| Lint, type-check and build debug bundle | `npm run check` |
| Type-check only | `npm run tsc:native -- -b` |
| Unit and integration tests | `npm test` |
| Unit tests with coverage | `npm run test-coverage` |
| Build the debug bundle | `npm run build` |
| Build the production bundle | `npm run build:package` |
| Start the server over stdio | `npm start` |
| Create the npm tarball | `npm pack` |

Source lives under `src/`: `src/server.ts` is the stdio entry point, `src/language-service/lsp` contains the LSP
adapter and transport, and `src/language-service` the grammar analysis, symbol model, syntax features, refactorings,
conversion, formatting and API. Tests live under `tests/`; fixtures are in `tests/backend/test-data`. Architecture
decisions are recorded in [doc/adr](doc/adr/README.md), the engineering guidelines are in [AGENTS.md](AGENTS.md), and
the full contributor guide is in [doc/development.md](doc/development.md).

## License

MIT, see [LICENSE](LICENSE). The bundled third-party packages and their licenses are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
