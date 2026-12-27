/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { ParserRuleContext, TerminalNode, type ParseTree } from "antlr4ng";

import { SymbolKind } from "../api/enums.js";
import { GrammarSyntaxHelpers } from "../refactoring/GrammarSyntaxHelpers.js";
import { grammarRules, grammarTokens } from "../syntax/GrammarSyntaxParser.js";
import { GrammarSymbol } from "./GrammarSymbol.js";
import type { GrammarSymbolTable } from "./GrammarSymbolTable.js";

/** Walks a grammar syntax tree and populates a symbol table with definitions and references. */
export class GrammarSymbolListener {
    private symbolStack: GrammarSymbol[] = [];

    public constructor(private symbolTable: GrammarSymbolTable) {
    }

    private static unquote(input: string, quoteChar = "\""): string {
        if (input.startsWith(quoteChar) && input.endsWith(quoteChar)) {
            return input.slice(1, input.length - 1);
        }

        return input;
    }

    /**
     * Walks the given parse tree and collects all grammar symbols.
     *
     * @param tree The grammar syntax tree.
     */
    public process(tree: ParserRuleContext): void {
        this.visitContext(tree);
    }

    private visitContext(context: ParserRuleContext): void {
        this.enterRule(context);

        for (const child of context.children) {
            if (child instanceof TerminalNode) {
                this.visitTerminal(child);
            } else if (child instanceof ParserRuleContext) {
                this.visitContext(child);
            }
        }

        this.exitRule(context);
    }

