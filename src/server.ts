#!/usr/bin/env node
/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See the LICENSE file in the project root for license information.
 */

import { GrammarBackend } from "./backend/GrammarBackend.js";
import { GrammarLanguageService } from "./language-service/GrammarLanguageService.js";
import { AntlrLanguageServer } from "./language-service/lsp/AntlrLanguageServer.js";

GrammarLanguageService.initialize();

const service = new GrammarLanguageService(new GrammarBackend());
AntlrLanguageServer.connect(service, process.stdin, process.stdout, () => {
    process.exit(0);
});
