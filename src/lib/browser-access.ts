/**
 * Whether users' browsers can reach a service of the registry
 *
 * The Cloud Components call the selected TES or WES service from the
 * user's browser, with the user's token in `Authorization`. A service that
 * doesn't allow Krini's origin (CORS) fails there with "Failed to fetch"
 * before anything is sent. Krini's server asks each service as the browser
 * would: a CORS preflight (`OPTIONS` with `Origin: <APP_ORIGIN>`) for the
 * request of the components that needs most (`TES_REQUEST`,
 * `WES_REQUEST`). A service whose answer refuses Krini's origin is
 * hidden from the selectors; such answers, and those that allow it, are
 * kept for ten minutes. A service that answers with `5xx`, `408` or `429`
 * fails for now: it is shown greyed out and asked again after a minute. A
 * service that doesn't answer (timeout, network error) stays selectable,
 * as Krini's server may not reach what browsers can; that is logged, and
 * asked again after a minute. `SERVICE_CORS_CHECK=false` turns the check
 * off.
 */
import { AxiosHeaders } from "axios";
import { axiosBase, deadline } from "@/lib/axios";
import { getAppOrigin } from "@/lib/oidc/providers";
import type { BrowserAccess } from "@/lib/service-availability";

const TIMEOUT = 5_000;
const ANSWER_TTL = 10 * 60_000;
const SHORT_TTL = 60_000;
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

/*
 * `BrowserAccess`, whether a browser at Krini's origin can use a service:
 * - `ok`: the preflight allows the request, or it got no answer, or the
 *   service wasn't checked: selectable;
 * - `unavailable`: the preflight failed for now (`5xx`, `408`, `429`):
 *   shown greyed out;
 * - `refused`: the answer doesn't allow the request: hidden.
 */
export type { BrowserAccess };

/** Result of a preflight: the access, and how long to keep it */
type Check = { access: BrowserAccess; ttl: number };

const cache = new Map<string, { access: BrowserAccess; until: number }>();
const pending = new Map<string, Promise<BrowserAccess>>();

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
 * @returns The access, and how long to keep it
 */
async function preflight(
    endpoint: string,
    request: BrowserRequest,
    origin: string,
): Promise<Check> {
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
        // a server error, a timeout or rate limiting: the service fails
        // for now, and may come back soon
        if (
            response.status >= 500 ||
            response.status === 408 ||
            response.status === 429
        )
            return { access: "unavailable", ttl: SHORT_TTL };
        return {
            access: allowsBrowser(
                response.status,
                response.headers as Record<string, unknown>,
                origin,
                request.headers,
            )
                ? "ok"
                : "refused",
            ttl: ANSWER_TTL,
        };
    } catch {
        return noAnswer(endpoint);
    }
}

/**
 * The result of a preflight without an answer: unknown, so the service is
 * offered (Krini's server may not reach what browsers can), with a warning
 * @param endpoint URL of the request
 * @returns The result
 */
function noAnswer(endpoint: string): Check {
    console.warn(
        `Krini: no answer to the CORS preflight of ${new URL(endpoint).host}; offering the service (see docs/operator-guide/deployment.md, Browser check)`,
    );
    return { access: "ok", ttl: SHORT_TTL };
}

/**
 * Whether a browser at Krini's origin can send a request of the
 * components to a service; cached per request and origin. Without a valid
 * `APP_ORIGIN` (which keeps Krini from starting) nothing is checked.
 * @param baseUrl Base URL of the service
 * @param request The request
 * @returns The access (see `BrowserAccess`)
 */
export async function browserAccess(
    baseUrl: string,
    request: BrowserRequest,
): Promise<BrowserAccess> {
    const origin = getAppOrigin();
    if (!origin) return "ok";

    const endpoint = `${baseUrl}${request.path}`;
    const key = `${origin} ${request.method} ${request.headers.join(",")} ${endpoint}`;
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && now < cached.until) return cached.access;

    let pendingCheck = pending.get(key);
    if (!pendingCheck) {
        pendingCheck = preflight(endpoint, request, origin)
            .then(({ access, ttl }) => {
                const at = Date.now();
                for (const [k, entry] of cache)
                    if (at >= entry.until) cache.delete(k);
                cache.set(key, { access, until: at + ttl });
                return access;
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
 * @param skip Services not to check (they count as `ok`), e.g. those
 *   already shown as unavailable for another reason
 * @returns The services with `browserAccess`: those that are `ok` first,
 *   then those `unavailable`, then those `refused` (for the selectors to
 *   hide, and links to name), otherwise in their order
 */
export async function withBrowserAccess<T extends { url: string }>(
    services: T[],
    request: BrowserRequest,
    skip: (service: T) => boolean = () => false,
): Promise<(T & { browserAccess: BrowserAccess })[]> {
    const enabled = browserAccessCheckEnabled();
    const results: BrowserAccess[] = new Array(services.length).fill("ok");

    let next = 0;
    const worker = async () => {
        while (next < services.length) {
            const i = next++;
            const service = services[i];
            if (enabled && !skip(service))
                results[i] = await browserAccess(service.url, request);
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
        browserAccess: results[i],
    }));
    return (["ok", "unavailable", "refused"] as const).flatMap((access) =>
        marked.filter((s) => s.browserAccess === access),
    );
}
