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
