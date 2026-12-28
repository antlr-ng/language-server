/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { NodePlatformService } from "@antlr-ng/language-server-framework/node";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { SymbolKind } from "../../src/language-service/api/index.js";
import { GrammarLanguageService } from "../../src/language-service/GrammarLanguageService.js";

const platform = new NodePlatformService();

describe("Code Completion", () => {
    const grammarFile = "tests/backend/test-data/completionTest.g4";
    const source = [
        "grammar completionTest;",
        "options { }",
        "main:  ;",
        "expr: id (Plus id)*;",
        "id: ID;",
        "ID: [a-z]+;",
        "INT: [0-9]+;",
        "Plus: '+';",
        "WS: [ \\t\\r\\n]+ -> skip;",
    ].join("\n");

    let service: GrammarLanguageService;
    let uri: string;

    beforeAll(() => {
        GrammarLanguageService.initialize();
    });

    beforeEach(async () => {
        service = new GrammarLanguageService(platform);
        await service.initialize({ initializationOptions: { baseDir: process.cwd() } });
        uri = pathToFileURL(path.resolve(grammarFile)).toString();
        service.didOpen({ uri, languageId: "antlr", version: 1, text: source });
    });

    afterEach(() => {
        service.dispose();
    });

    it("Completes grammar options", async () => {
        const candidates = await service.getCompletion(uri, { line: 1, character: 10 });
        expect(candidates).toHaveLength(7);
        expect(candidates.map((candidate) => {
            return [candidate.kind, candidate.label];
        })).toEqual([
            [SymbolKind.Option, "superClass"],
            [SymbolKind.Option, "language"],
            [SymbolKind.Option, "tokenVocab"],
            [SymbolKind.Option, "TokenLabelType"],
            [SymbolKind.Option, "contextSuperClass"],
            [SymbolKind.Option, "caseInsensitive"],
            [SymbolKind.Option, "exportMacro"],
        ]);
    });

    it("Completes parser rule elements", async () => {
        const candidates = await service.getCompletion(uri, { line: 2, character: 8 });
        expect(candidates.map((candidate) => {
            return [candidate.kind, candidate.label];
        })).toEqual([
            [SymbolKind.Operator, "< key = value >"],
            [SymbolKind.Operator, "|"],
            [SymbolKind.ParserAction, "{ action code }"],
            [SymbolKind.ParserPredicate, "{ predicate }?"],
            [SymbolKind.LexerRule, "ID"],
            [SymbolKind.LexerRule, "INT"],
            [SymbolKind.LexerRule, "Plus"],
            [SymbolKind.LexerRule, "WS"],
            [SymbolKind.ParserRule, "main"],
            [SymbolKind.ParserRule, "expr"],
            [SymbolKind.ParserRule, "id"],
        ]);

        expect(candidates[0].description).toBe("Rule element option");
        expect(candidates[1].description).toBe("Rule alt separator");
    });

    it("Completes lexer rule elements", async () => {
        const candidates = await service.getCompletion(uri, { line: 8, character: 14 });
        expect(candidates.map((candidate) => {
            return [candidate.kind, candidate.label];
        })).toEqual([
            [SymbolKind.Operator, "?"],
            [SymbolKind.Operator, "*"],
            [SymbolKind.Operator, "+"],
            [SymbolKind.Operator, "->"],
            [SymbolKind.Operator, "|"],
            [SymbolKind.ParserAction, "{ action code }"],
            [SymbolKind.LexerPredicate, "{ predicate }?"],
            [SymbolKind.LexerRule, "ID"],
            [SymbolKind.LexerRule, "INT"],
            [SymbolKind.LexerRule, "Plus"],
            [SymbolKind.LexerRule, "WS"],
        ]);
    });

    it("Completes lexer commands", async () => {
        const candidates = await service.getCompletion(uri, { line: 8, character: 20 });
        expect(candidates.map((candidate) => {
            return [candidate.kind, candidate.label];
        })).toEqual([
            [SymbolKind.Keyword, "channel"],
            [SymbolKind.Keyword, "skip"],
            [SymbolKind.Keyword, "more"],
            [SymbolKind.Keyword, "mode"],
            [SymbolKind.Keyword, "push"],
            [SymbolKind.Keyword, "pop"],
        ]);
    });
});
