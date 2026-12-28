/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { NodePlatformService } from "@antlr-ng/language-server-framework/node";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { CodeActionType, SymbolKind, type ISymbolInfo } from "../../src/language-service/api/index.js";
import { GrammarLanguageService } from "../../src/language-service/GrammarLanguageService.js";

const platform = new NodePlatformService();

describe("Grammar symbol model", () => {
    const parserGrammar = "tests/backend/test-data/TParser.g4";
    const lexerGrammar = "tests/backend/test-data/TLexer.g4";
    const combinedGrammar = "tests/backend/test-data/t.g4";

    let service: GrammarLanguageService;

    const toUri = (fileName: string): string => {
        return pathToFileURL(path.resolve(fileName)).toString();
    };

    const openGrammar = (fileName: string, source?: string): string => {
        const uri = toUri(fileName);
        const text = source ?? fs.readFileSync(fileName, "utf8");
        service.didOpen({ uri, languageId: "antlr", version: 1, text });

        return uri;
    };

    beforeAll(() => {
        GrammarLanguageService.initialize();
    });

    beforeEach(async () => {
        service = new GrammarLanguageService(platform);
        await service.initialize({ initializationOptions: { baseDir: process.cwd() } });
    });

    afterEach(() => {
        service.dispose();
    });

    it("Resolves referenced tokens to their definition in a dependency grammar", async () => {
        const parserUri = openGrammar(parserGrammar);
        const lexerUri = openGrammar(lexerGrammar);

        const info = await service.getSymbolAtPosition(parserUri, { line: 92, character: 30 });
        expect(info).toMatchObject({
            kind: SymbolKind.LexerRule,
            name: "Semicolon",
            uri: lexerUri,
            definition: {
                text: "Semicolon: ';';",
                range: {
                    start: { line: 58, character: 0 },
                    end: { line: 58, character: 15 },
                },
            },
        });

        expect(await service.getDefinition(parserUri, { line: 92, character: 30 })).toEqual({
            uri: lexerUri,
            range: {
                start: { line: 58, character: 0 },
                end: { line: 58, character: 15 },
            },
        });
    });

    it("Lists local document symbols and resolves token vocabularies", async () => {
        const combinedUri = openGrammar(combinedGrammar);
        const symbols = await service.getDocumentSymbols(combinedUri);
        expect(symbols.map((symbol) => {
            return symbol.name;
        })).toEqual(["D", "A", "B", "C", "x", "y"]);

        const rule = symbols.find((symbol) => {
            return symbol.name === "x";
        });
        expect(rule).toMatchObject({
            kind: SymbolKind.ParserRule,
            uri: combinedUri,
            definition: {
                text: "x: A | B | C;",
                range: {
                    start: { line: 1, character: 0 },
                    end: { line: 1, character: 13 },
                },
            },
        });

        expect(await service.getSymbolInfo(combinedUri, "x")).toMatchObject({
            kind: SymbolKind.ParserRule,
            name: "x",
            uri: combinedUri,
            definition: { text: "x: A | B | C;" },
        });

        const parserUri = openGrammar(parserGrammar);
        const lexerUri = openGrammar(lexerGrammar);
        const parserSymbols = await service.getDocumentSymbols(parserUri);
        expect(parserSymbols.find((symbol) => {
            return symbol.kind === SymbolKind.TokenVocab;
        })).toMatchObject({
            name: "tokenVocab",
            kind: SymbolKind.TokenVocab,
            uri: lexerUri,
            definition: {
                text: "lexer grammar TLexer;",
            },
        });

        const lexerSymbols = await service.getDocumentSymbols(lexerUri);
        expect(lexerSymbols.find((symbol) => {
            return symbol.name === "Mode2";
        })).toMatchObject({
            kind: SymbolKind.LexerMode,
            definition: {
                text: "mode Mode2;",
                range: {
                    start: { line: 85, character: 0 },
                    end: { line: 85, character: 11 },
                },
            },
        });
    });

    it("Finds enclosing options, actions, arguments and rules", async () => {
        const parserUri = openGrammar(parserGrammar);

        const options = await service.getEnclosingSymbol(parserUri, { line: 3, character: 100 }, false);
        expect(options).toMatchObject({
            name: "options",
            definition: {
                range: {
                    start: { line: 2, character: 5 },
                    end: { line: 4, character: 1 },
                },
            },
        });

        const action = await service.getEnclosingSymbol(parserUri, { line: 33, character: 9 }, false);
        expect(action).toMatchObject({
            kind: SymbolKind.GlobalNamedAction,
            name: "parser::members",
            definition: {
                range: {
                    start: { line: 29, character: 17 },
                    end: { line: 36, character: 1 },
                },
            },
        });

        expect(await service.getEnclosingSymbol(parserUri, { line: 1000, character: 1000 }, false))
            .toBeUndefined();

        const argument = await service.getEnclosingSymbol(parserUri, { line: 81, character: 79 }, false);
        expect(argument).toMatchObject({
            kind: SymbolKind.Arguments,
            name: "parserRuleSpec",
            definition: {
                range: {
                    start: { line: 81, character: 63 },
                    end: { line: 81, character: 90 },
                },
            },
        });

        const rule = await service.getEnclosingSymbol(parserUri, { line: 81, character: 79 }, true);
        expect(rule).toMatchObject({
            kind: SymbolKind.ParserRule,
            name: "special",
            definition: {
                range: {
                    start: { line: 81, character: 0 },
                    end: { line: 89, character: 1 },
                },
            },
        });
    });

    it("Collects symbol occurrences and reference counts", async () => {
        const parserUri = openGrammar(parserGrammar);
        const lexerUri = openGrammar(lexerGrammar);
        const combinedUri = openGrammar(combinedGrammar);

        const occurrences = await service.getSymbolOccurrences(parserUri, "expr");
        expect(occurrences).toHaveLength(15);
        expect(occurrences[0]).toMatchObject({
            kind: SymbolKind.ParserRule,
            name: "expr",
            uri: parserUri,
            definition: {
                range: { start: { line: 99, character: 0 } },
            },
        });
        expect(occurrences.slice(1).every((occurrence) => {
            return occurrence.kind === SymbolKind.RuleReference;
        })).toBe(true);
        expect(await service.getReferenceCount(parserUri, "expr")).toBe(14);
        expect(await service.getReferenceCount(parserUri, "Semicolon")).toBe(4);
        expect(await service.getReferenceCount(lexerUri, "Bar")).toBe(2);

        const references = await service.getReferences(combinedUri, { line: 1, character: 7 });
        expect(references).toHaveLength(2);
        expect(references.every((reference) => {
            return reference.uri === combinedUri
                && reference.range.end.character - reference.range.start.character === 1;
        })).toBe(true);

        const rename = await service.getRenameEdits(combinedUri, { line: 1, character: 7 }, "BB");
        expect(rename?.changes[combinedUri].map((edit) => {
            return edit.newText;
        })).toEqual(["BB", "BB"]);
    });

    it("Builds railroad diagrams for rules from dependency grammars", async () => {
        const parserUri = openGrammar(parserGrammar);

        const diagram = await service.getRailroadDiagram(parserUri, "Semicolon", {});
        expect(diagram.diagram.kind).toBe("diagram");
        expect(diagram.wrapped).toBe(false);
        expect(JSON.stringify(diagram.diagram.item)).toContain("';'");

        const missing = await service.getRailroadDiagram(parserUri, "missing", {});
        expect(missing.diagram).toEqual({
            kind: "diagram",
            complex: true,
            item: { kind: "comment", text: "<empty alt>", cls: "rrd-warning" },
        });
    });

    it("Lists actions and predicates with scope names and descriptions", async () => {
        const parserUri = openGrammar(parserGrammar);
        const lexerUri = openGrammar(lexerGrammar);

        const globalActions = await service.getActions(parserUri, CodeActionType.GlobalNamed);
        expect(globalActions).toHaveLength(27);
        expect(globalActions[0]).toMatchObject({
            kind: SymbolKind.GlobalNamedAction,
            name: "parser::header",
            description: "{/* parser/listener/visitor header section */}",
        });
        expect(globalActions[26].name).toBe("parser::basevisitordefinitions");

        const localActions = await service.getActions(parserUri, CodeActionType.LocalNamed);
        expect(localActions.map((action) => {
            return action.name;
        })).toEqual(["and_", "and_", "special", "special"]);
        expect(localActions.map((action) => {
            return action.description;
        })).toEqual(["{ doInit(); }", "{ doAfter(); }", "{ doInit(); }", "{ doAfter(); }"]);

        const parserActions = await service.getActions(parserUri, CodeActionType.ParserAction);
        expect(parserActions.map((action) => {
            return [action.kind, action.name, action.description];
        })).toEqual([
            [SymbolKind.ParserAction, "", "{ myAction(); }"],
            [SymbolKind.ParserAction, "", "{ $ID.text; }"],
        ]);

        const parserPredicates = await service.getActions(parserUri, CodeActionType.ParserPredicate);
        expect(parserPredicates.map((action) => {
            return action.description;
        })).toEqual(["{doesItBlend()}", "{doesItBlend()}"]);

        const lexerActions = await service.getActions(lexerUri, CodeActionType.LexerAction);
        expect(lexerActions.map((action) => {
            return action.description;
        })).toEqual(["{ myFooLexerAction(); }", "{ myBarLexerAction(); }"]);

        const lexerPredicates = await service.getActions(lexerUri, CodeActionType.LexerPredicate);
        expect(lexerPredicates.map((action: ISymbolInfo) => {
            return action.description;
        })).toEqual(["{canTestFoo()}", "{isItFoo()}", "{isItBar()}"]);
    });
});
