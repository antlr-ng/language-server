/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { GrammarFormatter } from "antlr-format";

import { AnalysisInterpreter } from "./analysis/AnalysisInterpreter.js";
import {
    AntlrNgAnalyzer, type IGrammarAnalysis, type IGrammarDiagnosticsAnalysis,
} from "./analysis/AntlrNgAnalyzer.js";
import { SentenceGenerator } from "./analysis/SentenceGenerator.js";
import {
    AnalysisScheduler, type IAnalysisEntry, type IAnalysisJob, type IAnalysisOutcome,
} from "./analysis/AnalysisScheduler.js";
import type { IGrammarModel, IInterpreterDataModel } from "./analysis/GrammarModel.js";
import type { IAntlrLanguageService } from "./api/IAntlrLanguageService.js";
import {
    AnalysisState, CodeActionType, DiagnosticSeverity, FileChangeType, GrammarType, IAnalysisChangedEvent,
    IAnalysisSnapshot, IAntlrSettings, ICancellationToken, ICodeAction, ICodeActionContext, ICompletionItem,
    IDefinition, IDiagnostic, IDiagnosticsChangedEvent, IDocumentLink, IEvent, IFileEvent, IFoldingRange,
    IFormattingOptions, IGrammarConversionOptions, IGrammarConversionResult, IGrammarInfo, IImprovement,
    IInitializeParams, IInterpreterDataSnapshot, ILeftRecursionPredicate, ILexTestResult, ILocation,
    IParseTestResult, IPosition, IPrecedenceTable, IRefactoringRequest, IRefactoringResult,
    IRailroadDiagramOptions, IRailroadDiagramResult, IRange, IRuleAtPosition, IRRDDiagramNode,
    ISelectionRange, ISentenceGenerationOptions, ISymbolInfo, ITextDocumentContentChange,
    ITextDocumentIdentifier, ITextDocumentItem, ITextEdit, IVersionedTextDocumentIdentifier, IVocabularyInfo,
    IWorkspaceEdit, SymbolKind,
} from "./api/types.js";
import { LegacyAntlrConverter } from "./conversion/LegacyAntlrConverter.js";
import type {
    IBackendDefinition, IBackendRange, IBackendSymbolInfo, IGrammarBackend,
} from "./local/GrammarBackend.js";
import { GrammarRefactorer, type IRefactoringOptions } from "./refactoring/GrammarRefactorer.js";
import type { IRefactoringFileLoader } from "./refactoring/RefactoringTypes.js";
import { GrammarSyntaxFeatures } from "./syntax/GrammarSyntaxFeatures.js";
import { EventEmitter } from "./workspace/EventEmitter.js";
import { DocumentStore } from "./workspace/DocumentStore.js";
import { positionAt, rangeOffset } from "./workspace/ls-utilities.js";

