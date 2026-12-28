/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { GrammarFormatter } from "antlr-format";

import {
    AnalysisScheduler, DocumentStore, Emitter, TextUtilities,
    type CancellationToken as ICancellationToken, type Event, type IAnalysisEntry, type IAnalysisJob,
    type IAnalysisOutcome, type IPlatformService,
} from "@antlr-ng/language-server-framework";

import { AnalysisInterpreter } from "./analysis/AnalysisInterpreter.js";
import {
    AntlrNgAnalyzer, type IGrammarAnalysis, type IGrammarDiagnosticsAnalysis,
} from "./analysis/AntlrNgAnalyzer.js";
import { SentenceGenerator } from "./analysis/SentenceGenerator.js";
import type { IGrammarModel, IInterpreterDataModel } from "./analysis/GrammarModel.js";
import type { IAntlrLanguageService } from "./api/IAntlrLanguageService.js";
import {
    AnalysisState, CodeActionType, DiagnosticSeverity, FileChangeType, GrammarType, IAnalysisChangedEvent,
    IAnalysisSnapshot, IAntlrSettings, ICodeAction, ICodeActionContext, ICompletionItem, IDiagnostic,
    IDiagnosticsChangedEvent, IDocumentLink, IFileEvent, IFoldingRange, IFormattingOptions,
    IGrammarConversionOptions, IGrammarConversionResult, IGrammarInfo, IImprovement, IInitializeParams,
    IInterpreterDataSnapshot, ILeftRecursionPredicate, ILexTestResult, ILocation, IParseTestResult, IPosition,
    IPrecedenceTable, IRefactoringRequest, IRefactoringResult, IRailroadDiagramOptions, IRailroadDiagramResult,
    IRange, IRuleAtPosition, IRRDDiagramNode, ISelectionRange, ISentenceGenerationOptions, ISymbolInfo,
    ITextDocumentContentChange, ITextDocumentIdentifier, ITextDocumentItem, ITextEdit,
    IVersionedTextDocumentIdentifier, IVocabularyInfo, IWorkspaceEdit, SymbolKind,
} from "./api/types.js";
import { LegacyAntlrConverter } from "./conversion/LegacyAntlrConverter.js";
import { GrammarRefactorer, type IRefactoringOptions } from "./refactoring/GrammarRefactorer.js";
import type { IRefactoringFileLoader } from "./refactoring/RefactoringTypes.js";
import { GrammarCompletionProvider } from "./symbols/GrammarCompletionProvider.js";
import { GrammarSymbolIndex } from "./symbols/GrammarSymbolIndex.js";
import { GrammarSyntaxFeatures } from "./syntax/GrammarSyntaxFeatures.js";
import { GrammarSyntaxParser } from "./syntax/GrammarSyntaxParser.js";
import { RailroadDiagramBuilder } from "./syntax/RailroadDiagramBuilder.js";

/**
 * Grammar language service implementation. Grammar analysis and the symbol model are server-owned and built on
 * antlr-ng (`Tool.analyze()`) and the serialized grammar syntax data.
 */
export class GrammarLanguageService implements IAntlrLanguageService {
    private static readonly allActionTypes: CodeActionType[] = [
        CodeActionType.GlobalNamed,
        CodeActionType.LocalNamed,
        CodeActionType.ParserAction,
        CodeActionType.LexerAction,
        CodeActionType.ParserPredicate,
        CodeActionType.LexerPredicate,
    ];

    private readonly documentStore = new DocumentStore();
    private readonly diagnosticsEmitter = new Emitter<IDiagnosticsChangedEvent>();
    private readonly analysisEmitter = new Emitter<IAnalysisChangedEvent>();
    private readonly analyzer: AntlrNgAnalyzer;
    private readonly diagnosticsScheduler = new AnalysisScheduler<IGrammarDiagnosticsAnalysis>(
        (job, token) => {
            return this.runDiagnosticsAnalysis(job, token);
        },
        (entry) => {
            this.handleDiagnosticsResult(entry);
        },
        AnalysisScheduler.diagnosticsDebounce,
        "antlr-ng",
    );
    private readonly modelScheduler = new AnalysisScheduler<IGrammarAnalysis>(
        (job, token) => {
            return this.runModelAnalysis(job, token);
        },
        (entry) => {
            this.handleModelResult(entry);
        },
        AnalysisScheduler.defaultDebounce,
        "antlr-ng",
    );
    private readonly affectedAnalysisFiles = new Map<string, Set<string>>();
    private readonly dependenciesByDocument = new Map<string, Set<string>>();
    private readonly dependentAnalyses = new Map<string, Set<string>>();

    private workspaceFolders: string[] = [];
    private baseDir: string;
    private importDir = "";
    private diagnosticsDebounce = AnalysisScheduler.diagnosticsDebounce;
    private modelDebounce = AnalysisScheduler.defaultDebounce;
    private disposed = false;

    public constructor(private readonly platform: IPlatformService) {
        this.baseDir = platform.cwd;
        this.analyzer = new AntlrNgAnalyzer(platform);
    }

    public static initialize(): void {
        SentenceGenerator.initialize();
    }

    private static actionSymbolKind(type: CodeActionType): SymbolKind {
        switch (type) {
            case CodeActionType.GlobalNamed: {
                return SymbolKind.GlobalNamedAction;
            }
            case CodeActionType.LocalNamed: {
                return SymbolKind.LocalNamedAction;
            }
            case CodeActionType.ParserAction: {
                return SymbolKind.ParserAction;
            }
            case CodeActionType.LexerAction: {
                return SymbolKind.LexerAction;
            }
            case CodeActionType.ParserPredicate: {
                return SymbolKind.ParserPredicate;
            }
            case CodeActionType.LexerPredicate: {
                return SymbolKind.LexerPredicate;
            }
        }
    }

    private static positionInRange(position: IPosition, range: IRange): boolean {
        const afterStart = position.line > range.start.line
            || (position.line === range.start.line && position.character >= range.start.character);
        const beforeEnd = position.line < range.end.line
            || (position.line === range.end.line && position.character < range.end.character);

        return afterStart && beforeEnd;
    }

    private static stateForEntry(entry: IAnalysisEntry<IGrammarDiagnosticsAnalysis>): AnalysisState {
        for (const diagnostics of entry.diagnosticsByFile.values()) {
            if (diagnostics.some((diagnostic) => {
                return diagnostic.severity === DiagnosticSeverity.Error;
            })) {
                return "degraded";
            }
        }

        return "valid";
    }

    public get onDidChangeDiagnostics(): Event<IDiagnosticsChangedEvent> {
        return this.diagnosticsEmitter.event;
    }

