/**
 * When the run view loads a run again, so that its state and the logs
 * that it writes later show up (the `refresh()` of the Cloud Components'
 * run element)
 */

/** How often a run that hasn't ended is loaded again */
export const RUN_REFRESH_MS = 15_000;

/** States of WES runs that don't change any more */
export const FINAL_RUN_STATES: ReadonlySet<string> = new Set([
    "COMPLETE",
    "EXECUTOR_ERROR",
    "SYSTEM_ERROR",
    "CANCELED",
    "PREEMPTED",
]);

/**
 * Whether a run in a state doesn't change any more, so that loading it
 * again is pointless
 * @param state The run's state, as its run log reports it
 * @returns Whether it is a final state; not for runs without a state yet
 */
export function isFinalRunState(state: unknown): boolean {
    return typeof state === "string" && FINAL_RUN_STATES.has(state);
}

/**
 * Whether a run in a state is loaded again on a timer
 * @param state The run's state, as its run log reports it
 * @returns Whether it is a known state that isn't final; not for runs
 *   without a state yet (they are still loading)
 */
export function refreshesRun(state: unknown): boolean {
    return typeof state === "string" && state !== "" && !isFinalRunState(state);
}
