/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { ParserRuleContext, TerminalNode, type ParseTree } from "antlr4ng";

import { TextUtilities } from "@antlr-ng/language-server-framework";

import type { IDocumentLink, IFoldingRange, IPosition, IRange, ISelectionRange } from "../api/types.js";
import { GrammarSyntaxHelpers } from "../refactoring/GrammarSyntaxHelpers.js";
import { GrammarSyntaxParser, grammarRules } from "./GrammarSyntaxParser.js";

/** Resolves a grammar reference to the URI of the referenced file, or undefined if it cannot be resolved. */
export type GrammarReferenceResolver = (reference: string, isPath: boolean,
    isTokenVocab: boolean) => string | undefined;

/** A grammar reference such as an import or a `tokenVocab` option value. */
export interface IGrammarReference {
    value: string;
    isPath: boolean;
    isTokenVocab: boolean;
}

/** Syntax-only features (document links, folding and selection ranges) computed from the grammar syntax tree. */
export class GrammarSyntaxFeatures {
    /**
     * Computes document links for grammar imports, `tokenVocab` options and grammar file paths.
     *
     * @param text The grammar document text.
     * @param resolve Resolves a grammar reference to a target URI.
     *
     * @returns The resolved document links in source order.
     */
    public static documentLinks(text: string, resolve: GrammarReferenceResolver): IDocumentLink[] {
        const tree = GrammarSyntaxFeatures.parse(text);
        const links: IDocumentLink[] = [];
        for (const delegate of GrammarSyntaxHelpers.contextsOfRule(tree, grammarRules.RULE_delegateGrammar)) {
            const link = GrammarSyntaxFeatures.importLink(text, delegate, resolve);
            if (link) {
                links.push(link);
            }
        }

        for (const option of GrammarSyntaxHelpers.contextsOfRule(tree, grammarRules.RULE_option)) {
            const name = GrammarSyntaxHelpers.childContext(option, grammarRules.RULE_identifier);
            if (!name || GrammarSyntaxHelpers.identifierText(name) !== "tokenVocab") {
                continue;
            }

            const value = GrammarSyntaxHelpers.childContext(option, grammarRules.RULE_optionValue);
            if (!value) {
                continue;
            }

            const reference = GrammarSyntaxFeatures.optionReference(text, value);
            if (!reference) {
                continue;
            }

            const target = resolve(reference.value, reference.isPath, true);
            if (target) {
                links.push({ range: reference.range, target });
            }
        }

        links.sort((lhs, rhs) => {
            return lhs.range.start.line - rhs.range.start.line
                || lhs.range.start.character - rhs.range.start.character;
        });

        return links;
    }

    /**
     * Computes multi-line folding ranges for rules, options blocks and action blocks.
     *
     * @param text The grammar document text.
     *
     * @returns The folding ranges sorted by start line.
     */
    public static foldingRanges(text: string): IFoldingRange[] {
        const tree = GrammarSyntaxFeatures.parse(text);
        const ruleIndexes = [
            grammarRules.RULE_parserRuleSpec,
            grammarRules.RULE_lexerRuleSpec,
            grammarRules.RULE_optionsSpec,
            grammarRules.RULE_actionBlock,
        ];
        const ranges = new Map<string, IFoldingRange>();
        for (const ruleIndex of ruleIndexes) {
            for (const context of GrammarSyntaxHelpers.contextsOfRule(tree, ruleIndex)) {
                const range = GrammarSyntaxFeatures.foldingRangeForContext(text, context);
                if (range) {
                    ranges.set(`${range.startLine}:${range.endLine}`, range);
                }
            }
        }

        return [...ranges.values()].sort((lhs, rhs) => {
            return lhs.startLine - rhs.startLine || rhs.endLine - lhs.endLine;
        });
    }

