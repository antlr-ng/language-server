/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { ParserRuleContext, TerminalNode, type ParseTree, type Token } from "antlr4ng";
import { TextUtilities, type IPlatformService } from "@antlr-ng/language-server-framework";

import { SymbolKind } from "../api/enums.js";
import type {
    IDefinition, ILocation, IPosition, IRange, ISymbolInfo, ITextEdit, IWorkspaceEdit,
} from "../api/types.js";
import { GrammarSyntaxHelpers } from "../refactoring/GrammarSyntaxHelpers.js";
import { GrammarSyntaxParser, grammarRules, grammarTokens } from "../syntax/GrammarSyntaxParser.js";
import { GrammarSymbol } from "./GrammarSymbol.js";
import { GrammarSymbolListener } from "./GrammarSymbolListener.js";
import { GrammarSymbolTable, type IGrammarSymbolOccurrence, type IGrammarSymbolOwner } from "./GrammarSymbolTable.js";

/** Syntax-based symbol model for one grammar document, with links to its dependency grammars. */
export class GrammarSymbolIndex implements IGrammarSymbolOwner {
    public readonly fileName: string;
    public readonly uri: string;
    public readonly sourceId: string;
    public readonly text: string;
    public readonly symbolTable: GrammarSymbolTable;

    private readonly tree: ParserRuleContext;

    public constructor(uri: string, fileName: string, text: string, platform: IPlatformService) {
        this.uri = uri;
        this.fileName = fileName;
        this.sourceId = platform.basename(fileName, platform.extname(fileName));
        this.text = text;
        this.symbolTable = new GrammarSymbolTable(this.sourceId, { allowDuplicateSymbols: true }, this);

        const parser = new GrammarSyntaxParser();
        parser.setText(text);
        this.tree = parser.parse();

        const listener = new GrammarSymbolListener(this.symbolTable);
        listener.process(this.tree);
        this.applyRanges();
    }

    /**
     * Adds another grammar index as a resolution dependency.
     *
     * @param dependency The dependency index.
     */
    public addDependency(dependency: GrammarSymbolIndex): void {
        this.symbolTable.addDependencies(dependency.symbolTable);
    }

    /**
     * @returns The grammar declaration definition.
     */
    public grammarDefinition(): IDefinition | undefined {
        return this.definitionForContext(this.tree, true);
    }

    /**
     * Computes a definition for a parse tree context using 0-based positions and exclusive end positions.
     *
     * @param context The context to convert.
     * @param keepQuotes Whether surrounding quotes are kept.
     *
     * @returns The definition, if the context has a source range.
     */
    public definitionForContext(context: ParseTree | undefined, keepQuotes: boolean): IDefinition | undefined {
        if (!context) {
            return undefined;
        }

        let start = -1;
        let end = -1;
        if (context instanceof TerminalNode) {
            const token = context.symbol;
            if (token.start >= 0 && token.stop >= token.start) {
                start = token.start;
                end = token.stop + 1;
            }
        } else if (context instanceof ParserRuleContext) {
            start = GrammarSyntaxHelpers.startOffset(context);
            end = GrammarSyntaxHelpers.endOffset(context);
            if (context.ruleIndex === grammarRules.RULE_modeSpec) {
                const semi = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.SEMI);
                if (semi) {
                    end = semi.symbol.stop + 1;
                }
            } else if (context.ruleIndex === grammarRules.RULE_grammarSpec) {
                const grammarDecl = GrammarSyntaxHelpers.childContext(context, grammarRules.RULE_grammarDecl);
                const semi = grammarDecl
                    ? GrammarSyntaxHelpers.terminalNode(grammarDecl, grammarTokens.SEMI)
                    : undefined;
                if (grammarDecl && semi) {
                    end = semi.symbol.stop + 1;
                    const grammarType = GrammarSyntaxHelpers.childContext(grammarDecl, grammarRules.RULE_grammarType);
                    if (grammarType && GrammarSyntaxHelpers.startOffset(grammarType) >= 0) {
                        start = GrammarSyntaxHelpers.startOffset(grammarType);
                    }
                }
            }
        }

        if (start < 0 || end <= start || start >= this.text.length) {
            return undefined;
        }

        let definitionText = this.text.substring(start, Math.min(end, this.text.length));
        if (!keepQuotes && definitionText.length >= 2) {
            const quote = definitionText[0];
            if ((quote === "'" || quote === "\"" || quote === "`")
                && quote === definitionText[definitionText.length - 1]) {
                definitionText = definitionText.substring(1, definitionText.length - 1);
            }
        }

