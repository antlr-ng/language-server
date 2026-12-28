#!/usr/bin/env node
/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See the LICENSE file in the project root for license information.
 */

import { createConnection, NodePlatformService } from "@antlr-ng/language-server-framework/node";

import { GrammarLanguageService } from "./language-service/GrammarLanguageService.js";
import { AntlrLanguageServer } from "./language-service/lsp/AntlrLanguageServer.js";

const reportError = (prefix: string, error: unknown): void => {
    const message = error instanceof Error ? error.stack ?? error.message : String(error);
    console.error(`antlr-ng language server: ${prefix}: ${message}`);
};

process.on("uncaughtException", (error) => {
    reportError("uncaught exception", error);
    process.exit(1);
});
process.on("unhandledRejection", (reason) => {
    reportError("unhandled rejection", reason);
});

console.error("antlr-ng language server: listening on stdio");

GrammarLanguageService.initialize();

const platform = new NodePlatformService();
const service = new GrammarLanguageService(platform);
const connection = createConnection(process.stdin, process.stdout);
new AntlrLanguageServer(service, connection, platform, (exitCode) => {
    process.exit(exitCode);
});
connection.listen();