    /**
     * Computes selection ranges for the given cursor positions.
     *
     * @param text The grammar document text.
     * @param positions The cursor positions.
     *
     * @returns One selection range chain per requested position.
     */
    public static selectionRanges(text: string, positions: IPosition[]): ISelectionRange[] {
        const tree = GrammarSyntaxFeatures.parse(text);

        return positions.map((position) => {
            return GrammarSyntaxFeatures.selectionRangeAt(tree, text, position);
        });
    }

    /**
     * Collects grammar import and `tokenVocab` references from a grammar document.
     *
     * @param text The grammar document text.
     *
     * @returns The grammar references in source order.
     */
    public static grammarReferences(text: string): IGrammarReference[] {
        const tree = GrammarSyntaxFeatures.parse(text);
        const result: IGrammarReference[] = [];
        for (const delegate of GrammarSyntaxHelpers.contextsOfRule(tree, grammarRules.RULE_delegateGrammar)) {
            const identifiers = GrammarSyntaxHelpers.childContexts(delegate, grammarRules.RULE_identifier);
            const identifier = identifiers.at(-1);
            if (identifier) {
                const reference = GrammarSyntaxFeatures.identifierReference(text, identifier);
                if (reference) {
                    result.push({ value: reference.value, isPath: false, isTokenVocab: false });
                }

                continue;
            }

            const literal = GrammarSyntaxHelpers.collectTerminals(delegate).find((terminal) => {
                return GrammarSyntaxFeatures.isStringLiteral(terminal.symbol.text);
            });
            if (literal) {
                const reference = GrammarSyntaxFeatures.stringReference(text, literal);
                if (reference) {
                    result.push({ value: reference.value, isPath: true, isTokenVocab: false });
                }
            }
        }

        for (const option of GrammarSyntaxHelpers.contextsOfRule(tree, grammarRules.RULE_option)) {
            const name = GrammarSyntaxHelpers.childContext(option, grammarRules.RULE_identifier);
            if (!name || GrammarSyntaxHelpers.identifierText(name) !== "tokenVocab") {
                continue;
            }

            const value = GrammarSyntaxHelpers.childContext(option, grammarRules.RULE_optionValue);
            if (!value) {
                continue;
            }

            const reference = GrammarSyntaxFeatures.optionReference(text, value);
            if (reference) {
                result.push({ value: reference.value, isPath: reference.isPath, isTokenVocab: true });
            }
        }

        return result;
    }

    private static isStringLiteral(value: string | undefined): value is string {
        if (!value || value.length < 2) {
            return false;
        }

        return (value.startsWith("'") && value.endsWith("'"))
            || (value.startsWith("\"") && value.endsWith("\""));
    }

    private static parse(text: string): ParserRuleContext {
        const parser = new GrammarSyntaxParser();
        parser.setText(text);

        return parser.parse();
    }

    private static terminalRange(text: string, terminal: TerminalNode, stripQuotes: boolean): IRange {
        let start = terminal.symbol.start;
        let end = terminal.symbol.stop + 1;
        if (stripQuotes) {
            start++;
            end--;
        }

        return GrammarSyntaxHelpers.toRange(text, start, end);
    }

    private static identifierReference(text: string, identifier: ParserRuleContext): {
        value: string;
        range: IRange;
    } | undefined {
        const terminal = GrammarSyntaxHelpers.collectTerminals(identifier).at(0);
        if (!terminal) {
            return undefined;
        }

        return {
            value: terminal.symbol.text ?? "",
            range: GrammarSyntaxFeatures.terminalRange(text, terminal, false),
        };
    }

    private static stringReference(text: string, terminal: TerminalNode): {
        value: string;
        range: IRange;
    } | undefined {
        const raw = terminal.symbol.text;
        if (!GrammarSyntaxFeatures.isStringLiteral(raw)) {
            return undefined;
        }

        return {
            value: raw.substring(1, raw.length - 1),
            range: GrammarSyntaxFeatures.terminalRange(text, terminal, true),
        };
    }

