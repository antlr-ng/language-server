# Getting Started

This guide covers installing the antlr-ng language server, starting it, connecting an LSP client and running the
first requests. For the full protocol and configuration reference see [protocol.md](./protocol.md) and
[configuration.md](./configuration.md).

## Requirements

- Node.js 24 or newer (declared as `engines.node` in `package.json`).
- npm for installing the package or building from source.
- A grammar project containing `.g4` files and, optionally, imported grammars and `.tokens` files.

## Install the package

Install `@antlr-ng/language-server` in the project that contains the grammars, or globally:

```sh
npm install --save-dev @antlr-ng/language-server
```

```sh
npm install --global @antlr-ng/language-server
```

The package is self-contained: the runtime dependencies of the server are bundled into `out/`, so the package has no
runtime `dependencies` to install. It installs the executable `antlr-ng-language-server` (pointing at `out/server.mjs`).
The CLI is a standard-input/output LSP server and is not interactive.

## Build and start from source

```sh
npm ci
npm run build:package
npm start
```

`npm run build:package` creates the production bundle in `out/`; `npm run build` creates a debug bundle with inline
source maps. `npm start` runs `node ./out/server.mjs`. The server opens LSP JSON-RPC over stdin/stdout and writes only
protocol frames to stdout. Diagnostic log messages go to stderr. You can also run the executable directly:

```sh
node ./out/server.mjs
# or, after an install:
./node_modules/.bin/antlr-ng-language-server
```

The build keeps the `#!/usr/bin/env node` shebang at the top of `out/server.mjs` and marks the file executable.

## Connect an LSP client

Configure the client to spawn `antlr-ng-language-server` (or `node <checkout>/out/server.mjs`) as a stdio language
server for the `antlr` language ID. The minimal parameters are:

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

The command and the exact structure of this configuration depend on the client. See [clients.md](./clients.md) for
client responsibilities and examples.

Clients should send `initialize` first, send `initialized` after receiving the response, and then open `.g4`
documents with `textDocument/didOpen`. `baseDir` defaults to the root URI, the root path, the first workspace folder or
the server's working directory, in that order. `importDir` is optional and points at a folder for imported grammars.

### First requests

After `initialize` and opening a grammar, these standard requests work without additional server-specific code:

- `textDocument/documentSymbol` — rules, tokens, modes, channels and imports defined in the grammar.
- `textDocument/documentLink` — links to imported grammar files and `tokenVocab` targets.
- `textDocument/hover`, `textDocument/definition`, `textDocument/references`, `textDocument/completion` and
  `textDocument/rename` — symbol navigation and editing.
- `textDocument/diagnostic` and the pushed `textDocument/publishDiagnostics` notifications — antlr-ng syntax and
  semantic diagnostics.
- `textDocument/formatting` and `textDocument/rangeFormatting` — formatting with `antlr-format`.
- `textDocument/foldingRange`, `textDocument/selectionRange` and `workspace/symbol`.

The grammar-specific data is available through the `antlr/*` requests. For example, `antlr/getGrammarInfo` returns
grammar metadata and `antlr/getAnalysisSnapshot` returns the analysis state, diagnostics and interpreter data. The
complete list with parameter names is in [protocol.md](./protocol.md).

## Configure the server

Initialization options are sent once in `initialize`:

| Option | Type | Default | Purpose |
|---|---|---|---|
| `baseDir` | string | `rootUri`, `rootPath`, first workspace folder, process working directory | Base folder for relative grammar paths. |
| `importDir` | string | `""` (same as `baseDir`) | Folder for imported grammars and token vocabularies, absolute or relative to the base folder. |

Runtime settings are sent with `workspace/didChangeConfiguration`:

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

`importDir` changes invalidate cached analyses and reanalyze open documents. `diagnosticsDebounce` and `modelDebounce`
control the delay of the two analysis phases. See [configuration.md](./configuration.md) for the resolution rules and
the accepted settings forms.

## Troubleshooting

- **No response and no output on stdout** — make sure the client is sending framed JSON-RPC messages
  (`Content-Length` header followed by a UTF-8 JSON body) and not plain lines.
- **The server exits immediately** — check the Node.js version (`node --version` must be 24 or newer) and the stderr
  output of the process.
- **Imports are not found** — set `importDir` when imported grammars are outside the folder of the importing grammar,
  or use a path relative to that grammar. Check the `textDocument/documentLink` targets.
- **Diagnostics look stale** — analyses are debounced (`diagnosticsDebounce` and `modelDebounce`) and cancelled when a
  new edit arrives. Saving triggers a fresh analysis of the saved document and its dependent grammars.
- **A client does not show custom data** — standard LSP features use standard requests; grammar-only data requires
  support for the `antlr/*` requests. See [protocol.md](./protocol.md).
- **Package installation needs no dependencies** — the package bundles its runtime dependencies. Run `npm pack
  --dry-run` in a checkout to inspect the files that are shipped.

## Next steps

- [Configuration reference](./configuration.md)
- [Protocol reference](./protocol.md)
- [Client integration](./clients.md)
- [Architecture](./architecture.md)
- [Development and release](./development.md)
