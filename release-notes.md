# Release notes

## 1.0.0

Initial release of `@antlr-ng/language-server`, the standalone `.g4` grammar language server for antlr-ng.

- Standalone LSP server over stdio with a self-contained bundle and the `antlr-ng-language-server` executable.
- Diagnostics from antlr-ng grammar analysis through push and pull diagnostics, including `relatedInformation` and
  unnecessary-construct tags where applicable.
- Incremental document synchronization, workspace folders, saved-file handling and watched `.g4`/`.tokens` files.
- Document symbols, document links, folding ranges, selection ranges, workspace symbols, definition, references,
  hover, completion, rename, code actions, formatting and range formatting.
- Grammar-specific `antlr/*` requests for grammar info, dependencies, analysis snapshots, symbols, railroad diagrams,
  actions, interpreter tests, sentence generation, refactorings, legacy conversion, improvements, left-recursion
  predicates and precedence tables.
- Standard `documentChanges` workspace edits with file creation and deletion resource operations.
- Configuration through `initializationOptions` and `workspace/didChangeConfiguration`.
- Node.js 24 or newer required.
