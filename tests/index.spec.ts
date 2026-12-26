/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See the LICENSE file in the project root for license information.
 */

import { describe, expect, it } from "vitest";

import * as entry from "../src/index.js";

describe("language server entry point", () => {
    it("exposes the service, the LSP adapter and the backend", () => {
        expect(entry.LocalAntlrLanguageService).toBeTypeOf("function");
        expect(entry.AntlrLanguageServer).toBeTypeOf("function");
        expect(entry.LspConnection).toBeTypeOf("function");
        expect(entry.LspError).toBeTypeOf("function");
        expect(entry.GrammarBackend).toBeTypeOf("function");
    });
});
