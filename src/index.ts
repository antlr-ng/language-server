/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See the LICENSE file in the project root for license information.
 */

/**
 * Entry point of the antlr-ng `.g4` language server.
 *
 * Exposes the transport-neutral language service API, the in-process implementation, the LSP adapter and the
 * grammar backend that provides the symbol, completion, railroad diagram and generation features. The extension
 * UI, webviews and the debug adapter are not part of this package.
 */
export { GrammarBackend } from "./backend/GrammarBackend.js";
export { LocalAntlrLanguageService } from "./language-service/LocalAntlrLanguageService.js";
export type { IGrammarBackend } from "./language-service/local/GrammarBackend.js";
export { AntlrLanguageServer } from "./language-service/lsp/AntlrLanguageServer.js";
export { LspConnection } from "./language-service/lsp/LspConnection.js";
export { LspError } from "./language-service/lsp/LspError.js";
export type * from "./language-service/lsp/LspTypes.js";
export type * from "./language-service/api/index.js";
