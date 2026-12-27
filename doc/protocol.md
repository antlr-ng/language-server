# Protocol reference

The server implements the Language Server Protocol (LSP) over stdio using JSON-RPC 2.0 and `Content-Length` message
framing. Positions are 0-based lines and characters with end-exclusive ranges. All parameters and results are
JSON-serializable. DTO definitions live in
[src/language-service/api/types.ts](../src/language-service/api/types.ts) and
[src/language-service/lsp/LspTypes.ts](../src/language-service/lsp/LspTypes.ts).

## Transport and lifecycle

- Messages use the standard LSP base protocol: an ASCII header block with `Content-Length: <bytes>\r\n\r\n` followed
  by a UTF-8 JSON body.
- The maximum accepted message size is 64 MiB. Oversized incoming messages dispose the connection and are reported.
- The process reads from stdin and writes protocol frames to stdout. Human-readable logs go to stderr; the LSP
  `window/logMessage` notifications are also sent to the client.
- `initialize` must be sent once. Requests before initialization fail with `-32002` (`Server not initialized.`). A
  second `initialize` fails with `-32600` (`The server has already been initialized.`).
- `shutdown` is accepted after initialization and is idempotent; requests after `shutdown` fail with `-32600`
  (`The server is shut down.`).
- `exit` terminates the server with exit code `0` when `shutdown` was requested, otherwise `1`.

`initialize` accepts the standard `rootUri`, `rootPath`, `workspaceFolders` and `capabilities` fields and the
server-specific `initializationOptions` (`baseDir`, `importDir`). The response reports `serverInfo.name` as
`antlr-ng-language-server` and the capabilities listed below.

| Capability | Value |
|---|---|
| `textDocumentSync` | `openClose: true`, `change: 2` (incremental), `save: true` |
| `documentSymbolProvider` | `true` |
| `documentLinkProvider` | `true`, `resolveProvider: false` |
| `foldingRangeProvider` | `true` |
| `selectionRangeProvider` | `true` |
| `workspaceSymbolProvider` | `true` |
| `definitionProvider` | `true` |
| `referencesProvider` | `true` |
| `completionProvider` | `true`, `resolveProvider: false` |
| `renameProvider` | `true` |
| `codeActionProvider` | `true` |
| `documentFormattingProvider` | `true` |
| `documentRangeFormattingProvider` | `true` |
| `hoverProvider` | `true` |
| `diagnosticProvider` | `interFileDependencies: true`, `workspaceDiagnostics: false` |

The server does not advertise semantic tokens or workspace diagnostics.

## Error codes

| Code | Meaning |
|---|---|
| `-32002` | Request sent before `initialize`, or a request in a state that is not initialized. |
| `-32600` | Invalid request, for example a second `initialize` or a request after `shutdown`. |
| `-32601` | Unknown request method. |
| `-32602` | Invalid or missing parameters. All handlers validate parameter types and report the method context in the message. |
| `-32603` | Internal error while handling a request. |
| `-32800` | Request cancelled through `$/cancelRequest`. |

`$/cancelRequest` accepts `{ "id": <requestId> }`. Cancellation is cooperative: request handlers and analysis
runners check their token at boundaries, and a cancelled request returns `-32800` instead of its normal result. The
`$/setTrace` notification accepts LSP trace levels and controls basic trace logging through `window/logMessage`.

## Notifications

| Notification | Behavior |
|---|---|
| `initialized` | Triggers dynamic registration of file watchers when the client advertises support. |
| `textDocument/didOpen` | Stores the document text and schedules both analysis phases. |
| `textDocument/didChange` | Applies one or more full or range changes, updates the document version and reschedules analyses. |
| `textDocument/didSave` | Reanalyzes the saved document and its dependent grammars. |
| `textDocument/didClose` | Removes the document from the store and cancels/removes its cached analyses while releasing stale state. |
| `workspace/didChangeConfiguration` | Applies `importDir`, `diagnosticsDebounce` and `modelDebounce` settings; see [configuration.md](./configuration.md). |
| `workspace/didChangeWatchedFiles` | Invalidates affected dependencies and reanalyzes affected open documents. |

The server sends these notifications:

- `textDocument/publishDiagnostics` for analyzed documents, with the current document version when available.
- `antlr/analysisChanged` after each analysis phase with `{ uri, state, version?, phase? }`. `state` is `valid` or
  `degraded` (a severity-error diagnostic was reported); `phase` is `diagnostics` or `model`. Analysis changes for
  stale document versions are not published.
- `window/logMessage` for status, trace and error messages.

