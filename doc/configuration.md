# Configuration

The server is configured through LSP initialization options and client settings. There is no workspace configuration
file. All paths are resolved against the workspace folder and base directory rules described below.

## Initialization options

Send these options in the `initialize` request under `initializationOptions`:

| Option | Type | Description |
|---|---|---|
| `baseDir` | `string` | Base folder for relative grammar paths and file URIs. Relative values are resolved with `path.resolve` against the server process working directory. |
| `importDir` | `string` | Folder used to resolve imported grammars and token vocabularies. A relative value is resolved against the base directory of the document; an absolute value is used as is. |

When `baseDir` is omitted, the server uses this precedence:

1. `rootUri` from `initialize` when it is a `file:` URI (converted to a file path).
2. `rootPath` from `initialize`, converted to a file path.
3. The first `file:` URI in `workspaceFolders`.
4. The working directory of the server process.

`importDir` is initially empty, which means the base directory of the document is used. It can be changed later with
`workspace/didChangeConfiguration`.

The `LSP` adapter passes `rootUri`/`rootPath` as the base directory when `initializationOptions.baseDir` is absent, so
the order above is the effective precedence for a client that sends the standard initialization fields.

## Settings

Send settings with the standard `workspace/didChangeConfiguration` notification. The server accepts these forms:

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

```json
{
    "settings": {
        "antlr4": {
            "importDir": "grammars"
        }
    }
}
```

The `antlr4` key is accepted as a compatibility alias for `antlr`. A flat settings object with the fields directly
under `settings` is also accepted:

```json
{
    "settings": {
        "importDir": "grammars"
    }
}
```

| Setting | Type | Default | Description |
|---|---|---|---|
| `importDir` | `string` | `""` | Folder for imported grammars and token vocabularies. A relative value is resolved against the base directory of the document. |
| `diagnosticsDebounce` | `number` | `100` | Delay in milliseconds before the fast diagnostics analysis starts after an edit. |
| `modelDebounce` | `number` | `300` | Delay in milliseconds before the deferred grammar model analysis starts after an edit. |

Both debounce values are clamped to `0` if a negative number is sent. The parser validates the types; invalid values
are rejected with an error written to stderr and (when initialized) sent as `window/logMessage`, and the previous
settings remain in effect.

### Effect of changes

- A changed `importDir` clears the cached diagnostics and model analyses and schedules both phases again for every open
  document.
- A changed `diagnosticsDebounce` or `modelDebounce` schedules both phases again for every open document. Existing
  cached results stay available until the new analysis finishes.
- Sending the same value again has no effect.
- Settings are read only from client notifications; the server does not read editor configuration files from disk.

## Workspace folders and path resolution

For a document identified by a `file:` URI, the server chooses the longest workspace folder that contains the file.
If no workspace folder contains the document, it uses the base directory from `initialize`. A document can therefore
live in one folder while another open document lives in a second folder; relative imports and `tokenVocab` references
are resolved against the folder containing the importing grammar.

For a non-`file:` URI, the base directory is the base directory from `initialize`.

### Grammar imports

An `import` reference is resolved in this order:

- For a quoted file path, the path is resolved relative to the folder of the importing grammar, or used as an
  absolute path.
- For a grammar name, the server looks for `<name>.g4` and `<name>.g` first in the importing grammar's folder and
  then in the import directory (`baseDir` when `importDir` is empty).
- `tokenVocab` references additionally look for `<name>.tokens` in the same locations.

An open document in the `DocumentStore` takes precedence over the file on disk when the same URI is resolved.

### `workspace/didChangeWatchedFiles`

The server invalidates dependency analyses when a `.g4` or `.tokens` file changes, is created or is deleted, and
reanalyzes affected open documents. If the client advertises
`workspace.didChangeWatchedFiles.dynamicRegistration: true` in its capabilities, the server sends
`client/registerCapability` after `initialized` with watchers for `**/*.g4` and `**/*.tokens`, scoped to each
workspace folder (or the root folder). Clients without dynamic registration must send watched file events themselves
when they want external file changes to be picked up.

## Formatting options

Formatting is configured per `textDocument/formatting` or `textDocument/rangeFormatting` request through the standard
LSP `options` object. `tabSize` maps to `tabWidth` and `insertSpaces` maps to `useTab` when the corresponding
`antlr-format` options are not present. The full set of grammar formatter options is documented by
`IFormattingOptions` in
[src/language-service/api/types.ts](../src/language-service/api/types.ts).