        return {
            text: definitionText,
            range: {
                start: TextUtilities.positionAt(this.text, start),
                end: TextUtilities.positionAt(this.text, Math.min(end, this.text.length)),
            },
        };
    }

    /**
     * Lists the top-level document symbols of this grammar.
     *
     * @returns The top-level symbols in source order.
     */
    public listTopLevelSymbols(): ISymbolInfo[] {
        return this.symbolTable.listTopLevelSymbols(true);
    }

    /**
     * Returns information for a symbol by name, including dependency grammars.
     *
     * @param symbolName The symbol name.
     *
     * @returns The symbol information, if found.
     */
    public getSymbolInfo(symbolName: string): ISymbolInfo | undefined {
        return this.symbolTable.getSymbolInfo(symbolName);
    }

    /**
     * Returns all symbols of a given kind, including dependency grammars unless `localOnly` is set.
     *
     * @param kind The requested symbol kind.
     * @param localOnly Whether dependency symbols are excluded.
     *
     * @returns The matching symbols.
     */
    public getSymbolsOfKind(kind: SymbolKind, localOnly = false): GrammarSymbol[] {
        return this.symbolTable.getSymbolsOfKind(kind, localOnly);
    }

    /**
     * Returns all underlying grammar symbols of this document in source order.
     *
     * @returns The local grammar symbols.
     */
    public getLocalSymbols(): GrammarSymbol[] {
        return this.localSymbols();
    }

    /**
     * Returns the symbol at the given position, resolving references to their definitions.
     *
     * @param position The document position.
     * @param limitToChildren Whether only grammar element contexts are considered.
     *
     * @returns The symbol information, if any.
     */
    public getSymbolAtPosition(position: IPosition, limitToChildren = true): ISymbolInfo | undefined {
        const candidate = this.findSymbolAtPosition(position);
        if (candidate) {
            const resolved = this.resolveCandidate(candidate);
            if (resolved) {
                return resolved.table.getSymbolInfo(resolved.symbol);
            }

            return undefined;
        }

        if (!limitToChildren) {
            const terminal = this.terminalAtPosition(position);
            if (terminal) {
                return this.symbolTable.getSymbolInfo(terminal.getText());
            }
        }

        return undefined;
    }

    /**
     * Returns the enclosing symbol at the given position.
     *
     * @param position The document position.
     * @param ruleScope Whether to return the enclosing rule instead of the direct scope.
     *
     * @returns The enclosing symbol information, if any.
     */
    public getEnclosingSymbol(position: IPosition, ruleScope: boolean): ISymbolInfo | undefined {
        let context = this.nodeAtPosition(this.tree, position);
        if (!context) {
            return undefined;
        }

        if (context instanceof TerminalNode) {
            context = context.parent ?? undefined;
        }

        if (ruleScope && context instanceof ParserRuleContext) {
            let run: ParseTree | null = context;
            while (run instanceof ParserRuleContext
                && run.ruleIndex !== grammarRules.RULE_parserRuleSpec
                && run.ruleIndex !== grammarRules.RULE_optionsSpec
                && run.ruleIndex !== grammarRules.RULE_lexerRuleSpec) {
                run = run.parent;
            }

            if (run instanceof ParserRuleContext) {
                context = run;
            }
        }

        if (!context) {
            return undefined;
        }

        const symbol = this.symbolTable.symbolWithContextSync(context);
        if (symbol instanceof GrammarSymbol) {
            return this.symbolTable.getSymbolInfo(symbol);
        }

        return undefined;
    }

    /**
     * Returns the definition location for the symbol at the given position.
     *
     * @param position The document position.
     *
     * @returns The definition location, if any.
     */
    public getDefinitionAtPosition(position: IPosition): ILocation | undefined {
        const candidate = this.findSymbolAtPosition(position);
        if (!candidate) {
            return undefined;
        }

        const resolved = this.resolveCandidate(candidate);
        if (!resolved) {
            return undefined;
        }

        const info = resolved.table.getSymbolInfo(resolved.symbol);
        if (!info?.definition) {
            return undefined;
        }

        return {
            uri: info.uri,
            range: info.definition.range,
        };
    }

    /**
     * Returns all references and the definition of the symbol at the given position.
     *
     * @param position The document position.
     *
     * @returns The symbol occurrences as locations.
     */
    public getReferencesAtPosition(position: IPosition): ILocation[] {
        const candidate = this.findSymbolAtPosition(position);
        if (!candidate) {
            return [];
        }

        const resolved = this.resolveCandidate(candidate);
        if (!resolved) {
            return [];
        }

        return this.getOccurrences(resolved.symbol.name).map((occurrence) => {
            return { uri: occurrence.uri, range: occurrence.range };
        });
    }

    /**
     * Returns rename edits for the symbol at the given position.
     *
     * @param position The document position.
     * @param newName The new symbol name.
     *
     * @returns The workspace edit, if the symbol can be resolved.
     */
    public getRenameEditsAtPosition(position: IPosition, newName: string): IWorkspaceEdit | undefined {
        const candidate = this.findSymbolAtPosition(position);
        if (!candidate) {
            return undefined;
        }

        const resolved = this.resolveCandidate(candidate);
        if (!resolved) {
            return undefined;
        }

        const changes: Record<string, ITextEdit[]> = {};
        for (const occurrence of this.getOccurrences(resolved.symbol.name)) {
            changes[occurrence.uri] ??= [];
            changes[occurrence.uri].push({
                range: occurrence.range,
                newText: newName,
            });
        }

        return { changes };
    }

    /**
     * Collects all occurrences of a symbol in this grammar and its dependency grammars.
     *
     * @param symbolName The symbol name.
     *
     * @returns The symbol occurrences.
     */
    public getOccurrences(symbolName: string): IGrammarSymbolOccurrence[] {
        return this.symbolTable.getOccurrences(symbolName, false);
    }

    /**
     * @param symbolName The symbol name.
     *
     * @returns The number of references to the symbol in this grammar.
     */
    public getReferenceCount(symbolName: string): number {
        return this.symbolTable.getReferenceCount(symbolName);
    }

    private applyRanges(): void {
        for (const symbol of this.localSymbols()) {
            if (symbol.startOffset >= 0 && symbol.endOffset > symbol.startOffset) {
                symbol.range = this.rangeForOffsets(symbol.startOffset, symbol.endOffset);
            }
        }
    }

    private localSymbols(): GrammarSymbol[] {
        return this.symbolTable.getAllNestedSymbolsSync().filter((symbol): symbol is GrammarSymbol => {
            return symbol instanceof GrammarSymbol;
        });
    }

    private rangeForOffsets(start: number, end: number): IRange {
        return {
            start: TextUtilities.positionAt(this.text, start),
            end: TextUtilities.positionAt(this.text, Math.min(end, this.text.length)),
        };
    }

    private findSymbolAtPosition(position: IPosition): GrammarSymbol | undefined {
        const offset = TextUtilities.offsetAt(this.text, position);
        let best: GrammarSymbol | undefined;
        let bestLength = Number.MAX_SAFE_INTEGER;
        for (const symbol of this.localSymbols()) {
            if (symbol.startOffset < 0 || symbol.endOffset <= symbol.startOffset) {
                continue;
            }

            if (offset < symbol.startOffset || offset >= symbol.endOffset) {
                continue;
            }

            const length = symbol.endOffset - symbol.startOffset;
            if (length < bestLength || (length === bestLength && best !== undefined
                && this.kindPriority(symbol.kind) < this.kindPriority(best.kind))) {
                best = symbol;
                bestLength = length;
            }
        }

        return best;
    }

    private kindPriority(kind: SymbolKind): number {
        switch (kind) {
            case SymbolKind.Unknown: {
                return 3;
            }

            case SymbolKind.Operator: {
                return 2;
            }

            default: {
                return 1;
            }
        }
    }

    private resolveCandidate(candidate: GrammarSymbol): {
        symbol: GrammarSymbol;
        table: GrammarSymbolTable;
    } | undefined {
        if (candidate.kind === SymbolKind.RuleReference || candidate.kind === SymbolKind.TokenReference) {
            const resolved = this.symbolTable.resolveSync(candidate.name, false);
            if (resolved instanceof GrammarSymbol && resolved.symbolTable instanceof GrammarSymbolTable) {
                return { symbol: resolved, table: resolved.symbolTable };
            }

            return undefined;
        }

        const table = candidate.symbolTable;
        if (!(table instanceof GrammarSymbolTable)) {
            return undefined;
        }

        return { symbol: candidate, table };
    }

    private terminalAtPosition(position: IPosition): TerminalNode | undefined {
        const offset = TextUtilities.offsetAt(this.text, position);

        return GrammarSyntaxHelpers.terminalAtOffset(this.tree, offset);
    }

    private nodeAtPosition(node: ParseTree, position: IPosition): ParseTree | undefined {
        const row = position.line + 1;
        if (node instanceof TerminalNode) {
            const token = node.symbol;
            const end = this.tokenEndPosition(token);
            if (token.line > row || (token.line === row && position.character < token.column)) {
                return undefined;
            }

            if (end.line < row || (end.line === row && position.character > end.column)) {
                return undefined;
            }

            return node;
        }

        if (!(node instanceof ParserRuleContext) || !node.start || !node.stop) {
            return undefined;
        }

        if (node.start.line > row || (node.start.line === row && position.character < node.start.column)) {
            return undefined;
        }

        const end = this.tokenEndPosition(node.stop);
        if (end.line < row || (end.line === row && position.character > end.column)) {
            return undefined;
        }

        for (const child of node.children) {
            if (child instanceof ParserRuleContext || child instanceof TerminalNode) {
                const result = this.nodeAtPosition(child, position);
                if (result) {
                    return result;
                }
            }
        }

        return node;
    }

    private tokenEndPosition(token: Token): { line: number; column: number; } {
        const text = token.text ?? "";
        let line = token.line;
        let column = token.column;
        for (let index = 0; index < text.length; index++) {
            const code = text.charCodeAt(index);
            if (code === 10) {
                line++;
                column = 0;
            } else if (code !== 13) {
                column++;
            }
        }

        return { line, column };
    }
}