## Standard requests

| Method | Parameters | Result |
|---|---|---|
| `textDocument/documentSymbol` | `{ textDocument: { uri } }` | `LspDocumentSymbol[]` (flat list; rule and token symbols, imports and actions) |
| `textDocument/documentLink` | `{ textDocument: { uri } }` | `LspDocumentLink[]` for imports, grammar file paths and `tokenVocab` targets |
| `textDocument/foldingRange` | `{ textDocument: { uri } }` | `LspFoldingRange[]` for rules, options blocks and action blocks |
| `textDocument/selectionRange` | `{ textDocument: { uri }, positions: IPosition[] }` | `LspSelectionRange[]` |
| `workspace/symbol` | `{ query: string }` | `LspWorkspaceSymbol[]` across open and loaded grammars |
| `textDocument/definition` | `{ textDocument: { uri }, position: IPosition }` | `LspLocation \| null` |
| `textDocument/references` | `{ textDocument: { uri }, position: IPosition, context? }` | `LspLocation[]` |
| `textDocument/completion` | `{ textDocument: { uri }, position: IPosition }` | `LspCompletionItem[]` |
| `textDocument/hover` | `{ textDocument: { uri }, position: IPosition }` | `LspHover \| null` with Markdown contents |
| `textDocument/rename` | `{ textDocument: { uri }, position: IPosition, newName: string }` | `LspWorkspaceEdit \| null` with `documentChanges` |
| `textDocument/codeAction` | `{ textDocument: { uri }, range: IRange, context?: { only?: string[] } }` | `LspCodeAction[]` |
| `textDocument/formatting` | `{ textDocument: { uri }, options: LspFormattingOptions }` | `LspTextEdit[]` |
| `textDocument/rangeFormatting` | `{ textDocument: { uri }, range: IRange, options: LspFormattingOptions }` | `LspTextEdit[]` |
| `textDocument/diagnostic` | `{ textDocument: { uri }, previousResultId? }` | Full `LspDocumentDiagnosticReport` (`kind: "full"`) |

Symbol kinds map from the server's `SymbolKind` to standard LSP `SymbolKind` values (rules to `Function`, tokens and
terminals to `Constant`, modes to `Enum`, channels/token vocabularies to `EnumMember`, imports to `Module`, actions to
`Method` and predicates to `Event`). Completion items map to `LspCompletionItemKind` in the same spirit.

Diagnostics have `source: "antlr-ng"` and severities Error or Warning. Selected antlr-ng issue codes are mapped to
`tags: [1]` (LSP `DiagnosticTag.Unnecessary`), including unreachable tokens, epsilon closures and redundant lexer
options. Diagnostics may include `relatedInformation` when the analysis provides a related location.

All workspace edits use the standard LSP `documentChanges` array. Each text edit is wrapped in a `TextDocumentEdit`
with `version: null`; file creation uses `{ kind: "create", uri }` and file deletion uses `{ kind: "delete", uri }`.

## Grammar requests (`antlr/*`)

All custom requests take a JSON object. `uri` identifies the grammar document; `position` is an LSP position
(`{ "line": 0, "character": 0 }`); optional fields are marked with `?`.

