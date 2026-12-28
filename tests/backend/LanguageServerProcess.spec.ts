/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See LICENSE file in the project root for license information.
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import { builtinModules } from "node:module";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import {
    SymbolKind as LspSymbolKind, type DocumentSymbol as LspDocumentSymbol,
    type InitializeResult as LspInitializeResult, type ResponseMessage as LspResponseMessage,
} from "@antlr-ng/language-server-framework";
import { afterEach, describe, expect, it, vi } from "vitest";

const encodeFrame = (message: unknown): Buffer => {
    const body = Buffer.from(JSON.stringify(message), "utf8");

    return Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]);
};

const readFrames = (stream: NodeJS.ReadableStream, messages: unknown[]): void => {
    let buffer: Buffer = Buffer.alloc(0);
    stream.on("data", (chunk: Buffer | string) => {
        const data = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
        buffer = buffer.length === 0 ? data : Buffer.concat([buffer, data]);

        while (buffer.length > 0) {
            const headerEnd = buffer.indexOf("\r\n\r\n");
            if (headerEnd < 0) {
                return;
            }

            const header = buffer.subarray(0, headerEnd).toString("ascii");
            const match = /Content-Length:\s*(\d+)/i.exec(header);
            if (!match) {
                return;
            }

            const bodyStart = headerEnd + 4;
            const messageEnd = bodyStart + Number.parseInt(match[1], 10);
            if (buffer.length < messageEnd) {
                return;
            }

            messages.push(JSON.parse(buffer.subarray(bodyStart, messageEnd).toString("utf8")));
            buffer = buffer.subarray(messageEnd);
        }
    });
};

const listFiles = (directory: string): string[] => {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const filePath = path.join(directory, entry.name);

        return entry.isDirectory() ? listFiles(filePath) : [filePath];
    });
};

const packageImportSpecifiers = (source: string): string[] => {
    const result: string[] = [];
    const pattern = /^(?:import|export)\b[^\n]*?["']([^"']+)["']/gm;
    for (const match of source.matchAll(pattern)) {
        result.push(match[1]);
    }

    return result;
};

