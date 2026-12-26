/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

// This file contains the handling for a single source file. It provides syntactic and semantic
// information, symbol lookups and more.

import * as path from "path";

import {
    CommonTokenStream, IntervalSet, ParserInterpreter, ParserRuleContext, ParseTree, TerminalNode, Token,
} from "antlr4ng";

import { BaseSymbol, CodeCompletionCore } from "antlr4-c3";

import { GrammarFormatter } from "antlr-format";

import { defineConfig, Tool, type ITargetGenerator } from "@antlr-ng/antlr-ng";

import {
    grammarTokens as ANTLRv4Lexer, grammarRules as ANTLRv4Parser, GrammarSyntaxParser,
} from "../language-service/syntax/GrammarSyntaxParser.js";

import {
    CodeActionType, DiagnosticType, GrammarType, IContextDetails, IDiagnosticEntry, IFormattingOptions,
    IGenerationOptions, ISymbolInfo, SymbolKind, type IRRDDiagramNode,
} from "../types.js";

import { AntlrNgFileSystem } from "./AntlrNgFileSystem.js";
import { DetailsListener } from "./DetailsListener.js";
import { GenerationListener } from "./GenerationListener.js";
import { SVGGenerator } from "./SVGGenerator.js";

import { ContextSymbolTable } from "./ContextSymbolTable.js";
import { BuiltInChannelSymbol } from "./parser-symbols/BuiltInChannelSymbol.js";
import { BuiltInModeSymbol } from "./parser-symbols/BuiltInModeSymbol.js";
import { BuiltInTokenSymbol } from "./parser-symbols/BuiltInTokenSymbol.js";
import { FragmentTokenSymbol } from "./parser-symbols/FragmentTokenSymbol.js";
import { RuleSymbol } from "./parser-symbols/RuleSymbol.js";
import { TokenSymbol } from "./parser-symbols/TokenSymbol.js";
import { VirtualTokenSymbol } from "./parser-symbols/VirtualTokenSymbol.js";

import { BackendUtils } from "./BackendUtils.js";
import { printableUnicodePoints } from "./Unicode.js";

import { getKindFromSymbol, type ISourceContext } from "./helpers.js";

interface ITargetGeneratorConstructor {
    readonly language: string;
    readonly languageSpecifiers: string[];
    new(): ITargetGenerator;
}

/** One source context per file. Source contexts can reference each other (e.g. for symbol lookups). */
export class SourceContext implements ISourceContext {
    private static globalSymbols = new ContextSymbolTable("Global Symbols", { allowDuplicateSymbols: false });

    private static printableChars: IntervalSet | undefined;

    public symbolTable: ContextSymbolTable;
    public sourceId: string;
    public info: IContextDetails = {
        type: GrammarType.Unknown,
        unreferencedRules: [],
        imports: [],
    };

    /* @internal */
    public diagnostics: IDiagnosticEntry[] = [];

    private references: SourceContext[] = []; // Contexts referencing us.

    // Grammar syntax parsing.
    private readonly syntax = new GrammarSyntaxParser();

    private tree: ParserRuleContext | undefined; // The root context from the last parse run.
    private source = "";

    private svgGenerator = new SVGGenerator();

    public constructor(public fileName: string) {
        this.sourceId = path.basename(fileName, path.extname(fileName));
        this.symbolTable = new ContextSymbolTable(this.sourceId, { allowDuplicateSymbols: true }, this);

        // Initialize static global symbol table, if not yet done.
        const eof = SourceContext.globalSymbols.resolveSync("EOF");
        if (!eof) {
            SourceContext.globalSymbols.addNewSymbolOfType(BuiltInChannelSymbol, undefined,
                "DEFAULT_TOKEN_CHANNEL");
            SourceContext.globalSymbols.addNewSymbolOfType(BuiltInChannelSymbol, undefined, "HIDDEN");
            SourceContext.globalSymbols.addNewSymbolOfType(BuiltInTokenSymbol, undefined, "EOF");
            SourceContext.globalSymbols.addNewSymbolOfType(BuiltInModeSymbol, undefined, "DEFAULT_MODE");
        }

    }

