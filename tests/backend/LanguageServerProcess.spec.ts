/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See LICENSE file in the project root for license information.
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
    LspSymbolKind, type LspDocumentSymbol, type LspInitializeResult, type LspResponseMessage,
} from "../../src/language-service/lsp/LspTypes.js";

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
