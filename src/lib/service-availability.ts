/**
 * Why the service selectors don't offer a service, shared by the server
 * (`src/lib/browser-access.ts`) and the selectors in the browser
 */

/** A service whose CORS preflight refuses Krini's origin: hidden from the
 * selectors, and named in links to it; neutral, as not every deployment
 * has a gateway */
export const BROWSER_UNREACHABLE_REASON = "not reachable from the browser";

/** A service that fails for now (its preflight answers `5xx`, `408` or
 * `429`, or a WES health check fails): shown greyed out */
export const UNAVAILABLE_REASON = "currently unavailable";
