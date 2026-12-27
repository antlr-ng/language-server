/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { type ISymbolTableOptions, SymbolTable } from "antlr4-c3";
import type { ParseTree } from "antlr4ng";

import { SymbolKind } from "../api/enums.js";
import type { IDefinition, IRange, ISymbolInfo } from "../api/types.js";
import { GrammarSymbol } from "./GrammarSymbol.js";

/** The grammar document that owns a symbol table. */
export interface IGrammarSymbolOwner {
    readonly fileName: string;
    readonly uri: string;
    readonly sourceId: string;

    /**
     * Computes the definition for a parse tree context.
     *
     * @param context The context to convert.
     * @param keepQuotes Whether surrounding quotes are kept in the definition text.
     *
     * @returns The definition, if the context has a source range.
     */
    definitionForContext(context: ParseTree | undefined, keepQuotes: boolean): IDefinition | undefined;

    /**
     * @returns The definition of the grammar declaration (grammar keyword and name).
     */
    grammarDefinition(): IDefinition | undefined;
}

/** One occurrence of a grammar symbol in the analyzed grammar graph. */
export interface IGrammarSymbolOccurrence {
    kind: SymbolKind;
    name: string;
    uri: string;
    range: IRange;
    definition?: IDefinition;
}

/** Server-owned symbol table for one grammar document, with optional dependency tables. */
export class GrammarSymbolTable extends SymbolTable {
    private symbolReferences = new Map<string, number>();

    public constructor(name: string, options: ISymbolTableOptions, public owner?: IGrammarSymbolOwner) {
        super(name, options);
    }

    public override clear(): void {
        this.symbolReferences.clear();
        super.clear();
    }

    /**
     * Returns information for the given symbol name or symbol instance.
     *
     * @param symbol The symbol name or symbol instance.
     *
     * @returns The symbol information, if the symbol can be resolved.
     */
    public getSymbolInfo(symbol: string | GrammarSymbol): ISymbolInfo | undefined {
        let candidate: GrammarSymbol | undefined;
        if (typeof symbol === "string") {
            const resolved = this.resolveSync(symbol);
            if (!(resolved instanceof GrammarSymbol)) {
                return undefined;
            }
            candidate = resolved;
        } else {
            candidate = symbol;
        }

        const kind = candidate.kind;
        if (kind === SymbolKind.TokenVocab || kind === SymbolKind.Import) {
            const lookupName = kind === SymbolKind.TokenVocab ? candidate.value : candidate.name;
            for (const dependency of this.dependencies) {
                if (dependency instanceof GrammarSymbolTable && dependency.owner?.sourceId.includes(lookupName)) {
                    const info: ISymbolInfo = {
                        kind,
                        name: candidate.name,
                        uri: dependency.owner.uri,
                    };
                    const definition = dependency.owner.grammarDefinition();
                    if (definition) {
                        info.definition = definition;
                    }

                    return info;
                }
            }
        }

        const info: ISymbolInfo = {
            kind,
            name: candidate.name,
            uri: this.owner?.uri ?? "",
        };
        if (this.owner) {
            const definition = this.owner.definitionForContext(candidate.context, true);
            if (definition) {
                info.definition = definition;
            }
        }
        if (candidate.description !== undefined) {
            info.description = candidate.description;
        }

        return info;
    }

    /**
     * Returns all symbols of a given kind.
     *
     * @param kind The symbol kind to collect.
     * @param localOnly Whether dependency tables are excluded.
     *
     * @returns The matching symbols in definition order.
     */
    public getSymbolsOfKind(kind: SymbolKind, localOnly = false): GrammarSymbol[] {
        const result = new Set<GrammarSymbol>();
        for (const entry of this.collectTableSymbols(localOnly)) {
            if (entry.symbol.kind === kind) {
                result.add(entry.symbol);
            }
        }

        return [...result];
    }

    /**
     * Lists the top-level grammar symbols in source order.
     *
     * @param localOnly Whether dependency tables are excluded.
     *
     * @returns The top-level symbol information.
     */
    public listTopLevelSymbols(localOnly = true): ISymbolInfo[] {
        const result: ISymbolInfo[] = [];
        const kinds = [
            SymbolKind.TokenVocab,
            SymbolKind.Import,
            SymbolKind.VirtualLexerToken,
            SymbolKind.FragmentLexerToken,
            SymbolKind.LexerRule,
            SymbolKind.LexerMode,
            SymbolKind.TokenChannel,
            SymbolKind.ParserRule,
        ];
        for (const kind of kinds) {
            for (const symbol of this.getSymbolsOfKind(kind, localOnly)) {
                const info = this.getSymbolInfo(symbol);
                if (info) {
                    result.push(info);
                }
            }
        }

        return result;
    }

    /**
     * @param symbolName The symbol name.
     *
     * @returns The number of references recorded in this table.
     */
    public getReferenceCount(symbolName: string): number {
        return this.symbolReferences.get(symbolName) ?? 0;
    }

    /**
     * Increments the reference count of a symbol.
     *
     * @param symbolName The referenced symbol name.
     */
    public incrementSymbolRefCount(symbolName: string): void {
        this.symbolReferences.set(symbolName, this.getReferenceCount(symbolName) + 1);
    }

    /**
     * Collects all occurrences of a symbol in this table and its dependencies.
     *
     * @param symbolName The symbol name.
     * @param localOnly Whether dependency tables are excluded.
     *
     * @returns The occurrences sorted by symbol kind.
     */
    public getOccurrences(symbolName: string, localOnly = false): IGrammarSymbolOccurrence[] {
        const result: IGrammarSymbolOccurrence[] = [];
        for (const entry of this.collectTableSymbols(localOnly)) {
            const symbol = entry.symbol;
            if (symbol.kind === SymbolKind.Terminal || symbol.name !== symbolName || !symbol.range
                || !entry.table.owner) {
                continue;
            }

            const occurrence: IGrammarSymbolOccurrence = {
                kind: symbol.kind,
                name: symbolName,
                uri: entry.table.owner.uri,
                range: symbol.range,
                definition: {
                    text: symbol.name,
                    range: symbol.range,
                },
            };
            result.push(occurrence);
        }

        return result.sort((lhs, rhs) => {
            return lhs.kind - rhs.kind;
        });
    }

    private collectTableSymbols(localOnly: boolean): Array<{ symbol: GrammarSymbol; table: GrammarSymbolTable; }> {
        const result: Array<{ symbol: GrammarSymbol; table: GrammarSymbolTable; }> = [];
        const visited = new Set<GrammarSymbolTable>();
        const collect = (table: GrammarSymbolTable): void => {
            if (visited.has(table)) {
                return;
            }
            visited.add(table);

            for (const symbol of table.getAllNestedSymbolsSync()) {
                if (symbol instanceof GrammarSymbol) {
                    result.push({ symbol, table });
                }
            }

            if (!localOnly) {
                for (const dependency of table.dependencies) {
                    if (dependency instanceof GrammarSymbolTable) {
                        collect(dependency);
                    }
                }
            }
        };
        collect(this);

        return result;
    }
}
