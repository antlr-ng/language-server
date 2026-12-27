/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import type { Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { IAntlrLanguageService } from "../api/IAntlrLanguageService.js";
import { CodeActionType, SymbolKind } from "../api/enums.js";
import {
    DiagnosticSeverity, FileChangeType, type ICancellationToken, type ICodeAction, type ICodeActionContext,
    type ICombineGrammarRequest, type ICompletionItem, type IDiagnostic, type IDiagnosticsChangedEvent,
    type IExtractRuleRequest, type IExtractRulesToGrammarRequest, type IFileEvent, type IFormattingOptions,
    type IGrammarConversionOptions, type IGrammarConversionResult, type IInitializationOptions,
    type IInitializeParams, type IInlineRuleRequest, type ILeftRecursionConversionRequest, type ILeftRecursionPredicate,
    type ILexTestResult, type IParseTestResult, type IPosition, type IPrecedenceOperator, type IPrecedenceTable,
    type IPrecedenceTableRequest, type IRailroadDiagramOptions, type IRailroadDiagramResult,
    type IRange, type IRefactoringRequest, type IRuleAtPosition, type IRuleMappings, type ISelectionRange,
    type ISentenceGenerationOptions, type ISplitGrammarRequest, type ISymbolInfo, type ITextDocumentContentChange,
    type IWorkspaceEdit, type IWorkspaceFolder,
} from "../api/types.js";
import { LspConnection } from "./LspConnection.js";
import { LspError } from "./LspError.js";
import {
    LspCompletionItemKind, LspMessageType, LspSymbolKind, LspTextDocumentSyncKind, type ILspMessageConnection,
    type LspCodeAction, type LspCompletionItem, type LspDiagnostic, type LspDocumentChange,
    type LspDocumentDiagnosticReport, type LspDocumentLink, type LspDocumentSymbol, type LspFoldingRange,
    type LspHover, type LspImprovement, type LspInitializeResult, type LspLocation, type LspLogMessageParams,
    type LspNotificationHandler, type LspPublishDiagnosticsParams, type LspRefactoringResult,
    type LspRegisterCapabilityParams, type LspRequestHandler, type LspSelectionRange, type LspTextEdit,
    type LspTraceValue, type LspWorkspaceEdit, type LspWorkspaceSymbol,
} from "./LspTypes.js";

type ServerState = "uninitialized" | "initialized" | "shutdown";

/**
 * Mapping between LSP requests/notifications and the transport-neutral language service API.
 *
 * Standard LSP requests cover document synchronization, symbols, navigation, completion, rename, formatting, hover
 * and diagnostics. ANTLR-specific features are exposed through `antlr/*` requests; analysis changes are published as
 * an `antlr/analysisChanged` notification.
 */
export class AntlrLanguageServer {
    private readonly disposables: Array<{ dispose(): void; }> = [];
    private disposed = false;
    private state: ServerState = "uninitialized";
    private traceLevel: LspTraceValue = "off";
    private watcherBaseUris: string[] = [];
    private dynamicWatcherRegistration = false;

    public constructor(private readonly service: IAntlrLanguageService,
        private readonly connection: ILspMessageConnection, private readonly onExit?: (code: number) => void) {
        this.registerStandardHandlers();
        this.registerCustomHandlers();

        this.disposables.push(service.onDidChangeDiagnostics((event) => {
            this.publishDiagnostics(event);
        }));
        this.disposables.push(service.onDidChangeAnalysis((event) => {
            this.sendNotification("antlr/analysisChanged", event);
        }));
    }

    /**
     * Convenience helper for starting a language server process or in-process test connection over Node streams.
     *
     * @param service The language service instance backing the server.
     * @param input The readable stream carrying LSP messages.
     * @param output The writable stream for LSP responses and notifications.
     * @param onExit Optional callback invoked with the LSP exit code after the server was disposed by an `exit`
     *               notification.
     *
     * @returns The initialized adapter; its connection starts listening immediately.
     */
    public static connect(service: IAntlrLanguageService, input: Readable, output: Writable,
        onExit?: (code: number) => void): AntlrLanguageServer {
        let report: (error: unknown) => void = (error: unknown) => {
            console.error(error);
        };
        const connection = new LspConnection(input, output, (error: unknown) => {
            report(error);
        });
        const server = new AntlrLanguageServer(service, connection, onExit);
        report = (error: unknown) => {
            server.reportError(error);
        };
        connection.listen();

        return server;
    }

    private static record(value: unknown, context: string): Record<string, unknown> {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
            throw new LspError(-32602, `Invalid params for ${context}.`);
        }

        return value as Record<string, unknown>;
    }

    private static requiredField(record: Record<string, unknown>, field: string, context: string): unknown {
        const value = record[field];
        if (value === undefined || value === null) {
            throw new LspError(-32602, `Missing parameter "${field}" for ${context}.`);
        }

        return value;
    }

    private static requiredString(value: unknown, context: string): string {
        if (typeof value !== "string") {
            throw new LspError(-32602, `Parameter for ${context} must be a string.`);
        }

        return value;
    }

    private static optionalString(value: unknown, context: string): string | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }

        return AntlrLanguageServer.requiredString(value, context);
    }

    private static requiredNumber(value: unknown, context: string): number {
        if (typeof value !== "number" || Number.isNaN(value)) {
            throw new LspError(-32602, `Parameter for ${context} must be a number.`);
        }

        return value;
    }

    private static optionalNumber(value: unknown, context: string): number | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }

        return AntlrLanguageServer.requiredNumber(value, context);
    }

    private static requiredBoolean(value: unknown, context: string): boolean {
        if (typeof value !== "boolean") {
            throw new LspError(-32602, `Parameter for ${context} must be a boolean.`);
        }

        return value;
    }

    private static optionalBoolean(value: unknown, context: string): boolean | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }

        return AntlrLanguageServer.requiredBoolean(value, context);
    }

    private static array(value: unknown, context: string): unknown[] {
        if (!Array.isArray(value)) {
            throw new LspError(-32602, `Parameter for ${context} must be an array.`);
        }

        return value;
    }

    private static optionalRecord(value: unknown, context: string): Record<string, unknown> | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }

        return AntlrLanguageServer.record(value, context);
    }

    private static uriField(record: Record<string, unknown>, context: string): string {
        return AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "uri", context),
            context,
        );
    }

    private static workspaceFolders(value: unknown, context: string): IWorkspaceFolder[] {
        if (value === undefined || value === null) {
            return [];
        }

        return AntlrLanguageServer.array(value, context).map((entry) => {
            const record = AntlrLanguageServer.record(entry, context);

            return {
                uri: AntlrLanguageServer.uriField(record, context),
                name: AntlrLanguageServer.requiredString(
                    AntlrLanguageServer.requiredField(record, "name", context),
                    context,
                ),
            };
        });
    }

    private static fileChangeType(value: unknown, context: string): FileChangeType {
        switch (value) {
            case 1: {
                return FileChangeType.Created;
            }
            case 2: {
                return FileChangeType.Changed;
            }
            case 3: {
                return FileChangeType.Deleted;
            }
            default: {
                throw new LspError(-32602, `Parameter for ${context} must be a file change type.`);
            }
        }
    }

    private static documentUri(record: Record<string, unknown>, context: string): string {
        const document = AntlrLanguageServer.record(
            AntlrLanguageServer.requiredField(record, "textDocument", context),
            context,
        );

        return AntlrLanguageServer.uriField(document, context);
    }

    private static textDocumentPosition(record: Record<string, unknown>, context: string): {
        uri: string;
        position: IPosition;
    } {
        const uri = AntlrLanguageServer.documentUri(record, context);
        const position = AntlrLanguageServer.position(
            AntlrLanguageServer.requiredField(record, "position", context),
            context,
        );

        return { uri, position };
    }

    private static uriPosition(record: Record<string, unknown>, context: string): {
        uri: string;
        position: IPosition;
    } {
        const uri = AntlrLanguageServer.uriField(record, context);
        const position = AntlrLanguageServer.position(
            AntlrLanguageServer.requiredField(record, "position", context),
            context,
        );

        return { uri, position };
    }

    private static position(value: unknown, context: string): IPosition {
        const record = AntlrLanguageServer.record(value, context);

        return {
            line: AntlrLanguageServer.requiredNumber(
                AntlrLanguageServer.requiredField(record, "line", context),
                context,
            ),
            character: AntlrLanguageServer.requiredNumber(
                AntlrLanguageServer.requiredField(record, "character", context),
                context,
            ),
        };
    }

    private static range(value: unknown, context: string): IRange {
        const record = AntlrLanguageServer.record(value, context);

        return {
            start: AntlrLanguageServer.position(
                AntlrLanguageServer.requiredField(record, "start", context),
                context,
            ),
            end: AntlrLanguageServer.position(
                AntlrLanguageServer.requiredField(record, "end", context),
                context,
            ),
        };
    }

    private static formattingOptions(value: unknown, context: string): IFormattingOptions {
        const record = AntlrLanguageServer.record(value, context);
        const result: IFormattingOptions = {};
        for (const [key, entry] of Object.entries(record)) {
            if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
                result[key] = entry;
            }
        }

        const tabSize = record.tabSize;
        if (typeof tabSize === "number" && result.tabWidth === undefined) {
            result.tabWidth = tabSize;
        }

        const insertSpaces = record.insertSpaces;
        if (typeof insertSpaces === "boolean" && result.useTab === undefined) {
            result.useTab = !insertSpaces;
        }

        return result;
    }

    private static railroadOptions(value: unknown, context: string): IRailroadDiagramOptions {
        const record = AntlrLanguageServer.optionalRecord(value, context);
        const result: IRailroadDiagramOptions = {};
        if (!record) {
            return result;
        }

        const stripNamePart = AntlrLanguageServer.optionalString(record.stripNamePart, context);
        if (stripNamePart !== undefined) {
            result.stripNamePart = stripNamePart;
        }
        const wrapAfter = AntlrLanguageServer.optionalNumber(record.wrapAfter, context);
        if (wrapAfter !== undefined) {
            result.wrapAfter = wrapAfter;
        }

        return result;
    }

    private static ruleMappings(value: unknown, context: string): IRuleMappings | undefined {
        const record = AntlrLanguageServer.optionalRecord(value, context);
        if (!record) {
            return undefined;
        }

        const result: IRuleMappings = {};
        for (const [key, entry] of Object.entries(record)) {
            if (typeof entry === "string") {
                result[key] = entry;
            } else if (Array.isArray(entry)) {
                const values: string[] = [];
                for (const item of entry) {
                    if (typeof item !== "string") {
                        throw new LspError(-32602, `Invalid rule mapping for ${context}.`);
                    }
                    values.push(item);
                }
                result[key] = values;
            } else {
                throw new LspError(-32602, `Invalid rule mapping for ${context}.`);
            }
        }

        return result;
    }

    private static sentenceOptions(value: unknown, context: string): ISentenceGenerationOptions {
        const record = AntlrLanguageServer.optionalRecord(value, context);
        const result: ISentenceGenerationOptions = {};
        if (!record) {
            return result;
        }

        const count = AntlrLanguageServer.optionalNumber(record.count, context);
        if (count !== undefined) {
            result.count = count;
        }
        const convergenceFactor = AntlrLanguageServer.optionalNumber(record.convergenceFactor, context);
        if (convergenceFactor !== undefined) {
            result.convergenceFactor = convergenceFactor;
        }
        const minParserIterations = AntlrLanguageServer.optionalNumber(record.minParserIterations, context);
        if (minParserIterations !== undefined) {
            result.minParserIterations = minParserIterations;
        }
        const maxParserIterations = AntlrLanguageServer.optionalNumber(record.maxParserIterations, context);
        if (maxParserIterations !== undefined) {
            result.maxParserIterations = maxParserIterations;
        }
        const minLexerIterations = AntlrLanguageServer.optionalNumber(record.minLexerIterations, context);
        if (minLexerIterations !== undefined) {
            result.minLexerIterations = minLexerIterations;
        }
        const maxLexerIterations = AntlrLanguageServer.optionalNumber(record.maxLexerIterations, context);
        if (maxLexerIterations !== undefined) {
            result.maxLexerIterations = maxLexerIterations;
        }
        const maxRecursions = AntlrLanguageServer.optionalNumber(record.maxRecursions, context);
        if (maxRecursions !== undefined) {
            result.maxRecursions = maxRecursions;
        }
        const maxRecursionLabel = AntlrLanguageServer.optionalString(record.maxRecursionLabel, context);
        if (maxRecursionLabel !== undefined) {
            result.maxRecursionLabel = maxRecursionLabel;
        }
        const ruleMappings = AntlrLanguageServer.ruleMappings(record.ruleMappings, context);
        if (ruleMappings !== undefined) {
            result.ruleMappings = ruleMappings;
        }
        const actionFile = AntlrLanguageServer.optionalString(record.actionFile, context);
        if (actionFile !== undefined) {
            result.actionFile = actionFile;
        }

        return result;
    }

    private static codeActionType(value: unknown, context: string): CodeActionType | undefined {
        if (value === undefined || value === null) {
            return undefined;
        }
        if (typeof value !== "number") {
            throw new LspError(-32602, `Parameter for ${context} must be a code action type.`);
        }

        const actionTypes: Array<{ numeric: number; type: CodeActionType; }> = [
            { numeric: CodeActionType.GlobalNamed, type: CodeActionType.GlobalNamed },
            { numeric: CodeActionType.LocalNamed, type: CodeActionType.LocalNamed },
            { numeric: CodeActionType.ParserAction, type: CodeActionType.ParserAction },
            { numeric: CodeActionType.LexerAction, type: CodeActionType.LexerAction },
            { numeric: CodeActionType.ParserPredicate, type: CodeActionType.ParserPredicate },
            { numeric: CodeActionType.LexerPredicate, type: CodeActionType.LexerPredicate },
        ];
        for (const actionType of actionTypes) {
            if (actionType.numeric === value) {
                return actionType.type;
            }
        }

        throw new LspError(-32602, `Invalid code action type for ${context}.`);
    }

    private static mapDiagnostic(diagnostic: IDiagnostic): LspDiagnostic {
        const result: LspDiagnostic = {
            range: diagnostic.range,
            severity: AntlrLanguageServer.mapSeverity(diagnostic.severity),
            message: diagnostic.message,
            source: diagnostic.source,
        };
        if (diagnostic.code !== undefined) {
            result.code = diagnostic.code;
        }
        if (diagnostic.relatedInformation) {
            result.relatedInformation = diagnostic.relatedInformation.map((information) => {
                return {
                    location: {
                        uri: information.location.uri,
                        range: information.location.range,
                    },
                    message: information.message,
                };
            });
        }
        if (diagnostic.tags) {
            result.tags = [...diagnostic.tags];
        }

        return result;
    }

    private static mapSeverity(severity: DiagnosticSeverity): number {
        switch (severity) {
            case DiagnosticSeverity.Error: {
                return 1;
            }
            case DiagnosticSeverity.Warning: {
                return 2;
            }
            case DiagnosticSeverity.Information: {
                return 3;
            }
            case DiagnosticSeverity.Hint: {
                return 4;
            }
        }

        return 1;
    }

    private static mapSymbolKind(kind: SymbolKind): LspSymbolKind {
        switch (kind) {
            case SymbolKind.ParserRule:
            case SymbolKind.LexerRule:
            case SymbolKind.FragmentLexerToken:
            case SymbolKind.RuleReference: {
                return LspSymbolKind.Function;
            }
            case SymbolKind.Terminal:
            case SymbolKind.Keyword:
            case SymbolKind.TokenReference:
            case SymbolKind.BuiltInLexerToken:
            case SymbolKind.VirtualLexerToken: {
                return LspSymbolKind.Constant;
            }
            case SymbolKind.LexerMode:
            case SymbolKind.BuiltInMode: {
                return LspSymbolKind.Enum;
            }
            case SymbolKind.TokenChannel:
            case SymbolKind.BuiltInChannel:
            case SymbolKind.TokenVocab: {
                return LspSymbolKind.EnumMember;
            }
            case SymbolKind.Import: {
                return LspSymbolKind.Module;
            }
            case SymbolKind.Option: {
                return LspSymbolKind.Property;
            }
            case SymbolKind.Operator: {
                return LspSymbolKind.Operator;
            }
            case SymbolKind.GlobalNamedAction:
            case SymbolKind.LocalNamedAction:
            case SymbolKind.ParserAction:
            case SymbolKind.LexerAction:
            case SymbolKind.ExceptionAction:
            case SymbolKind.FinallyAction: {
                return LspSymbolKind.Method;
            }
            case SymbolKind.ParserPredicate:
            case SymbolKind.LexerPredicate: {
                return LspSymbolKind.Event;
            }
            case SymbolKind.Arguments:
            case SymbolKind.LexerCommand:
            case SymbolKind.Unknown: {
                return LspSymbolKind.Object;
            }
        }

        return LspSymbolKind.Object;
    }

    private static mapCompletionKind(kind: SymbolKind): LspCompletionItemKind {
        switch (kind) {
            case SymbolKind.ParserRule:
            case SymbolKind.LexerRule:
            case SymbolKind.FragmentLexerToken:
            case SymbolKind.RuleReference: {
                return LspCompletionItemKind.Function;
            }
            case SymbolKind.Terminal:
            case SymbolKind.Keyword: {
                return LspCompletionItemKind.Keyword;
            }
            case SymbolKind.TokenReference:
            case SymbolKind.BuiltInLexerToken:
            case SymbolKind.VirtualLexerToken:
            case SymbolKind.TokenVocab: {
                return LspCompletionItemKind.Constant;
            }
            case SymbolKind.LexerMode:
            case SymbolKind.BuiltInMode: {
                return LspCompletionItemKind.Enum;
            }
            case SymbolKind.TokenChannel:
            case SymbolKind.BuiltInChannel: {
                return LspCompletionItemKind.EnumMember;
            }
            case SymbolKind.Import: {
                return LspCompletionItemKind.Module;
            }
            case SymbolKind.Option: {
                return LspCompletionItemKind.Property;
            }
            case SymbolKind.Operator: {
                return LspCompletionItemKind.Operator;
            }
            case SymbolKind.GlobalNamedAction:
            case SymbolKind.LocalNamedAction:
            case SymbolKind.ParserAction:
            case SymbolKind.LexerAction:
            case SymbolKind.ExceptionAction:
            case SymbolKind.FinallyAction: {
                return LspCompletionItemKind.Method;
            }
            case SymbolKind.ParserPredicate:
            case SymbolKind.LexerPredicate:
            case SymbolKind.Arguments:
            case SymbolKind.LexerCommand:
            case SymbolKind.Unknown: {
                return LspCompletionItemKind.Text;
            }
        }

        return LspCompletionItemKind.Text;
    }

    private static mapDocumentSymbols(symbols: Array<{
        kind: SymbolKind;
        name: string;
        description?: string;
        definition?: { range: IRange; };
    }>): LspDocumentSymbol[] {
        return symbols.map((symbol) => {
            const range = symbol.definition?.range ?? {
                start: { line: 0, character: 0 },
                end: { line: 0, character: 0 },
            };
            const result: LspDocumentSymbol = {
                name: symbol.name,
                kind: AntlrLanguageServer.mapSymbolKind(symbol.kind),
                range,
                selectionRange: range,
            };
            if (symbol.description !== undefined) {
                result.detail = symbol.description;
            }

            return result;
        });
    }

    private static mapCompletionItems(items: ICompletionItem[]): LspCompletionItem[] {
        return items.map((item) => {
            const result: LspCompletionItem = {
                label: item.label,
                kind: AntlrLanguageServer.mapCompletionKind(item.kind),
            };
            if (item.description !== undefined) {
                result.detail = item.description;
            }

            return result;
        });
    }

    private static mapTextEdits(edits: Array<{ range: IRange; newText: string; }>): LspTextEdit[] {
        return edits.map((edit) => {
            return { range: edit.range, newText: edit.newText };
        });
    }

    private static mapWorkspaceEdit(edit: IWorkspaceEdit): LspWorkspaceEdit {
        const documentChanges: LspDocumentChange[] = [];
        for (const [uri, text] of Object.entries(edit.creates ?? {})) {
            documentChanges.push({ kind: "create", uri });
            if (text.length > 0) {
                documentChanges.push({
                    textDocument: { uri, version: null },
                    edits: [{
                        range: {
                            start: { line: 0, character: 0 },
                            end: { line: 0, character: 0 },
                        },
                        newText: text,
                    }],
                });
            }
        }

        for (const [uri, edits] of Object.entries(edit.changes)) {
            documentChanges.push({
                textDocument: { uri, version: null },
                edits: AntlrLanguageServer.mapTextEdits(edits),
            });
        }

        for (const uri of edit.deletes ?? []) {
            documentChanges.push({ kind: "delete", uri });
        }

        return { documentChanges };
    }

    private static mapSelectionRange(range: ISelectionRange): LspSelectionRange {
        const result: LspSelectionRange = { range: range.range };
        if (range.parent) {
            result.parent = AntlrLanguageServer.mapSelectionRange(range.parent);
        }

        return result;
    }

    private static mapWorkspaceSymbols(symbols: ISymbolInfo[]): LspWorkspaceSymbol[] {
        return symbols.map((symbol) => {
            const range = symbol.definition?.range ?? {
                start: { line: 0, character: 0 },
                end: { line: 0, character: 0 },
            };

            return {
                name: symbol.name,
                kind: AntlrLanguageServer.mapSymbolKind(symbol.kind),
                location: {
                    uri: symbol.uri,
                    range,
                },
            };
        });
    }

    private static mapCodeAction(action: ICodeAction): LspCodeAction {
        const result: LspCodeAction = {
            title: action.title,
            kind: action.kind,
        };

        if (action.edit) {
            result.edit = AntlrLanguageServer.mapWorkspaceEdit(action.edit);
        }

        if (action.command) {
            result.command = {
                title: action.command.title,
                command: action.command.command,
            };
            if (action.command.arguments !== undefined) {
                result.command.arguments = action.command.arguments;
            }
        }

        if (action.isPreferred !== undefined) {
            result.isPreferred = action.isPreferred;
        }

        if (action.disabled) {
            result.disabled = { reason: action.disabled.reason };
        }

        return result;
    }

    private static precedenceOperator(value: unknown, context: string): IPrecedenceOperator {
        const record = AntlrLanguageServer.record(value, context);
        const arity = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "arity", context),
            context,
        );
        if (arity !== "prefix" && arity !== "infix" && arity !== "postfix") {
            throw new LspError(-32602, `Unknown operator arity for ${context}.`);
        }

        const associativity = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "associativity", context),
            context,
        );
        if (associativity !== "left" && associativity !== "right") {
            throw new LspError(-32602, `Unknown associativity for ${context}.`);
        }

        const operator: IPrecedenceOperator = {
            operator: AntlrLanguageServer.requiredString(
                AntlrLanguageServer.requiredField(record, "operator", context),
                context,
            ),
            arity,
            associativity,
            level: AntlrLanguageServer.requiredNumber(
                AntlrLanguageServer.requiredField(record, "level", context),
                context,
            ),
        };
        const label = AntlrLanguageServer.optionalString(record.label, context);
        if (label !== undefined) {
            operator.label = label;
        }

        return operator;
    }

    private static refactoringRequest(value: unknown, context: string): IRefactoringRequest {
        const record = AntlrLanguageServer.record(value, context);
        const kind = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "kind", context),
            context,
        );
        switch (kind) {
            case "extractRule": {
                const extractRequest: IExtractRuleRequest = {
                    kind,
                    range: AntlrLanguageServer.range(
                        AntlrLanguageServer.requiredField(record, "range", context),
                        context,
                    ),
                    name: AntlrLanguageServer.requiredString(
                        AntlrLanguageServer.requiredField(record, "name", context),
                        context,
                    ),
                };
                const replaceIdentical = AntlrLanguageServer.optionalBoolean(record.replaceIdentical, context);
                if (replaceIdentical !== undefined) {
                    extractRequest.replaceIdentical = replaceIdentical;
                }

                return extractRequest;
            }

            case "inlineRule": {
                const inlineRequest: IInlineRuleRequest = {
                    kind,
                    position: AntlrLanguageServer.position(
                        AntlrLanguageServer.requiredField(record, "position", context),
                        context,
                    ),
                };
                const allOccurrences = AntlrLanguageServer.optionalBoolean(record.allOccurrences, context);
                if (allOccurrences !== undefined) {
                    inlineRequest.allOccurrences = allOccurrences;
                }
                const keepRule = AntlrLanguageServer.optionalBoolean(record.keepRule, context);
                if (keepRule !== undefined) {
                    inlineRequest.keepRule = keepRule;
                }

                return inlineRequest;
            }

            case "leftFactor": {
                return {
                    kind,
                    position: AntlrLanguageServer.position(
                        AntlrLanguageServer.requiredField(record, "position", context),
                        context,
                    ),
                };
            }

            case "toLeftRecursion":
            case "toPrecedenceCascade":
            case "toEbnfLoops":
            case "rightRecursionToLoops": {
                const conversion: ILeftRecursionConversionRequest = {
                    kind,
                    position: AntlrLanguageServer.position(
                        AntlrLanguageServer.requiredField(record, "position", context),
                        context,
                    ),
                };

                return conversion;
            }

            case "precedenceTable": {
                const operators = AntlrLanguageServer.array(
                    AntlrLanguageServer.requiredField(record, "operators", context),
                    context,
                ).map((entry) => {
                    return AntlrLanguageServer.precedenceOperator(entry, context);
                });
                const tableRequest: IPrecedenceTableRequest = {
                    kind,
                    ruleName: AntlrLanguageServer.requiredString(
                        AntlrLanguageServer.requiredField(record, "ruleName", context),
                        context,
                    ),
                    primary: AntlrLanguageServer.requiredString(
                        AntlrLanguageServer.requiredField(record, "primary", context),
                        context,
                    ),
                    operators,
                };
                if (record.position !== undefined && record.position !== null) {
                    tableRequest.position = AntlrLanguageServer.position(record.position, context);
                }

                return tableRequest;
            }

            case "splitGrammar": {
                const splitRequest: ISplitGrammarRequest = { kind };
                const lexerName = AntlrLanguageServer.optionalString(record.lexerName, context);
                if (lexerName !== undefined) {
                    splitRequest.lexerName = lexerName;
                }

                const parserName = AntlrLanguageServer.optionalString(record.parserName, context);
                if (parserName !== undefined) {
                    splitRequest.parserName = parserName;
                }

                const literals = AntlrLanguageServer.optionalRecord(record.literalTokenNames, context);
                if (literals !== undefined) {
                    const literalTokenNames: Record<string, string> = {};
                    for (const [literal, name] of Object.entries(literals)) {
                        literalTokenNames[literal] = AntlrLanguageServer.requiredString(name, context);
                    }

                    splitRequest.literalTokenNames = literalTokenNames;
                }

                return splitRequest;
            }

            case "combineGrammar": {
                const combineRequest: ICombineGrammarRequest = { kind };
                const lexerUri = AntlrLanguageServer.optionalString(record.lexerUri, context);
                if (lexerUri !== undefined) {
                    combineRequest.lexerUri = lexerUri;
                }

                const parserUri = AntlrLanguageServer.optionalString(record.parserUri, context);
                if (parserUri !== undefined) {
                    combineRequest.parserUri = parserUri;
                }

                const name = AntlrLanguageServer.optionalString(record.name, context);
                if (name !== undefined) {
                    combineRequest.name = name;
                }

                return combineRequest;
            }

            case "inlineImports": {
                return { kind };
            }

            case "extractRulesToGrammar": {
                const rules = AntlrLanguageServer.array(
                    AntlrLanguageServer.requiredField(record, "rules", context),
                    context,
                ).map((entry) => {
                    return AntlrLanguageServer.requiredString(entry, context);
                });
                const extractRequest: IExtractRulesToGrammarRequest = {
                    kind,
                    rules,
                    grammarName: AntlrLanguageServer.requiredString(
                        AntlrLanguageServer.requiredField(record, "grammarName", context),
                        context,
                    ),
                };
                const grammarType = AntlrLanguageServer.optionalString(record.grammarType, context);
                if (grammarType !== undefined) {
                    if (grammarType !== "parser" && grammarType !== "lexer" && grammarType !== "combined") {
                        throw new LspError(-32602, `Unknown grammar type for ${context}.`);
                    }

                    extractRequest.grammarType = grammarType;
                }

                return extractRequest;
            }

            default: {
                throw new LspError(-32602, `Unknown refactoring kind for ${context}.`);
            }
        }
    }

    public dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        for (const disposable of this.disposables) {
            disposable.dispose();
        }
        this.disposables.length = 0;
        this.service.dispose();
    }

    private registerStandardHandlers(): void {
        this.connection.onRequest("initialize", (params) => {
            return this.initialize(params);
        });
        this.connection.onRequest("shutdown", () => {
            return this.shutdown();
        });
        this.connection.onNotification("exit", () => {
            this.exit();
        });
        this.connection.onNotification("$/setTrace", (params) => {
            this.setTrace(params);
        });

        this.registerNotification("initialized", () => {
            this.initialized();
        });
        this.registerNotification("workspace/didChangeConfiguration", (params) => {
            this.didChangeConfiguration(params);
        });
        this.registerNotification("workspace/didChangeWatchedFiles", (params) => {
            this.didChangeWatchedFiles(params);
        });
        this.registerNotification("textDocument/didOpen", (params) => {
            this.didOpen(params);
        });
        this.registerNotification("textDocument/didChange", (params) => {
            this.didChange(params);
        });
        this.registerNotification("textDocument/didSave", (params) => {
            this.didSave(params);
        });
        this.registerNotification("textDocument/didClose", (params) => {
            this.didClose(params);
        });

        this.registerRequest("textDocument/documentSymbol", (params, token) => {
            return this.documentSymbols(params, token);
        });
        this.registerRequest("textDocument/documentLink", (params, token) => {
            return this.documentLinks(params, token);
        });
        this.registerRequest("textDocument/foldingRange", (params, token) => {
            return this.foldingRanges(params, token);
        });
        this.registerRequest("textDocument/selectionRange", (params, token) => {
            return this.selectionRanges(params, token);
        });
        this.registerRequest("workspace/symbol", (params, token) => {
            return this.workspaceSymbols(params, token);
        });
        this.registerRequest("textDocument/definition", (params, token) => {
            return this.definition(params, token);
        });
        this.registerRequest("textDocument/references", (params, token) => {
            return this.references(params, token);
        });
        this.registerRequest("textDocument/completion", (params, token) => {
            return this.completion(params, token);
        });
        this.registerRequest("textDocument/hover", (params, token) => {
            return this.hover(params, token);
        });
        this.registerRequest("textDocument/rename", (params, token) => {
            return this.rename(params, token);
        });
        this.registerRequest("textDocument/codeAction", (params, token) => {
            return this.codeActions(params, token);
        });
        this.registerRequest("textDocument/formatting", (params, token) => {
            return this.formatDocument(params, false, token);
        });
        this.registerRequest("textDocument/rangeFormatting", (params, token) => {
            return this.formatDocument(params, true, token);
        });
        this.registerRequest("textDocument/diagnostic", (params, token) => {
            return this.diagnostics(params, token);
        });
    }

    private registerCustomHandlers(): void {
        this.registerRequest("antlr/getGrammarInfo", (params, token) => {
            const context = "antlr/getGrammarInfo";
            const record = AntlrLanguageServer.record(params, context);
            const uri = AntlrLanguageServer.uriField(record, context);

            return this.service.getGrammarInfo(uri, token);
        });
        this.registerRequest("antlr/getDependencies", (params, token) => {
            const context = "antlr/getDependencies";
            const record = AntlrLanguageServer.record(params, context);
            const uri = AntlrLanguageServer.uriField(record, context);

            return this.service.getDependencies(uri, token);
        });
        this.registerRequest("antlr/getAnalysisSnapshot", (params, token) => {
            const context = "antlr/getAnalysisSnapshot";
            const record = AntlrLanguageServer.record(params, context);
            const uri = AntlrLanguageServer.uriField(record, context);

            return this.service.getAnalysisSnapshot(uri, token);
        });
        this.registerRequest("antlr/getSymbolInfo", (params, token) => {
            return this.symbolInfo(params, token);
        });
        this.registerRequest("antlr/getSymbolAtPosition", (params, token) => {
            return this.symbolAtPosition(params, token);
        });
        this.registerRequest("antlr/getEnclosingSymbol", (params, token) => {
            return this.enclosingSymbol(params, token);
        });
        this.registerRequest("antlr/getSymbolOccurrences", (params, token) => {
            return this.symbolOccurrences(params, token);
        });
        this.registerRequest("antlr/getReferenceCount", (params, token) => {
            return this.referenceCount(params, token);
        });
        this.registerRequest("antlr/getRuleAtPosition", (params, token) => {
            return this.ruleAtPosition(params, token);
        });
        this.registerRequest("antlr/getRailroadDiagram", (params, token) => {
            return this.railroadDiagram(params, token);
        });
        this.registerRequest("antlr/getActions", (params, token) => {
            return this.actions(params, token);
        });
        this.registerRequest("antlr/lexTestInput", (params, token) => {
            return this.lexTestInput(params, token);
        });
        this.registerRequest("antlr/parseTestInput", (params, token) => {
            return this.parseTestInput(params, token);
        });
        this.registerRequest("antlr/generateSentences", (params, token) => {
            return this.generateSentences(params, token);
        });
        this.registerRequest("antlr/getRefactoringEdits", (params, token) => {
            return this.refactoringEdits(params, token);
        });
        this.registerRequest("antlr/convertLegacyGrammar", (params, token) => {
            return this.convertLegacyGrammar(params, token);
        });
        this.registerRequest("antlr/getImprovements", (params, token) => {
            return this.improvements(params, token);
        });
        this.registerRequest("antlr/getLeftRecursionPredicates", (params, token) => {
            return this.leftRecursionPredicates(params, token);
        });
        this.registerRequest("antlr/getPrecedenceTable", (params, token) => {
            return this.precedenceTable(params, token);
        });
    }

    private registerRequest(method: string, handler: LspRequestHandler): void {
        this.connection.onRequest(method, (params, token) => {
            if (this.state === "uninitialized") {
                throw new LspError(-32002, "Server not initialized.");
            }
            if (this.state === "shutdown") {
                throw new LspError(-32600, "The server is shut down.");
            }

            this.traceMessage(`Received request "${method}".`);

            return handler(params, token);
        });
    }

    private registerNotification(method: string, handler: LspNotificationHandler): void {
        this.connection.onNotification(method, (params) => {
            if (this.state !== "initialized") {
                return;
            }

            this.traceMessage(`Received notification "${method}".`);
            try {
                const result = handler(params);
                if (result instanceof Promise) {
                    return result.catch((error: unknown) => {
                        this.reportError(error);
                    });
                }
            } catch (error: unknown) {
                this.reportError(error);
            }
        });
    }

    private shutdown(): null {
        if (this.state === "uninitialized") {
            throw new LspError(-32002, "Server not initialized.");
        }

        this.state = "shutdown";

        return null;
    }

    private exit(): void {
        if (this.disposed) {
            return;
        }

        const exitCode = this.state === "shutdown" ? 0 : 1;
        this.dispose();
        this.onExit?.(exitCode);
    }

    private setTrace(params: unknown): void {
        if (typeof params !== "object" || params === null || !("value" in params)) {
            return;
        }

        const value = (params as { value?: unknown; }).value;
        if (value !== "off" && value !== "messages" && value !== "verbose") {
            return;
        }

        this.traceLevel = value;
        this.logMessage(LspMessageType.Log, `Trace level set to "${value}".`);
    }

    private traceMessage(message: string): void {
        if (this.traceLevel !== "off") {
            this.logMessage(LspMessageType.Debug, message);
        }
    }

    private logMessage(type: LspMessageType, message: string): void {
        if (this.state !== "initialized") {
            return;
        }

        const params: LspLogMessageParams = { type, message };
        this.connection.sendNotification("window/logMessage", params);
    }

    private sendNotification(method: string, params?: unknown): void {
        if (this.state !== "initialized") {
            return;
        }

        this.connection.sendNotification(method, params);
    }

    private reportError(error: unknown): void {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`antlr-ng language server: ${message}`);
        this.logMessage(LspMessageType.Error, message);
    }

    private publishDiagnostics(event: IDiagnosticsChangedEvent): void {
        const params: LspPublishDiagnosticsParams = {
            uri: event.uri,
            diagnostics: event.diagnostics.map((diagnostic) => {
                return AntlrLanguageServer.mapDiagnostic(diagnostic);
            }),
        };
        if (event.version !== undefined) {
            params.version = event.version;
        }

        this.sendNotification("textDocument/publishDiagnostics", params);
    }

    private async initialize(params: unknown): Promise<LspInitializeResult> {
        if (this.state !== "uninitialized") {
            throw new LspError(-32600, "The server has already been initialized.");
        }

        const context = "initialize";
        const record = AntlrLanguageServer.record(params, context);
        const rootUri = AntlrLanguageServer.optionalString(record.rootUri, context);
        const rootPath = AntlrLanguageServer.optionalString(record.rootPath, context);
        const workspaceFolders = AntlrLanguageServer.workspaceFolders(record.workspaceFolders, context);
        const initOptions = AntlrLanguageServer.optionalRecord(record.initializationOptions, context);
        let baseDir = initOptions
            ? AntlrLanguageServer.optionalString(initOptions.baseDir, context)
            : undefined;
        const importDir = initOptions
            ? AntlrLanguageServer.optionalString(initOptions.importDir, context)
            : undefined;

        if (baseDir === undefined && rootUri?.startsWith("file:")) {
            try {
                baseDir = fileURLToPath(rootUri);
            } catch {
                baseDir = undefined;
            }
        }
        if (baseDir === undefined && rootPath !== undefined) {
            baseDir = rootPath;
        }

        const clientCapabilities = AntlrLanguageServer.optionalRecord(record.capabilities, context);
        const workspaceCapabilities = clientCapabilities
            ? AntlrLanguageServer.optionalRecord(clientCapabilities.workspace, context)
            : undefined;
        const watchedFiles = workspaceCapabilities
            ? AntlrLanguageServer.optionalRecord(workspaceCapabilities.didChangeWatchedFiles, context)
            : undefined;
        this.dynamicWatcherRegistration = watchedFiles?.dynamicRegistration === true;
        this.watcherBaseUris = workspaceFolders.map((folder) => {
            return folder.uri;
        });
        if (this.watcherBaseUris.length === 0 && rootUri?.startsWith("file:")) {
            this.watcherBaseUris.push(rootUri);
        } else if (this.watcherBaseUris.length === 0 && rootPath !== undefined) {
            this.watcherBaseUris.push(pathToFileURL(rootPath).toString());
        }

        const initializationOptions: IInitializationOptions = {};
        if (baseDir !== undefined) {
            initializationOptions.baseDir = baseDir;
        }
        if (importDir !== undefined) {
            initializationOptions.importDir = importDir;
        }

        const initParams: IInitializeParams = {};
        if (rootUri !== undefined) {
            initParams.rootUri = rootUri;
        }
        if (workspaceFolders.length > 0) {
            initParams.workspaceFolders = workspaceFolders;
        }
        if (Object.keys(initializationOptions).length > 0) {
            initParams.initializationOptions = initializationOptions;
        }

        await this.service.initialize(initParams);
        this.state = "initialized";
        this.logMessage(LspMessageType.Info, "antlr-ng language server initialized.");

        return {
            capabilities: {
                textDocumentSync: {
                    openClose: true,
                    change: LspTextDocumentSyncKind.Incremental,
                    save: true,
                },
                documentSymbolProvider: true,
                documentLinkProvider: {
                    resolveProvider: false,
                },
                foldingRangeProvider: true,
                selectionRangeProvider: true,
                workspaceSymbolProvider: true,
                definitionProvider: true,
                referencesProvider: true,
                completionProvider: {
                    resolveProvider: false,
                },
                renameProvider: true,
                codeActionProvider: true,
                documentFormattingProvider: true,
                documentRangeFormattingProvider: true,
                hoverProvider: true,
                diagnosticProvider: {
                    interFileDependencies: true,
                    workspaceDiagnostics: false,
                },
            },
            serverInfo: {
                name: "antlr-ng-language-server",
            },
        };
    }

    private initialized(): void {
        if (this.dynamicWatcherRegistration) {
            this.registerFileWatchers();
        }
    }

    private registerFileWatchers(): void {
        const patterns = ["**/*.g4", "**/*.tokens"];
        const watchers: Array<{ globPattern: string | { baseUri: string; pattern: string; }; }> = [];
        if (this.watcherBaseUris.length === 0) {
            for (const pattern of patterns) {
                watchers.push({ globPattern: pattern });
            }
        } else {
            for (const baseUri of this.watcherBaseUris) {
                for (const pattern of patterns) {
                    watchers.push({ globPattern: { baseUri, pattern } });
                }
            }
        }

        const params: LspRegisterCapabilityParams = {
            registrations: [{
                id: "antlr-ng-file-watchers",
                method: "workspace/didChangeWatchedFiles",
                registerOptions: { watchers },
            }],
        };
        void this.connection.sendRequest("client/registerCapability", params).catch((error: unknown) => {
            if (!this.disposed) {
                this.reportError(error);
            }
        });
    }

    private didOpen(params: unknown): void {
        const context = "textDocument/didOpen";
        const record = AntlrLanguageServer.record(params, context);
        const document = AntlrLanguageServer.record(
            AntlrLanguageServer.requiredField(record, "textDocument", context),
            context,
        );
        const uri = AntlrLanguageServer.uriField(document, context);
        const languageId = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(document, "languageId", context),
            context,
        );
        const version = AntlrLanguageServer.requiredNumber(
            AntlrLanguageServer.requiredField(document, "version", context),
            context,
        );
        const text = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(document, "text", context),
            context,
        );

        this.service.didOpen({ uri, languageId, version, text });
    }

    private didChange(params: unknown): void {
        const context = "textDocument/didChange";
        const record = AntlrLanguageServer.record(params, context);
        const document = AntlrLanguageServer.record(
            AntlrLanguageServer.requiredField(record, "textDocument", context),
            context,
        );
        const uri = AntlrLanguageServer.uriField(document, context);
        const version = AntlrLanguageServer.requiredNumber(
            AntlrLanguageServer.requiredField(document, "version", context),
            context,
        );
        const changes: ITextDocumentContentChange[] = [];
        for (const item of AntlrLanguageServer.array(
            AntlrLanguageServer.requiredField(record, "contentChanges", context),
            context,
        )) {
            const changeRecord = AntlrLanguageServer.record(item, context);
            const change: ITextDocumentContentChange = {
                text: AntlrLanguageServer.requiredString(
                    AntlrLanguageServer.requiredField(changeRecord, "text", context),
                    context,
                ),
            };
            if (changeRecord.range !== undefined && changeRecord.range !== null) {
                change.range = AntlrLanguageServer.range(changeRecord.range, context);
            }
            changes.push(change);
        }

        this.service.didChange({ uri, version }, changes);
    }

    private didSave(params: unknown): void {
        const context = "textDocument/didSave";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);

        this.service.didSave({ uri });
    }

    private didClose(params: unknown): void {
        const context = "textDocument/didClose";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);

        this.service.didClose({ uri });
    }

    private didChangeWatchedFiles(params: unknown): void {
        const context = "workspace/didChangeWatchedFiles";
        const record = AntlrLanguageServer.record(params, context);
        const changes = AntlrLanguageServer.array(
            AntlrLanguageServer.requiredField(record, "changes", context),
            context,
        );
        const events: IFileEvent[] = changes.map((change) => {
            const changeRecord = AntlrLanguageServer.record(change, context);

            return {
                uri: AntlrLanguageServer.uriField(changeRecord, context),
                type: AntlrLanguageServer.fileChangeType(
                    AntlrLanguageServer.requiredField(changeRecord, "type", context),
                    context,
                ),
            };
        });
        this.service.didChangeWatchedFiles(events);
    }

    private didChangeConfiguration(params: unknown): void {
        const context = "workspace/didChangeConfiguration";
        const record = AntlrLanguageServer.record(params, context);
        const settings = AntlrLanguageServer.optionalRecord(record.settings, context);
        if (!settings) {
            return;
        }

        const nested = AntlrLanguageServer.optionalRecord(settings.antlr, context)
            ?? AntlrLanguageServer.optionalRecord(settings.antlr4, context);
        const antlrSettings = nested ?? settings;
        const importDir = AntlrLanguageServer.optionalString(antlrSettings.importDir, context);
        const diagnosticsDebounce = AntlrLanguageServer.optionalNumber(antlrSettings.diagnosticsDebounce, context);
        const modelDebounce = AntlrLanguageServer.optionalNumber(antlrSettings.modelDebounce, context);
        if (importDir === undefined && diagnosticsDebounce === undefined && modelDebounce === undefined) {
            return;
        }

        const serviceSettings: { importDir?: string; diagnosticsDebounce?: number; modelDebounce?: number; } = {};
        if (importDir !== undefined) {
            serviceSettings.importDir = importDir;
        }
        if (diagnosticsDebounce !== undefined) {
            serviceSettings.diagnosticsDebounce = diagnosticsDebounce;
        }
        if (modelDebounce !== undefined) {
            serviceSettings.modelDebounce = modelDebounce;
        }
        this.service.configure(serviceSettings);
    }

    private async documentSymbols(params: unknown, token: ICancellationToken): Promise<LspDocumentSymbol[]> {
        const context = "textDocument/documentSymbol";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);
        const symbols = await this.service.getDocumentSymbols(uri, token);

        return AntlrLanguageServer.mapDocumentSymbols(symbols);
    }

    private async documentLinks(params: unknown, token: ICancellationToken): Promise<LspDocumentLink[]> {
        const context = "textDocument/documentLink";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);
        const links = await this.service.getDocumentLinks(uri, token);

        return links.map((link) => {
            const result: LspDocumentLink = { range: link.range, target: link.target };
            if (link.tooltip !== undefined) {
                result.tooltip = link.tooltip;
            }

            return result;
        });
    }

    private async foldingRanges(params: unknown, token: ICancellationToken): Promise<LspFoldingRange[]> {
        const context = "textDocument/foldingRange";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);
        const ranges = await this.service.getFoldingRanges(uri, token);

        return ranges.map((range) => {
            const result: LspFoldingRange = {
                startLine: range.startLine,
                endLine: range.endLine,
            };
            if (range.kind !== undefined) {
                result.kind = range.kind;
            }

            return result;
        });
    }

    private async selectionRanges(params: unknown, token: ICancellationToken): Promise<LspSelectionRange[]> {
        const context = "textDocument/selectionRange";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);
        const rawPositions = AntlrLanguageServer.array(
            AntlrLanguageServer.requiredField(record, "positions", context),
            context,
        );
        const positions = rawPositions.map((entry) => {
            return AntlrLanguageServer.position(entry, context);
        });
        const ranges = await this.service.getSelectionRanges(uri, positions, token);

        return ranges.map((range) => {
            return AntlrLanguageServer.mapSelectionRange(range);
        });
    }

    private async workspaceSymbols(params: unknown, token: ICancellationToken): Promise<LspWorkspaceSymbol[]> {
        const context = "workspace/symbol";
        const record = AntlrLanguageServer.record(params, context);
        const query = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "query", context),
            context,
        );
        const symbols = await this.service.getWorkspaceSymbols(query, token);

        return AntlrLanguageServer.mapWorkspaceSymbols(symbols);
    }

    private async definition(params: unknown, token: ICancellationToken): Promise<LspLocation | null> {
        const context = "textDocument/definition";
        const record = AntlrLanguageServer.record(params, context);
        const { uri, position } = AntlrLanguageServer.textDocumentPosition(record, context);
        const location = await this.service.getDefinition(uri, position, token);

        return location ?? null;
    }

    private async references(params: unknown, token: ICancellationToken): Promise<LspLocation[]> {
        const context = "textDocument/references";
        const record = AntlrLanguageServer.record(params, context);
        const { uri, position } = AntlrLanguageServer.textDocumentPosition(record, context);
        const locations = await this.service.getReferences(uri, position, token);

        return locations.map((location) => {
            return { uri: location.uri, range: location.range };
        });
    }

    private async completion(params: unknown, token: ICancellationToken): Promise<LspCompletionItem[]> {
        const context = "textDocument/completion";
        const record = AntlrLanguageServer.record(params, context);
        const { uri, position } = AntlrLanguageServer.textDocumentPosition(record, context);
        const items = await this.service.getCompletion(uri, position, token);

        return AntlrLanguageServer.mapCompletionItems(items);
    }

    private async hover(params: unknown, token: ICancellationToken): Promise<LspHover | null> {
        const context = "textDocument/hover";
        const record = AntlrLanguageServer.record(params, context);
        const { uri, position } = AntlrLanguageServer.textDocumentPosition(record, context);
        const symbol = await this.service.getSymbolAtPosition(uri, position, token)
            ?? await this.service.getEnclosingSymbol(uri, position, true, token);
        if (!symbol) {
            return null;
        }

        const parts = [`**${symbol.name}**`];
        if (symbol.description !== undefined) {
            parts.push(symbol.description);
        }
        const result: LspHover = {
            contents: {
                kind: "markdown",
                value: parts.join("\n\n"),
            },
        };
        if (symbol.definition !== undefined) {
            result.range = symbol.definition.range;
        }

        return result;
    }

    private async rename(params: unknown, token: ICancellationToken): Promise<LspWorkspaceEdit | null> {
        const context = "textDocument/rename";
        const record = AntlrLanguageServer.record(params, context);
        const { uri, position } = AntlrLanguageServer.textDocumentPosition(record, context);
        const newName = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "newName", context),
            context,
        );
        const edit = await this.service.getRenameEdits(uri, position, newName, token);

        return edit ? AntlrLanguageServer.mapWorkspaceEdit(edit) : null;
    }

    private async codeActions(params: unknown, token: ICancellationToken): Promise<LspCodeAction[]> {
        const context = "textDocument/codeAction";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);
        const range = AntlrLanguageServer.range(
            AntlrLanguageServer.requiredField(record, "range", context),
            context,
        );
        const contextRecord = AntlrLanguageServer.optionalRecord(record.context, context);
        const actionContext: ICodeActionContext = {};
        if (contextRecord && Array.isArray(contextRecord.only)) {
            actionContext.only = contextRecord.only.filter((value): value is string => {
                return typeof value === "string";
            });
        }

        const actions = await this.service.getCodeActions(uri, range, actionContext, token);

        return actions.map((action) => {
            return AntlrLanguageServer.mapCodeAction(action);
        });
    }

    private async refactoringEdits(params: unknown, token: ICancellationToken): Promise<LspRefactoringResult> {
        const context = "antlr/getRefactoringEdits";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const request = AntlrLanguageServer.refactoringRequest(
            AntlrLanguageServer.requiredField(record, "request", context),
            context,
        );
        const result = await this.service.getRefactoringEdits(uri, request, token);
        const mapped: LspRefactoringResult = {};
        if (result.edit) {
            mapped.edit = AntlrLanguageServer.mapWorkspaceEdit(result.edit);
        }

        if (result.reason !== undefined) {
            mapped.reason = result.reason;
        }

        if (result.warnings !== undefined) {
            mapped.warnings = [...result.warnings];
        }

        return mapped;
    }

    private async convertLegacyGrammar(params: unknown, token: ICancellationToken): Promise<IGrammarConversionResult> {
        const context = "antlr/convertLegacyGrammar";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const options: IGrammarConversionOptions = {};
        if (record.options !== undefined) {
            const optionRecord = AntlrLanguageServer.record(record.options, context);
            if (optionRecord.grammarName !== undefined) {
                options.grammarName = AntlrLanguageServer.requiredString(optionRecord.grammarName, context);
            }

            if (optionRecord.split !== undefined) {
                options.split = AntlrLanguageServer.requiredBoolean(optionRecord.split, context);
            }
        }

        return this.service.convertLegacyGrammar(uri, options, token);
    }

    private async leftRecursionPredicates(params: unknown,
        token: ICancellationToken): Promise<ILeftRecursionPredicate[]> {
        const context = "antlr/getLeftRecursionPredicates";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);

        return this.service.getLeftRecursionPredicates(uri, token);
    }

    private async precedenceTable(params: unknown,
        token: ICancellationToken): Promise<IPrecedenceTable | undefined> {
        const context = "antlr/getPrecedenceTable";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const position = AntlrLanguageServer.position(
            AntlrLanguageServer.requiredField(record, "position", context),
            context,
        );

        return this.service.getPrecedenceTable(uri, position, token);
    }

    private async improvements(params: unknown, token: ICancellationToken): Promise<LspImprovement[]> {
        const context = "antlr/getImprovements";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const improvements = await this.service.getImprovements(uri, token);

        return improvements.map((improvement) => {
            const result: LspImprovement = {
                id: improvement.id,
                range: improvement.range,
                title: improvement.title,
                description: improvement.description,
            };
            if (improvement.edit) {
                result.edit = AntlrLanguageServer.mapWorkspaceEdit(improvement.edit);
            }
            if (improvement.command) {
                result.command = {
                    title: improvement.command.title,
                    command: improvement.command.command,
                };
                if (improvement.command.arguments !== undefined) {
                    result.command.arguments = improvement.command.arguments;
                }
            }

            return result;
        });
    }

    private async formatDocument(params: unknown, withRange: boolean,
        token: ICancellationToken): Promise<LspTextEdit[]> {
        const context = withRange ? "textDocument/rangeFormatting" : "textDocument/formatting";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);
        const options = AntlrLanguageServer.formattingOptions(
            AntlrLanguageServer.requiredField(record, "options", context),
            context,
        );
        const edits = withRange
            ? await this.service.formatDocument(uri, options, AntlrLanguageServer.range(
                AntlrLanguageServer.requiredField(record, "range", context),
                context,
            ), token)
            : await this.service.formatDocument(uri, options, undefined, token);

        return AntlrLanguageServer.mapTextEdits(edits);
    }

    private async diagnostics(params: unknown, token: ICancellationToken): Promise<LspDocumentDiagnosticReport> {
        const context = "textDocument/diagnostic";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.documentUri(record, context);
        const diagnostics = await this.service.getDiagnostics(uri, token);

        return {
            kind: "full",
            items: diagnostics.map((diagnostic) => {
                return AntlrLanguageServer.mapDiagnostic(diagnostic);
            }),
        };
    }

    private async symbolInfo(params: unknown, token: ICancellationToken): Promise<ISymbolInfo | undefined> {
        const context = "antlr/getSymbolInfo";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const symbolName = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "symbolName", context),
            context,
        );

        return this.service.getSymbolInfo(uri, symbolName, token);
    }

    private async symbolAtPosition(params: unknown, token: ICancellationToken): Promise<ISymbolInfo | undefined> {
        const context = "antlr/getSymbolAtPosition";
        const record = AntlrLanguageServer.record(params, context);
        const { uri, position } = AntlrLanguageServer.uriPosition(record, context);

        return this.service.getSymbolAtPosition(uri, position, token);
    }

    private async enclosingSymbol(params: unknown, token: ICancellationToken): Promise<ISymbolInfo | undefined> {
        const context = "antlr/getEnclosingSymbol";
        const record = AntlrLanguageServer.record(params, context);
        const { uri, position } = AntlrLanguageServer.uriPosition(record, context);
        const ruleScope = AntlrLanguageServer.requiredBoolean(
            AntlrLanguageServer.requiredField(record, "ruleScope", context),
            context,
        );

        return this.service.getEnclosingSymbol(uri, position, ruleScope, token);
    }

    private async symbolOccurrences(params: unknown, token: ICancellationToken): Promise<ISymbolInfo[]> {
        const context = "antlr/getSymbolOccurrences";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const symbolName = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "symbolName", context),
            context,
        );

        return this.service.getSymbolOccurrences(uri, symbolName, token);
    }

    private async referenceCount(params: unknown, token: ICancellationToken): Promise<number> {
        const context = "antlr/getReferenceCount";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const symbolName = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "symbolName", context),
            context,
        );

        return this.service.getReferenceCount(uri, symbolName, token);
    }

    private async ruleAtPosition(params: unknown, token: ICancellationToken): Promise<IRuleAtPosition | undefined> {
        const context = "antlr/getRuleAtPosition";
        const record = AntlrLanguageServer.record(params, context);
        const { uri, position } = AntlrLanguageServer.uriPosition(record, context);

        return this.service.getRuleAtPosition(uri, position, token);
    }

    private async railroadDiagram(params: unknown, token: ICancellationToken): Promise<IRailroadDiagramResult> {
        const context = "antlr/getRailroadDiagram";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const rule = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "rule", context),
            context,
        );
        const options = AntlrLanguageServer.railroadOptions(record.options, context);

        return this.service.getRailroadDiagram(uri, rule, options, token);
    }

    private async actions(params: unknown, token: ICancellationToken): Promise<ISymbolInfo[]> {
        const context = "antlr/getActions";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const type = AntlrLanguageServer.codeActionType(record.type, context);

        return this.service.getActions(uri, type, token);
    }

    private async lexTestInput(params: unknown, token: ICancellationToken): Promise<ILexTestResult> {
        const context = "antlr/lexTestInput";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const input = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "input", context),
            context,
        );
        const actionFile = AntlrLanguageServer.optionalString(record.actionFile, context);

        return this.service.lexTestInput(uri, input, actionFile, token);
    }

    private async parseTestInput(params: unknown, token: ICancellationToken): Promise<IParseTestResult> {
        const context = "antlr/parseTestInput";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const input = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "input", context),
            context,
        );
        const startRule = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "startRule", context),
            context,
        );
        const actionFile = AntlrLanguageServer.optionalString(record.actionFile, context);

        return this.service.parseTestInput(uri, input, startRule, actionFile, token);
    }

    private async generateSentences(params: unknown, token: ICancellationToken): Promise<string[]> {
        const context = "antlr/generateSentences";
        const record = AntlrLanguageServer.record(params, context);
        const uri = AntlrLanguageServer.uriField(record, context);
        const rule = AntlrLanguageServer.requiredString(
            AntlrLanguageServer.requiredField(record, "rule", context),
            context,
        );
        const options = AntlrLanguageServer.sentenceOptions(record.options, context);
        const sentences: string[] = [];
        for await (const sentence of this.service.generateSentences(uri, rule, options, token)) {
            if (token.isCancellationRequested) {
                throw new Error("Request cancelled.");
            }

            sentences.push(sentence);
        }

        return sentences;
    }
}
