/**
 * Whether users' browsers can reach a service of the registry
 *
 * The Cloud Components call the selected TES or WES service from the
 * user's browser, with the user's token in `Authorization`. A service that
 * doesn't allow Krini's origin (CORS) fails there with "Failed to fetch"
 * before anything is sent. Krini's server asks each service as the browser
 * would: a CORS preflight (`OPTIONS` with `Origin: <APP_ORIGIN>`,
 * `Access-Control-Request-Method: GET` and
 * `Access-Control-Request-Headers: authorization`) on its list endpoint,
 * and the selectors offer only the services that allow it. Answers are
 * kept for ten minutes, a missing answer for one; `SERVICE_CORS_CHECK=false`
 * turns the check off.
 */
import { AxiosHeaders } from "axios";
import { axiosBase, deadline } from "@/lib/axios";
import { getAppOrigin } from "@/lib/oidc/providers";

const TIMEOUT = 5_000;
const ANSWER_TTL = 10 * 60_000;
const NO_ANSWER_TTL = 60_000;
const MAX_CONCURRENCY = 8;
const MAX_BYTES = 64 * 1024;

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
 * Whether a preflight answer lets a browser at `origin` send a `GET` with
 * an `Authorization` header, as the Fetch standard's CORS check decides
 * it: an ok status, the origin or `*` as the allowed origin, and
 * `authorization` among the allowed headers by name (`*` doesn't cover
 * it). `GET` is always allowed.
 * @param status Status of the answer
 * @param headers Headers of the answer
 * @param origin Origin of the page that sends the request
 * @returns True if the browser would send the request
 */
export function allowsBrowser(
    status: number,
    headers: Record<string, unknown>,
    origin: string,
): boolean {
    if (status < 200 || status > 299) return false;

    const answer = new AxiosHeaders(headers as Record<string, string>);
    const allowedOrigin = String(
        answer.get("access-control-allow-origin") ?? "",
    ).trim();
    if (allowedOrigin !== "*" && allowedOrigin !== origin) return false;

    return String(answer.get("access-control-allow-headers") ?? "")
        .split(",")
        .some((name) => name.trim().toLowerCase() === "authorization");
}

/**
 * Send the preflight of a browser at `origin`
 * @param endpoint URL of the service's list endpoint
 * @param origin Krini's origin
 * @returns The answer, and whether one came
 */
async function preflight(
    endpoint: string,
    origin: string,
): Promise<{ reachable: boolean; answered: boolean }> {
    try {
        const response = await axiosBase.options(endpoint, {
            headers: {
                Origin: origin,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "authorization",
            },
            timeout: TIMEOUT,
            signal: deadline(TIMEOUT),
            maxRedirects: 0,
            maxContentLength: MAX_BYTES,
            validateStatus: () => true,
        });
        return {
            reachable: allowsBrowser(
                response.status,
                response.headers as Record<string, unknown>,
                origin,
            ),
            answered: true,
        };
    } catch {
        return { reachable: false, answered: false };
    }
}

/**
 * Whether a browser at Krini's origin can call a service's endpoint with
 * the user's token; cached per endpoint and origin. Without a valid
 * `APP_ORIGIN` (which keeps Krini from starting) nothing is checked.
 * @param endpoint URL of the service's list endpoint
 * @returns True if the preflight allows it
 */
export async function browserCanReach(endpoint: string): Promise<boolean> {
    const origin = getAppOrigin();
    if (!origin) return true;

    const key = `${origin} ${endpoint}`;
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && now < cached.until) return cached.reachable;

    let request = pending.get(key);
    if (!request) {
        request = preflight(endpoint, origin)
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
        pending.set(key, request);
    }
    return request;
}

/**
 * Check which services a browser can reach, at most eight at a time
 * @param services Services with their base URL
 * @param listPath Path of the list endpoint below the base URL, e.g.
 *   `/tasks`
 * @param skip Services not to check (they count as reachable), e.g. those
 *   already shown as unavailable for another reason
 * @returns The services with `browserReachable`, those that are reachable
 *   first, otherwise in their order
 */
export async function withBrowserAccess<T extends { url: string }>(
    services: T[],
    listPath: string,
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
                results[i] = await browserCanReach(`${service.url}${listPath}`);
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
