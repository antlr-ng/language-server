/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See the LICENSE file in the project root for license information.
 */

import { describe, expect, it } from "vitest";

import * as entry from "../src/index.js";

describe("language server entry point", () => {
    it("exposes the service and the LSP adapter without deprecated transport symbols", () => {
        expect(entry.GrammarLanguageService).toBeTypeOf("function");
        expect(entry.AntlrLanguageServer).toBeTypeOf("function");
        expect("LspConnection" in entry).toBe(false);
        expect("LspError" in entry).toBe(false);
    });
});
