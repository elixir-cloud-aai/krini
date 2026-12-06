/**
 * Output files of a run, for the viewers and downloads of the Cloud
 * Components' run outputs
 *
 * A WES service can serve its users the logs and outputs of their runs
 * through a route of its own API, `GET <base>/runs/{run_id}/files/{key}`
 * (Conquest does), named in its responses instead of storage URIs. The
 * route needs the user's token, so the browser can't follow it as a plain
 * link. With `Accept: application/json` it answers
 * `{"url": ..., "expires_at": ...}`, a short-lived link to the file in the
 * storage: downloads navigate to that link (a navigation needs no CORS),
 * previews fetch it, which works only if the storage allows cross-origin
 * reads.
 */
import type { WesOutputProvider } from "@elixir-cloud/wes/providers";
import { getAccessToken } from "@/lib/service-providers";

/** How long a request to the route or the storage may take */
export const RUN_FILES_TIMEOUT_MS = 30_000;

/**
 * A deadline for a request, with the caller's abort passed on
 *
 * A timer rather than `AbortSignal.timeout` and `AbortSignal.any`: it
 * stops once the answer is there, so it doesn't cut off reading a large
 * file, and it works in browsers without `AbortSignal.any`.
 * @param signal The caller's signal, if any
 * @returns The request's signal; `stop`, which ends the deadline; and
 *   `release`, which also stops passing the caller's abort on
 */
function deadline(signal?: AbortSignal) {
    const controller = new AbortController();
    const timer = setTimeout(
        () =>
            controller.abort(
                new DOMException("no answer in time", "TimeoutError"),
            ),
        RUN_FILES_TIMEOUT_MS,
    );
    const forward = () => controller.abort(signal?.reason);
    if (signal?.aborted) forward();
    else signal?.addEventListener("abort", forward, { once: true });
    return {
        signal: controller.signal,
        stop: () => clearTimeout(timer),
        release: () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", forward);
        },
    };
}

/**
 * Rethrow an abort: the caller's with its own reason, a timeout as `late`
 * @param err The error of a request
 * @param signal The caller's signal, if any
 * @param limited The request's signal from `deadline`
 * @param late Message for a timeout
 */
function rethrowAbort(
    err: unknown,
    signal: AbortSignal | undefined,
    limited: AbortSignal,
    late: string,
) {
    if (signal?.aborted) throw signal.reason;
    // aborted, but not by the caller: the deadline passed, whatever error
    // the browser reports for it
    if (limited.aborted) throw new Error(late);
    if (err instanceof DOMException && err.name === "AbortError") throw err;
}

/** Source of the access token: an empty string if there is none */
type TokenSource = () => Promise<string>;

/** Output files of the runs of one WES service, by its run-files route */
export class RunFilesOutputProvider implements WesOutputProvider {
    private readonly base: URL;

    /**
     * @param baseUrl Base URL of the WES API
     * @param getToken Source of the user's token
     * @param fetcher `fetch`, replaceable in tests
     */
    constructor(
        baseUrl: string,
        private readonly getToken: TokenSource = getAccessToken,
        private readonly fetcher?: typeof fetch,
    ) {
        this.base = new URL(baseUrl.replace(/\/+$/, ""));
    }

    /**
     * Get a link that downloads an output file
     * @param uri URL of the file on the service's run-files route
     * @returns The short-lived https link to the file in the storage
     * @throws Error With a message for the user
     */
    async getDownloadUrl(uri: string): Promise<string> {
        return this.link(uri);
    }

    /**
     * Fetch an output file for a preview
     * @param uri URL of the file on the service's run-files route
     * @param init `signal` aborts the requests
     * @returns The storage's response
     * @throws Error With a message for the user, or the abort
     */
    async fetchOutput(
        uri: string,
        init?: { signal?: AbortSignal },
    ): Promise<Response> {
        const url = await this.link(uri, init?.signal);
        const limit = deadline(init?.signal);
        try {
            return await this.fetch(url, {
                credentials: "omit",
                signal: limit.signal,
            });
        } catch (err) {
            rethrowAbort(
                err,
                init?.signal,
                limit.signal,
                "the storage didn't answer in time",
            );
            throw new Error(
                "the storage doesn't allow previews in the browser: download the file",
            );
        } finally {
            // the deadline covers the answer's headers, not the file
            limit.stop();
        }
    }

    private fetch(input: string, init: RequestInit) {
        return (this.fetcher ?? globalThis.fetch)(input, init);
    }

    /** Whether `uri` is a file on this service's run-files route */
    private isRunFile(uri: string): boolean {
        if (!URL.canParse(uri)) return false;
        const url = new URL(uri);
        if (url.protocol !== "https:" || url.username || url.password)
            return false;
        if (url.origin !== this.base.origin) return false;
        // without its trailing slash: "" for a service at the origin's root
        const basePath = this.base.pathname.replace(/\/+$/, "");
        const rest = url.pathname.slice(basePath.length);
        return (
            url.pathname.startsWith(basePath) &&
            /^\/runs\/[^/]+\/files\/[^/]/.test(rest)
        );
    }

    private async link(uri: string, signal?: AbortSignal): Promise<string> {
        if (!this.isRunFile(uri))
            throw new Error(
                "this output isn't a file of the run that Krini can fetch",
            );
        const headers = new Headers({ Accept: "application/json" });
        const token = await this.getToken();
        if (token) headers.set("Authorization", `Bearer ${token}`);
        const limit = deadline(signal);
        try {
            return await this.ask(uri, headers, limit.signal, signal);
        } finally {
            // the link is there: nothing of this request is left to abort
            limit.release();
        }
    }

    private async ask(
        uri: string,
        headers: Headers,
        limited: AbortSignal,
        signal?: AbortSignal,
    ): Promise<string> {
        const late = "the service didn't answer in time";
        let response: Response;
        try {
            response = await this.fetch(uri, {
                headers,
                credentials: "omit",
                // a redirect goes to the storage, which the token mustn't
                // reach, and means that the service has no JSON mode
                redirect: "manual",
                cache: "no-store",
                signal: limited,
            });
        } catch (err) {
            rethrowAbort(err, signal, limited, late);
            throw new Error("the service can't be reached");
        }
        if (
            response.type === "opaqueredirect" ||
            (response.status >= 300 && response.status < 400)
        )
            throw new Error("the service offers no download links (JSON mode)");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const body: unknown = await response.json().catch((err) => {
            rethrowAbort(err, signal, limited, late);
            return null;
        });
        const url = (body as { url?: unknown } | null)?.url;
        if (typeof url !== "string" || !URL.canParse(url))
            throw new Error("the service's answer has no https link");
        const link = new URL(url);
        if (link.protocol !== "https:" || link.username || link.password)
            throw new Error("the service's answer has no https link");
        return url;
    }
}
