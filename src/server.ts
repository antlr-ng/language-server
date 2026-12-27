#!/usr/bin/env node
/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See the LICENSE file in the project root for license information.
 */

import { GrammarBackend } from "./backend/GrammarBackend.js";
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

const service = new GrammarLanguageService(new GrammarBackend());
AntlrLanguageServer.connect(service, process.stdin, process.stdout, (exitCode) => {
    process.exit(exitCode);
});
