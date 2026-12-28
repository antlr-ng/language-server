/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import type {
    CancellationToken, CodeActionType, Event, IAnalysisChangedEvent, IAnalysisSnapshot, IAntlrSettings, ICodeAction,
    ICodeActionContext, ICompletionItem, IDiagnostic, IDiagnosticsChangedEvent, IDocumentLink, IFileEvent,
    IFoldingRange, IFormattingOptions, IGrammarConversionOptions, IGrammarConversionResult, IGrammarInfo,
    IImprovement, IInitializeParams, ILeftRecursionPredicate, ILexTestResult, ILocation, IParseTestResult,
    IPosition, IPrecedenceTable, IRailroadDiagramOptions, IRailroadDiagramResult, IRefactoringRequest,
    IRefactoringResult, IRuleAtPosition, IRange, ISelectionRange, ISentenceGenerationOptions, ISymbolInfo,
    ITextDocumentContentChange, ITextDocumentIdentifier, ITextDocumentItem, ITextEdit,
    IVersionedTextDocumentIdentifier, IWorkspaceEdit,
} from "./types.js";

/**
 * Transport-neutral interface to the ANTLR grammar language service.
 *
 * All documents are identified by URI strings, all positions are 0-based and ranges are end-exclusive, following
 * LSP conventions. The interface is implemented by GrammarLanguageService and exposed through the LSP adapter or a
 * standalone server process.
 */
export interface IAntlrLanguageService {
    initialize(params: IInitializeParams): Promise<void>;
    configure(settings: IAntlrSettings): void;
    dispose(): void;

    didOpen(document: ITextDocumentItem): void;
    didChange(document: IVersionedTextDocumentIdentifier, changes: ITextDocumentContentChange[]): void;
    didSave(document: ITextDocumentIdentifier): void;
    didClose(document: ITextDocumentIdentifier): void;
    didChangeWatchedFiles(events: IFileEvent[]): void;

    onDidChangeDiagnostics: Event<IDiagnosticsChangedEvent>;
    onDidChangeAnalysis: Event<IAnalysisChangedEvent>;

    getDiagnostics(uri: string, token?: CancellationToken): Promise<IDiagnostic[]>;
    getGrammarInfo(uri: string, token?: CancellationToken): Promise<IGrammarInfo>;
    getDependencies(uri: string, token?: CancellationToken): Promise<string[]>;
    getAnalysisSnapshot(uri: string, token?: CancellationToken): Promise<IAnalysisSnapshot>;

    /**
     * Returns an analysis snapshot based on a newly computed model for the current document version.
     *
     * @param uri The grammar document URI.
     * @param token Optional cancellation token.
     *
     * @returns The fresh analysis snapshot.
     */
    getFreshAnalysisSnapshot(uri: string, token?: CancellationToken): Promise<IAnalysisSnapshot>;

    getDocumentSymbols(uri: string, token?: CancellationToken): Promise<ISymbolInfo[]>;
    getDocumentLinks(uri: string, token?: CancellationToken): Promise<IDocumentLink[]>;
    getFoldingRanges(uri: string, token?: CancellationToken): Promise<IFoldingRange[]>;
    getSelectionRanges(uri: string, positions: IPosition[],
        token?: CancellationToken): Promise<ISelectionRange[]>;
    getWorkspaceSymbols(query: string, token?: CancellationToken): Promise<ISymbolInfo[]>;
    getSymbolInfo(uri: string, symbolName: string, token?: CancellationToken): Promise<ISymbolInfo | undefined>;
    getSymbolAtPosition(uri: string, position: IPosition,
        token?: CancellationToken): Promise<ISymbolInfo | undefined>;
    getEnclosingSymbol(uri: string, position: IPosition, ruleScope: boolean,
        token?: CancellationToken): Promise<ISymbolInfo | undefined>;
    getDefinition(uri: string, position: IPosition, token?: CancellationToken): Promise<ILocation | undefined>;
    getReferences(uri: string, position: IPosition, token?: CancellationToken): Promise<ILocation[]>;
    getSymbolOccurrences(uri: string, symbolName: string,
        token?: CancellationToken): Promise<ISymbolInfo[]>;
    getReferenceCount(uri: string, symbolName: string, token?: CancellationToken): Promise<number>;
    getCompletion(uri: string, position: IPosition, token?: CancellationToken): Promise<ICompletionItem[]>;
    getRenameEdits(uri: string, position: IPosition, newName: string,
        token?: CancellationToken): Promise<IWorkspaceEdit | undefined>;
    getCodeActions(uri: string, range: IRange, context?: ICodeActionContext,
        token?: CancellationToken): Promise<ICodeAction[]>;
    getRefactoringEdits(uri: string, request: IRefactoringRequest,
        token?: CancellationToken): Promise<IRefactoringResult>;
    convertLegacyGrammar(uri: string, options?: IGrammarConversionOptions,
        token?: CancellationToken): Promise<IGrammarConversionResult>;
    getImprovements(uri: string, token?: CancellationToken): Promise<IImprovement[]>;
    getLeftRecursionPredicates(uri: string, token?: CancellationToken): Promise<ILeftRecursionPredicate[]>;
    getPrecedenceTable(uri: string, position: IPosition,
        token?: CancellationToken): Promise<IPrecedenceTable | undefined>;
    formatDocument(uri: string, options: IFormattingOptions, range?: IRange,
        token?: CancellationToken): Promise<ITextEdit[]>;
    getRuleAtPosition(uri: string, position: IPosition,
        token?: CancellationToken): Promise<IRuleAtPosition | undefined>;

    getRailroadDiagram(uri: string, rule: string, options: IRailroadDiagramOptions,
        token?: CancellationToken): Promise<IRailroadDiagramResult>;
    getActions(uri: string, type?: CodeActionType, token?: CancellationToken): Promise<ISymbolInfo[]>;

    lexTestInput(uri: string, input: string, actionFile?: string,
        token?: CancellationToken): Promise<ILexTestResult>;
    parseTestInput(uri: string, input: string, startRule: string, actionFile?: string,
        token?: CancellationToken): Promise<IParseTestResult>;
    generateSentences(uri: string, rule: string, options: ISentenceGenerationOptions,
        token?: CancellationToken): AsyncIterable<string>;
}
