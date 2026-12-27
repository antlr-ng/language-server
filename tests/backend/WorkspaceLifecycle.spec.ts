/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GrammarBackend } from "../../src/backend/GrammarBackend.js";
import {
    FileChangeType, GrammarType, IAnalysisChangedEvent, IDiagnosticsChangedEvent,
} from "../../src/language-service/api/index.js";
import { GrammarLanguageService } from "../../src/language-service/GrammarLanguageService.js";

describe("Workspace and file lifecycle", () => {
    const workspaceDirectory = path.resolve("workspace-lifecycle-test");
    let service: GrammarLanguageService;

    const toUri = (relativePath: string): string => {
        return pathToFileURL(path.join(workspaceDirectory, relativePath)).toString();
    };

    const writeGrammar = (relativePath: string, text: string): string => {
        const filePath = path.join(workspaceDirectory, relativePath);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, text, "utf8");

        return pathToFileURL(filePath).toString();
    };

    const openGrammar = (relativePath: string): string => {
        const uri = toUri(relativePath);
        const text = fs.readFileSync(fileURLToPath(uri), "utf8");
        service.didOpen({ uri, languageId: "antlr", version: 1, text });

        return uri;
    };

    beforeAll(() => {
        GrammarLanguageService.initialize();
    });

    beforeEach(async () => {
        fs.mkdirSync(workspaceDirectory, { recursive: true });
        service = new GrammarLanguageService(new GrammarBackend());
        await service.initialize({
            workspaceFolders: [{ uri: pathToFileURL(workspaceDirectory).toString(), name: "workspace" }],
        });
    });

    afterEach(() => {
        service.dispose();
        fs.rmSync(workspaceDirectory, { recursive: true, force: true });
    });

    it("Resolves workspace folders per document", async () => {
        const folderA = writeGrammar("folderA/MainA.g4",
            "parser grammar MainA;\noptions { tokenVocab = Shared; }\nstart: A;\n");
        const sharedA = writeGrammar("folderA/Shared.g4", "lexer grammar Shared;\nA: 'a';\n");
        const folderB = writeGrammar("folderB/MainB.g4",
            "parser grammar MainB;\noptions { tokenVocab = Shared; }\nstart: B;\n");
        const sharedB = writeGrammar("folderB/Shared.g4", "lexer grammar Shared;\nB: 'b';\n");

        service.dispose();
        service = new GrammarLanguageService(new GrammarBackend());
        await service.initialize({
            workspaceFolders: [
                { uri: pathToFileURL(path.dirname(fileURLToPath(folderA))).toString(), name: "A" },
                { uri: pathToFileURL(path.dirname(fileURLToPath(folderB))).toString(), name: "B" },
            ],
            initializationOptions: { baseDir: process.cwd() },
        });

        service.didOpen({
            uri: folderA,
            languageId: "antlr",
            version: 1,
            text: fs.readFileSync(fileURLToPath(folderA), "utf8"),
        });
        service.didOpen({
            uri: folderB,
            languageId: "antlr",
            version: 1,
            text: fs.readFileSync(fileURLToPath(folderB), "utf8"),
        });

        const snapshotA = await service.getAnalysisSnapshot(folderA);
        expect(snapshotA.state).toBe("valid");
        expect(snapshotA.grammarInfo.type).toBe(GrammarType.Parser);
        expect(await service.getDependencies(folderA)).toEqual([sharedA]);
        expect(snapshotA.grammarInfo.dependencies).toEqual([sharedA]);

        const snapshotB = await service.getAnalysisSnapshot(folderB);
        expect(snapshotB.state).toBe("valid");
        expect(await service.getDependencies(folderB)).toEqual([sharedB]);
        expect(snapshotB.grammarInfo.dependencies).toEqual([sharedB]);
    });

    it("Reanalyzes open documents when a watched dependency is created, changed and deleted", async () => {
        const mainUri = writeGrammar("lifecycle/Main.g4",
            "parser grammar Main;\noptions { tokenVocab = Shared; }\nstart: A;\n");
        openGrammar("lifecycle/Main.g4");
        expect((await service.getAnalysisSnapshot(mainUri)).state).toBe("degraded");

        const sharedUri = writeGrammar("lifecycle/Shared.g4", "lexer grammar Shared;\nA: 'a';\n");
        service.didChangeWatchedFiles([{ uri: sharedUri, type: FileChangeType.Created }]);
        expect((await service.getAnalysisSnapshot(mainUri)).state).toBe("valid");

        writeGrammar("lifecycle/Shared.g4", "lexer grammar Shared;\nA: 'a'\n");
        service.didChangeWatchedFiles([{ uri: sharedUri, type: FileChangeType.Changed }]);
        expect((await service.getAnalysisSnapshot(mainUri)).state).toBe("degraded");

        writeGrammar("lifecycle/Shared.g4", "lexer grammar Shared;\nA: 'a';\n");
        service.didChangeWatchedFiles([{ uri: sharedUri, type: FileChangeType.Changed }]);
        expect((await service.getAnalysisSnapshot(mainUri)).state).toBe("valid");

        fs.rmSync(fileURLToPath(sharedUri), { force: true });
        service.didChangeWatchedFiles([{ uri: sharedUri, type: FileChangeType.Deleted }]);
        expect((await service.getAnalysisSnapshot(mainUri)).state).toBe("degraded");
    });

    it("Reanalyzes the saved document and its dependent grammars", async () => {
        const mainUri = writeGrammar("save/Main.g4",
            "parser grammar Main;\noptions { tokenVocab = Shared; }\nstart: A;\n");
        const sharedUri = writeGrammar("save/Shared.g4", "lexer grammar Shared;\nA: 'a';\n");
        openGrammar("save/Main.g4");
        openGrammar("save/Shared.g4");

        expect((await service.getAnalysisSnapshot(mainUri)).state).toBe("valid");

        vi.useFakeTimers();
        try {
            const analyses: IAnalysisChangedEvent[] = [];
            const disposable = service.onDidChangeAnalysis((event) => {
                analyses.push(event);
            });

            service.didChange({ uri: sharedUri, version: 2 }, [{ text: "lexer grammar Shared;\nA: 'a'\n" }]);
            analyses.length = 0;
            service.didSave({ uri: sharedUri });

            expect(analyses.some((event) => {
                return event.uri === mainUri;
            })).toBe(true);
            expect((await service.getAnalysisSnapshot(mainUri)).state).toBe("degraded");

            service.didChange({ uri: mainUri, version: 2 }, [{
                text: "parser grammar Main;\noptions { tokenVocab = Shared; }\nstart: B;\n",
            }]);
            analyses.length = 0;
            service.didSave({ uri: mainUri });
            expect(analyses.some((event) => {
                return event.uri === mainUri && event.phase === "diagnostics";
            })).toBe(true);

            disposable.dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it("Reanalyzes open documents in the folder of a changed token file", () => {
        const mainUri = writeGrammar("tokens/Main.g4", "grammar Main;\nstart: 'a';\n");
        openGrammar("tokens/Main.g4");
        const analyses: IAnalysisChangedEvent[] = [];
        const disposable = service.onDidChangeAnalysis((event) => {
            analyses.push(event);
        });

        const tokenUri = writeGrammar("tokens/Shared.tokens", "A=1\n");
        service.didChangeWatchedFiles([{ uri: tokenUri, type: FileChangeType.Changed }]);
        expect(analyses.some((event) => {
            return event.uri === mainUri && event.phase === "diagnostics";
        })).toBe(true);

        disposable.dispose();
    });

    it("Reanalyzes only open documents in the workspace folder of a created file", async () => {
        const mainA = writeGrammar("frameA/MainA.g4", "grammar MainA;\nstart: 'a';\n");
        const mainB = writeGrammar("frameB/MainB.g4", "grammar MainB;\nstart: 'b';\n");
        service.dispose();
        service = new GrammarLanguageService(new GrammarBackend());
        await service.initialize({
            workspaceFolders: [
                { uri: pathToFileURL(path.dirname(fileURLToPath(mainA))).toString(), name: "A" },
                { uri: pathToFileURL(path.dirname(fileURLToPath(mainB))).toString(), name: "B" },
            ],
        });

        service.didOpen({
            uri: mainA,
            languageId: "antlr",
            version: 1,
            text: fs.readFileSync(fileURLToPath(mainA), "utf8"),
        });
        service.didOpen({
            uri: mainB,
            languageId: "antlr",
            version: 1,
            text: fs.readFileSync(fileURLToPath(mainB), "utf8"),
        });
        const analyses: IAnalysisChangedEvent[] = [];
        const disposable = service.onDidChangeAnalysis((event) => {
            analyses.push(event);
        });

        const createdUri = writeGrammar("frameA/New.g4", "grammar New;\nstart: 'x';\n");
        service.didChangeWatchedFiles([{ uri: createdUri, type: FileChangeType.Created }]);
        expect(analyses.some((event) => {
            return event.uri === mainA;
        })).toBe(true);
        expect(analyses.some((event) => {
            return event.uri === mainB;
        })).toBe(false);

        disposable.dispose();
    });

    it("Analyzes open documents only and clears diagnostics on close", async () => {
        const mainUri = writeGrammar("closed/Main.g4",
            "parser grammar Main;\noptions { tokenVocab = Shared; }\nstart: A;\n");
        writeGrammar("closed/Shared.g4", "lexer grammar Shared;\nA: 'a';\n");
        const analysisEvents: IAnalysisChangedEvent[] = [];
        const diagnosticEvents: IDiagnosticsChangedEvent[] = [];
        const analysisDisposable = service.onDidChangeAnalysis((event) => {
            analysisEvents.push(event);
        });
        const diagnosticsDisposable = service.onDidChangeDiagnostics((event) => {
            diagnosticEvents.push(event);
        });

        openGrammar("closed/Main.g4");
        expect(await service.getDiagnostics(mainUri)).toEqual([]);
        expect(analysisEvents.some((event) => {
            return event.uri === toUri("closed/Shared.g4");
        })).toBe(false);
        expect(diagnosticEvents.some((event) => {
            return event.uri === toUri("closed/Shared.g4");
        })).toBe(false);

        diagnosticEvents.length = 0;
        service.didClose({ uri: mainUri });
        expect(diagnosticEvents).toContainEqual({ uri: mainUri, diagnostics: [] });

        analysisDisposable.dispose();
        diagnosticsDisposable.dispose();
    });
});
