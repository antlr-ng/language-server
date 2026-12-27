/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { ScopedSymbol } from "antlr4-c3";

import { SymbolKind } from "../api/enums.js";
import type { IRange } from "../api/types.js";

/** A grammar symbol in the syntax-based symbol model. All symbols can carry child symbols for scoping. */
export class GrammarSymbol extends ScopedSymbol {
    public kind: SymbolKind;

    /** For `tokenVocab` options: the referenced grammar name. */
    public value = "";

    /** Character offsets of the name or reference token, or the context span for unnamed symbols. */
    public startOffset = -1;
    public endOffset = -1;

    /** The occurrence range derived from the offsets, in 0-based LSP coordinates. */
    public range?: IRange;

    /** An optional human-readable description, used for action and predicate symbols. */
    public description?: string;

    public constructor(name = "", kind = SymbolKind.Unknown) {
        super(name);
        this.kind = kind;
    }
}
