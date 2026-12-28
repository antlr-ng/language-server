/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { NodePlatformService } from "@antlr-ng/language-server-framework/node";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { GrammarLanguageService } from "../../src/language-service/GrammarLanguageService.js";

const platform = new NodePlatformService();

describe("Grammar Formatting", () => {
    const grammarFile = "tests/backend/test-data/formatTest.g4";
    const source = "grammar F;\nmain: A|B ;\nA:'a';\nB:'b';\n";
    const fullRange = {
        start: { line: 0, character: 0 },
        end: { line: 4, character: 0 },
    };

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

    it("Formats a complete grammar", async () => {
        const edits = await service.formatDocument(uri, { indentWidth: 4, columnLimit: 80 }, fullRange);
        expect(edits).toHaveLength(1);
        expect(edits[0].newText).toBe("grammar F;\nmain: A | B;\nA: 'a';\nB: 'b';");
        expect(edits[0].range).toEqual(fullRange);
    });

    it("Formats a range", async () => {
        const range = {
            start: { line: 1, character: 0 },
            end: { line: 4, character: 0 },
        };
        const edits = await service.formatDocument(uri, { indentWidth: 4, columnLimit: 80 }, range);
        expect(edits).toHaveLength(1);
        expect(edits[0].newText).toBe("main: A | B;\nA: 'a';\nB: 'b';");
        expect(edits[0].range).toEqual(range);
    });

    it("Honors formatting options", async () => {
        const edits = await service.formatDocument(uri, {
            indentWidth: 2,
            allowShortBlocksOnASingleLine: false,
            allowShortRulesOnASingleLine: false,
        }, fullRange);
        expect(edits).toHaveLength(1);
        expect(edits[0].newText).toBe("grammar F;\nmain:\n  A\n  | B\n;\nA:\n  'a'\n;\nB:\n  'b'\n;");

        expect(await service.formatDocument(uri, { disabled: true }, fullRange)).toEqual([]);
    });
});
