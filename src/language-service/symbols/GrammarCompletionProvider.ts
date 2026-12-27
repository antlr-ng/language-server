/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { CodeCompletionCore } from "antlr4-c3";
import { Token } from "antlr4ng";

import { SymbolKind } from "../api/enums.js";
import type { IPosition, ISymbolInfo } from "../api/types.js";
import { GrammarSyntaxParser, grammarRules, grammarTokens } from "../syntax/GrammarSyntaxParser.js";
import type { GrammarSymbolIndex } from "./GrammarSymbolIndex.js";

/** Computes grammar code completion candidates from the grammar syntax and symbol model. */
export class GrammarCompletionProvider {
    /**
     * Returns completion candidates at the given position.
     *
     * @param index The symbol index of the grammar document.
     * @param position The cursor position.
     *
     * @returns The completion candidates.
     */
    public static complete(index: GrammarSymbolIndex, position: IPosition): ISymbolInfo[] {
        const parser = new GrammarSyntaxParser();
        parser.setText(index.text);
        const core = new CodeCompletionCore(parser.parser);
        core.showResult = false;
        core.ignoredTokens = new Set<number>([
            grammarTokens.TOKEN_REF,
            grammarTokens.RULE_REF,
            grammarTokens.LEXER_CHAR_SET,
            grammarTokens.DOC_COMMENT,
            grammarTokens.BLOCK_COMMENT,
            grammarTokens.LINE_COMMENT,
            grammarTokens.INT,
            grammarTokens.STRING_LITERAL,
            grammarTokens.UNTERMINATED_STRING_LITERAL,
            grammarTokens.MODE,
            grammarTokens.COLON,
            grammarTokens.COLONCOLON,
            grammarTokens.COMMA,
            grammarTokens.SEMI,
            grammarTokens.LPAREN,
            grammarTokens.RPAREN,
            grammarTokens.RBRACE,
            grammarTokens.GT,
            grammarTokens.DOLLAR,
            grammarTokens.RANGE,
            grammarTokens.DOT,
            grammarTokens.AT,
            grammarTokens.POUND,
            grammarTokens.NOT,
            grammarTokens.ID,
            grammarTokens.WS,
            grammarTokens.END_ARGUMENT,
            grammarTokens.UNTERMINATED_ARGUMENT,
            grammarTokens.ARGUMENT_CONTENT,
            grammarTokens.ACTION,
            grammarTokens.UNTERMINATED_CHAR_SET,
            Token.EOF,
        ]);
        core.preferredRules = new Set([
            grammarRules.RULE_argActionBlock,
            grammarRules.RULE_actionBlock,
            grammarRules.RULE_terminalDef,
            grammarRules.RULE_lexerCommandName,
            grammarRules.RULE_identifier,
            grammarRules.RULE_ruleref,
        ]);

        const tokenStream = parser.tokens;
        tokenStream.fill();
        const row = position.line + 1;
        const column = position.character;
        let tokenIndex: number;
        for (tokenIndex = 0; ; ++tokenIndex) {
            const token = tokenStream.get(tokenIndex);
            if (token.type === Token.EOF || token.line > row) {
                break;
            }
            if (token.line < row) {
                continue;
            }
            const length = token.text ? token.text.length : 0;
            if ((token.column + length) >= column) {
                break;
            }
        }

        const candidates = core.collectCandidates(tokenIndex);
        const result: ISymbolInfo[] = [];
        const add = (kind: SymbolKind, name: string, description?: string): void => {
            const info: ISymbolInfo = {
                kind,
                name,
                uri: index.uri,
            };
            if (description !== undefined) {
                info.description = description;
            }
            result.push(info);
        };
        const deferred: Array<() => void> = [];

        candidates.tokens.forEach((_following: number[], type: number) => {
            switch (type) {
                case grammarTokens.RARROW: {
                    add(SymbolKind.Operator, "->", "Lexer action introducer");
                    break;
                }
                case grammarTokens.LT: {
                    add(SymbolKind.Operator, "< key = value >", "Rule element option");
                    break;
                }
                case grammarTokens.ASSIGN: {
                    add(SymbolKind.Operator, "=", "Variable assignment");
                    break;
                }
                case grammarTokens.QUESTION: {
                    add(SymbolKind.Operator, "?", "Zero or one repetition operator");
                    break;
                }
                case grammarTokens.STAR: {
                    add(SymbolKind.Operator, "*", "Zero or more repetition operator");
                    break;
                }
                case grammarTokens.PLUS_ASSIGN: {
                    add(SymbolKind.Operator, "+=", "Variable list addition");
                    break;
                }
                case grammarTokens.PLUS: {
                    add(SymbolKind.Operator, "+", "One or more repetition operator");
                    break;
                }
                case grammarTokens.OR: {
                    add(SymbolKind.Operator, "|", "Rule alt separator");
                    break;
                }
                default: {
                    const value = parser.parser.vocabulary.getDisplayName(type) ?? "";
                    const name = value.startsWith("'") ? value.substring(1, value.length - 1) : value;
                    add(SymbolKind.Keyword, name);
                    break;
                }
            }
        });

        candidates.rules.forEach((candidateRule, key) => {
            const ruleList = candidateRule.ruleList;
            const lastRule = ruleList[ruleList.length - 1];
            switch (key) {
                case grammarRules.RULE_argActionBlock: {
                    add(SymbolKind.Arguments, "[ argument action code ]");
                    break;
                }

                case grammarRules.RULE_actionBlock: {
                    add(SymbolKind.ParserAction, "{ action code }");
                    if (lastRule === grammarRules.RULE_lexerElement) {
                        add(SymbolKind.LexerPredicate, "{ predicate }?");
                    } else if (lastRule === grammarRules.RULE_element) {
                        add(SymbolKind.ParserPredicate, "{ predicate }?");
                    }
                    break;
                }

                case grammarRules.RULE_terminalDef: {
                    deferred.push(() => {
                        GrammarCompletionProvider.addSymbols(index, result,
                            SymbolKind.BuiltInLexerToken, SymbolKind.VirtualLexerToken, SymbolKind.LexerRule);
                        if (lastRule === grammarRules.RULE_lexerAtom) {
                            GrammarCompletionProvider.addSymbols(index, result, SymbolKind.FragmentLexerToken);
                        }
                    });
                    break;
                }

                case grammarRules.RULE_lexerCommandName: {
                    ["channel", "skip", "more", "mode", "push", "pop"].forEach((name) => {
                        add(SymbolKind.Keyword, name);
                    });
                    break;
                }

                case grammarRules.RULE_ruleref: {
                    deferred.push(() => {
                        GrammarCompletionProvider.addSymbols(index, result, SymbolKind.ParserRule);
                    });
                    break;
                }

                case grammarRules.RULE_identifier: {
                    if (lastRule === grammarRules.RULE_option) {
                        ["superClass", "language", "tokenVocab", "TokenLabelType", "contextSuperClass",
                            "caseInsensitive", "exportMacro"].forEach((name) => {
                            add(SymbolKind.Option, name);
                        });
                    } else if (lastRule === grammarRules.RULE_action_) {
                        ["header", "members", "preinclude", "postinclude", "context", "declarations",
                            "definitions", "listenerpreinclude", "listenerpostinclude", "listenerdeclarations",
                            "listenermembers", "listenerdefinitions", "baselistenerpreinclude",
                            "baselistenerpostinclude", "baselistenerdeclarations", "baselistenermembers",
                            "baselistenerdefinitions", "visitorpreinclude", "visitorpostinclude",
                            "visitordeclarations", "visitormembers", "visitordefinitions", "basevisitorpreinclude",
                            "basevisitorpostinclude", "basevisitordeclarations", "basevisitormembers",
                            "basevisitordefinitions"].forEach((name) => {
                            add(SymbolKind.Keyword, name);
                        });
                    }
                    break;
                }

                default: {
                    break;
                }
            }
        });

        for (const task of deferred) {
            task();
        }

        return result;
    }

    private static addSymbols(index: GrammarSymbolIndex, result: ISymbolInfo[], ...kinds: SymbolKind[]): void {
        for (const kind of kinds) {
            for (const symbol of index.getSymbolsOfKind(kind)) {
                if (symbol.name.length > 0 && symbol.name !== "EOF") {
                    result.push({
                        kind,
                        name: symbol.name,
                        uri: index.uri,
                    });
                }
            }
        }
    }
}