    private enterRule(context: ParserRuleContext): void {
        switch (context.ruleIndex) {
            case grammarRules.RULE_parserRuleSpec: {
                const name = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.RULE_REF);
                if (name) {
                    this.pushSymbol(SymbolKind.ParserRule, context, name.getText(), name);
                }
                break;
            }

            case grammarRules.RULE_ruleBlock:
            case grammarRules.RULE_lexerRuleBlock:
            case grammarRules.RULE_block: {
                this.pushSymbol(SymbolKind.Unknown, context, "", context);
                break;
            }

            case grammarRules.RULE_lexerRuleSpec: {
                const name = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.TOKEN_REF);
                if (name) {
                    const kind = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.FRAGMENT)
                        ? SymbolKind.FragmentLexerToken
                        : SymbolKind.LexerRule;
                    this.pushSymbol(kind, context, name.getText(), name);
                }
                break;
            }

            case grammarRules.RULE_alternative:
            case grammarRules.RULE_lexerAlt: {
                this.pushSymbol(SymbolKind.Unknown, context, "", context);
                break;
            }

            case grammarRules.RULE_optionsSpec: {
                this.pushSymbol(SymbolKind.Unknown, context, "options", context);
                break;
            }

            case grammarRules.RULE_lexerCommand: {
                const nameContext = GrammarSyntaxHelpers.childContext(context, grammarRules.RULE_lexerCommandName);
                this.pushSymbol(SymbolKind.LexerCommand, context, nameContext?.getText() ?? "",
                    nameContext ?? context);
                break;
            }

            default: {
                break;
            }
        }
    }

    private exitRule(context: ParserRuleContext): void {
        switch (context.ruleIndex) {
            case grammarRules.RULE_parserRuleSpec:
            case grammarRules.RULE_lexerRuleSpec:
            case grammarRules.RULE_ruleBlock:
            case grammarRules.RULE_lexerRuleBlock:
            case grammarRules.RULE_block:
            case grammarRules.RULE_alternative:
            case grammarRules.RULE_lexerAlt:
            case grammarRules.RULE_optionsSpec: {
                this.popSymbol();
                break;
            }

            case grammarRules.RULE_tokensSpec: {
                this.collectIdentifiers(context, SymbolKind.VirtualLexerToken);
                break;
            }

            case grammarRules.RULE_channelsSpec: {
                this.collectIdentifiers(context, SymbolKind.TokenChannel);
                break;
            }

            case grammarRules.RULE_terminalDef: {
                const token = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.TOKEN_REF);
                if (token) {
                    this.addSymbol(SymbolKind.TokenReference, context, token.getText(), token);
                    this.symbolTable.incrementSymbolRefCount(token.getText());
                } else {
                    const literal = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.STRING_LITERAL);
                    if (literal) {
                        const refName = GrammarSymbolListener.unquote(literal.getText(), "'");
                        this.addSymbol(SymbolKind.Terminal, literal, refName, literal);
                    }
                }
                break;
            }

            case grammarRules.RULE_ruleref: {
                const token = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.RULE_REF);
                if (token) {
                    this.addSymbol(SymbolKind.RuleReference, context, token.getText(), token);
                    this.symbolTable.incrementSymbolRefCount(token.getText());
                }
                break;
            }

            case grammarRules.RULE_setElement: {
                const token = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.TOKEN_REF);
                if (token) {
                    this.addSymbol(SymbolKind.TokenReference, context, token.getText(), token);
                    this.symbolTable.incrementSymbolRefCount(token.getText());
                }
                break;
            }

            case grammarRules.RULE_modeSpec: {
                const identifier = GrammarSyntaxHelpers.childContext(context, grammarRules.RULE_identifier);
                if (identifier) {
                    this.addSymbol(SymbolKind.LexerMode, context, identifier.getText(), identifier);
                }
                break;
            }

            case grammarRules.RULE_delegateGrammar: {
                const identifiers = GrammarSyntaxHelpers.childContexts(context, grammarRules.RULE_identifier);
                const identifier = identifiers.at(-1);
                if (identifier) {
                    this.addSymbol(SymbolKind.Import, identifier, identifier.getText(), identifier);
                } else {
                    const literal = GrammarSyntaxHelpers.terminalNode(context, grammarTokens.STRING_LITERAL);
                    if (literal) {
                        const name = GrammarSymbolListener.unquote(literal.getText(), "'");
                        this.addSymbol(SymbolKind.Import, literal, name, literal);
                    }
                }
                break;
            }

            case grammarRules.RULE_option: {
                const identifier = GrammarSyntaxHelpers.childContext(context, grammarRules.RULE_identifier);
                const valueContext = GrammarSyntaxHelpers.childContext(context, grammarRules.RULE_optionValue);
                const valueNode = valueContext?.getChild(0) ?? null;
                if (identifier && valueContext && valueNode) {
                    const option = identifier.getText();
                    const value = valueContext.getText();
                    if (option === "tokenVocab" && this.symbolTable.name !== value) {
                        const symbol = this.addSymbol(SymbolKind.TokenVocab, valueNode, option, valueNode);
                        symbol.value = value;
                    }
                }
                break;
            }

            case grammarRules.RULE_actionBlock: {
                this.exitActionBlock(context);
                break;
            }

            case grammarRules.RULE_argActionBlock: {
                this.exitArgActionBlock(context);
                break;
            }

            case grammarRules.RULE_ebnfSuffix: {
                this.addSymbol(SymbolKind.Unknown, context, context.getText(), context);
                break;
            }

            case grammarRules.RULE_lexerCommand: {
                const expression = GrammarSyntaxHelpers.childContext(context, grammarRules.RULE_lexerCommandExpr);
                const identifier = expression
                    ? GrammarSyntaxHelpers.childContext(expression, grammarRules.RULE_identifier)
                    : undefined;
                if (identifier) {
                    this.symbolTable.incrementSymbolRefCount(identifier.getText());
                }
                this.popSymbol();
                break;
            }

            case grammarRules.RULE_labeledElement: {
                const identifier = GrammarSyntaxHelpers.childContext(context, grammarRules.RULE_identifier);
                if (identifier) {
                    this.addSymbol(SymbolKind.Unknown, context, identifier.getText(), identifier);
                }
                break;
            }

            default: {
                break;
            }
        }
    }

    private collectIdentifiers(context: ParserRuleContext, kind: SymbolKind): void {
        const idList = GrammarSyntaxHelpers.childContext(context, grammarRules.RULE_idList);
        if (!idList) {
            return;
        }

        for (const identifier of GrammarSyntaxHelpers.childContexts(idList, grammarRules.RULE_identifier)) {
            this.addSymbol(kind, identifier, identifier.getText(), identifier);
        }
    }

    private get ruleName(): string {
        return this.symbolStack.length === 0 ? "" : this.symbolStack[0].name;
    }

    private exitActionBlock(context: ParserRuleContext): void {
        let run: ParseTree | null = context.parent;

        while (run) {
            if (!(run instanceof ParserRuleContext)) {
                run = run.parent;
                continue;
            }

            switch (run.ruleIndex) {
                case grammarRules.RULE_optionValue: {
                    return;
                }

                case grammarRules.RULE_action_: {
                    let prefix = "";

                    const actionScopeName = GrammarSyntaxHelpers.childContext(run, grammarRules.RULE_actionScopeName);
                    if (actionScopeName) {
                        prefix = actionScopeName.getText() + "::";
                    }

                    const identifier = GrammarSyntaxHelpers.childContext(run, grammarRules.RULE_identifier);
                    if (identifier) {
                        this.addActionSymbol(SymbolKind.GlobalNamedAction, context, prefix + identifier.getText());
                    }

                    return;
                }

                case grammarRules.RULE_exceptionHandler: {
                    this.addActionSymbol(SymbolKind.ExceptionAction, context, "");

                    return;
                }

                case grammarRules.RULE_finallyClause: {
                    this.addActionSymbol(SymbolKind.FinallyAction, context, "");

                    return;
                }

                case grammarRules.RULE_ruleAction: {
                    this.addActionSymbol(SymbolKind.LocalNamedAction, context, this.ruleName);

                    return;
                }

                case grammarRules.RULE_lexerElement: {
                    const kind = GrammarSyntaxHelpers.terminalNode(run, grammarTokens.QUESTION)
                        ? SymbolKind.LexerPredicate
                        : SymbolKind.LexerAction;
                    this.addActionSymbol(kind, context, "");

                    return;
                }

                case grammarRules.RULE_element: {
                    const kind = GrammarSyntaxHelpers.terminalNode(run, grammarTokens.QUESTION)
                        ? SymbolKind.ParserPredicate
                        : SymbolKind.ParserAction;
                    this.addActionSymbol(kind, context, "");

                    return;
                }

                default: {
                    run = run.parent;
                    break;
                }
            }
        }
    }

    private exitArgActionBlock(context: ParserRuleContext): void {
        if (this.symbolStack.length === 0) {
            return;
        }

        let run: ParseTree | null = context.parent;
        while (run && run !== this.symbolStack[0].context) {
            run = run.parent;
        }

        if (run instanceof ParserRuleContext) {
            switch (run.ruleIndex) {
                case grammarRules.RULE_exceptionHandler: {
                    this.addSymbol(SymbolKind.Arguments, context, "exceptionHandler", context);
                    break;
                }

                case grammarRules.RULE_finallyClause: {
                    this.addSymbol(SymbolKind.Arguments, context, "finallyClause", context);
                    break;
                }

                case grammarRules.RULE_ruleReturns: {
                    this.addSymbol(SymbolKind.Arguments, context, "ruleReturns", context);
                    break;
                }

                case grammarRules.RULE_localsSpec: {
                    this.addSymbol(SymbolKind.Arguments, context, "localsSpec", context);
                    break;
                }

                case grammarRules.RULE_ruleref: {
                    this.addSymbol(SymbolKind.Arguments, context, "ruleRef", context);
                    break;
                }

                case grammarRules.RULE_parserRuleSpec: {
                    this.addSymbol(SymbolKind.Arguments, context, "parserRuleSpec", context);
                    break;
                }

                default: {
                    break;
                }
            }
        }
    }

    private visitTerminal(node: TerminalNode): void {
        if (this.currentSymbol()?.kind === SymbolKind.LexerCommand) {
            return;
        }

        switch (node.symbol.type) {
            case grammarTokens.COLON:
            case grammarTokens.COLONCOLON:
            case grammarTokens.COMMA:
            case grammarTokens.SEMI:
            case grammarTokens.LPAREN:
            case grammarTokens.RPAREN:
            case grammarTokens.RBRACE:
            case grammarTokens.RARROW:
            case grammarTokens.LT:
            case grammarTokens.GT:
            case grammarTokens.ASSIGN:
            case grammarTokens.QUESTION:
            case grammarTokens.STAR:
            case grammarTokens.PLUS_ASSIGN:
            case grammarTokens.PLUS:
            case grammarTokens.OR:
            case grammarTokens.DOLLAR:
            case grammarTokens.RANGE:
            case grammarTokens.DOT:
            case grammarTokens.AT:
            case grammarTokens.POUND:
            case grammarTokens.NOT: {
                this.addSymbol(SymbolKind.Operator, node, node.getText(), node);
                break;
            }

            default: {
                break;
            }
        }
    }

    private currentSymbol(): GrammarSymbol | undefined {
        return this.symbolStack.at(-1);
    }

    private addActionSymbol(kind: SymbolKind, context: ParserRuleContext, name: string): GrammarSymbol {
        const symbol = this.addSymbol(kind, context, name, context);
        symbol.description = context.getText();

        return symbol;
    }

    private addSymbol(kind: SymbolKind, context: ParseTree, name: string, rangeContext: ParseTree): GrammarSymbol {
        const symbol = this.symbolTable.addNewSymbolOfType(
            GrammarSymbol,
            this.currentSymbol(),
            name,
            kind,
        );
        symbol.context = context;
        this.setOffsets(symbol, rangeContext);

        return symbol;
    }

    private pushSymbol(kind: SymbolKind, context: ParseTree, name: string, rangeContext: ParseTree): GrammarSymbol {
        const symbol = this.addSymbol(kind, context, name, rangeContext);
        this.symbolStack.push(symbol);

        return symbol;
    }

    private popSymbol(): GrammarSymbol | undefined {
        return this.symbolStack.pop();
    }

    private setOffsets(symbol: GrammarSymbol, context: ParseTree): void {
        if (context instanceof TerminalNode) {
            const token = context.symbol;
            if (token.start >= 0 && token.stop >= token.start) {
                symbol.startOffset = token.start;
                symbol.endOffset = token.stop + 1;
            }

            return;
        }

        if (context instanceof ParserRuleContext) {
            const start = context.start?.start;
            const stop = context.stop?.stop;
            if (start !== undefined && stop !== undefined && start >= 0 && stop >= start) {
                symbol.startOffset = start;
                symbol.endOffset = stop + 1;
            }
        }
    }
}
