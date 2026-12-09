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

/**
 * Whether a browser at Krini's origin can use a service
 * (`src/lib/browser-access.ts`):
 * - `ok`: the preflight allows the request, or it got no answer, or the
 *   service wasn't checked: selectable;
 * - `unavailable`: the preflight failed for now (`5xx`, `408`, `429`), or
 *   the service is down for another reason (a WES health check): shown
 *   greyed out;
 * - `refused`: the answer doesn't allow the request: hidden.
 *
 * Missing in answers of older versions (e.g. during a rolling update).
 */
export type BrowserAccess = "ok" | "unavailable" | "refused";