| Request | Parameters | Result |
|---|---|---|
| `antlr/getGrammarInfo` | `{ uri }` | `IGrammarInfo` — type, name, imports, dependencies, rules, tokens, channels, modes, actions, vocabulary and unreferenced rules |
| `antlr/getDependencies` | `{ uri }` | `string[]` — referenced grammar files (imports, token vocabulary and lexer grammar) |
| `antlr/getAnalysisSnapshot` | `{ uri }` | `IAnalysisSnapshot` — state, diagnostics, grammar info and optional lexer/parser interpreter data |
| `antlr/getSymbolInfo` | `{ uri, symbolName }` | `ISymbolInfo \| undefined` |
| `antlr/getSymbolAtPosition` | `{ uri, position }` | `ISymbolInfo \| undefined` |
| `antlr/getEnclosingSymbol` | `{ uri, position, ruleScope: boolean }` | `ISymbolInfo \| undefined` |
| `antlr/getSymbolOccurrences` | `{ uri, symbolName }` | `ISymbolInfo[]` — occurrences across the grammar graph |
| `antlr/getReferenceCount` | `{ uri, symbolName }` | `number` |
| `antlr/getRuleAtPosition` | `{ uri, position }` | `IRuleAtPosition \| undefined` (`name`, optional `index`) |
| `antlr/getRailroadDiagram` | `{ uri, rule, options?: IRailroadDiagramOptions }` | `IRailroadDiagramResult` — diagram node tree and `wrapped` flag |
| `antlr/getActions` | `{ uri, type?: CodeActionType }` | `ISymbolInfo[]` — actions and predicates, optionally filtered by numeric `CodeActionType` |
| `antlr/lexTestInput` | `{ uri, input, actionFile? }` | `ILexTestResult` — `{ tokenNames, error }` |
| `antlr/parseTestInput` | `{ uri, input, startRule, actionFile? }` | `IParseTestResult` — `{ errors }` |
| `antlr/generateSentences` | `{ uri, rule, options?: ISentenceGenerationOptions }` | `string[]` |
| `antlr/getRefactoringEdits` | `{ uri, request: IRefactoringRequest }` | `IRefactoringResult` — `{ edit?, reason?, warnings? }` |
| `antlr/convertLegacyGrammar` | `{ uri, options?: IGrammarConversionOptions }` | `IGrammarConversionResult` — converted text/files and report |
| `antlr/getImprovements` | `{ uri }` | `IImprovement[]` — `{ id, range, title, description, edit?, command? }` |
| `antlr/getLeftRecursionPredicates` | `{ uri }` | `ILeftRecursionPredicate[]` — `{ range, predicate }` |
| `antlr/getPrecedenceTable` | `{ uri, position }` | `IPrecedenceTable \| undefined` |

### Refactoring requests

`antlr/getRefactoringEdits` takes a `request` discriminated by `kind`. The supported kinds are:

- `extractRule`: `{ kind, range, name, replaceIdentical? }`
- `inlineRule`: `{ kind, position, allOccurrences?, keepRule? }`
- `leftFactor`: `{ kind, position }`
- `toLeftRecursion`, `toPrecedenceCascade`, `toEbnfLoops`, `rightRecursionToLoops`: `{ kind, position }`
- `precedenceTable`: `{ kind, ruleName, primary, operators: [{ operator, arity, associativity, level, label? }], position? }`
- `splitGrammar`: `{ kind, lexerName?, parserName?, literalTokenNames? }`
- `combineGrammar`: `{ kind, lexerUri?, parserUri?, name? }`
- `inlineImports`: `{ kind }`
- `extractRulesToGrammar`: `{ kind, rules: string[], grammarName, grammarType?: "parser" \| "lexer" \| "combined" }`

The result contains an edit using the same `documentChanges` mapping as standard workspace edits, or a `reason` when
the refactoring is refused. Warnings describe semantics that could not be preserved.

### Interpreter and grammar authoring data

- `antlr/getRailroadDiagram` options are `{ stripNamePart?: string, wrapAfter?: number }`. The rule is looked up in the
  current document first and then in dependency grammars.
- `antlr/getActions` `type` is the numeric value of `CodeActionType` (`GlobalNamed`, `LocalNamed`, `ParserAction`,
  `LexerAction`, `ParserPredicate`, `LexerPredicate`).
- `antlr/lexTestInput` and `antlr/parseTestInput` use the interpreter data from the deferred model phase; `actionFile`
  is an optional path to a JavaScript action file supported by the interpreter.
- `antlr/generateSentences` accepts `ISentenceGenerationOptions` (count, convergence factor, parser/lexer iteration
  limits, recursion limits, `ruleMappings`, `actionFile`).
- `antlr/convertLegacyGrammar` options are `{ grammarName?: string, split?: boolean }`.
- `antlr/getPrecedenceTable` returns `undefined` when the position is not inside a supported left-recursive rule.

## Type references

The complete result shapes are defined in the source types:

- `IGrammarInfo`, `IAnalysisSnapshot`, `ISymbolInfo`, `IDocumentLink`, `IFoldingRange`, `ISelectionRange`,
  `IRailroadDiagramResult`, `IRefactoringRequest`, `IRefactoringResult`, `IGrammarConversionResult`, `IImprovement`,
  `ILeftRecursionPredicate`, `IPrecedenceTable`, `ISentenceGenerationOptions` — in
  [src/language-service/api/types.ts](../src/language-service/api/types.ts).
- `IInterpreterDataSnapshot`, `IATNGraphData`, `IRailroadDiagramOptions` — in the same file.
- `LspInitializeResult`, `LspWorkspaceEdit`, `LspDiagnostic`, `LspDocumentSymbol`, `LspWorkspaceSymbol` and request
  parameter types — in [src/language-service/lsp/LspTypes.ts](../src/language-service/lsp/LspTypes.ts).
