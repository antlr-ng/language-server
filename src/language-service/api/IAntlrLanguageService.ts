/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import type {
    CodeActionType, IAnalysisChangedEvent, IAnalysisSnapshot, IAntlrSettings, ICancellationToken, ICodeAction,
    ICodeActionContext, ICompletionItem, IDiagnostic, IDiagnosticsChangedEvent, IDocumentLink, IEvent, IFileEvent,
    IFoldingRange, IFormattingOptions, IGrammarConversionOptions, IGrammarConversionResult, IGrammarInfo,
    IImprovement, IInitializeParams, ILeftRecursionPredicate, ILexTestResult, ILocation, IParseTestResult, IPosition,
    IPrecedenceTable, IRailroadDiagramOptions, IRailroadDiagramResult, IRefactoringRequest, IRefactoringResult,
    IRuleAtPosition, IRange, ISelectionRange, ISentenceGenerationOptions, ISymbolInfo, ITextDocumentContentChange,
    ITextDocumentIdentifier, ITextDocumentItem, ITextEdit, IVersionedTextDocumentIdentifier, IWorkspaceEdit,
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

    onDidChangeDiagnostics: IEvent<IDiagnosticsChangedEvent>;
    onDidChangeAnalysis: IEvent<IAnalysisChangedEvent>;

    getDiagnostics(uri: string, token?: ICancellationToken): Promise<IDiagnostic[]>;
    getGrammarInfo(uri: string, token?: ICancellationToken): Promise<IGrammarInfo>;
    getDependencies(uri: string, token?: ICancellationToken): Promise<string[]>;
    getAnalysisSnapshot(uri: string, token?: ICancellationToken): Promise<IAnalysisSnapshot>;

    /**
     * Returns an analysis snapshot based on a newly computed model for the current document version.
     *
     * @param uri The grammar document URI.
     * @param token Optional cancellation token.
     *
     * @returns The fresh analysis snapshot.
     */
    getFreshAnalysisSnapshot(uri: string, token?: ICancellationToken): Promise<IAnalysisSnapshot>;

    getDocumentSymbols(uri: string, token?: ICancellationToken): Promise<ISymbolInfo[]>;
    getDocumentLinks(uri: string, token?: ICancellationToken): Promise<IDocumentLink[]>;
    getFoldingRanges(uri: string, token?: ICancellationToken): Promise<IFoldingRange[]>;
    getSelectionRanges(uri: string, positions: IPosition[],
        token?: ICancellationToken): Promise<ISelectionRange[]>;
    getWorkspaceSymbols(query: string, token?: ICancellationToken): Promise<ISymbolInfo[]>;
    getSymbolInfo(uri: string, symbolName: string, token?: ICancellationToken): Promise<ISymbolInfo | undefined>;
    getSymbolAtPosition(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<ISymbolInfo | undefined>;
    getEnclosingSymbol(uri: string, position: IPosition, ruleScope: boolean,
        token?: ICancellationToken): Promise<ISymbolInfo | undefined>;
    getDefinition(uri: string, position: IPosition, token?: ICancellationToken): Promise<ILocation | undefined>;
    getReferences(uri: string, position: IPosition, token?: ICancellationToken): Promise<ILocation[]>;
    getSymbolOccurrences(uri: string, symbolName: string,
        token?: ICancellationToken): Promise<ISymbolInfo[]>;
    getReferenceCount(uri: string, symbolName: string, token?: ICancellationToken): Promise<number>;
    getCompletion(uri: string, position: IPosition, token?: ICancellationToken): Promise<ICompletionItem[]>;
    getRenameEdits(uri: string, position: IPosition, newName: string,
        token?: ICancellationToken): Promise<IWorkspaceEdit | undefined>;
    getCodeActions(uri: string, range: IRange, context?: ICodeActionContext,
        token?: ICancellationToken): Promise<ICodeAction[]>;
    getRefactoringEdits(uri: string, request: IRefactoringRequest,
        token?: ICancellationToken): Promise<IRefactoringResult>;
    convertLegacyGrammar(uri: string, options?: IGrammarConversionOptions,
        token?: ICancellationToken): Promise<IGrammarConversionResult>;
    getImprovements(uri: string, token?: ICancellationToken): Promise<IImprovement[]>;
    getLeftRecursionPredicates(uri: string, token?: ICancellationToken): Promise<ILeftRecursionPredicate[]>;
    getPrecedenceTable(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<IPrecedenceTable | undefined>;
    formatDocument(uri: string, options: IFormattingOptions, range?: IRange,
        token?: ICancellationToken): Promise<ITextEdit[]>;
    getRuleAtPosition(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<IRuleAtPosition | undefined>;

    getRailroadDiagram(uri: string, rule: string, options: IRailroadDiagramOptions,
        token?: ICancellationToken): Promise<IRailroadDiagramResult>;
    getActions(uri: string, type?: CodeActionType, token?: ICancellationToken): Promise<ISymbolInfo[]>;

    lexTestInput(uri: string, input: string, actionFile?: string,
        token?: ICancellationToken): Promise<ILexTestResult>;
    parseTestInput(uri: string, input: string, startRule: string, actionFile?: string,
        token?: ICancellationToken): Promise<IParseTestResult>;
    generateSentences(uri: string, rule: string, options: ISentenceGenerationOptions,
        token?: ICancellationToken): AsyncIterable<string>;
}