    public static initialize(): void {
        SourceContext.printableChars = printableUnicodePoints({});
    }

    public get sourceText(): string {
        return this.source;
    }

    private get parser(): ParserInterpreter {
        return this.syntax.parser;
    }

    private get tokenStream(): CommonTokenStream {
        return this.syntax.tokens;
    }

    public get hasErrors(): boolean {
        for (const diagnostic of this.diagnostics) {
            if (diagnostic.type === DiagnosticType.Error) {
                return true;
            }
        }

        return false;
    }

    public symbolAtPosition(column: number, row: number, limitToChildren: boolean): ISymbolInfo | undefined {
        if (!this.tree) {
            return undefined;
        }

        const terminal = BackendUtils.parseTreeFromPosition(this.tree, column, row);
        if (!terminal || !(terminal instanceof TerminalNode)) {
            return undefined;
        }

        // If limitToChildren is set we only want to show info for symbols in specific contexts.
        // These are contexts which are used as subrules in rule definitions.
        if (!limitToChildren) {
            return this.getSymbolInfo(terminal.getText());
        }

        let parent = (terminal.parent as ParserRuleContext);
        if (parent.ruleIndex === ANTLRv4Parser.RULE_identifier) {
            parent = (parent.parent!);
        }

        switch (parent.ruleIndex) {
            case ANTLRv4Parser.RULE_ruleref:
            case ANTLRv4Parser.RULE_terminalDef: {
                let symbol = this.symbolTable.symbolContainingContext(terminal);
                if (symbol) {
                    // This is only the reference to a symbol. See if that symbol exists actually.
                    symbol = this.resolveSymbol(symbol.name);
                    if (symbol) {
                        return this.getSymbolInfo(symbol);
                    }
                }

                break;
            }

            case ANTLRv4Parser.RULE_actionBlock:
            case ANTLRv4Parser.RULE_ruleAction:
            case ANTLRv4Parser.RULE_lexerCommandExpr:
            case ANTLRv4Parser.RULE_optionValue:
            case ANTLRv4Parser.RULE_delegateGrammar:
            case ANTLRv4Parser.RULE_modeSpec:
            case ANTLRv4Parser.RULE_setElement: {
                const symbol = this.symbolTable.symbolContainingContext(terminal);
                if (symbol) {
                    return this.getSymbolInfo(symbol);
                }

                break;
            }

            case ANTLRv4Parser.RULE_lexerCommand:
            case ANTLRv4Parser.RULE_lexerCommandName: {
                const symbol = this.symbolTable.symbolContainingContext(terminal);
                if (symbol) {
                    return this.getSymbolInfo(symbol);
                }

                break;
            }

            default: {
                break;
            }
        }

        return undefined;
    }

    /**
     * Returns the symbol at the given position or one of its outer scopes.
     *
     * @param column The position within a source line.
     * @param row The source line index.
     * @param ruleScope If true find the enclosing rule (if any) and return it's range, instead of the directly
     *                  enclosing scope.
     *
     * @returns The symbol at the given position (if there's any).
     */
    public enclosingSymbolAtPosition(column: number, row: number, ruleScope: boolean): ISymbolInfo | undefined {
        if (!this.tree) {
            return undefined;
        }

        let context = BackendUtils.parseTreeFromPosition(this.tree, column, row);
        if (!context) {
            return undefined;
        }

        if (context instanceof TerminalNode) {
            context = context.parent;
        }

        if (ruleScope) {
            let run: ParseTree | null = context;
            while (run instanceof ParserRuleContext
                && run.ruleIndex !== ANTLRv4Parser.RULE_parserRuleSpec
                && run.ruleIndex !== ANTLRv4Parser.RULE_optionsSpec
                && run.ruleIndex !== ANTLRv4Parser.RULE_lexerRuleSpec) {
                run = run.parent;
            }
            if (run instanceof ParserRuleContext) {
                context = run;
            }
        }

        if (context) {
            const symbol = this.symbolTable.symbolWithContextSync(context);
            if (symbol) {
                return this.symbolTable.getSymbolInfo(symbol);
            }
        }

        return undefined;
    }