describe("LanguageServerProcess", () => {
    let child: ChildProcessWithoutNullStreams | undefined;
    const messages: unknown[] = [];

    afterEach(async () => {
        if (child?.exitCode === null) {
            child.kill();

            await new Promise<void>((resolve) => {
                child?.once("exit", () => {
                    resolve();
                });
            });
        }

        child = undefined;
        messages.length = 0;
    });

    const waitForResponse = async (id: number): Promise<LspResponseMessage> => {
        await vi.waitFor(() => {
            expect(messages.some((message) => {
                return (message as LspResponseMessage).id === id;
            })).toBe(true);
        }, { timeout: 15000 });

        return messages.find((message) => {
            return (message as LspResponseMessage).id === id;
        }) as LspResponseMessage;
    };

    it("Starts as a standalone process over stdio and serves LSP requests", async () => {
        const processHandle = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
            cwd: process.cwd(),
            stdio: "pipe",
        });
        child = processHandle;
        messages.length = 0;
        readFrames(processHandle.stdout, messages);
        let stderr = "";
        processHandle.stderr.on("data", (chunk: Buffer | string) => {
            stderr += chunk.toString();
        });

        const grammarFile = path.resolve("tests/backend/test-data/t.g4");
        const grammarUri = pathToFileURL(grammarFile).toString();

        processHandle.stdin.write(encodeFrame({
            jsonrpc: "2.0",
            id: 10,
            method: "textDocument/documentSymbol",
            params: { textDocument: { uri: grammarUri } },
        }));
        const preInitializeResponse = await waitForResponse(10);
        expect(preInitializeResponse.error).toEqual({
            code: -32002,
            message: "Server not initialized.",
        });
        expect(stderr).toContain("listening on stdio");

        processHandle.stdin.write(encodeFrame({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
                rootUri: pathToFileURL(process.cwd()).toString(),
                initializationOptions: { baseDir: process.cwd() },
            },
        }));
        const initializeResponse = await waitForResponse(1);
        expect(initializeResponse.result as LspInitializeResult).toMatchObject({
            capabilities: {
                documentSymbolProvider: true,
                completionProvider: { resolveProvider: false },
            },
            serverInfo: {
                name: "antlr-ng-language-server",
            },
        });

        processHandle.stdin.write(encodeFrame({
            jsonrpc: "2.0",
            method: "textDocument/didOpen",
            params: {
                textDocument: {
                    uri: grammarUri,
                    languageId: "antlr",
                    version: 1,
                    text: fs.readFileSync(grammarFile, "utf8"),
                },
            },
        }));
        processHandle.stdin.write(encodeFrame({
            jsonrpc: "2.0",
            id: 2,
            method: "textDocument/documentSymbol",
            params: { textDocument: { uri: grammarUri } },
        }));

        const symbolsResponse = await waitForResponse(2);
        expect(symbolsResponse.result as LspDocumentSymbol[]).toEqual(expect.arrayContaining([
            expect.objectContaining({
                name: "x",
                kind: LspSymbolKind.Function,
            }),
        ]));

        processHandle.stdin.write(encodeFrame({
            jsonrpc: "2.0",
            id: 3,
            method: "shutdown",
            params: null,
        }));
        const shutdownResponse = await waitForResponse(3);
        expect(shutdownResponse.result).toBeNull();

        const exited = new Promise<number | null>((resolve) => {
            processHandle.once("exit", (code) => {
                resolve(code);
            });
        });
        processHandle.stdin.write(encodeFrame({
            jsonrpc: "2.0",
            method: "exit",
        }));

        expect(await exited).toBe(0);
    });

    it("Ships a self-contained package with an executable server", async () => {
        const tempDir = fs.mkdtempSync(path.join(process.cwd(), "tests", ".packaging-"));
        try {
            const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
            const packResult = spawnSync(npmCommand, ["pack", "--silent", "--pack-destination", tempDir], {
                cwd: process.cwd(),
                encoding: "utf8",
            });
            expect(packResult.status, `npm pack failed: ${packResult.stderr || packResult.stdout}`).toBe(0);

            const tarballName = fs.readdirSync(tempDir).find((name) => {
                return name.endsWith(".tgz");
            });
            expect(tarballName).toBeDefined();
            const tarballPath = path.join(tempDir, tarballName ?? "");
            const installDir = path.join(tempDir, "install");
            fs.mkdirSync(installDir);

            const installResult = spawnSync(npmCommand, [
                "install", "--prefix", installDir, "--ignore-scripts", "--no-audit", "--no-fund", "--offline",
                tarballPath,
            ], {
                cwd: tempDir,
                encoding: "utf8",
            });
            expect(installResult.status, `npm install failed: ${installResult.stderr || installResult.stdout}`).toBe(0);

            const packageDir = path.join(installDir, "node_modules", "@antlr-ng", "language-server");
            const installedManifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8")) as {
                dependencies?: Record<string, string>;
            };
            expect(installedManifest.dependencies).toBeUndefined();
            expect(fs.existsSync(path.join(installDir, "node_modules", "antlr4ng"))).toBe(false);
            expect(fs.existsSync(path.join(packageDir, "src"))).toBe(false);
            expect(fs.existsSync(path.join(packageDir, "doc", "getting-started.md"))).toBe(true);
            expect(fs.existsSync(path.join(packageDir, "THIRD_PARTY_NOTICES.md"))).toBe(true);

            const outDir = path.join(packageDir, "out");
            const outputFiles = listFiles(outDir).filter((file) => {
                return file.endsWith(".mjs");
            });
            expect(outputFiles.length).toBeGreaterThanOrEqual(1);
            expect(fs.existsSync(path.join(outDir, "index.mjs"))).toBe(false);

            let bundleSize = 0;
            for (const file of outputFiles) {
                bundleSize += fs.statSync(file).size;
                for (const specifier of packageImportSpecifiers(fs.readFileSync(file, "utf8"))) {
                    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("node:")
                        || builtinModules.includes(specifier)) {
                        continue;
                    }

                    throw new Error(`Unexpected external import "${specifier}" in ${file}`);
                }
            }

            expect(bundleSize).toBeLessThan(10 * 1024 * 1024);

            const serverPath = path.join(outDir, "server.mjs");
            expect(fs.existsSync(serverPath)).toBe(true);
            if (process.platform !== "win32") {
                expect(fs.statSync(serverPath).mode & 0o111).not.toBe(0);
            }

            const binName = ["antlr-ng-language-server", "antlr-ng-language-server.cmd"].find((name) => {
                return fs.existsSync(path.join(installDir, "node_modules", ".bin", name));
            });
            expect(binName).toBeDefined();

            const launchCommand = process.platform === "win32"
                ? process.execPath
                : path.join(installDir, "node_modules", ".bin", binName ?? "");
            const launchArgs = process.platform === "win32" ? [serverPath] : [];
            const processHandle = spawn(launchCommand, launchArgs, {
                cwd: tempDir,
                stdio: "pipe",
            });
            child = processHandle;
            messages.length = 0;
            readFrames(processHandle.stdout, messages);
            let stderr = "";
            processHandle.stderr.on("data", (chunk: Buffer | string) => {
                stderr += chunk.toString();
            });

            const grammarFile = path.resolve("tests/backend/test-data/t.g4");
            const grammarUri = pathToFileURL(grammarFile).toString();
            processHandle.stdin.write(encodeFrame({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                    rootUri: pathToFileURL(tempDir).toString(),
                    initializationOptions: { baseDir: process.cwd() },
                },
            }));
            const initializeResponse = await waitForResponse(1);
            expect((initializeResponse.result as LspInitializeResult).serverInfo?.name)
                .toBe("antlr-ng-language-server");

            processHandle.stdin.write(encodeFrame({
                jsonrpc: "2.0",
                method: "textDocument/didOpen",
                params: {
                    textDocument: {
                        uri: grammarUri,
                        languageId: "antlr",
                        version: 1,
                        text: fs.readFileSync(grammarFile, "utf8"),
                    },
                },
            }));
            processHandle.stdin.write(encodeFrame({
                jsonrpc: "2.0",
                id: 2,
                method: "textDocument/documentSymbol",
                params: { textDocument: { uri: grammarUri } },
            }));
            const symbolsResponse = await waitForResponse(2);
            expect(symbolsResponse.result as LspDocumentSymbol[]).toEqual(expect.arrayContaining([
                expect.objectContaining({ name: "x", kind: LspSymbolKind.Function }),
            ]));

            processHandle.stdin.write(encodeFrame({
                jsonrpc: "2.0",
                id: 3,
                method: "shutdown",
                params: null,
            }));
            expect((await waitForResponse(3)).result).toBeNull();
            const exited = new Promise<number | null>((resolve) => {
                processHandle.once("exit", (code) => {
                    resolve(code);
                });
            });
            processHandle.stdin.write(encodeFrame({
                jsonrpc: "2.0",
                method: "exit",
            }));
            expect(await exited).toBe(0);
            expect(stderr).toContain("listening on stdio");
        } finally {
            if (child?.exitCode === null) {
                child.kill();
                await new Promise<void>((resolve) => {
                    child?.once("exit", () => {
                        resolve();
                    });
                });
            }

            child = undefined;
            messages.length = 0;
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    it("Exits with code 1 when the client exits without shutdown", async () => {
        const processHandle = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
            cwd: process.cwd(),
            stdio: "pipe",
        });
        child = processHandle;
        const exited = new Promise<number | null>((resolve) => {
            processHandle.once("exit", (code) => {
                resolve(code);
            });
        });

        processHandle.stdin.write(encodeFrame({
            jsonrpc: "2.0",
            method: "exit",
        }));

        expect(await exited).toBe(1);
    });
});
