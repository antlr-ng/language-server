/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See the LICENSE file in the project root for license information.
 */

import type { GrammarType, SymbolKind } from "./language-service/api/enums.js";

export { CodeActionType, GrammarType, SymbolKind } from "./language-service/api/enums.js";
export type {
    IATNGraphData, IATNLink, IATNNode, IFormattingOptions, IGenerationOptions, IRRDNode, IRRDDiagramNode,
    IRuleMappings, ISentenceGenerationOptions, PredicateFunction,
} from "./language-service/api/types.js";

/** Multiple symbol kinds can be involved in a symbol lookup. */
export enum SymbolGroupKind {
    TokenRef,
    RuleRef,
    LexerMode,
    TokenChannel,
}

/**
 * A range within a text, using the backend conventions: 1-based rows and 0-based columns. Just like the range object
 * in VS Code the end position is not included in the range.
 */
export interface ILexicalRange {
    start: { column: number; row: number; };
    end: { column: number; row: number; };
}

/** The definition of a single symbol (range and content it is made of). */
export interface IDefinition {
    text: string;
    range: ILexicalRange;
}

/** Symbol information as produced by the legacy syntax backend. */
export interface ISymbolInfo {
    kind: SymbolKind;
    name: string;
    source: string;
    definition?: IDefinition;

    /** Used for code completion. Provides a small description for certain symbols. */
    description?: string;
}

/** Diagnostic severity levels of the backend. */
export enum DiagnosticType {
    Hint,
    Info,
    Warning,
    Error,
}

/** One diagnostic entry produced by a backend generation run. */
export interface IDiagnosticEntry {
    type: DiagnosticType;
    message: string;
    range: ILexicalRange;
}

/**
 * Contains a number of values for a lexer token. Used when constructing a token list and parse trees in the debugger.
 */
export interface ILexerToken {
    [key: string]: string | number | boolean | object;

    text: string;
    type: number;
    name: string;

    /** Literal name from the token vocabulary (empty when the token has no literal name). */
    literalName: string;

    /** True for tokens without a symbolic name, such as implicit literal tokens in parser rules. */
    implicit: boolean;
    line: number;

    /** Offset in the line. */
    offset: number;
    channel: number;
    tokenIndex: number;
    startIndex: number;
    stopIndex: number;
}

/**
 * Describes a range in an input stream (character indexes in a char stream or token indexes in a token stream).
 * Indexes can be < 0 if there's no input representation for a tree node (e.g. when it did not match anything).
 */
export interface IIndexRange {
    startIndex: number;
    stopIndex: number;
    length: number;
}

/**
 * The nodes of a parse tree, as created by the debugger. Each node stands either for an invoked rule, a terminal node
 * or an error node.
 */
export interface IParseTreeNode {
    type: "rule" | "terminal" | "error";

    /** A unique id for D3.js. */
    id: number;

    /** Only valid for the rule node type. */
    ruleIndex?: number;
    name: string;
    start?: ILexerToken;
    stop?: ILexerToken;
    range?: IIndexRange;

    /** Only valid for non-rule nodes. */
    symbol?: ILexerToken;

    /** Only valid for terminal nodes: the node displays an implicit literal token with its literal text. */
    implicit?: boolean;

    /** Only valid for error nodes: the message reported by the interpreter. */
    error?: string;

    /** Available for all node types, but empty for non-rule types. */
    children: IParseTreeNode[];
}

/** Grammar details reported by the backend. */
export interface IContextDetails {
    type: GrammarType;
    unreferencedRules: string[];
    imports: string[];
}

/** Self diagnostics of the backend, used in tests. */
export interface ISelfDiagnostics {
    contextCount: number;
}
