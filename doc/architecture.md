# Architecture

The antlr-ng language server is a standalone Node.js process built on antlr-ng, antlr4ng, antlr4-c3, antlr-format
and [language-server-framework](https://github.com/antlr-ng/language-server-framework). It separates the LSP
transport and lifecycle from the grammar service, the two-phase analysis pipeline and the grammar-specific feature
modules.

The repository split is recorded in
[ADR 0002](./adr/0002-split-grammar-server-and-framework.md). Generic language-server infrastructure lives in
[antlr-ng/language-server-framework](https://github.com/antlr-ng/language-server-framework); the `.g4` grammar
analysis, symbol model, refactorings, formatting, legacy conversion and grammar-specific LSP mappings live in this
repository.

## Process and layers

```
src/server.ts
  └─ createConnection + NodePlatformService (framework Node entry)
       └─ AntlrLanguageServer (LSP adapter, lifecycle, request/notification mapping)
            └─ GrammarLanguageService (host-neutral grammar operations, injected IPlatformService)
                 ├─ framework DocumentStore / workspace resolution
                 ├─ framework AnalysisScheduler (diagnostics + model phases)
                 ├─ AntlrNgAnalyzer (antlr-ng Tool.analyze()) -> GrammarModelBuilder
                 ├─ GrammarSyntaxParser + GrammarSyntaxFeatures
                 ├─ GrammarSymbolIndex / GrammarSymbolTable / GrammarSymbolListener / CompletionProvider
                 ├─ GrammarRefactorer (refactorings) + LegacyAntlrConverter
                 ├─ GrammarFormatter (antlr-format)
                 ├─ AnalysisInterpreter / SentenceGenerator / RailroadDiagramBuilder
                 └─ analysis models and DTOs
```

### Entry point and LSP transport

- [src/server.ts](../src/server.ts) is the process entry point. It initializes the sentence generator, creates a
  `NodePlatformService`, one `GrammarLanguageService` and the official `vscode-languageserver` connection from the
  framework Node entry, then starts the connection with `connection.listen()`. It installs process handlers for
  uncaught exceptions and unhandled rejections and reports them on stderr. The file starts with a Node shebang and is
  installed as the `antlr-ng-language-server` binary.
- [AntlrLanguageServer](../src/language-service/lsp/AntlrLanguageServer.ts) owns the LSP state machine
  (`uninitialized`, `initialized`, `shutdown`), validates request parameters, maps the service's DTOs to official LSP
  structures, publishes diagnostics and `antlr/analysisChanged` notifications, registers watchers and parses
  `initializationOptions` and settings. It talks to the service only through `IAntlrLanguageService`.
- Transport, message framing, JSON-RPC errors, request cancellation and lifecycle plumbing come from the framework
  (`vscode-languageserver` / `vscode-languageserver-protocol`). The adapter keeps only the `.g4` request handlers,
  parameter validation and DTO mapping.

### Grammar service

[GrammarLanguageService](../src/language-service/GrammarLanguageService.ts) is the central orchestration layer. It owns
the open documents, caches analyses per document URI, resolves grammar paths, schedules both analysis phases and
implements every feature method in `IAntlrLanguageService`. It does not depend on VS Code and does not expose
antlr-ng or antlr4ng objects in its result DTOs.

The service uses 0-based, end-exclusive positions and ranges. antlr-ng and antlr4ng token rows are 1-based; the
conversion happens in the analyzer and in the syntax/symbol helpers at the boundary.

## Analysis pipeline

Analysis is two-phase and debounced per document:

1. **Fast diagnostics phase** (`diagnosticsDebounce`, default 100 ms). `GrammarLanguageService` collects the grammar
   files reachable from the target document through `import` and `tokenVocab` references with
   `GrammarSyntaxFeatures.grammarReferences`, resolving them with the same rules as document links. It passes the file
   list, `baseDir`, `libDir` (the import directory) and in-memory text for open documents to `AntlrNgAnalyzer`.
   `AntlrNgAnalyzer` creates an antlr-ng `Tool` with the platform-provided file system (backed by those source
   overrides) and calls `Tool.analyze()`. antlr-ng issues are converted to `IDiagnostic` values grouped by normalized
   grammar file.
2. **Deferred model phase** (`modelDebounce`, default 300 ms). `GrammarModelBuilder` derives the grammar model from
   the processed grammars: grammar metadata, imports and dependency files, rules, tokens, channels, modes, actions,
   left-recursion predicates, vocabulary data, unreferenced rules and the lexer/parser interpreter data.

The framework `AnalysisScheduler` cancels pending and in-flight work for a document when a newer job is scheduled,
checks cancellation at file and step boundaries, and publishes results only when the document version still matches
the latest job. Closing a document removes its cached analyses; changing `importDir` clears caches and reschedules
open documents.

After the diagnostics phase the server publishes `textDocument/publishDiagnostics` and an `antlr/analysisChanged`
notification with `phase: "diagnostics"`. The model phase publishes another `antlr/analysisChanged` with
`phase: "model"`. The analysis state is `degraded` when any diagnostic has severity error, otherwise `valid`.
Interactive features that need the model (interpreter data, sentence generation, left-recursion predicates) read the
model cache. Navigation and syntax features build the symbol index from the current document text and use the cached
grammar model when available, so the fast diagnostics phase can publish results before the deferred model is refreshed.

### Dependencies and invalidation

The service keeps mappings from documents to their analysis dependencies and from grammar files to dependent open
documents. `textDocument/didSave` and `workspace/didChangeWatchedFiles` invalidate the affected dependencies and
schedule fresh analyses for affected open documents. `collectGrammarFiles` also makes sure imported and `tokenVocab`
grammars are included in the `Tool.analyze()` request even when an intermediate grammar is incomplete, so diagnostics
and dependency tracking remain available for partially broken grammars.

## Syntax and symbol model

Grammar syntax is parsed with the serialized syntax description exported by `@antlr-ng/antlr-ng` (`grammarSyntax`)
through antlr4ng interpreters (`GrammarSyntaxParser` and `GrammarSyntaxLexer`). No generated ANTLRv4 parser is
maintained in this repository.

- [GrammarSyntaxFeatures](../src/language-service/syntax/GrammarSyntaxFeatures.ts) computes syntax-only features:
  document links, folding ranges, selection ranges and the list of grammar references used for dependency collection.
- [GrammarSymbolIndex](../src/language-service/symbols/GrammarSymbolIndex.ts) builds one syntax tree, walks it with
  `GrammarSymbolListener` and populates a `GrammarSymbolTable`. The table extends antlr4-c3's `SymbolTable` and stores
  grammar symbols with definitions, ranges, descriptions and reference counts. Indexes of dependency grammars are
  linked into the table, so symbol lookup, occurrences, references, definition and rename work across imports and
  `tokenVocab` grammars.
- [GrammarCompletionProvider](../src/language-service/symbols/GrammarCompletionProvider.ts) uses the grammar syntax
  parser and antlr4-c3 completion core to compute context-aware completion candidates.
- [RailroadDiagramBuilder](../src/language-service/syntax/RailroadDiagramBuilder.ts) converts a grammar rule from the
  syntax tree into a JSON railroad diagram node tree.

Document symbols, actions, navigation, completion, hover and rename use the symbol index. Workspace symbols aggregate
rules and actions from the cached grammar models across open and loaded grammars. Model data remains the source for
grammar metadata and interpreter-backed features.

## Feature modules

- **Formatting** — `GrammarFormatter` from `antlr-format` formats the full document or a requested range. Formatting
  options come from the LSP formatting request and are passed through `IFormattingOptions`.
- **Refactorings** — `GrammarRefactorer` dispatches extract-rule, inline-rule, left-factor, left-recursion,
  precedence-table, split/combine grammar, inline-imports and extract-rules-to-grammar requests to the classes in
  [src/language-service/refactoring](../src/language-service/refactoring). `GrammarSyntaxHelpers` provides shared
  syntax-tree helpers. Refactorings can read imported grammars through a file loader backed by the document store and
  file system. Results are `IWorkspaceEdit` values (`changes`, `creates`, `deletes`) and are mapped to LSP
  `documentChanges` (create resource operation, `TextDocumentEdit`, delete resource operation) in the adapter.
- **Legacy conversion** — `LegacyAntlrConverter` converts a grammar from a legacy notation into antlr-ng syntax,
  produces a conversion report and can optionally split a combined grammar using the split refactoring.
- **Interpreter-backed features** — `AnalysisInterpreter` uses the serialized ATN/interpreter data from the model for
  lexer and parser test input and sentence generation. `PredicateLexerInterpreter` and `PredicateParserInterpreter`
  evaluate predicates, `ATNGraphBuilder` produces ATN graph data, and `SentenceGenerator` generates sentences from
  interpreter data. The server never writes files or loads target code generators for these features.
- **Workspace helpers** — the framework `DocumentStore` holds open document text/version and `TextUtilities` provides
  text change and position conversion helpers. Path, file-system and URI services are injected through
  `IPlatformService`; the service resolves workspace folders and import directories as described in
  [configuration.md](./configuration.md).

## Boundaries

- There is no `vscode` or VS Code API import in this repository. The LSP adapter is built on the official
  `vscode-languageserver` connection API from the framework; generic server infrastructure comes from
  [language-server-framework](https://github.com/antlr-ng/language-server-framework).
- Core modules are host-neutral: they do not import Node.js built-ins or Node-only packages. Node.js services
  (`NodePlatformService`, stdio connection creation) live in the Node entry point and are injected at startup.
- The public API DTOs are plain JSON-serializable values. Antlr-ng/antlr4ng objects (grammars, parse trees, ATNs,
  interpreter data) never cross the API boundary.
- Standard features use standard LSP requests and notifications and official protocol types. Grammar-only data uses
  `antlr/*` requests and the grammar-specific parameter/result types in
  [LspTypes.ts](../src/language-service/lsp/LspTypes.ts). Edits use standard `WorkspaceEdit` `documentChanges`.
- Target code generation, debugging (DAP), tree views, webviews and other editor UI remain outside the server.
- `.g4`-specific analysis, model, symbol, refactoring, formatting, conversion and request mapping stay in this
  repository; generic infrastructure stays in the framework.

## Decisions

- [ADR 0001](./adr/0001-agent-instructions-live-in-the-repository.md) — agent instructions live in the repository.
- [ADR 0002](./adr/0002-split-grammar-server-and-framework.md) — split the `.g4` server and the framework into two
  repositories.