    public listTopLevelSymbols(includeDependencies: boolean): ISymbolInfo[] {
        return this.symbolTable.listTopLevelSymbols(includeDependencies);
    }

    /**
     * Returns a list of actions of a specific kind from the context's symbol table.
     *
     * @param type The type of list to return.
     *
     * @returns The list of actions.
     */
    public listActions(type: CodeActionType): ISymbolInfo[] {
        return this.symbolTable.listActions(type);
    }

    /**
     * Returns numbers of registered actions of each kind.
     *
     * @returns An object containing the individual action counts.
     */
    public getActionCounts(): Map<CodeActionType, number> {
        return this.symbolTable.getActionCounts();
    }

    public async getCodeCompletionCandidates(column: number, row: number): Promise<ISymbolInfo[]> {
        const core = new CodeCompletionCore(this.parser);
        core.showResult = false;
        core.ignoredTokens = new Set<number>([
            ANTLRv4Lexer.TOKEN_REF,
            ANTLRv4Lexer.RULE_REF,
            ANTLRv4Lexer.LEXER_CHAR_SET,
            ANTLRv4Lexer.DOC_COMMENT,
            ANTLRv4Lexer.BLOCK_COMMENT,
            ANTLRv4Lexer.LINE_COMMENT,
            ANTLRv4Lexer.INT,
            ANTLRv4Lexer.STRING_LITERAL,
            ANTLRv4Lexer.UNTERMINATED_STRING_LITERAL,
            ANTLRv4Lexer.MODE,
            ANTLRv4Lexer.COLON,
            ANTLRv4Lexer.COLONCOLON,
            ANTLRv4Lexer.COMMA,
            ANTLRv4Lexer.SEMI,
            ANTLRv4Lexer.LPAREN,
            ANTLRv4Lexer.RPAREN,
            ANTLRv4Lexer.RBRACE,
            ANTLRv4Lexer.GT,
            ANTLRv4Lexer.DOLLAR,
            ANTLRv4Lexer.RANGE,
            ANTLRv4Lexer.DOT,
            ANTLRv4Lexer.AT,
            ANTLRv4Lexer.POUND,
            ANTLRv4Lexer.NOT,
            ANTLRv4Lexer.ID,
            ANTLRv4Lexer.WS,
            ANTLRv4Lexer.END_ARGUMENT,
            ANTLRv4Lexer.UNTERMINATED_ARGUMENT,
            ANTLRv4Lexer.ARGUMENT_CONTENT,
            ANTLRv4Lexer.ACTION,
            ANTLRv4Lexer.UNTERMINATED_CHAR_SET,
            Token.EOF,
        ]);

        core.preferredRules = new Set([
            ANTLRv4Parser.RULE_argActionBlock,
            ANTLRv4Parser.RULE_actionBlock,
            ANTLRv4Parser.RULE_terminalDef,
            ANTLRv4Parser.RULE_lexerCommandName,
            ANTLRv4Parser.RULE_identifier,
            ANTLRv4Parser.RULE_ruleref,
        ]);

        // Search the token index which covers our caret position.
        let index: number;
        this.tokenStream.fill();
        for (index = 0; ; ++index) {
            const token = this.tokenStream.get(index);
            //console.log(token.toString());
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

        const candidates = core.collectCandidates(index);
        const result: ISymbolInfo[] = [];

        candidates.tokens.forEach((following: number[], type: number) => {
            switch (type) {
                case ANTLRv4Lexer.RARROW: {
                    result.push({
                        kind: SymbolKind.Operator,
                        name: "->",
                        description: "Lexer action introducer",
                        source: this.fileName,
                    });

                    break;
                }
                case ANTLRv4Lexer.LT: {
                    result.push({
                        kind: SymbolKind.Operator,
                        name: "< key = value >",
                        description: "Rule element option",
                        source: this.fileName,
                    });

                    break;
                }
                case ANTLRv4Lexer.ASSIGN: {
                    result.push({
                        kind: SymbolKind.Operator,
                        name: "=",
                        description: "Variable assignment",
                        source: this.fileName,
                    });

                    break;
                }

                case ANTLRv4Lexer.QUESTION: {
                    result.push({
                        kind: SymbolKind.Operator,
                        name: "?",
                        description: "Zero or one repetition operator",
                        source: this.fileName,
                    });
                    break;
                }

                case ANTLRv4Lexer.STAR: {
                    result.push({
                        kind: SymbolKind.Operator,
                        name: "*",
                        description: "Zero or more repetition operator",
                        source: this.fileName,
                    });

                    break;
                }

                case ANTLRv4Lexer.PLUS_ASSIGN: {
                    result.push({
                        kind: SymbolKind.Operator,
                        name: "+=",
                        description: "Variable list addition",
                        source: this.fileName,
                    });

                    break;
                }

                case ANTLRv4Lexer.PLUS: {
                    result.push({
                        kind: SymbolKind.Operator,
                        name: "+",
                        description: "One or more repetition operator",
                        source: this.fileName,
                    });

                    break;
                }

                case ANTLRv4Lexer.OR: {
                    result.push({
                        kind: SymbolKind.Operator,
                        name: "|",
                        description: "Rule alt separator",
                        source: this.fileName,
                    });
                    break;
                }

                default: {
                    const value = this.parser.vocabulary.getDisplayName(type) ?? "";
                    result.push({
                        kind: SymbolKind.Keyword,
                        name: value.startsWith("'") ? value.substring(1, value.length - 1) : value, // Remove quotes.
                        source: this.fileName,
                    });

                    break;
                }
            }
        });

        const promises: Array<Promise<BaseSymbol[] | undefined>> = [];
        candidates.rules.forEach((candidateRule, key) => {
            switch (key) {
                case ANTLRv4Parser.RULE_argActionBlock: {
                    result.push({
                        kind: SymbolKind.Arguments,
                        name: "[ argument action code ]",
                        source: this.fileName,
                        definition: undefined,
                        description: undefined,
                    });
                    break;
                }

                case ANTLRv4Parser.RULE_actionBlock: {
                    result.push({
                        kind: SymbolKind.ParserAction,
                        name: "{ action code }",
                        source: this.fileName,
                        definition: undefined,
                        description: undefined,
                    });

                    // Include predicates only when we are in a lexer or parser element.
                    const list = candidateRule.ruleList;
                    if (list[list.length - 1] === ANTLRv4Parser.RULE_lexerElement) {
                        result.push({
                            kind: SymbolKind.LexerPredicate,
                            name: "{ predicate }?",
                            source: this.fileName,
                            definition: undefined,
                            description: undefined,
                        });
                    } else if (list[list.length - 1] === ANTLRv4Parser.RULE_element) {
                        result.push({
                            kind: SymbolKind.ParserPredicate,
                            name: "{ predicate }?",
                            source: this.fileName,
                            definition: undefined,
                            description: undefined,
                        });
                    }

                    break;
                }

                case ANTLRv4Parser.RULE_terminalDef: { // Lexer rules.
                    promises.push(this.symbolTable.getAllSymbols(BuiltInTokenSymbol));
                    promises.push(this.symbolTable.getAllSymbols(VirtualTokenSymbol));
                    promises.push(this.symbolTable.getAllSymbols(TokenSymbol));

                    // Include fragment rules only when referenced from a lexer rule.
                    const list = candidateRule.ruleList;
                    if (list[list.length - 1] === ANTLRv4Parser.RULE_lexerAtom) {
                        promises.push(this.symbolTable.getAllSymbols(FragmentTokenSymbol));
                    }

                    break;
                }

                case ANTLRv4Parser.RULE_lexerCommandName: {
                    ["channel", "skip", "more", "mode", "push", "pop"].forEach((symbol) => {
                        result.push({
                            kind: SymbolKind.Keyword,
                            name: symbol,
                            source: this.fileName,
                            definition: undefined,
                            description: undefined,
                        });
                    });
                    break;
                }

                case ANTLRv4Parser.RULE_ruleref: {
                    promises.push(this.symbolTable.getAllSymbols(RuleSymbol));

                    break;
                }

                case ANTLRv4Parser.RULE_identifier: {
                    // Identifiers can be a lot of things. We only handle special cases here.
                    // More concrete identifiers should be captured by rules further up in the call chain.
                    const list = candidateRule.ruleList;
                    switch (list[list.length - 1]) {
                        case ANTLRv4Parser.RULE_option: {
                            ["superClass", "language", "tokenVocab", "TokenLabelType", "contextSuperClass",
                                "caseInsensitive", "exportMacro"]
                                .forEach((symbol) => {
                                    result.push({
                                        kind: SymbolKind.Option,
                                        name: symbol,
                                        source: this.fileName,
                                        definition: undefined,
                                        description: undefined,
                                    });
                                });
                            break;
                        }

                        case ANTLRv4Parser.RULE_action_: {
                            ["header", "members", "preinclude", "postinclude", "context", "declarations", "definitions",
                                "listenerpreinclude", "listenerpostinclude", "listenerdeclarations", "listenermembers",
                                "listenerdefinitions", "baselistenerpreinclude", "baselistenerpostinclude",
                                "baselistenerdeclarations", "baselistenermembers", "baselistenerdefinitions",
                                "visitorpreinclude", "visitorpostinclude", "visitordeclarations", "visitormembers",
                                "visitordefinitions", "basevisitorpreinclude", "basevisitorpostinclude",
                                "basevisitordeclarations", "basevisitormembers", "basevisitordefinitions"]
                                .forEach((symbol) => {
                                    result.push({
                                        kind: SymbolKind.Keyword,
                                        name: symbol,
                                        source: this.fileName,
                                        definition: undefined,
                                        description: undefined,
                                    });
                                });

                            break;
                        }

                        default: {
                            break;
                        }
                    }

                    break;
                }

                default: {
                    break;
                }
            }

        });

        const symbolLists = await Promise.all(promises);
        symbolLists.forEach((symbols) => {
            if (symbols) {
                symbols.forEach((symbol) => {
                    if (symbol.name !== "EOF") {
                        result.push({
                            kind: getKindFromSymbol(symbol),
                            name: symbol.name,
                            source: this.fileName,
                            definition: undefined,
                            description: undefined,
                        });
                    }
                });
            }
        });

        return result;
    }

    /**
     * Should be called on every change to keep the input stream up to date, particularly for code completion.
     * This call doesn't do any expensive processing (parse() does).
     *
     * @param source The new content of the editor.
     */
    public setText(source: string): void {
        this.source = source;
        this.syntax.setText(source);
    }

    public parse(): string[] {
        this.info.type = GrammarType.Unknown;
        this.info.imports.length = 0;
        this.info.unreferencedRules = [];

        this.symbolTable.clear();
        this.symbolTable.addDependencies(SourceContext.globalSymbols);

        this.tree = this.syntax.parse();

        const grammarDecl = BackendUtils.childContext(this.tree, ANTLRv4Parser.RULE_grammarDecl);
        const typeContext = grammarDecl
            ? BackendUtils.childContext(grammarDecl, ANTLRv4Parser.RULE_grammarType)
            : undefined;
        if (typeContext) {
            if (BackendUtils.terminalNode(typeContext, ANTLRv4Lexer.LEXER)) {
                this.info.type = GrammarType.Lexer;
            } else if (BackendUtils.terminalNode(typeContext, ANTLRv4Lexer.PARSER)) {
                this.info.type = GrammarType.Parser;
            } else {
                this.info.type = GrammarType.Combined;
            }
        }

        this.symbolTable.tree = this.tree;
        const listener = new DetailsListener(this.symbolTable, this.info.imports);
        listener.process(this.tree);

        return this.info.imports;
    }

    public getContextInfo(): IContextDetails {
        this.info.unreferencedRules = this.symbolTable.getUnreferencedSymbols();

        return this.info;
    }

    public getDiagnostics(): IDiagnosticEntry[] {
        return this.diagnostics;
    }

    /**
     * Finds the railroad diagram model for the given rule in this context.
     *
     * @param ruleName The name of the rule for which to return the model.
     * @param strip A string representing a regular expression to strip parts of rule names in the diagram.
     * @param wrapAfter The number of characters after sequences are wrapped (if > 0).
     *
     * @returns the railroad diagram model and a flag indicating if the diagram contains wrapped content, or
     *          undefined when the rule is not defined in this context.
     */
    public findRRDScript(ruleName: string, strip: RegExp, wrapAfter: number):
        [IRRDDiagramNode, boolean] | undefined {
        if (!this.tree) {
            return undefined;
        }

        const [diagram, wrapped, found] = this.svgGenerator.generate(this.tree, ruleName, strip, wrapAfter);

        return found ? [diagram, wrapped] : undefined;
    }

    /**
     * @returns the railroad diagram model and a flag indicating if the diagram contains wrapped content.
     *
     * @param ruleName The name of the rule for which to return the model.
     * @param strip A string representing a regular expression to strip parts of rule names in the diagram.
     * @param wrapAfter The number of characters after sequences are wrapped (if > 0).
     */
    public getRRDScript(ruleName: string, strip: RegExp, wrapAfter: number): [IRRDDiagramNode, boolean] {
        return this.findRRDScript(ruleName, strip, wrapAfter) ?? [{
            kind: "diagram",
            complex: true,
            item: { kind: "comment", text: "<empty alt>", cls: "rrd-warning" },
        }, false];
    }

    /**
     * Add this context to the list of referencing contexts in the given context.
     *
     * @param context The context to add.
     */
    public addAsReferenceTo(context: SourceContext): void {
        // Check for mutual inclusion. References are organized like a mesh.
        const pipeline: SourceContext[] = [context];
        while (pipeline.length > 0) {
            const current = pipeline.shift();
            if (!current) {
                continue;
            }

            if (current.references.includes(this)) {
                return; // Already in the list.
            }

            pipeline.push(...current.references);
        }
        context.references.push(this);
        this.symbolTable.addDependencies(context.symbolTable);
    }

    /**
     * Remove the given context from our list of dependencies.
     *
     * @param context The context to remove.
     */
    public removeDependency(context: SourceContext): void {
        const index = context.references.indexOf(this);
        if (index > -1) {
            context.references.splice(index, 1);
        }
        this.symbolTable.removeDependency(context.symbolTable);
    }

    public getReferenceCount(symbol: string): number {
        let result = this.symbolTable.getReferenceCount(symbol);

        for (const reference of this.references) {
            result += reference.getReferenceCount(symbol);
        }

        return result;
    }

    public async getAllSymbols(recursive: boolean): Promise<BaseSymbol[]> {
        // The symbol table returns symbols of itself and those it depends on (if recursive is true).
        const result = await this.symbolTable.getAllSymbols(BaseSymbol, !recursive);

        // Add also symbols from contexts referencing us, this time not recursive
        // as we have added our content already.
        for (const reference of this.references) {
            const symbols = await reference.symbolTable.getAllSymbols(BaseSymbol, true);
            symbols.forEach((value) => {
                result.push(value);
            });
        }

        return result;
    }

    /**
     * Similar like `enclosingRangeForSymbol` but returns the rule's name and index, if found.
     *
     * @param column The position within a line.
     * @param row The line index.
     *
     * @returns A rule name and its index if found.
     */
    public ruleFromPosition(column: number, row: number): [string | undefined, number | undefined] {
        if (!this.tree) {
            return [undefined, undefined];
        }

        const tree = BackendUtils.parseTreeFromPosition(this.tree, column, row);
        if (!tree) {
            return [undefined, undefined];
        }

        let current: ParseTree | null = tree;
        while (current && !(current instanceof ParserRuleContext)) {
            current = current.parent;
        }

        if (!current) {
            return [undefined, undefined];
        }

        let context: ParserRuleContext | null = current;
        while (context && context.ruleIndex !== ANTLRv4Parser.RULE_parserRuleSpec
            && context.ruleIndex !== ANTLRv4Parser.RULE_lexerRuleSpec) {
            context = context.parent;
        }

        if (context instanceof ParserRuleContext && context.ruleIndex === ANTLRv4Parser.RULE_parserRuleSpec) {
            const token = BackendUtils.terminalNode(context, ANTLRv4Lexer.RULE_REF);
            if (!token) {
                return [undefined, undefined];
            }

            return [token.getText(), undefined];
        }

        if (context instanceof ParserRuleContext && context.ruleIndex === ANTLRv4Parser.RULE_lexerRuleSpec) {
            const token = BackendUtils.terminalNode(context, ANTLRv4Lexer.TOKEN_REF);
            if (!token) {
                return [undefined, undefined];
            }

            return [token.getText(), undefined];
        }

        return [undefined, undefined];
    }

    /**
     * Generates target files for the grammar managed in this context and all its dependencies with antlr-ng.
     *
     * @param dependencies A list of additional grammars which need generation too.
     * @param options Options to customize the generation process.
     *
     * @returns List of names of all participating files.
     */
    public async generate(dependencies: Set<SourceContext>, options: IGenerationOptions): Promise<string[]> {
        const baseDir = options.baseDir?.length ? options.baseDir : process.cwd();

        dependencies.add(this);

        const fileList: string[] = [];
        const grammarFiles: string[] = [];
        const sourceOverrides = new Map<string, string>();
        for (const dependency of dependencies) {
            const resolvedFileName = path.resolve(baseDir, dependency.fileName);
            fileList.push(dependency.fileName);
            grammarFiles.push(resolvedFileName);
            sourceOverrides.set(resolvedFileName, dependency.sourceText);
        }

        const outputDir = options.outputDir?.length
            ? path.resolve(baseDir, options.outputDir)
            : path.dirname(path.resolve(baseDir, this.fileName));
        const grammarLanguage = this.getGrammarLanguage();
        const language = options.language?.length ? options.language : grammarLanguage ?? "Java";
        const generators = await this.createTargetGenerators(language);
        const libDir = options.libDir?.length ? path.resolve(baseDir, options.libDir) : baseDir;

        const tool = new Tool(new AntlrNgFileSystem(sourceOverrides));
        const listener = new GenerationListener(dependencies, tool.errorManager, baseDir);
        tool.errorManager.addListener(listener);

        const generateListener = options.listeners === undefined || options.listeners;
        const generateVisitor = options.visitors === true;
        const needsDeclarationFile = generators.some((generator) => {
            return generator.needsDeclarationFile === true;
        });

        const configuration = defineConfig({
            grammarFiles,
            lib: libDir,
            generationOptions: {
                outputDirectory: outputDir,
                generateListener,
                generateVisitor,
                generateBaseListener: true,
                generateBaseVisitor: true,
                generateInterpreterData: true,
                generateDeclarationFile: needsDeclarationFile,
                package: options.package ?? "",
            },
            generators,
            grammarOptions: options.language?.length || grammarLanguage === undefined ? { language } : undefined,
        });

        try {
            tool.generate(configuration);
        } catch (error) {
            if (error instanceof Error) {
                throw new Error(error.message, { cause: error });
            }

            throw new Error(String(error), { cause: error });
        }

        if (listener.toolErrors.length > 0) {
            throw new Error(listener.toolErrors.join("\n"));
        }

        return fileList;
    }

    public getSymbolInfo(symbol: string | BaseSymbol): ISymbolInfo | undefined {
        return this.symbolTable.getSymbolInfo(symbol);
    }

    public resolveSymbol(symbolName: string): BaseSymbol | undefined {
        return this.symbolTable.resolveSync(symbolName, false);
    }

    public formatGrammar(options: IFormattingOptions, start: number, stop: number): [string, number, number] {
        const formatter = new GrammarFormatter(this.source);

        return formatter.formatGrammar(options, start, stop);
    }

    private getGrammarLanguage(): string | undefined {
        if (!this.tree) {
            return undefined;
        }

        for (const prequel of BackendUtils.childContexts(this.tree, ANTLRv4Parser.RULE_prequelConstruct)) {
            const optionsSpec = BackendUtils.childContext(prequel, ANTLRv4Parser.RULE_optionsSpec);
            if (!optionsSpec) {
                continue;
            }

            for (const option of BackendUtils.childContexts(optionsSpec, ANTLRv4Parser.RULE_option)) {
                const identifier = BackendUtils.childContext(option, ANTLRv4Parser.RULE_identifier);
                if (identifier?.getText() === "language") {
                    return BackendUtils.childContext(option, ANTLRv4Parser.RULE_optionValue)?.getText();
                }
            }
        }

        return undefined;
    }

    private async createTargetGenerators(language: string): Promise<ITargetGenerator[]> {
        if (language.toLowerCase() === "none") {
            return [];
        }

        const [generatorsModule, typeScriptGeneratorModule] = await Promise.all([
            import("@antlr-ng/antlr-ng-default-generators"),
            import("./NullableContextTypeScriptTargetGenerator.js"),
        ]);
        const constructors: ITargetGeneratorConstructor[] = [
            generatorsModule.JavaTargetGenerator,
            generatorsModule.CppTargetGenerator,
            generatorsModule.CSharpTargetGenerator,
            generatorsModule.DartTargetGenerator,
            generatorsModule.GoTargetGenerator,
            generatorsModule.PHPTargetGenerator,
            generatorsModule.Python3TargetGenerator,
            generatorsModule.SwiftTargetGenerator,
            typeScriptGeneratorModule.NullableContextTypeScriptTargetGenerator,
        ];
        const name = language.toLowerCase();
        const constructor = constructors.find((candidate) => {
            return candidate.language.toLowerCase() === name
                || candidate.languageSpecifiers.some((specifier) => {
                    return specifier.toLowerCase() === name;
                });
        });

        if (constructor) {
            return [new constructor()];
        }

        // Let antlr-ng report the unsupported language with the list of available target generators.
        return constructors.map((candidate) => {
            return new candidate();
        });
    }

    /**
     * Convert an interval set to a list of ranges, consumable by a human.
     *
     * @param set The set to convert.
     * @returns A list of strings, one for each defined interval.
     */
    private intervalSetToStrings(set: IntervalSet): string[] {
        const result: string[] = [];

        /**
         * Return a readable representation of a code point. The input can be anything from the
         * full Unicode range.
         *
         * @param char The code point to convert.
         *
         * @returns The string representation of the character.
         */
        const characterRepresentation = (char: number): string => {
            if (char < 0) {
                return "EOF";
            }

            const printableChars = SourceContext.printableChars ??= printableUnicodePoints({});
            if (printableChars.contains(char)) {
                return "'" + String.fromCodePoint(char) + "'";
            }

            const value = char.toString(16).toUpperCase();

            return value.length > 4 ? `\\u{${value}}` : "\\u" + value.padStart(4, "0");
        };

        for (const interval of set) {
            let entry = characterRepresentation(interval.start);
            if (interval.start !== interval.stop) {
                entry += " - " + characterRepresentation(interval.stop);
            }
            result.push(entry);
        }

        return result;
    }
}
