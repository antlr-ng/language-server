/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as fs from "fs";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { GrammarBackend } from "../../src/backend/GrammarBackend.js";

describe("Code Generation", () => {
    const backend = new GrammarBackend(".", process.cwd()); // Search path is cwd for this test.

    beforeAll(() => {
        GrammarBackend.initialize();
    });

    afterEach(() => {
        backend.releaseGrammar("tests/backend/test-data/TParser.g4");
        backend.releaseGrammar("tests/backend/test-data/TLexer.g4");
        backend.releaseGrammar("tests/backend/test-data/t2.g4");
        backend.releaseGrammar("tests/backend/test-data/TParser2.g4");
        backend.releaseGrammar("tests/backend/test-data/TLexer2.g4");
        backend.releaseGrammar("tests/backend/test-data/languageOption.g4");
        backend.releaseGrammar("tests/backend/test-data/defaultLanguage.g4");

        fs.rmSync("generated-general", { recursive: true, force: true });
    });

    it("A standard generation run (CSharp), split grammar", async () => {
        const result = await backend.generate("tests/backend/test-data/TParser.g4", {
            outputDir: "generated-general",
            language: "CSharp",
        });
        expect(result).toEqual(["tests/backend/test-data/TLexer.g4", "tests/backend/test-data/TParser.g4"]);

        expect(fs.existsSync("generated-general/TLexer.cs")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParser.cs")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParserBaseListener.cs")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParserListener.cs")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParserVisitor.cs")).toBeFalsy(); // Not created by default.

        expect(fs.existsSync("generated-general/TParser.interp")).toBeTruthy();
        expect(fs.existsSync("generated-general/TLexer.interp")).toBeTruthy();
    });

    it("A generation run with settings, split grammar (typescript, cpp)", async () => {
        fs.mkdirSync("generated-general/typescript", { recursive: true });
        expect(fs.existsSync("generated-general/typescript")).toBeTruthy();

        // Path names are relative to the given base dir.
        let result = await backend.generate("tests/backend/test-data/TParser.g4", {
            baseDir: process.cwd(),
            libDir: "generated-general/typescript",
            outputDir: "generated-general",
            language: "TypeScript",
            package: "parser",
            listeners: false,
            visitors: true,
        });
        expect(result).toEqual(["tests/backend/test-data/TLexer.g4", "tests/backend/test-data/TParser.g4"]);

        expect(fs.existsSync("generated-general/TLexer.ts")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParser.ts")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParserListener.ts")).toBeFalsy();
        expect(fs.existsSync("generated-general/TParserVisitor.ts")).toBeTruthy();

        backend.releaseGrammar("tests/backend/test-data/TParser.g4");
        backend.releaseGrammar("tests/backend/test-data/TLexer.g4");

        // The same grammar for the C++ target.
        fs.mkdirSync("generated-general/cpp", { recursive: true });
        expect(fs.existsSync("generated-general/cpp")).toBeTruthy();

        result = await backend.generate("tests/backend/test-data/TParser.g4", {
            baseDir: process.cwd(),
            libDir: "generated-general/cpp",
            outputDir: "generated-general",
            language: "Cpp",
            package: "parser",
            listeners: true,
            visitors: false,
        });
        expect(result).toEqual(["tests/backend/test-data/TLexer.g4", "tests/backend/test-data/TParser.g4"]);

        expect(fs.existsSync("generated-general/TLexer.cpp")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParser.cpp")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParserBaseListener.cpp")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParserListener.cpp")).toBeTruthy();
        expect(fs.existsSync("generated-general/TParserBaseVisitor.cpp")).toBeFalsy();
        expect(fs.existsSync("generated-general/TParserVisitor.cpp")).toBeFalsy();
    });

    it("Generation with semantic error, combined grammar (C++)", async () => {
        // File contains left recursive rule which are detected only by the ANTLR.
        // Hence we need a generation run to report them.
        const parserDiags = backend.getDiagnostics("tests/backend/test-data/t2.g4");
        expect(parserDiags).toHaveLength(0); // No error here yet.

        await backend.generate("tests/backend/test-data/t2.g4", {
            outputDir: "generated-general",
            language: "Cpp",
            package: "parser",
            listeners: false,
            visitors: true,
        });
        expect(parserDiags).toHaveLength(1);
        expect(parserDiags[0].message).toEqual("The following sets of rules are mutually left-recursive");
    });

    it("Generation with Java exception, combined grammar (Java)", async () => {
        // Testing a grammar with an awful lot of (implicit) lexer tokens.
        // Crashes ANTLR and we need to report that separately.
        try {
            await backend.generate("tests/backend/test-data/OddExpr.g4", {
                outputDir: "generated-general",
                language: "Java",
                package: "parser",
                listeners: false,
                visitors: true,
            });
        } catch (error) {
            expect(error).toContain("java.lang.UnsupportedOperationException: Serialized ATN data " +
                "element 101246 element 11 out of range 0..65535");
        }
    });

    it("Selects the target language from the grammar option or falls back to Java", async () => {
        let result = await backend.generate("tests/backend/test-data/languageOption.g4", {
            outputDir: "generated-general",
        });
        expect(result).toEqual(["tests/backend/test-data/languageOption.g4"]);
        expect(fs.existsSync("generated-general/languageOptionParser.ts")).toBeTruthy();
        expect(fs.existsSync("generated-general/languageOptionLexer.ts")).toBeTruthy();
        expect(fs.existsSync("generated-general/languageOptionParser.java")).toBeFalsy();

        result = await backend.generate("tests/backend/test-data/defaultLanguage.g4", {
            outputDir: "generated-general",
        });
        expect(result).toEqual(["tests/backend/test-data/defaultLanguage.g4"]);
        expect(fs.existsSync("generated-general/defaultLanguageParser.java")).toBeTruthy();
        expect(fs.existsSync("generated-general/defaultLanguageLexer.java")).toBeTruthy();
    });

    it("Reports an unsupported target language", async () => {
        await backend.generate("tests/backend/test-data/defaultLanguage.g4", {
            outputDir: "generated-general",
            language: "Kotlin",
        });
        const diagnostics = backend.getDiagnostics("tests/backend/test-data/defaultLanguage.g4");
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0].message).toContain("no configured target generator supports the language Kotlin");
    });

    it("Generation with errors, split grammar (C++)", async () => {
        // Asking for parser generation, getting lexer error back.
        const result = await backend.generate("tests/backend/test-data/TParser2.g4", {
            outputDir: "generated-general",
            language: "Cpp",
            package: "parser",
            listeners: false,
            visitors: false,
        });
        expect(result).toEqual(["tests/backend/test-data/TLexer2.g4", "tests/backend/test-data/TParser2.g4"]);
        const diagnostics = backend.getDiagnostics("tests/backend/test-data/TLexer2.g4");
        expect(diagnostics).toHaveLength(1);
        expect(diagnostics[0].message).toEqual("cannot find tokens file nonexisting");
    });
});
