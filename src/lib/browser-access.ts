/**
 * Whether users' browsers can reach a service of the registry
 *
 * The Cloud Components call the selected TES or WES service from the
 * user's browser, with the user's token in `Authorization`. A service that
 * doesn't allow Krini's origin (CORS) fails there with "Failed to fetch"
 * before anything is sent. Krini's server asks each service as the browser
 * would: a CORS preflight (`OPTIONS` with `Origin: <APP_ORIGIN>`) for the
 * request of the components that needs most (`TES_REQUEST`,
 * `WES_REQUEST`), and the selectors offer only the services that allow
 * it. Answers are kept for ten minutes. A service that doesn't answer
 * (timeout, network error) stays selectable, as Krini's server may not
 * reach what browsers can; that is logged, and asked again after a
 * minute. `SERVICE_CORS_CHECK=false` turns the check off.
 */
import { AxiosHeaders } from "axios";
import { axiosBase, deadline } from "@/lib/axios";
import { getAppOrigin } from "@/lib/oidc/providers";

const TIMEOUT = 5_000;
const ANSWER_TTL = 10 * 60_000;
const NO_ANSWER_TTL = 60_000;
const MAX_CONCURRENCY = 8;
const MAX_BYTES = 64 * 1024;

/** A request of the components whose preflight decides */
export type BrowserRequest = {
    /** Path below the service's base URL */
    path: string;
    /** Method; `GET` and `POST` need no `Access-Control-Allow-Methods` */
    method: "GET" | "POST";
    /** Names of the headers that aren't CORS-safelisted, in lower case */
    headers: string[];
};

/** TES: creating a task, a JSON body with the token */
export const TES_REQUEST: BrowserRequest = {
    path: "/tasks",
    method: "POST",
    headers: ["authorization", "content-type"],
};

/** WES: listing runs with the token; run requests are multipart form
 * data, a CORS-safelisted content type, so they need no more */
export const WES_REQUEST: BrowserRequest = {
    path: "/runs",
    method: "GET",
    headers: ["authorization"],
};

const cache = new Map<string, { reachable: boolean; until: number }>();
const pending = new Map<string, Promise<boolean>>();

/**
 * Whether the check is on: off only with `SERVICE_CORS_CHECK=false`
 * @returns True unless the operator turned the check off
 */
export function browserAccessCheckEnabled(): boolean {
    return process.env.SERVICE_CORS_CHECK?.trim().toLowerCase() !== "false";
}

/**
 * Whether a preflight answer lets a browser at `origin` send a request
 * with the given headers, as the Fetch standard's CORS check decides it:
 * an ok status, the origin or `*` as the allowed origin, and each header
 * among the allowed headers, by name or by `*` (which doesn't cover
 * `authorization`). `GET` and `POST` are always allowed.
 * @param status Status of the answer
 * @param headers Headers of the answer
 * @param origin Origin of the page that sends the request
 * @param requestHeaders Names of the request's headers, in lower case
 * @returns True if the browser would send the request
 */
export function allowsBrowser(
    status: number,
    headers: Record<string, unknown>,
    origin: string,
    requestHeaders: string[],
): boolean {
    if (status < 200 || status > 299) return false;

    const answer = new AxiosHeaders(headers as Record<string, string>);
    const allowedOrigin = String(
        answer.get("access-control-allow-origin") ?? "",
    ).trim();
    if (allowedOrigin !== "*" && allowedOrigin !== origin) return false;

    const allowed = String(answer.get("access-control-allow-headers") ?? "")
        .split(",")
        .map((name) => name.trim().toLowerCase());
    return requestHeaders.every(
        (name) =>
            allowed.includes(name) ||
            (allowed.includes("*") && name !== "authorization"),
    );
}

/**
 * Send the preflight of a browser at `origin`
 * @param endpoint URL of the request
 * @param request The request
 * @param origin Krini's origin
 * @returns Whether the answer allows the request, and whether one came
 */