    private static importLink(text: string, context: ParserRuleContext,
        resolve: GrammarReferenceResolver): IDocumentLink | undefined {
        const identifiers = GrammarSyntaxHelpers.childContexts(context, grammarRules.RULE_identifier);
        const identifier = identifiers.at(-1);
        if (identifier) {
            const reference = GrammarSyntaxFeatures.identifierReference(text, identifier);
            if (!reference) {
                return undefined;
            }

            const target = resolve(reference.value, false, false);

            return target ? { range: reference.range, target } : undefined;
        }

        const literal = GrammarSyntaxHelpers.collectTerminals(context).find((terminal) => {
            return GrammarSyntaxFeatures.isStringLiteral(terminal.symbol.text);
        });
        if (!literal) {
            return undefined;
        }

        const reference = GrammarSyntaxFeatures.stringReference(text, literal);
        if (!reference) {
            return undefined;
        }

        const target = resolve(reference.value, true, false);

        return target ? { range: reference.range, target } : undefined;
    }

    private static optionReference(text: string, optionValue: ParserRuleContext): {
        value: string;
        isPath: boolean;
        range: IRange;
    } | undefined {
        const identifier = GrammarSyntaxHelpers.childContext(optionValue, grammarRules.RULE_identifier);
        if (identifier) {
            const reference = GrammarSyntaxFeatures.identifierReference(text, identifier);

            return reference ? { ...reference, isPath: false } : undefined;
        }

        const literal = GrammarSyntaxHelpers.collectTerminals(optionValue).find((terminal) => {
            return GrammarSyntaxFeatures.isStringLiteral(terminal.symbol.text);
        });
        if (!literal) {
            return undefined;
        }

        const reference = GrammarSyntaxFeatures.stringReference(text, literal);

        return reference ? { ...reference, isPath: true } : undefined;
    }

    private static foldingRangeForContext(text: string, context: ParserRuleContext): IFoldingRange | undefined {
        const start = GrammarSyntaxHelpers.startOffset(context);
        const end = GrammarSyntaxHelpers.endOffset(context);
        if (start < 0 || end <= start) {
            return undefined;
        }

        const startLine = TextUtilities.positionAt(text, start).line;
        const endLine = TextUtilities.positionAt(text, end - 1).line;
        if (endLine <= startLine) {
            return undefined;
        }

        return { startLine, endLine, kind: "region" };
    }

    private static selectionRangeAt(tree: ParserRuleContext, text: string, position: IPosition): ISelectionRange {
        const offset = TextUtilities.offsetAt(text, position);
        const node = GrammarSyntaxHelpers.nodeAt(tree, offset) ?? tree;
        const ranges: Array<{ range: IRange; start: number; end: number; }> = [];
        let current: ParseTree | null = node;
        while (current) {
            let start = -1;
            let end = -1;
            if (current instanceof TerminalNode) {
                const token = current.symbol;
                if (token.start >= 0 && token.stop >= token.start) {
                    start = token.start;
                    end = token.stop + 1;
                }
            } else if (current instanceof ParserRuleContext) {
                const contextStart = GrammarSyntaxHelpers.startOffset(current);
                const contextEnd = GrammarSyntaxHelpers.endOffset(current);
                if (contextStart >= 0 && contextEnd > contextStart) {
                    start = contextStart;
                    end = contextEnd;
                }
            }

            if (start >= 0 && end > start) {
                const previous = ranges.at(-1);
                const containsPrevious = !previous || (start <= previous.start && end >= previous.end);
                const isDuplicate = previous?.start === start && previous.end === end;
                if (containsPrevious && !isDuplicate) {
                    ranges.push({ range: GrammarSyntaxHelpers.toRange(text, start, end), start, end });
                }
            }

            current = current.parent;
        }

        let result: ISelectionRange | undefined;
        for (const entry of [...ranges].reverse()) {
            const selectionRange: ISelectionRange = { range: entry.range };
            if (result) {
                selectionRange.parent = result;
            }

            result = selectionRange;
        }

        return result ?? { range: { start: position, end: position } };
    }
}
