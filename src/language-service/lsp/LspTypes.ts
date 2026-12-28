/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import type { Command, WorkspaceEdit } from "@antlr-ng/language-server-framework";

import type {
    CodeActionType, IAnalysisChangedEvent, IAnalysisSnapshot, IGrammarInfo, IPosition, IRefactoringRequest,
    IRailroadDiagramOptions, IRailroadDiagramResult, IRange, IRuleAtPosition, ISentenceGenerationOptions,
    ISymbolInfo,
} from "../api/types.js";

export interface IAntlrUriParams {
    uri: string;
}

export interface IAntlrUriPositionParams {
    uri: string;
    position: IPosition;
}

export interface IAntlrSymbolParams {
    uri: string;
    symbolName: string;
}

export interface IAntlrEnclosingSymbolParams extends IAntlrUriPositionParams {
    ruleScope: boolean;
}

export interface IAntlrRailroadDiagramParams {
    uri: string;
    rule: string;
    options?: IRailroadDiagramOptions;
}

export interface IAntlrActionsParams {
    uri: string;
    type?: CodeActionType;
}

export interface IAntlrLexTestParams {
    uri: string;
    input: string;
    actionFile?: string;
}

export interface IAntlrParseTestParams extends IAntlrLexTestParams {
    startRule: string;
}

export interface IAntlrGenerateSentencesParams {
    uri: string;
    rule: string;
    options?: ISentenceGenerationOptions;
}

export interface IAntlrRefactoringParams {
    uri: string;
    request: IRefactoringRequest;
}

export interface LspRefactoringResult {
    edit?: WorkspaceEdit;
    reason?: string;
    warnings?: string[];
}

export interface LspImprovement {
    id: string;
    range: IRange;
    title: string;
    description: string;
    edit?: WorkspaceEdit;
    command?: Command;
}

export type LspGrammarInfo = IGrammarInfo;
export type LspAnalysisSnapshot = IAnalysisSnapshot;
export type LspSymbolInfo = ISymbolInfo;
export type LspRuleAtPosition = IRuleAtPosition;
export type LspRailroadDiagramResult = IRailroadDiagramResult;
export type LspAnalysisChangedEvent = IAnalysisChangedEvent;