async function preflight(
    endpoint: string,
    request: BrowserRequest,
    origin: string,
): Promise<{ reachable: boolean; answered: boolean }> {
    try {
        const response = await axiosBase.options(endpoint, {
            headers: {
                Origin: origin,
                "Access-Control-Request-Method": request.method,
                "Access-Control-Request-Headers": request.headers.join(","),
            },
            timeout: TIMEOUT,
            signal: deadline(TIMEOUT),
            maxRedirects: 0,
            maxContentLength: MAX_BYTES,
            validateStatus: () => true,
        });
        // a server error, a timeout or rate limiting says nothing about
        // CORS: no answer
        if (
            response.status >= 500 ||
            response.status === 408 ||
            response.status === 429
        )
            return noAnswer(endpoint, `status ${response.status}`);
        return {
            reachable: allowsBrowser(
                response.status,
                response.headers as Record<string, unknown>,
                origin,
                request.headers,
            ),
            answered: true,
        };
    } catch {
        return noAnswer(endpoint, "no response");
    }
}

/**
 * The result of a preflight without a usable answer: unknown, so the
 * service is offered (Krini's server may not reach what browsers can),
 * with a warning
 * @param endpoint URL of the request
 * @param what What came instead of an answer
 * @returns The result
 */
function noAnswer(
    endpoint: string,
    what: string,
): { reachable: boolean; answered: boolean } {
    console.warn(
        `Krini: no answer to the CORS preflight of ${new URL(endpoint).host} (${what}); offering the service (see docs/operator-guide/deployment.md, Browser check)`,
    );
    return { reachable: true, answered: false };
}

/**
 * Whether a browser at Krini's origin can send a request of the
 * components to a service; cached per request and origin. Without a valid
 * `APP_ORIGIN` (which keeps Krini from starting) nothing is checked.
 * @param baseUrl Base URL of the service
 * @param request The request
 * @returns False only if the service answered, and its answer doesn't
 *   allow the request
 */
export async function browserCanReach(
    baseUrl: string,
    request: BrowserRequest,
): Promise<boolean> {
    const origin = getAppOrigin();
    if (!origin) return true;

    const endpoint = `${baseUrl}${request.path}`;
    const key = `${origin} ${request.method} ${request.headers.join(",")} ${endpoint}`;
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && now < cached.until) return cached.reachable;

    let pendingCheck = pending.get(key);
    if (!pendingCheck) {
        pendingCheck = preflight(endpoint, request, origin)
            .then(({ reachable, answered }) => {
                const at = Date.now();
                for (const [k, entry] of cache)
                    if (at >= entry.until) cache.delete(k);
                cache.set(key, {
                    reachable,
                    until: at + (answered ? ANSWER_TTL : NO_ANSWER_TTL),
                });
                return reachable;
            })
            .finally(() => {
                pending.delete(key);
            });
        pending.set(key, pendingCheck);
    }
    return pendingCheck;
}

/**
 * Check which services a browser can reach, at most eight at a time
 * @param services Services with their base URL
 * @param request The request whose preflight decides
 * @param skip Services not to check (they count as reachable), e.g. those
 *   already shown as unavailable for another reason
 * @returns The services with `browserReachable`, those that are reachable
 *   first, otherwise in their order
 */
export async function withBrowserAccess<T extends { url: string }>(
    services: T[],
    request: BrowserRequest,
    skip: (service: T) => boolean = () => false,
): Promise<(T & { browserReachable: boolean })[]> {
    const enabled = browserAccessCheckEnabled();
    const results: boolean[] = new Array(services.length).fill(true);

    let next = 0;
    const worker = async () => {
        while (next < services.length) {
            const i = next++;
            const service = services[i];
            if (enabled && !skip(service))
                results[i] = await browserCanReach(service.url, request);
        }
    };
    await Promise.all(
        Array.from(
            { length: Math.min(MAX_CONCURRENCY, services.length) },
            worker,
        ),
    );

    const marked = services.map((service, i) => ({
        ...service,
        browserReachable: results[i],
    }));
    return [
        ...marked.filter((s) => s.browserReachable),
        ...marked.filter((s) => !s.browserReachable),
    ];
}
