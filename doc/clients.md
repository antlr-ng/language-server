# Client integration

The antlr-ng language server is a standalone process that speaks LSP JSON-RPC over standard input and output. It
does not depend on VS Code or on a specific editor client. This page describes what a client has to provide and gives
examples for common setups.

## Minimal client requirements

A client has to:

1. Spawn the executable `antlr-ng-language-server` (or run `node <path-to-checkout>/out/server.mjs`) with a `stdio`
   transport. The process is not interactive; stdout is reserved for LSP frames and stderr carries log messages.
2. Register the server for `.g4` files with the language ID `antlr`.
3. Send `initialize` with an optional `rootUri`, `rootPath` or `workspaceFolders`, and optional
   `initializationOptions.baseDir` / `initializationOptions.importDir`.
4. Send `initialized` after the initialize response, then synchronize documents with `textDocument/didOpen`,
   `textDocument/didChange`, `textDocument/didSave` and `textDocument/didClose`.
5. Apply LSP edits, especially the `documentChanges` array used by rename, code actions and refactorings. The server
   maps file creation and deletion to LSP `CreateFile` and `DeleteFile` resource operations.
6. Handle `textDocument/publishDiagnostics` notifications; if the client supports pull diagnostics it can call
   `textDocument/diagnostic` as well.

The server advertises these capabilities in its `initialize` response: incremental document synchronization with
open/close and save notifications, document symbols, document links, folding ranges, selection ranges, workspace
symbols, definition, references, completion, hover, rename, code actions, document and range formatting, and pull
diagnostics with inter-file dependencies. Workspace diagnostics and semantic tokens are not advertised.

## Launch configuration

The essential launch parameters are:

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

To run from a checkout instead of the installed package, use:

```json
{
    "command": "node",
    "args": ["/path/to/language-server/out/server.mjs"],
    "transport": "stdio",
    "languageId": "antlr"
}
```

A client should pass the project folder as `rootUri` and/or `workspaceFolders`. Multi-root clients should send all
workspace folders; the server resolves each document against the longest matching folder. See
[configuration.md](./configuration.md) for the exact resolution rules.

## Settings

Settings use the standard `workspace/didChangeConfiguration` notification:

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

The server also accepts the `antlr4` section name as a compatibility alias and a flat settings object. See
[configuration.md](./configuration.md) for defaults, validation and the effect of changes.

## Optional client features

### Dynamic file watchers

If the client sets `capabilities.workspace.didChangeWatchedFiles.dynamicRegistration` to `true`, the server sends
`client/registerCapability` after `initialized` to register watchers for `**/*.g4` and `**/*.tokens` in each
workspace folder (or the root folder). The client has to answer that request and send
`workspace/didChangeWatchedFiles` notifications when matching files change. Clients without dynamic registration can
still send watched file notifications manually.

### Grammar-specific data

Standard LSP requests cover navigation, diagnostics, formatting and edits. Grammar-only data is exposed through
`antlr/*` requests, for example `antlr/getGrammarInfo`, `antlr/getAnalysisSnapshot`, `antlr/getRailroadDiagram` and
`antlr/getImprovements`. A client that does not implement these requests still gets the full standard LSP feature set.
The complete request list is in [protocol.md](./protocol.md).

### Client-side commands

Some code actions and improvements carry a `command` with a client-side command identifier from the
`antlr.refactor.*` namespace (for example `antlr.refactor.extractRule` and `antlr.refactor.showPrecedenceAssistant`).
The server does not advertise or handle `workspace/executeCommand`; these commands are meant for a host extension that
provides the corresponding interactive UI. Clients that do not handle them can ignore the `command` field or apply the
attached `edit` when the action provides one.

## VS Code

The existing [vscode-antlr4](https://github.com/mike-lischke/vscode-antlr4) extension currently hosts the language
service in-process. Switching it to an LSP client for this standalone server is tracked in
[mike-lischke/vscode-antlr4#379](https://github.com/mike-lischke/vscode-antlr4/issues/379). Until that migration is
available, use a generic LSP client or the server directly; do not configure VS Code to launch
`antlr-ng-language-server` with the old extension's grammar language features.

## Other editors

Any editor with a generic LSP client can launch the server. The following Neovim example uses `vim.lsp.config` and
`vim.lsp.enable` from Neovim 0.11 or newer; adjust the command path and root markers for the project:

```lua
vim.lsp.config("antlr_ng", {
    cmd = { "antlr-ng-language-server" },
    filetypes = { "antlr" },
    root_markers = { "*.g4", ".git" },
    init_options = {
        baseDir = vim.fn.getcwd(),
        importDir = "grammars",
    },
    settings = {
        antlr = {
            importDir = "grammars",
            diagnosticsDebounce = 100,
            modelDebounce = 300,
        },
    },
})

vim.lsp.enable("antlr_ng")
```

If the editor does not ship an `antlr` file type, register `.g4` files for the language ID `antlr` first. For
Helix, Emacs, Sublime Text and other clients, use the same command, stdio transport and language ID as described
above.
