/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { NodePlatformService } from "@antlr-ng/language-server-framework/node";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DiagnosticSeverity, DiagnosticTag, SymbolKind } from "../../src/language-service/api/index.js";
import { GrammarLanguageService } from "../../src/language-service/GrammarLanguageService.js";

const platform = new NodePlatformService();

describe("Grammar syntax features", () => {
    let service: GrammarLanguageService;

    const uriFor = (relativePath: string): string => {
        return pathToFileURL(path.resolve("syntax-features-test", relativePath)).toString();
    };

    const openDocument = (relativePath: string, text: string): string => {
        const uri = uriFor(relativePath);
        service.didOpen({ uri, languageId: "antlr", version: 1, text });

        return uri;
    };

    beforeAll(() => {
        GrammarLanguageService.initialize();
    });

    beforeEach(async () => {
        service = new GrammarLanguageService(platform);
        await service.initialize({
            initializationOptions: { baseDir: path.resolve("syntax-features-test") },
        });
    });

    afterEach(() => {
        service.dispose();
    });

    it("Computes document links for imports, alias imports, paths and token vocabularies", async () => {
        const commonUri = openDocument("Common.g4", "lexer grammar Common;\nA: 'a';\n");
        const sharedUri = openDocument("Shared.g4", "lexer grammar Shared;\nB: 'b';\n");
        const pathUri = openDocument("lib/path.g4", "lexer grammar Path;\nC: 'c';\n");
        const lexUri = openDocument("Lex.g4", "lexer grammar Lex;\nD: 'd';\n");
        const mainUri = openDocument("Main.g4", [
            "grammar Main;",
            "import Common;",
            "import Utils = Shared;",
            "import 'lib/path.g4';",
            "options { tokenVocab = Lex; }",
            "import Missing;",
            "start: D;",
        ].join("\n"));

        const links = await service.getDocumentLinks(mainUri);
        expect(links).toEqual([
            {
                range: { start: { line: 1, character: 7 }, end: { line: 1, character: 13 } },
                target: commonUri,
            },
            {
                range: { start: { line: 2, character: 15 }, end: { line: 2, character: 21 } },
                target: sharedUri,
            },
            {
                range: { start: { line: 3, character: 8 }, end: { line: 3, character: 19 } },
                target: pathUri,
            },
            {
                range: { start: { line: 4, character: 23 }, end: { line: 4, character: 26 } },
                target: lexUri,
            },
        ]);

        const tokensUri = openDocument("OnlyTokens.tokens", "A=1\n");
        const tokensMainUri = openDocument("TokensMain.g4", [
            "parser grammar TokensMain;",
            "options { tokenVocab = OnlyTokens; }",
            "start: A;",
        ].join("\n"));
        expect(await service.getDocumentLinks(tokensMainUri)).toEqual([{
            range: { start: { line: 1, character: 23 }, end: { line: 1, character: 33 } },
            target: tokensUri,
        }]);
    });

    it("Computes folding ranges for rules, options and action blocks", async () => {
        const uri = openDocument("Folding.g4", [
            "grammar Folding;",
            "options {",
            "    caseInsensitive = true;",
            "}",
            "@header {",
            "    int x;",
            "}",
            "start",
            "    : A",
            "    | B",
            "    ;",
            "A: 'a' { foo(); } ;",
            "B: 'b'",
            "  ;",
        ].join("\n"));

        expect(await service.getFoldingRanges(uri)).toEqual([
            { startLine: 1, endLine: 3, kind: "region" },
            { startLine: 4, endLine: 6, kind: "region" },
            { startLine: 7, endLine: 10, kind: "region" },
            { startLine: 12, endLine: 13, kind: "region" },
        ]);
    });

    it("Computes selection ranges from the token up to the grammar", async () => {
        const uri = openDocument("Selection.g4", "grammar Selection;\nstart: A B;");
        const grammarRange = {
            start: { line: 0, character: 0 },
            end: { line: 1, character: 11 },
        };
        const ruleRange = {
            start: { line: 1, character: 0 },
            end: { line: 1, character: 11 },
        };
        const alternativeRange = {
            start: { line: 1, character: 7 },
            end: { line: 1, character: 10 },
        };

        const ranges = await service.getSelectionRanges(uri, [
            { line: 1, character: 7 },
            { line: 1, character: 9 },
        ]);
        expect(ranges).toEqual([
            {
                range: { start: { line: 1, character: 7 }, end: { line: 1, character: 8 } },
                parent: {
                    range: alternativeRange,
                    parent: {
                        range: ruleRange,
                        parent: { range: grammarRange },
                    },
                },
            },
            {
                range: { start: { line: 1, character: 9 }, end: { line: 1, character: 10 } },
                parent: {
                    range: alternativeRange,
                    parent: {
                        range: ruleRange,
                        parent: { range: grammarRange },
                    },
                },
            },
        ]);
    });

    it("Collects workspace symbols across open grammars and filters them by query", async () => {
        const mainUri = openDocument("Main.g4", "grammar Main;\nstart: alpha;\nalpha: A;\nA: 'a';\n");
        const otherUri = openDocument("Other.g4", "grammar Other;\nother: B;\nB: 'b';\n");

        const all = await service.getWorkspaceSymbols("");
        expect(all.map((symbol) => {
            return symbol.name;
        })).toEqual(["A", "B", "alpha", "other", "start"]);
        expect(all.find((symbol) => {
            return symbol.name === "alpha";
        })).toMatchObject({
            kind: SymbolKind.ParserRule,
            uri: mainUri,
            definition: {
                text: "alpha: A;",
                range: {
                    start: { line: 2, character: 0 },
                    end: { line: 2, character: 9 },
                },
            },
        });
        expect(all.find((symbol) => {
            return symbol.name === "B";
        })).toMatchObject({
            kind: SymbolKind.LexerRule,
            uri: otherUri,
        });

        expect((await service.getWorkspaceSymbols("alp")).map((symbol) => {
            return symbol.name;
        })).toEqual(["alpha"]);
        expect((await service.getWorkspaceSymbols("other")).map((symbol) => {
            return symbol.name;
        })).toEqual(["other"]);
        expect(await service.getWorkspaceSymbols("missing")).toEqual([]);
    });

    it("Marks unreachable tokens as unnecessary diagnostics", async () => {
        const uri = openDocument("Unreachable.g4", "lexer grammar Unreachable;\nA: 'a';\nB: 'a';\n");
        const diagnostics = await service.getDiagnostics(uri);

        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0]).toMatchObject({
            severity: DiagnosticSeverity.Warning,
            source: "antlr-ng",
            tags: [DiagnosticTag.Unnecessary],
            range: {
                start: { line: 2, character: 0 },
                end: { line: 2, character: 1 },
            },
        });
    });
});