    public get onDidChangeAnalysis(): Event<IAnalysisChangedEvent> {
        return this.analysisEmitter.event;
    }

    public initialize(params: IInitializeParams): Promise<void> {
        this.workspaceFolders = [];
        for (const folder of params.workspaceFolders ?? []) {
            if (!folder.uri.startsWith("file:")) {
                continue;
            }

            try {
                this.workspaceFolders.push(this.platform.resolve(this.platform.uriToFilePath(folder.uri)));
            } catch {
                // Ignore invalid folder URIs.
            }
        }

        const options = params.initializationOptions;
        this.baseDir = this.platform.cwd;
        if (options?.baseDir) {
            this.baseDir = this.platform.resolve(options.baseDir);
        } else if (this.workspaceFolders.length > 0) {
            this.baseDir = this.workspaceFolders[0];
        }

        if (options?.importDir !== undefined) {
            this.importDir = options.importDir;
        }

        this.diagnosticsScheduler.clear();
        this.modelScheduler.clear();
        this.affectedAnalysisFiles.clear();
        this.dependenciesByDocument.clear();
        this.dependentAnalyses.clear();

        return Promise.resolve();
    }

    public configure(settings: IAntlrSettings): void {
        let reschedule = false;
        let clearCaches = false;
        if (settings.importDir !== undefined) {
            const changed = settings.importDir !== this.importDir;
            this.importDir = settings.importDir;

            if (changed) {
                clearCaches = true;
                reschedule = true;
            }
        }

        if (settings.diagnosticsDebounce !== undefined) {
            const value = Math.max(0, settings.diagnosticsDebounce);
            if (value !== this.diagnosticsDebounce) {
                this.diagnosticsDebounce = value;
                reschedule = true;
            }
        }

        if (settings.modelDebounce !== undefined) {
            const value = Math.max(0, settings.modelDebounce);
            if (value !== this.modelDebounce) {
                this.modelDebounce = value;
                reschedule = true;
            }
        }

        if (clearCaches) {
            this.diagnosticsScheduler.clear();
            this.modelScheduler.clear();
        }

        if (reschedule) {
            for (const document of this.documentStore.all) {
                this.scheduleAnalysis(document.uri, document.version);
            }
        }
    }

    public dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        this.diagnosticsScheduler.dispose();
        this.modelScheduler.dispose();
        this.affectedAnalysisFiles.clear();
        this.dependenciesByDocument.clear();
        this.dependentAnalyses.clear();
        this.documentStore.clear();

