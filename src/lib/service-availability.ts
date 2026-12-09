/**
 * Why the service selectors don't offer a service, shared by the server
 * (`src/lib/browser-access.ts`) and the selectors in the browser
 */

/** A service whose CORS preflight doesn't allow Krini's origin */
export const BROWSER_UNREACHABLE_REASON =
    "not reachable from the browser; use the gateway";
