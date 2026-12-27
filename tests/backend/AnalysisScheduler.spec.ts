/*
 * Copyright (c) Mike Lischke. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { describe, expect, it } from "vitest";

import { AnalysisScheduler } from "../../src/language-service/analysis/AnalysisScheduler.js";
import type { ICancellationToken } from "../../src/language-service/api/types.js";
import { CancellationToken } from "../../src/language-service/workspace/CancellationToken.js";

describe("AnalysisScheduler", () => {
    it("Links an external cancellation token to the running analysis", () => {
        const externalToken = new CancellationToken();
        const job = { uri: "file:///Test.g4", fileName: "Test.g4" };
        const results: string[] = [];
        let runnerToken: ICancellationToken | undefined;
        const scheduler = new AnalysisScheduler<string>((currentJob, token) => {
            runnerToken = token;
            externalToken.cancel();

            return {
                result: "done",
                diagnosticsByFile: new Map([[currentJob.fileName, []]]),
            };
        }, () => {
            results.push("result");
        });

        expect(scheduler.analyze(job, externalToken)).toBeUndefined();
        expect(runnerToken?.isCancellationRequested).toBe(true);
        expect(results).toEqual([]);
        scheduler.dispose();
    });

    it("Ignores analyses with an already canceled external token", () => {
        const externalToken = new CancellationToken();
        externalToken.cancel();
        const job = { uri: "file:///Test.g4", fileName: "Test.g4" };
        let called = false;
        const scheduler = new AnalysisScheduler<string>(() => {
            called = true;

            return {
                result: "done",
                diagnosticsByFile: new Map([[job.fileName, []]]),
            };
        }, () => {
            // No result is expected for a canceled analysis.
        });

        expect(scheduler.analyze(job, externalToken)).toBeUndefined();
        expect(called).toBe(false);
        scheduler.dispose();
    });
});
