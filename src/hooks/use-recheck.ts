import { useEffect } from "react";

/** Interval of the checks of services that fail for now: the minute that
 * Krini's server keeps their result */
export const RECHECK_INTERVAL = 60_000;

/**
 * Load a service list again every minute while it lists a service that
 * fails for now, so that it comes back without a reload; not while the
 * page is hidden
 * @param active Whether the list has such a service
 * @param reload Loads the list again; one call at a time
 */
export function useRecheck(active: boolean, reload: () => Promise<void>) {
    useEffect(() => {
        if (!active) return;
        let running = false;
        const timer = setInterval(async () => {
            // not while nobody sees the page
            if (running || document.hidden) return;
            running = true;
            try {
                await reload();
            } finally {
                running = false;
            }
        }, RECHECK_INTERVAL);
        return () => clearInterval(timer);
    }, [active, reload]);
}
