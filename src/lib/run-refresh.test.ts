/** Tests of when the run view loads a run again */
import { describe, expect, it } from "vitest";
import {
    FINAL_RUN_STATES,
    isFinalRunState,
    RUN_REFRESH_MS,
    refreshesRun,
} from "./run-refresh";

describe("isFinalRunState", () => {
    it.each([
        "COMPLETE",
        "EXECUTOR_ERROR",
        "SYSTEM_ERROR",
        "CANCELED",
        "PREEMPTED",
    ])("is true for %s", (state) => {
        expect(isFinalRunState(state)).toBe(true);
    });

    it.each([
        "UNKNOWN",
        "QUEUED",
        "INITIALIZING",
        "RUNNING",
        "PAUSED",
        "CANCELING",
        "",
        undefined,
        3,
    ])("is false for %s", (state) => {
        expect(isFinalRunState(state)).toBe(false);
    });
});

describe("refreshesRun", () => {
    it.each([
        "QUEUED",
        "INITIALIZING",
        "RUNNING",
        "PAUSED",
        "CANCELING",
        "UNKNOWN",
    ])("loads a run in state %s again", (state) => {
        expect(refreshesRun(state)).toBe(true);
    });

    it.each([
        ...FINAL_RUN_STATES,
    ])("doesn't load a run in the final state %s again", (state) => {
        expect(refreshesRun(state)).toBe(false);
    });

    it.each([
        ["no state", undefined],
        ["an empty state", ""],
        ["a state that isn't text", 3],
    ])("doesn't load a run with %s again", (_, state) => {
        expect(refreshesRun(state)).toBe(false);
    });

    it("loads runs again every few seconds", () => {
        expect(RUN_REFRESH_MS).toBe(15_000);
    });
});