/**
 * Grammar language service implementation. Grammar analysis runs in process with antlr-ng; features that still use
 * the legacy syntax index delegate to an injected grammar backend.
 *
 * Positions are converted between the backend's 1-based rows / 0-based columns and the 0-based LSP positions
 * used by the API.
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
    private readonly diagnosticsEmitter = new EventEmitter<IDiagnosticsChangedEvent>();
    private readonly analysisEmitter = new EventEmitter<IAnalysisChangedEvent>();
    private readonly autoLoadedPaths = new Set<string>();
    private readonly analyzer = new AntlrNgAnalyzer();
    private readonly diagnosticsScheduler = new AnalysisScheduler<IGrammarDiagnosticsAnalysis>(
        (job, token) => {
            return this.runDiagnosticsAnalysis(job, token);
        },
        (entry) => {
            this.handleDiagnosticsResult(entry);
        },
        AnalysisScheduler.diagnosticsDebounce,
    );
    private readonly modelScheduler = new AnalysisScheduler<IGrammarAnalysis>(
        (job, token) => {
            return this.runModelAnalysis(job, token);
        },
        (entry) => {
            this.handleModelResult(entry);
        },
    );
    private readonly affectedAnalysisFiles = new Map<string, Set<string>>();
    private readonly dependenciesByDocument = new Map<string, Set<string>>();
    private readonly dependentAnalyses = new Map<string, Set<string>>();

    private readonly grammarBackend: IGrammarBackend | undefined;
    private workspaceFolders: string[] = [];
    private baseDir: string;
    private importDir = "";
    private diagnosticsDebounce = AnalysisScheduler.diagnosticsDebounce;
    private modelDebounce = AnalysisScheduler.defaultDebounce;
    private disposed = false;

    public constructor(grammarBackend?: IGrammarBackend) {
        this.baseDir = process.cwd();
        this.grammarBackend = grammarBackend;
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

    public get onDidChangeDiagnostics(): IEvent<IDiagnosticsChangedEvent> {
        return this.diagnosticsEmitter.event;
    }

    public get onDidChangeAnalysis(): IEvent<IAnalysisChangedEvent> {
        return this.analysisEmitter.event;
    }

    public initialize(params: IInitializeParams): Promise<void> {
        this.workspaceFolders = [];
        for (const folder of params.workspaceFolders ?? []) {
            if (!folder.uri.startsWith("file:")) {
                continue;
            }

            try {
                this.workspaceFolders.push(path.resolve(fileURLToPath(folder.uri)));
            } catch {
                // Ignore invalid folder URIs.
            }
        }

        const options = params.initializationOptions;
        this.baseDir = process.cwd();
        if (options?.baseDir) {
            this.baseDir = path.resolve(options.baseDir);
        } else if (this.workspaceFolders.length > 0) {
            this.baseDir = this.workspaceFolders[0];
        }

        if (options?.importDir !== undefined) {
            this.importDir = options.importDir;
        }

        this.grammarBackend?.initialize(this.baseDir, this.importDir);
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
            this.grammarBackend?.setImportDir(this.importDir);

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
            for (const document of this.documentStore.all()) {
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

        for (const document of this.documentStore.all()) {
            this.grammarBackend?.releaseGrammar(this.pathFor(document.uri));
        }
        for (const filePath of this.autoLoadedPaths) {
            this.grammarBackend?.releaseGrammar(filePath);
        }
        this.autoLoadedPaths.clear();
        this.documentStore.clear();

        this.diagnosticsEmitter.dispose();
        this.analysisEmitter.dispose();
    }

    public didOpen(document: ITextDocumentItem): void {
        this.documentStore.open(document);
        const filePath = this.pathFor(document.uri);
        this.grammarBackend?.loadGrammar(filePath, document.text);
        this.analyzeNow(document.uri, document.version, filePath);
        this.invalidateDependents(filePath, document.uri);
    }

    public didChange(document: IVersionedTextDocumentIdentifier,
        changes: ITextDocumentContentChange[]): void {
        const updated = this.documentStore.change(document, changes);
        const filePath = this.pathFor(document.uri);
        this.grammarBackend?.setText(filePath, updated.text);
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
        this.grammarBackend?.releaseGrammar(filePath);

        if (this.autoLoadedPaths.delete(filePath)) {
            this.grammarBackend?.releaseGrammar(filePath);
        }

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
            const backend = this.grammarBackend;
            const filePath = this.ensureLoaded(uri);
            if (!backend || !filePath) {
                this.throwIfCancelled(token);

                return Promise.resolve([]);
            }

            const baseDir = this.baseDirFor(uri);
            const dependencies = backend.getDependencies(filePath).map((dependency) => {
                return this.uriFor(dependency, baseDir);
            });
            this.throwIfCancelled(token);

            return Promise.resolve(dependencies);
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
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const symbols = this.backend.listTopLevelSymbols(filePath, false).map((symbol) => {
            return this.mapSymbol(symbol);
        });
        this.throwIfCancelled(token);

        return Promise.resolve(symbols);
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
        for (const document of this.documentStore.all()) {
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

        for (const entry of this.modelScheduler.values()) {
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
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }

        const info = this.backend.infoForSymbol(filePath, symbolName);
        this.throwIfCancelled(token);

        return Promise.resolve(info ? this.mapSymbol(info) : undefined);
    }

    public getSymbolAtPosition(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<ISymbolInfo | undefined> {
        this.throwIfCancelled(token);
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }

        const info = this.backend.symbolInfoAtPosition(filePath, position.character, position.line + 1, true);
        this.throwIfCancelled(token);

        return Promise.resolve(info ? this.mapSymbol(info) : undefined);
    }

    public getEnclosingSymbol(uri: string, position: IPosition, ruleScope: boolean,
        token?: ICancellationToken): Promise<ISymbolInfo | undefined> {
        this.throwIfCancelled(token);
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }

        const info = this.backend.enclosingSymbolAtPosition(filePath, position.character, position.line + 1,
            ruleScope);
        this.throwIfCancelled(token);

        return Promise.resolve(info ? this.mapSymbol(info) : undefined);
    }

    public getDefinition(uri: string, position: IPosition,
        token?: ICancellationToken): Promise<ILocation | undefined> {
        this.throwIfCancelled(token);
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }

        const info = this.backend.symbolInfoAtPosition(filePath, position.character, position.line + 1, true);
        if (!info?.definition) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }
        this.throwIfCancelled(token);

        return Promise.resolve({
            uri: this.uriFor(info.source),
            range: this.mapRange(info.definition.range),
        });
    }

    public getReferences(uri: string, position: IPosition, token?: ICancellationToken): Promise<ILocation[]> {
        this.throwIfCancelled(token);
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const info = this.backend.symbolInfoAtPosition(filePath, position.character, position.line + 1, false);
        if (!info) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const occurrences = this.backend.getSymbolOccurrences(filePath, info.name);
        const result: ILocation[] = [];
        for (const occurrence of occurrences) {
            this.throwIfCancelled(token);
            if (!occurrence.definition) {
                continue;
            }

            const range = this.mapRange(occurrence.definition.range);
            result.push({
                uri: this.uriFor(occurrence.source),
                range: {
                    start: range.start,
                    end: { line: range.start.line, character: range.start.character + info.name.length },
                },
            });
        }
        this.throwIfCancelled(token);

        return Promise.resolve(result);
    }

    public getSymbolOccurrences(uri: string, symbolName: string,
        token?: ICancellationToken): Promise<ISymbolInfo[]> {
        this.throwIfCancelled(token);
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const occurrences = this.backend.getSymbolOccurrences(filePath, symbolName).map((symbol) => {
            return this.mapSymbol(symbol);
        });
        this.throwIfCancelled(token);

        return Promise.resolve(occurrences);
    }

    public getReferenceCount(uri: string, symbolName: string, token?: ICancellationToken): Promise<number> {
        this.throwIfCancelled(token);
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve(0);
        }

        const count = this.backend.countReferences(filePath, symbolName);
        this.throwIfCancelled(token);

        return Promise.resolve(count);
    }

    public getCompletion(uri: string, position: IPosition, token?: ICancellationToken): Promise<ICompletionItem[]> {
        this.throwIfCancelled(token);
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        return this.backend.getCodeCompletionCandidates(filePath, position.character, position.line + 1)
            .then((candidates) => {
                this.throwIfCancelled(token);

                return candidates.map((candidate) => {
                    const item: ICompletionItem = {
                        label: candidate.name,
                        kind: candidate.kind,
                    };
                    if (candidate.description !== undefined) {
                        item.description = candidate.description;
                    }

                    return item;
                });
            });
    }

    public getRenameEdits(uri: string, position: IPosition, newName: string,
        token?: ICancellationToken): Promise<IWorkspaceEdit | undefined> {
        this.throwIfCancelled(token);
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }

        const info = this.backend.symbolInfoAtPosition(filePath, position.character, position.line + 1, false);
        if (!info) {
            this.throwIfCancelled(token);

            return Promise.resolve(undefined);
        }

        const changes: Record<string, ITextEdit[]> = {};
        const occurrences = this.backend.getSymbolOccurrences(filePath, info.name);
        for (const occurrence of occurrences) {
            this.throwIfCancelled(token);
            if (!occurrence.definition) {
                continue;
            }

            const range = this.mapRange(occurrence.definition.range);
            const occurrenceUri = this.uriFor(occurrence.source);
            changes[occurrenceUri] ??= [];
            changes[occurrenceUri].push({
                range: {
                    start: range.start,
                    end: { line: range.start.line, character: range.start.character + info.name.length },
                },
                newText: newName,
            });
        }
        this.throwIfCancelled(token);

        return Promise.resolve({ changes });
    }

    public getCodeActions(uri: string, range: IRange, context?: ICodeActionContext,
        token?: ICancellationToken): Promise<ICodeAction[]> {
        this.throwIfCancelled(token);
        const text = this.documentText(uri);
        if (text === undefined) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const options: IRefactoringOptions = {};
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

        const grammarName = conversion.grammarName ?? path.basename(this.pathFor(uri), path.extname(this.pathFor(uri)));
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
                fileName: path.basename(filePath),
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

        const improvements = GrammarRefactorer.getImprovements(uri, text);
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

        const table = GrammarRefactorer.getPrecedenceTable(uri, text, position);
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

        const [startOffset, stopOffset] = range ? rangeOffset(text, range) : [0, text.length];
        const formatter = new GrammarFormatter(text);
        const [newText, newStart, newStop] = formatter.formatGrammar(options, startOffset, stopOffset);
        if (newStart < 0 || newStop < 0) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }
        this.throwIfCancelled(token);

        return Promise.resolve([{
            range: {
                start: positionAt(text, newStart),
                end: positionAt(text, Math.min(newStop + 1, text.length)),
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
        const filePath = this.ensureLoaded(uri);
        if (!filePath) {
            this.throwIfCancelled(token);

            return Promise.resolve({ diagram: this.emptyDiagram(), wrapped: false });
        }

        const strip = new RegExp(options.stripNamePart ?? "");
        const wrapAfter = options.wrapAfter ?? 0;
        const [diagram, wrapped] = this.backend.getRRDScript(filePath, rule, strip, wrapAfter);
        this.throwIfCancelled(token);

        return Promise.resolve({ diagram, wrapped });
    }

    public getActions(uri: string, type?: CodeActionType, token?: ICancellationToken): Promise<ISymbolInfo[]> {
        this.throwIfCancelled(token);
        const entry = this.modelEntryFor(uri, token);
        const model = this.modelFor(entry, uri);
        if (!model) {
            this.throwIfCancelled(token);

            return Promise.resolve([]);
        }

        const types = type === undefined ? GrammarLanguageService.allActionTypes : [type];
        const kinds = new Set(types.map((actionType) => {
            return GrammarLanguageService.actionSymbolKind(actionType);
        }));

        const result = model.actions.filter((action) => {
            return kinds.has(action.kind);
        }).map((action) => {
            const info: ISymbolInfo = {
                kind: action.kind,
                name: action.name,
                uri: this.uriFor(model.fileName),
            };
            if (action.description !== undefined) {
                info.description = action.description;
            }
            if (action.definition !== undefined) {
                info.definition = action.definition;
            }

            return info;
        });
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
        const [tokenNames, error] = AnalysisInterpreter.lexTestInput(snapshots.lexer, input, actionFile);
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
            actionFile);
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
        const sentences = AnalysisInterpreter.generateSentences(snapshots.lexer, snapshots.parser, rule, options);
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

    private runDiagnosticsAnalysis(job: IAnalysisJob,
        token: ICancellationToken): IAnalysisOutcome<IGrammarDiagnosticsAnalysis> {
        this.throwIfCancelled(token);
        const baseDir = this.baseDirFor(job.uri);
        const backend = this.grammarBackend;
        if (backend?.hasGrammar(job.fileName)) {
            backend.reparse(job.fileName);
        }
        this.throwIfCancelled(token);

        const grammarFiles: string[] = [];
        const seenFiles = new Set<string>();
        const addFile = (fileName: string): void => {
            const resolved = path.resolve(baseDir, fileName);
            if (!seenFiles.has(resolved)) {
                seenFiles.add(resolved);
                grammarFiles.push(resolved);
            }
        };

        addFile(job.fileName);
        if (backend?.hasGrammar(job.fileName)) {
            for (const dependency of backend.getDependencies(job.fileName)) {
                addFile(dependency);
            }
        }

        const sourceOverrides = new Map<string, string>();
        for (const document of this.documentStore.all()) {
            sourceOverrides.set(path.resolve(this.baseDirFor(document.uri), this.pathFor(document.uri)),
                document.text);
        }

        const libDir = this.importDirectoryFor(baseDir);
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
        const target = path.resolve(baseDir, entry.fileName);
        const model = entry.result?.models?.get(target);
        const backend = this.grammarBackend;
        let dependencies: string[];
        if (model) {
            dependencies = model.dependencyFiles;
        } else if (backend?.hasGrammar(entry.fileName)) {
            dependencies = backend.getDependencies(entry.fileName);
        } else {
            dependencies = [];
        }

        for (const dependency of dependencies) {
            const normalized = path.resolve(baseDir, dependency);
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
        const pending = [path.resolve(fileName)];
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
                pending.push(path.resolve(this.pathFor(uri)));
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
                filePath = path.resolve(fileURLToPath(event.uri));
            } catch {
                continue;
            }
            hasChangedFile = true;

            const openUri = this.openDocumentUriForPath(filePath);
            if (openUri) {
                affectedOpenUris.add(openUri);
            } else {
                this.dropCachedAnalysis(event.uri);
                this.dropCachedAnalysis(pathToFileURL(filePath).toString());
                if (this.autoLoadedPaths.delete(filePath)) {
                    this.grammarBackend?.releaseGrammar(filePath);
                }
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
            for (const document of this.documentStore.all()) {
                const documentBaseDir = this.baseDirFor(document.uri);
                const inImportDirectory = this.importDir.length > 0
                    && path.resolve(filePath).startsWith(`${this.importDirectoryFor(documentBaseDir)}${path.sep}`);
                if ((broadInvalidation && documentBaseDir === fileBaseDir) || inImportDirectory) {
                    affectedOpenUris.add(document.uri);
                }
            }
        }

        if (!hasChangedFile || affectedOpenUris.size === 0) {
            return;
        }

        this.reloadBackendGrammars(affectedOpenUris);
        for (const uri of affectedOpenUris) {
            this.reanalyzeDocument(uri, true);
        }
    }

    private openDocumentUriForPath(filePath: string): string | undefined {
        const normalized = path.normalize(filePath);
        for (const document of this.documentStore.all()) {
            if (path.normalize(this.pathFor(document.uri)) === normalized) {
                return document.uri;
            }
        }

        return undefined;
    }

    private reloadBackendGrammars(affectedUris: Set<string>): void {
        const backend = this.grammarBackend;
        if (!backend) {
            return;
        }

        const openUris = [...affectedUris].filter((uri) => {
            return this.documentStore.has(uri);
        });
        for (const uri of openUris) {
            const filePath = this.pathFor(uri);
            if (this.autoLoadedPaths.delete(filePath) && backend.hasGrammar(filePath)) {
                backend.releaseGrammar(filePath);
            }
        }
        for (const uri of openUris) {
            const filePath = this.pathFor(uri);
            if (backend.hasGrammar(filePath)) {
                backend.releaseGrammar(filePath);
            }
        }
        for (const uri of openUris) {
            const document = this.documentStore.get(uri);
            const filePath = this.pathFor(uri);
            if (!document) {
                continue;
            }

            if (backend.hasGrammar(filePath)) {
                backend.setText(filePath, document.text);
            } else {
                backend.loadGrammar(filePath, document.text);
            }
        }
    }

    private modelFor(entry: IAnalysisEntry<IGrammarAnalysis> | undefined, uri: string): IGrammarModel | undefined {
        if (!entry?.result) {
            return undefined;
        }

        return entry.result.models.get(path.resolve(this.baseDirFor(uri), this.pathFor(uri)));
    }

    private buildGrammarInfo(uri: string, model?: IGrammarModel): IGrammarInfo {
        const filePath = this.pathFor(uri);
        const name = path.basename(filePath, path.extname(filePath));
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

    private get backend(): IGrammarBackend {
        if (!this.grammarBackend) {
            throw new Error("The local grammar backend is not available.");
        }

        return this.grammarBackend;
    }

    private mapSymbol(info: IBackendSymbolInfo): ISymbolInfo {
        const result: ISymbolInfo = {
            kind: info.kind,
            name: info.name,
            uri: this.uriFor(info.source),
        };

        if (info.definition) {
            result.definition = this.mapDefinition(info.definition);
        }

        if (info.description !== undefined) {
            result.description = info.description;
        }

        return result;
    }

    private mapDefinition(definition: IBackendDefinition): IDefinition {
        const range = this.mapRange(definition.range);

        // The backend reports the position of the last character, while the service API uses exclusive end
        // positions.
        range.end = { line: range.end.line, character: range.end.character + 1 };

        return {
            text: definition.text,
            range,
        };
    }

    private mapRange(range: IBackendRange): IRange {
        return {
            start: this.mapPosition(range.start),
            end: this.mapPosition(range.end),
        };
    }

    private mapPosition(position: { row: number; column: number; }): IPosition {
        return {
            line: Math.max(position.row - 1, 0),
            character: position.column,
        };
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
        if (this.grammarBackend?.hasGrammar(filePath)) {
            return filePath;
        }

        const text = this.documentStore.get(uri)?.text ?? this.readFile(filePath);
        if (text === undefined) {
            return undefined;
        }

        if (this.grammarBackend) {
            this.grammarBackend.loadGrammar(filePath, text);
            this.autoLoadedPaths.add(filePath);
        }

        return filePath;
    }

    private readFile(filePath: string): string | undefined {
        try {
            return fs.readFileSync(filePath, "utf8");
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
                return this.documentStore.has(uri) || fs.existsSync(this.pathFor(uri));
            },
            resolveGrammar: (importerUri, reference, isPath) => {
                return this.resolveGrammarFile(importerUri, reference, isPath);
            },
        };
    }

    private resolveGrammarFile(importerUri: string, reference: string, isPath: boolean,
        includeTokens = false): string | undefined {
        const importerPath = this.pathFor(importerUri);
        const importerDirectory = path.dirname(importerPath);
        const libDirectory = this.importDirectoryFor(this.baseDirFor(importerUri));
        const candidates: string[] = [];
        if (isPath) {
            candidates.push(path.isAbsolute(reference) ? reference : path.resolve(importerDirectory, reference));
        } else {
            const directories = importerDirectory === libDirectory
                ? [importerDirectory]
                : [importerDirectory, libDirectory];
            for (const directory of directories) {
                candidates.push(
                    path.resolve(directory, `${reference}.g4`),
                    path.resolve(directory, `${reference}.g`),
                );
                if (includeTokens) {
                    candidates.push(path.resolve(directory, `${reference}.tokens`));
                }
            }
        }

        for (const candidate of candidates) {
            const uri = pathToFileURL(candidate).toString();
            if (this.documentStore.has(uri) || fs.existsSync(candidate)) {
                return uri;
            }
        }

        return undefined;
    }

    private hasExternalDependents(uri: string, token?: ICancellationToken): boolean {
        const filePath = path.resolve(this.pathFor(uri));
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
            return this.baseDirForPath(fileURLToPath(uri));
        } catch {
            return this.baseDir;
        }
    }

    private baseDirForPath(filePath: string): string {
        const resolved = path.resolve(filePath);
        let best: string | undefined;
        for (const folder of this.workspaceFolders) {
            if (resolved === folder || resolved.startsWith(`${folder}${path.sep}`)) {
                if (!best || folder.length > best.length) {
                    best = folder;
                }
            }
        }

        return best ?? this.baseDir;
    }

    private importDirectoryFor(baseDir: string): string {
        return this.importDir.length > 0 ? path.resolve(baseDir, this.importDir) : baseDir;
    }

    private pathFor(uri: string): string {
        if (uri.startsWith("file:")) {
            return fileURLToPath(uri);
        }

        return path.resolve(this.baseDirFor(uri), uri);
    }

    private uriFor(fileName: string, baseDir = this.baseDir): string {
        return pathToFileURL(path.resolve(baseDir, fileName)).toString();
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