        this.diagnosticsEmitter.dispose();
        this.analysisEmitter.dispose();
    }

    public didOpen(document: ITextDocumentItem): void {
        this.documentStore.open(document);
        const filePath = this.pathFor(document.uri);
        this.analyzeNow(document.uri, document.version, filePath);
        this.invalidateDependents(filePath, document.uri);
    }

    public didChange(document: IVersionedTextDocumentIdentifier,
        changes: ITextDocumentContentChange[]): void {
        this.documentStore.change(document, changes);
        const filePath = this.pathFor(document.uri);
        this.scheduleAnalysis(document.uri, document.version, filePath);
        this.invalidateDependents(filePath, document.uri);
    }

    public didSave(document: ITextDocumentIdentifier): void {
        const openDocument = this.documentStore.get(document.uri);
        if (!openDocument) {
            this.handleWatchedFileChanges([{ uri: document.uri, type: FileChangeType.Changed }]);

            return;
        }

        const filePath = this.pathFor(document.uri);
        this.diagnosticsScheduler.cancel(document.uri);
        this.modelScheduler.cancel(document.uri);
        this.analyzeNow(document.uri, openDocument.version, filePath);
        this.invalidateDependents(filePath, document.uri, true);
    }

    public didClose(document: ITextDocumentIdentifier): void {
        const filePath = this.pathFor(document.uri);
        this.diagnosticsScheduler.remove(document.uri);
        this.modelScheduler.remove(document.uri);
        this.affectedAnalysisFiles.delete(document.uri);
        this.removeAnalysisDependencies(document.uri);
        this.documentStore.close(document.uri);
        this.invalidateDependents(filePath, document.uri);
        this.diagnosticsEmitter.fire({ uri: document.uri, diagnostics: [] });
        this.analysisEmitter.fire({ uri: document.uri, state: "degraded" });
    }

    public didChangeWatchedFiles(events: IFileEvent[]): void {
        this.handleWatchedFileChanges(events);
    }

    public getDiagnostics(uri: string, token?: ICancellationToken): Promise<IDiagnostic[]> {
        this.throwIfCancelled(token);
        const entry = this.diagnosticsEntryFor(uri, token);
        this.throwIfCancelled(token);

        return Promise.resolve(entry?.diagnostics ?? []);
    }

    public getGrammarInfo(uri: string, token?: ICancellationToken): Promise<IGrammarInfo> {
        this.throwIfCancelled(token);
        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        const info = this.buildGrammarInfo(uri, model);
        this.throwIfCancelled(token);

        return Promise.resolve(info);
    }

    public getDependencies(uri: string, token?: ICancellationToken): Promise<string[]> {
        this.throwIfCancelled(token);
        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        if (!model) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const baseDir = this.baseDirFor(uri);
        const dependencies = model.dependencyFiles.map((dependency) => {
            return this.uriFor(dependency, baseDir);
        });
        this.throwIfCancelled(token);

        return Promise.resolve(dependencies);
    }

    public getAnalysisSnapshot(uri: string, token?: ICancellationToken): Promise<IAnalysisSnapshot> {
        return this.createAnalysisSnapshot(uri, token, false);
    }

    public getFreshAnalysisSnapshot(uri: string, token?: ICancellationToken): Promise<IAnalysisSnapshot> {
        return this.createAnalysisSnapshot(uri, token, true);
    }

    public getDocumentSymbols(uri: string, token?: ICancellationToken): Promise<ISymbolInfo[]> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        this.throwIfCancelled(token);

        return Promise.resolve(index?.listTopLevelSymbols() ?? []);
    }

    public getDocumentLinks(uri: string, token?: ICancellationToken): Promise<IDocumentLink[]> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const links = GrammarSyntaxFeatures.documentLinks(text, (reference, isPath, isTokenVocab) => {
            return this.resolveGrammarFile(uri, reference, isPath, isTokenVocab);
        });
        this.throwIfCancelled(token);

        return Promise.resolve(links);
    }

    public getFoldingRanges(uri: string, token?: ICancellationToken): Promise<IFoldingRange[]> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const ranges = GrammarSyntaxFeatures.foldingRanges(text);
        this.throwIfCancelled(token);

        return Promise.resolve(ranges);
    }

    public getSelectionRanges(uri: string, positions: IPosition[],
        token?: ICancellationToken): Promise<ISelectionRange[]> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            const ranges = positions.map((position) => {
                return { range: { start: position, end: position } };
            });
            this.throwIfCancelled(token);

            return Promise.resolve(ranges);
        }

        const ranges = GrammarSyntaxFeatures.selectionRanges(text, positions);
        this.throwIfCancelled(token);

        return Promise.resolve(ranges);
    }

    public getWorkspaceSymbols(query: string, token?: ICancellationToken): Promise<ISymbolInfo[]> {
        this.throwIfCancelled(token);
        for (const document of this.documentStore.all) {
            this.throwIfCancelled(token);
            this.modelEntryFor(document.uri, token);
        }

        const symbols = new Map<string, ISymbolInfo>();
        const addSymbol = (symbol: ISymbolInfo): void => {
            const key = `${symbol.uri}\u0000${symbol.name}\u0000${String(symbol.kind)}`;
            if (!symbols.has(key)) {
                symbols.set(key, symbol);
            }
        };

        for (const entry of this.modelScheduler.values) {
            this.throwIfCancelled(token);
            const models = entry.result?.models;
            if (!models) {
                continue;
            }

            for (const model of models.values()) {
                const modelUri = this.uriFor(model.fileName);
                for (const rule of model.rules) {
                    const symbol: ISymbolInfo = { kind: rule.kind, name: rule.name, uri: modelUri };
                    if (rule.definition) {
                        symbol.definition = rule.definition;
                    }

                    addSymbol(symbol);
                }

                for (const action of model.actions) {
                    if (action.name.length === 0) {
                        continue;
                    }

                    const symbol: ISymbolInfo = { kind: action.kind, name: action.name, uri: modelUri };
                    if (action.definition) {
                        symbol.definition = action.definition;
                    }

                    if (action.description !== undefined) {
                        symbol.description = action.description;
                    }

                    addSymbol(symbol);
                }
            }
        }

        const normalized = query.trim().toLowerCase();
        const result = [...symbols.values()].filter((symbol) => {
            return normalized.length === 0 || symbol.name.toLowerCase().includes(normalized);
        });
        result.sort((lhs, rhs) => {
            if (lhs.name !== rhs.name) {
                return lhs.name < rhs.name ? -1 : 1;
            }

            if (lhs.uri !== rhs.uri) {
                return lhs.uri < rhs.uri ? -1 : 1;
            }

            return lhs.kind - rhs.kind;
        });
        this.throwIfCancelled(token);

        return Promise.resolve(result);
    }

    public getSymbolInfo(uri: string, symbolName: string,
        token?: ICancellationToken): Promise<ISymbolInfo | undefined> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        this.throwIfCancelled(token);

        return Promise.resolve(index?.getSymbolInfo(symbolName));
    }

    public getSymbolAtPosition(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<ISymbolInfo | undefined> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        this.throwIfCancelled(token);

        return Promise.resolve(index?.getSymbolAtPosition(position));
    }

    public getEnclosingSymbol(uri: string, position: IPosition, ruleScope: boolean,
        token?: ICancellationToken): Promise<ISymbolInfo | undefined> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        this.throwIfCancelled(token);

        return Promise.resolve(index?.getEnclosingSymbol(position, ruleScope));
    }

    public getDefinition(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<ILocation | undefined> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        this.throwIfCancelled(token);

        return Promise.resolve(index?.getDefinitionAtPosition(position));
    }

    public getReferences(uri: string, position: IPosition, token?: ICancellationToken): Promise<ILocation[]> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        this.throwIfCancelled(token);

        return Promise.resolve(index?.getReferencesAtPosition(position) ?? []);
    }

    public getSymbolOccurrences(uri: string, symbolName: string,
        token?: ICancellationToken): Promise<ISymbolInfo[]> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        const occurrences = index?.getOccurrences(symbolName) ?? [];
        this.throwIfCancelled(token);

        return Promise.resolve(occurrences.map((occurrence) => {
            const info: ISymbolInfo = {
                kind: occurrence.kind,
                name: occurrence.name,
                uri: occurrence.uri,
            };
            if (occurrence.definition) {
                info.definition = occurrence.definition;
            }

            return info;
        }));
    }

    public getReferenceCount(uri: string, symbolName: string, token?: ICancellationToken): Promise<number> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        const count = index?.getReferenceCount(symbolName) ?? 0;
        this.throwIfCancelled(token);

        return Promise.resolve(count);
    }

    public getCompletion(uri: string, position: IPosition, token?: ICancellationToken): Promise<ICompletionItem[]> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        if (!index) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const candidates = GrammarCompletionProvider.complete(index, position);
        this.throwIfCancelled(token);

        return Promise.resolve(candidates.map((candidate) => {
            const item: ICompletionItem = {
                label: candidate.name,
                kind: candidate.kind,
            };
            if (candidate.description !== undefined) {
                item.description = candidate.description;
            }

            return item;
        }));
    }

    public getRenameEdits(uri: string, position: IPosition, newName: string,
        token?: ICancellationToken): Promise<IWorkspaceEdit | undefined> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        const edit = index?.getRenameEditsAtPosition(position, newName);
        this.throwIfCancelled(token);

        return Promise.resolve(edit);
    }

    public getCodeActions(uri: string, range: IRange, context?: ICodeActionContext,
        token?: ICancellationToken): Promise<ICodeAction[]> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const options: IRefactoringOptions = {
            platform: this.platform,
        };
        if (this.hasExternalDependents(uri, token)) {
            options.keepRule = true;
        }

        const actions = GrammarRefactorer.getCodeActions(uri, text, range, context, options);
        this.throwIfCancelled(token);

        return Promise.resolve(actions);
    }

    public getRefactoringEdits(uri: string, request: IRefactoringRequest,
        token?: ICancellationToken): Promise<IRefactoringResult> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve({ reason: "The grammar document is not available." });
        }

        const options: IRefactoringOptions = {
            platform: this.platform,
            fileLoader: this.createRefactoringFileLoader(),
        };
        if (this.hasExternalDependents(uri, token)) {
            options.keepRule = true;
        }

        const result = GrammarRefactorer.applyRequest(uri, text, request, options);
        this.throwIfCancelled(token);

        return Promise.resolve(result);
    }

    public convertLegacyGrammar(uri: string, options?: IGrammarConversionOptions,
        token?: ICancellationToken): Promise<IGrammarConversionResult> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve({
                report: [],
                reason: "The grammar document is not available.",
            });
        }

        const conversion = LegacyAntlrConverter.convert(text, options);
        this.throwIfCancelled(token);
        if (conversion.text === undefined || conversion.grammarType === undefined) {
            return Promise.resolve(conversion);
        }

        const grammarName = conversion.grammarName
            ?? this.platform.basename(this.pathFor(uri), this.platform.extname(this.pathFor(uri)));
        const combinedFile = {
            fileName: `${grammarName}.g4`,
            text: conversion.text,
            grammarType: conversion.grammarType,
        };
        if (options?.split !== true) {
            this.throwIfCancelled(token);

            return Promise.resolve({ ...conversion, files: [combinedFile] });
        }

        if (conversion.grammarType !== GrammarType.Combined) {
            this.throwIfCancelled(token);

            return Promise.resolve({
                ...conversion,
                files: [combinedFile],
                splitReason: "Only a combined grammar can be split into lexer and parser grammars.",
            });
        }

        const splitResult = GrammarRefactorer.applyRequest(uri, conversion.text, { kind: "splitGrammar" }, {
            platform: this.platform,
            fileLoader: this.createRefactoringFileLoader(),
        });
        this.throwIfCancelled(token);
        if (splitResult.reason !== undefined || !splitResult.edit?.creates) {
            return Promise.resolve({
                ...conversion,
                files: [combinedFile],
                splitReason: splitResult.reason ?? "The grammar could not be split into lexer and parser grammars.",
            });
        }

        const files = Object.entries(splitResult.edit.creates).map(([fileUri, fileText]) => {
            const filePath = this.pathFor(fileUri);
            const grammarType = /^\s*lexer\s+grammar\b/.test(fileText)
                ? GrammarType.Lexer
                : GrammarType.Parser;

            return {
                fileName: this.platform.basename(filePath),
                text: fileText,
                grammarType,
            };
        });
        if (files.length !== 2) {
            this.throwIfCancelled(token);

            return Promise.resolve({
                ...conversion,
                files: [combinedFile],
                splitReason: "The grammar could not be split into lexer and parser grammars.",
            });
        }

        this.throwIfCancelled(token);

        return Promise.resolve({ ...conversion, files });
    }

    public getImprovements(uri: string, token?: ICancellationToken): Promise<IImprovement[]> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const improvements = GrammarRefactorer.getImprovements(uri, text, this.platform);
        this.throwIfCancelled(token);

        return Promise.resolve(improvements);
    }

    public getLeftRecursionPredicates(uri: string, token?: ICancellationToken): Promise<ILeftRecursionPredicate[]> {
        this.throwIfCancelled(token);
        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        this.throwIfCancelled(token);

        return Promise.resolve(model?.leftRecursionPredicates ?? []);
    }

    public getPrecedenceTable(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<IPrecedenceTable | undefined> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }

        const table = GrammarRefactorer.getPrecedenceTable(uri, text, position, this.platform);
        this.throwIfCancelled(token);

        return Promise.resolve(table);
    }

    public formatDocument(uri: string, options: IFormattingOptions, range?: IRange,
        token?: ICancellationToken): Promise<ITextEdit[]> {
        this.throwIfCancelled(token);
        const text = this.documentStore.get(uri)?.text ?? this.readFile(this.pathFor(uri));
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const [startOffset, stopOffset] = range ? TextUtilities.rangeOffset(text, range) : [0, text.length];
        const formatter = new GrammarFormatter(text);
        const [newText, newStart, newStop] = formatter.formatGrammar(options, startOffset, stopOffset);
        if (newStart < 0 || newStop < 0) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        this.throwIfCancelled(token);

        return Promise.resolve([{
            range: {
                start: TextUtilities.positionAt(text, newStart),
                end: TextUtilities.positionAt(text, Math.min(newStop + 1, text.length)),
            },
            newText,
        }]);
    }

    public getRuleAtPosition(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<IRuleAtPosition | undefined> {
        this.throwIfCancelled(token);
        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        const rule = model?.rules.find((candidate) => {
            return candidate.definition !== undefined
                && GrammarLanguageService.positionInRange(position, candidate.definition.range);
        });
        if (!rule) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }

        const result: IRuleAtPosition = { name: rule.name };
        if (rule.index !== undefined) {
            result.index = rule.index;
        }

        this.throwIfCancelled(token);

        return Promise.resolve(result);
    }

    public getRailroadDiagram(uri: string, rule: string, options: IRailroadDiagramOptions,
        token?: ICancellationToken): Promise<IRailroadDiagramResult> {
        this.throwIfCancelled(token);
        const fileName = this.ensureLoaded(uri);
        if (!fileName) {
            this.throwIfCancelled(token);

            return Promise.resolve({ diagram: this.emptyDiagram(), wrapped: false });
        }

        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        const baseDir = this.baseDirFor(uri);
        const candidateUris = [uri];
        for (const dependency of model?.dependencyFiles ?? []) {
            candidateUris.push(this.uriFor(dependency, baseDir));
        }

        const strip = new RegExp(options.stripNamePart ?? "");
        const wrapAfter = options.wrapAfter ?? 0;
        const parser = new GrammarSyntaxParser();
        const builder = new RailroadDiagramBuilder();
        for (const candidateUri of candidateUris) {
            this.throwIfCancelled(token);
            const text = this.documentText(candidateUri);
            if (text === undefined) {
                continue;
            }

            parser.setText(text);
            const [diagram, wrapped, found] = builder.generate(parser.parse(), rule, strip, wrapAfter);
            if (found) {
                return Promise.resolve({ diagram, wrapped });
            }
        }

        this.throwIfCancelled(token);

        return Promise.resolve({ diagram: this.emptyDiagram(), wrapped: false });
    }

    public getActions(uri: string, type?: CodeActionType, token?: ICancellationToken): Promise<ISymbolInfo[]> {
        this.throwIfCancelled(token);
        const index = this.symbolIndexFor(uri, token);
        if (!index) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const types = type === undefined ? GrammarLanguageService.allActionTypes : [type];
        const kinds = new Set(types.map((actionType) => {
            return GrammarLanguageService.actionSymbolKind(actionType);
        }));

        const result: ISymbolInfo[] = [];
        for (const symbol of index.getLocalSymbols()) {
            if (!kinds.has(symbol.kind)) {
                continue;
            }

            const info: ISymbolInfo = {
                kind: symbol.kind,
                name: symbol.name,
                uri: index.uri,
            };
            const definition = index.definitionForContext(symbol.context, true);
            if (definition) {
                info.definition = definition;
            }

            if (symbol.description !== undefined) {
                info.description = symbol.description;
            }

            result.push(info);
        }

        this.throwIfCancelled(token);

        return Promise.resolve(result);
    }

    public lexTestInput(uri: string, input: string, actionFile?: string,
        token?: ICancellationToken): Promise<ILexTestResult> {
        this.throwIfCancelled(token);
        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        if (!model) {
            this.throwIfCancelled(token);

            return Promise.resolve({ tokenNames: [], error: `Grammar not available: ${uri}` });
        }

        const snapshots = this.interpreterSnapshots(model);
        const [tokenNames, error] = AnalysisInterpreter.lexTestInput(snapshots.lexer, input, this.platform,
            actionFile);
        this.throwIfCancelled(token);

        return Promise.resolve({ tokenNames, error });
    }

    public parseTestInput(uri: string, input: string, startRule: string, actionFile?: string,
        token?: ICancellationToken): Promise<IParseTestResult> {
        this.throwIfCancelled(token);
        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        if (!model) {
            this.throwIfCancelled(token);

            return Promise.resolve({ errors: [`Grammar not available: ${uri}`] });
        }

        const snapshots = this.interpreterSnapshots(model);
        const errors = AnalysisInterpreter.parseTestInput(snapshots.lexer, snapshots.parser, input, startRule,
            this.platform, actionFile);
        this.throwIfCancelled(token);

        return Promise.resolve({ errors });
    }

    public generateSentences(uri: string, rule: string, options: ISentenceGenerationOptions,
        token?: ICancellationToken): AsyncIterable<string> {
        this.throwIfCancelled(token);
        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        if (!model) {
            throw new Error(`Grammar not available: ${uri}`);
        }

        const snapshots = this.interpreterSnapshots(model);
        const sentences = AnalysisInterpreter.generateSentences(snapshots.lexer, snapshots.parser, rule, options,
            this.platform);
        this.throwIfCancelled(token);

        return this.createSentenceIterable(sentences);
    }

    private createAnalysisSnapshot(uri: string, token: ICancellationToken | undefined,
        fresh: boolean): Promise<IAnalysisSnapshot> {
        this.throwIfCancelled(token);

        const version = this.documentStore.get(uri)?.version;
        let entry: IAnalysisEntry<IGrammarAnalysis> | undefined;
        if (fresh) {
            const filePath = this.ensureLoaded(uri);
            if (filePath) {
                const job = this.createAnalysisJob(uri, version, filePath);
                this.diagnosticsScheduler.analyze(job, token);
                entry = this.modelScheduler.analyze(job, token);
            }
        } else {
            entry = this.modelEntryFor(uri);
        }

        const model = this.modelFor(entry, uri);
        const grammarInfo = this.buildGrammarInfo(uri, model);
        let diagnostics = entry?.diagnostics ?? [];
        let state: AnalysisState = entry ? GrammarLanguageService.stateForEntry(entry) : "valid";

        // Prefer the latest diagnostics, even when the derived model is still from the previous version.
        const diagnosticsEntry = this.diagnosticsScheduler.get(uri);
        if (diagnosticsEntry && (version === undefined || diagnosticsEntry.version === version)) {
            diagnostics = diagnosticsEntry.diagnostics;
            state = GrammarLanguageService.stateForEntry(diagnosticsEntry);
        }

        this.throwIfCancelled(token);

        const snapshot: IAnalysisSnapshot = { uri, state, grammarInfo, diagnostics };
        const snapshotVersion = version ?? entry?.version;
        if (snapshotVersion !== undefined) {
            snapshot.version = snapshotVersion;
        }

        if (model?.lexer) {
            snapshot.lexer = this.mapInterpreterData(model.lexer);
        }

        if (model?.parser) {
            snapshot.parser = this.mapInterpreterData(model.parser);
        }

        return Promise.resolve(snapshot);
    }

    private createAnalysisJob(uri: string, version?: number, fileName?: string): IAnalysisJob {
        const job: IAnalysisJob = {
            uri,
            fileName: fileName ?? this.pathFor(uri),
        };
        if (version !== undefined) {
            job.version = version;
        }

        return job;
    }

    private analyzeNow(uri: string, version?: number, fileName?: string): void {
        const job = this.createAnalysisJob(uri, version, fileName);
        this.diagnosticsScheduler.analyze(job);
        this.modelScheduler.analyze(job);
    }

    private scheduleAnalysis(uri: string, version?: number, fileName?: string): void {
        const job = this.createAnalysisJob(uri, version, fileName);
        this.diagnosticsScheduler.schedule(job, this.diagnosticsDebounce);
        this.modelScheduler.schedule(job, this.modelDebounce);
    }

    private diagnosticsEntryFor(uri: string,
        token?: ICancellationToken): IAnalysisEntry<IGrammarDiagnosticsAnalysis> | undefined {
        if (this.disposed) {
            return undefined;
        }

        const cached = this.diagnosticsScheduler.get(uri) ?? this.modelScheduler.get(uri);
        if (cached) {
            return cached;
        }

        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            return undefined;
        }

        const version = this.documentStore.get(uri)?.version;
        const job = this.createAnalysisJob(uri, version, filePath);

        return this.diagnosticsScheduler.analyze(job, token);
    }

    private modelEntryFor(uri: string, token?: ICancellationToken): IAnalysisEntry<IGrammarAnalysis> | undefined {
        if (this.disposed) {
            return undefined;
        }

        // While the document is being edited, the previous model stays available for navigation and other
        // interactive features until the deferred model phase has completed.
        const cached = this.modelScheduler.get(uri);
        if (cached) {
            return cached;
        }

        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            return undefined;
        }

        const version = this.documentStore.get(uri)?.version;
        const job = this.createAnalysisJob(uri, version, filePath);
        this.diagnosticsScheduler.analyze(job, token);

        return this.modelScheduler.analyze(job, token);
    }

    private collectGrammarFiles(uri: string, fileName: string, baseDir: string,
        token?: ICancellationToken): string[] {
        const result: string[] = [];
        const seen = new Set<string>();
        const pending: Array<{ uri: string; filePath: string; }> = [{
            uri,
            filePath: this.platform.resolve(baseDir, fileName),
        }];
        while (pending.length > 0) {
            this.throwIfCancelled(token);
            const current = pending.shift();
            if (!current) {
                continue;
            }

            const filePath = this.platform.resolve(current.filePath);
            if (seen.has(filePath)) {
                continue;
            }

            seen.add(filePath);
            result.push(filePath);

            const text = this.documentText(current.uri) ?? this.readFile(filePath);
            if (text === undefined) {
                continue;
            }

            for (const reference of GrammarSyntaxFeatures.grammarReferences(text)) {
                const targetUri = this.resolveGrammarFile(current.uri, reference.value, reference.isPath,
                    reference.isTokenVocab);
                if (!targetUri) {
                    continue;
                }

                const targetPath = this.platform.resolve(this.pathFor(targetUri));
                if (!seen.has(targetPath)) {
                    pending.push({ uri: targetUri, filePath: targetPath });
                }
            }
        }

        return result;
    }

    private runDiagnosticsAnalysis(job: IAnalysisJob,
        token: ICancellationToken): IAnalysisOutcome<IGrammarDiagnosticsAnalysis> {
        this.throwIfCancelled(token);
        const baseDir = this.baseDirFor(job.uri);
        const sourceOverrides = new Map<string, string>();
        for (const document of this.documentStore.all) {
            sourceOverrides.set(this.platform.resolve(this.baseDirFor(document.uri), this.pathFor(document.uri)),
                document.text);
        }

        const libDir = this.importDirectoryFor(baseDir);
        const grammarFiles = this.collectGrammarFiles(job.uri, job.fileName, baseDir, token);
        const analysis = this.analyzer.analyzeDiagnostics({
            baseDir,
            grammarFiles,
            libDir,
            sourceOverrides,
        }, token);

        return {
            result: analysis,
            diagnosticsByFile: analysis.diagnosticsByFile,
        };
    }

    private runModelAnalysis(job: IAnalysisJob, token: ICancellationToken): IAnalysisOutcome<IGrammarAnalysis> {
        this.throwIfCancelled(token);
        const baseDir = this.baseDirFor(job.uri);
        const diagnosticsEntry = this.diagnosticsScheduler.get(job.uri);
        let diagnostics: IGrammarDiagnosticsAnalysis;
        if (diagnosticsEntry && diagnosticsEntry.version === job.version && diagnosticsEntry.result) {
            diagnostics = diagnosticsEntry.result;
        } else {
            diagnostics = this.runDiagnosticsAnalysis(job, token).result;
        }

        this.throwIfCancelled(token);
        const models = this.analyzer.buildModels(diagnostics, baseDir, token);
        const analysis: IGrammarAnalysis = { ...diagnostics, models };

        return {
            result: analysis,
            diagnosticsByFile: analysis.diagnosticsByFile,
        };
    }

    private handleDiagnosticsResult(entry: IAnalysisEntry<IGrammarDiagnosticsAnalysis>): void {
        if (this.disposed) {
            return;
        }

        this.publishDiagnostics(entry);
        this.updateAnalysisDependencies(entry.uri, this.analysisDependencies(entry));
        const event: IAnalysisChangedEvent = {
            uri: entry.uri,
            state: GrammarLanguageService.stateForEntry(entry),
            phase: "diagnostics",
        };
        if (entry.version !== undefined) {
            event.version = entry.version;
        }

        this.analysisEmitter.fire(event);
    }

    private handleModelResult(entry: IAnalysisEntry<IGrammarAnalysis>): void {
        if (this.disposed) {
            return;
        }

        const diagnosticsEntry = this.diagnosticsScheduler.get(entry.uri);
        if (!diagnosticsEntry || diagnosticsEntry.version !== entry.version || !diagnosticsEntry.result) {
            this.publishDiagnostics(entry);
        }

        this.updateAnalysisDependencies(entry.uri, this.analysisDependencies(entry));
        const event: IAnalysisChangedEvent = {
            uri: entry.uri,
            state: GrammarLanguageService.stateForEntry(entry),
            phase: "model",
        };
        if (entry.version !== undefined) {
            event.version = entry.version;
        }

        this.analysisEmitter.fire(event);
    }

    private publishDiagnostics(entry: IAnalysisEntry<IGrammarDiagnosticsAnalysis>): void {
        const affected = new Set<string>(this.affectedAnalysisFiles.get(entry.uri) ?? []);
        affected.add(entry.fileName);
        for (const fileName of entry.diagnosticsByFile.keys()) {
            affected.add(fileName);
        }

        const published = new Set<string>();
        for (const fileName of affected) {
            const uri = this.uriFor(fileName);
            const isTarget = fileName === entry.fileName || uri === entry.uri;
            if (!isTarget && !this.documentStore.has(uri)) {
                continue;
            }

            const event: IDiagnosticsChangedEvent = {
                uri,
                diagnostics: entry.diagnosticsByFile.get(fileName) ?? [],
            };
            const version = isTarget ? entry.version : this.documentStore.get(uri)?.version;
            if (version !== undefined) {
                event.version = version;
            }

            this.diagnosticsEmitter.fire(event);
            published.add(fileName);
        }

        this.affectedAnalysisFiles.set(entry.uri, published);
    }

    private analysisDependencies(entry: IAnalysisEntry<IGrammarDiagnosticsAnalysis>): Set<string> {
        const result = new Set<string>();
        const baseDir = this.baseDirFor(entry.uri);
        const target = this.platform.resolve(baseDir, entry.fileName);
        const model = entry.result?.models?.get(target);
        if (model) {
            for (const dependency of model.dependencyFiles) {
                const normalized = this.platform.resolve(baseDir, dependency);
                if (normalized !== target) {
                    result.add(normalized);
                }
            }
        }

        for (const dependency of this.collectGrammarFiles(entry.uri, entry.fileName, baseDir)) {
            const normalized = this.platform.resolve(baseDir, dependency);
            if (normalized !== target) {
                result.add(normalized);
            }
        }

        return result;
    }

    private updateAnalysisDependencies(uri: string, dependencies: Set<string>): void {
        const previous = this.dependenciesByDocument.get(uri);
        if (previous) {
            for (const dependency of previous) {
                if (!dependencies.has(dependency)) {
                    this.removeDependent(dependency, uri);
                }
            }
        }

        for (const dependency of dependencies) {
            let dependents = this.dependentAnalyses.get(dependency);
            if (!dependents) {
                dependents = new Set<string>();
                this.dependentAnalyses.set(dependency, dependents);
            }

            dependents.add(uri);
        }

        if (dependencies.size > 0) {
            this.dependenciesByDocument.set(uri, dependencies);
        } else {
            this.dependenciesByDocument.delete(uri);
        }
    }

    private removeAnalysisDependencies(uri: string): void {
        const dependencies = this.dependenciesByDocument.get(uri);
        if (!dependencies) {
            return;
        }

        for (const dependency of dependencies) {
            this.removeDependent(dependency, uri);
        }

        this.dependenciesByDocument.delete(uri);
    }

    private removeDependent(fileName: string, uri: string): void {
        const dependents = this.dependentAnalyses.get(fileName);
        if (!dependents) {
            return;
        }

        dependents.delete(uri);
        if (dependents.size === 0) {
            this.dependentAnalyses.delete(fileName);
        }
    }

    private invalidateDependents(fileName: string, exceptUri: string, immediate = false): void {
        for (const uri of this.collectDependents(fileName, exceptUri)) {
            this.reanalyzeDocument(uri, immediate);
        }
    }

    private collectDependents(fileName: string, exceptUri?: string): Set<string> {
        const pending = [this.platform.resolve(fileName)];
        const affectedUris = new Set<string>();
        while (pending.length > 0) {
            const current = pending.pop()!;
            const dependents = this.dependentAnalyses.get(current);
            if (!dependents) {
                continue;
            }

            for (const uri of [...dependents]) {
                if (uri === exceptUri || affectedUris.has(uri)) {
                    continue;
                }

                affectedUris.add(uri);
                pending.push(this.platform.resolve(this.pathFor(uri)));
            }
        }

        return affectedUris;
    }

    private reanalyzeDocument(uri: string, immediate: boolean): void {
        const document = this.documentStore.get(uri);
        if (!document) {
            this.dropCachedAnalysis(uri);

            return;
        }

        this.diagnosticsScheduler.cancel(uri);
        this.modelScheduler.cancel(uri);
        if (immediate) {
            this.analyzeNow(uri, document.version, this.pathFor(uri));
        } else {
            this.scheduleAnalysis(uri, document.version, this.pathFor(uri));
        }
    }

    private dropCachedAnalysis(uri: string): void {
        this.diagnosticsScheduler.remove(uri);
        this.modelScheduler.remove(uri);
        this.affectedAnalysisFiles.delete(uri);
        this.removeAnalysisDependencies(uri);
    }

    private handleWatchedFileChanges(events: IFileEvent[]): void {
        const affectedOpenUris = new Set<string>();
        let hasChangedFile = false;

        for (const event of events) {
            if (!event.uri.startsWith("file:")) {
                continue;
            }

            let filePath: string;
            try {
                filePath = this.platform.resolve(this.platform.uriToFilePath(event.uri));
            } catch {
                continue;
            }

            hasChangedFile = true;

            const openUri = this.openDocumentUriForPath(filePath);
            if (openUri) {
                affectedOpenUris.add(openUri);
            } else {
                this.dropCachedAnalysis(event.uri);
                this.dropCachedAnalysis(this.platform.filePathToUri(filePath));
            }

            for (const dependentUri of this.collectDependents(filePath)) {
                if (this.documentStore.has(dependentUri)) {
                    affectedOpenUris.add(dependentUri);
                } else {
                    this.dropCachedAnalysis(dependentUri);
                }
            }

            // A created or deleted grammar can resolve or break previously unresolved imports, and token files are
            // not part of the tracked grammar dependency graph. Re-analyze all open grammars in the same resolution
            // folder in those cases. Changes inside an explicit import directory affect every document that uses
            // that directory.
            const broadInvalidation = event.type !== FileChangeType.Changed
                || filePath.toLowerCase().endsWith(".tokens");
            const fileBaseDir = this.baseDirForPath(filePath);
            for (const document of this.documentStore.all) {
                const documentBaseDir = this.baseDirFor(document.uri);
                const inImportDirectory = this.importDir.length > 0
                    && this.platform.resolve(filePath).startsWith(
                        `${this.importDirectoryFor(documentBaseDir)}${this.platform.pathSeparator}`);
                if ((broadInvalidation && documentBaseDir === fileBaseDir) || inImportDirectory) {
                    affectedOpenUris.add(document.uri);
                }
            }
        }

        if (!hasChangedFile || affectedOpenUris.size === 0) {
            return;
        }

        for (const uri of affectedOpenUris) {
            this.reanalyzeDocument(uri, true);
        }
    }

    private openDocumentUriForPath(filePath: string): string | undefined {
        const normalized = this.platform.normalize(filePath);
        for (const document of this.documentStore.all) {
            if (this.platform.normalize(this.pathFor(document.uri)) === normalized) {
                return document.uri;
            }
        }

        return undefined;
    }

    private modelFor(entry: IAnalysisEntry<IGrammarAnalysis> | undefined, uri: string): IGrammarModel | undefined {
        if (!entry?.result) {
            return undefined;
        }

        return entry.result.models.get(this.platform.resolve(this.baseDirFor(uri), this.pathFor(uri)));
    }

    private buildGrammarInfo(uri: string, model?: IGrammarModel): IGrammarInfo {
        const filePath = this.pathFor(uri);
        const name = this.platform.basename(filePath, this.platform.extname(filePath));
        const info: IGrammarInfo = {
            type: GrammarType.Unknown,
            name,
            uri,
            imports: [],
            dependencies: [],
            rules: [],
            tokens: [],
            channels: [],
            modes: [],
            actions: [],
            unreferencedRules: [],
        };

        if (!model) {
            return info;
        }

        info.type = model.type;
        info.name = model.name;
        info.imports = [...model.imports];
        const baseDir = this.baseDirFor(uri);
        info.dependencies = model.dependencyFiles.map((dependency) => {
            return this.uriFor(dependency, baseDir);
        });
        info.rules = model.rules.map((rule) => {
            return { ...rule };
        });
        info.tokens = model.tokens.map((token) => {
            return { ...token };
        });
        info.channels = [...model.channels];
        info.modes = [...model.modes];
        info.unreferencedRules = [...model.unreferencedRules];

        if (model.vocabulary) {
            const vocabularyInfo: IVocabularyInfo = {
                literalNames: [...model.vocabulary.literalNames],
                symbolicNames: [...model.vocabulary.symbolicNames],
                maxTokenType: model.vocabulary.maxTokenType,
            };
            info.vocabulary = vocabularyInfo;
        }

        for (const action of model.actions) {
            const actionInfo: ISymbolInfo = {
                kind: action.kind,
                name: action.name,
                uri,
            };
            if (action.definition) {
                actionInfo.definition = action.definition;
            }

            if (action.description !== undefined) {
                actionInfo.description = action.description;
            }

            info.actions.push(actionInfo);
        }

        return info;
    }

    private symbolIndexFor(uri: string, token?: ICancellationToken): GrammarSymbolIndex | undefined {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            return undefined;
        }

        const entry = this.modelEntryFor(uri, token);
        const baseDir = this.baseDirFor(uri);
        const targetPath = this.platform.resolve(baseDir, this.pathFor(uri));
        const models = new Map<string, IGrammarModel>();
        for (const [fileName, model] of entry?.result?.models ?? []) {
            models.set(this.platform.resolve(baseDir, fileName), model);
        }

        const indexes = new Map<string, GrammarSymbolIndex>();
        const createIndex = (filePath: string, indexUri: string, source?: string):
            GrammarSymbolIndex | undefined => {
            const resolved = this.platform.resolve(filePath);
            const existing = indexes.get(resolved);
            if (existing) {
                return existing;
            }

            const sourceText = source ?? this.documentText(indexUri) ?? this.readFile(resolved);
            if (sourceText === undefined) {
                return undefined;
            }

            const index = new GrammarSymbolIndex(indexUri, resolved, sourceText, this.platform);
            indexes.set(resolved, index);

            return index;
        };

        const root = createIndex(targetPath, uri, text);
        if (!root) {
            return undefined;
        }

        const pending = [targetPath];
        const visited = new Set<string>();
        while (pending.length > 0) {
            this.throwIfCancelled(token);
            const current = pending.pop();
            if (current === undefined || visited.has(current)) {
                continue;
            }

            visited.add(current);
            const model = models.get(current);
            const currentIndex = indexes.get(current);
            if (!model || !currentIndex) {
                continue;
            }

            for (const dependency of model.dependencyFiles) {
                const dependencyPath = this.platform.resolve(baseDir, dependency);
                const dependencyIndex = createIndex(dependencyPath, this.uriFor(dependencyPath, baseDir));
                if (!dependencyIndex) {
                    continue;
                }

                currentIndex.addDependency(dependencyIndex);
                pending.push(dependencyPath);
            }
        }

        return root;
    }

    private mapInterpreterData(data: IInterpreterDataModel): IInterpreterDataSnapshot {
        return {
            literalNames: data.data.vocabulary.getLiteralNames(),
            symbolicNames: data.data.vocabulary.getSymbolicNames(),
            ruleNames: [...data.data.ruleNames],
            channels: [...data.data.channels],
            modes: [...data.data.modes],
            serializedATN: [...data.data.serializedATN],
            predicates: [...data.predicates],
        };
    }

    private interpreterSnapshots(model: IGrammarModel): {
        lexer?: IInterpreterDataSnapshot;
        parser?: IInterpreterDataSnapshot;
    } {
        const result: { lexer?: IInterpreterDataSnapshot; parser?: IInterpreterDataSnapshot; } = {};
        if (model.lexer) {
            result.lexer = this.mapInterpreterData(model.lexer);
        }

        if (model.parser) {
            result.parser = this.mapInterpreterData(model.parser);
        }

        return result;
    }

    private ensureLoaded(uri: string): string | undefined {
        const filePath = this.pathFor(uri);
        if (this.documentStore.has(uri) || this.platform.existsSync(filePath)) {
            return filePath;
        }

        return undefined;
    }

    private readFile(filePath: string): string | undefined {
        try {
            return this.platform.readFileSync(filePath);
        } catch {
            return undefined;
        }
    }

    private documentText(uri: string): string | undefined {
        return this.documentStore.get(uri)?.text ?? this.readFile(this.pathFor(uri));
    }

    private createRefactoringFileLoader(): IRefactoringFileLoader {
        return {
            read: (uri) => {
                return this.documentText(uri);
            },
            exists: (uri) => {
                return this.documentStore.has(uri) || this.platform.existsSync(this.pathFor(uri));
            },
            resolveGrammar: (importerUri, reference, isPath) => {
                return this.resolveGrammarFile(importerUri, reference, isPath);
            },
        };
    }

    private resolveGrammarFile(importerUri: string, reference: string, isPath: boolean,
        includeTokens = false): string | undefined {
        const importerPath = this.pathFor(importerUri);
        const importerDirectory = this.platform.dirname(importerPath);
        const libDirectory = this.importDirectoryFor(this.baseDirFor(importerUri));
        const candidates: string[] = [];
        if (isPath) {
            candidates.push(this.platform.isAbsolute(reference)
                ? reference
                : this.platform.resolve(importerDirectory, reference));
        } else {
            const directories = importerDirectory === libDirectory
                ? [importerDirectory]
                : [importerDirectory, libDirectory];
            for (const directory of directories) {
                candidates.push(
                    this.platform.resolve(directory, `${reference}.g4`),
                    this.platform.resolve(directory, `${reference}.g`),
                );
                if (includeTokens) {
                    candidates.push(this.platform.resolve(directory, `${reference}.tokens`));
                }
            }
        }

        for (const candidate of candidates) {
            const uri = this.platform.filePathToUri(candidate);
            if (this.documentStore.has(uri) || this.platform.existsSync(candidate)) {
                return uri;
            }
        }

        return undefined;
    }

    private hasExternalDependents(uri: string, token?: ICancellationToken): boolean {
        const filePath = this.platform.resolve(this.pathFor(uri));
        let dependents = this.dependentAnalyses.get(filePath);
        if (!dependents) {
            const cached = this.modelScheduler.get(uri) ?? this.diagnosticsScheduler.get(uri);
            if (!cached) {
                this.modelEntryFor(uri, token);
            }

            dependents = this.dependentAnalyses.get(filePath);
        }

        if (!dependents) {
            return false;
        }

        for (const dependent of dependents) {
            if (dependent !== uri) {
                return true;
            }
        }

        return false;
    }

    private baseDirFor(uri: string): string {
        if (!uri.startsWith("file:")) {
            return this.baseDir;
        }

        try {
            return this.baseDirForPath(this.platform.uriToFilePath(uri));
        } catch {
            return this.baseDir;
        }
    }

    private baseDirForPath(filePath: string): string {
        const resolved = this.platform.resolve(filePath);
        let best: string | undefined;
        for (const folder of this.workspaceFolders) {
            if (resolved === folder || resolved.startsWith(`${folder}${this.platform.pathSeparator}`)) {
                if (!best || folder.length > best.length) {
                    best = folder;
                }
            }
        }

        return best ?? this.baseDir;
    }

    private importDirectoryFor(baseDir: string): string {
        return this.importDir.length > 0 ? this.platform.resolve(baseDir, this.importDir) : baseDir;
    }

    private pathFor(uri: string): string {
        if (uri.startsWith("file:")) {
            return this.platform.uriToFilePath(uri);
        }

        return this.platform.resolve(this.baseDirFor(uri), uri);
    }

    private uriFor(fileName: string, baseDir = this.baseDir): string {
        return this.platform.filePathToUri(this.platform.resolve(baseDir, fileName));
    }

    private throwIfCancelled(token?: ICancellationToken): void {
        if (token?.isCancellationRequested) {
            throw new Error("Request cancelled");
        }
    }

    private emptyDiagram(): IRRDDiagramNode {
        return {
            kind: "diagram",
            complex: true,
            item: { kind: "comment", text: "<empty alt>", cls: "rrd-warning" },
        };
    }

    private createSentenceIterable(sentences: string[]): AsyncIterable<string> {
        return {
            [Symbol.asyncIterator]: (): AsyncIterator<string> => {
                let index = 0;

                return {
                    next: (): Promise<IteratorResult<string>> => {
                        if (index < sentences.length) {
                            const value = sentences[index++];

                            return Promise.resolve({ value, done: false });
                        }

                        return Promise.resolve({ value: undefined, done: true });
                    },
                };
            },
        };
    }
}
