/**
 * Output files and logs of a run, for the viewers, downloads and logs of
 * the Cloud Components' run elements
 *
 * A WES service can serve its users the logs and outputs of their runs
 * through a route of its own API, `GET <base>/runs/{run_id}/files/{key}`
 * (Conquest does), named in its responses instead of storage URIs. The
 * route needs the user's token, so the browser can't follow it as a plain
 * link. It has two modes that Krini uses:
 *
 * - With `Accept: application/json`, it answers
 *   `{"url": ..., "expires_at": ...}`, a short-lived link to the file in
 *   the storage: downloads navigate to that link (a navigation needs no
 *   CORS).
 * - With `?inline=1`, it answers with the file itself (`200`), or one
 *   byte range of it (`206`, for `Range`), up to a size limit of the
 *   service (`413` above it), as `application/octet-stream` with
 *   `Content-Disposition: attachment`: previews and logs read it, as the
 *   storage may allow no cross-origin reads. Previews of HTML files are
 *   shown only in the Cloud Components' sandboxed frame.
 *
 * A service without the inline mode answers it with a redirect to the
 * storage, which isn't followed (the token mustn't reach the storage):
 * previews and logs then read the file from its link, which works only if
 * the storage allows cross-origin reads.
 */
import type { WesOutputProvider } from "@elixir-cloud/wes/providers";
import { getAccessToken, type TokenSource } from "@/lib/access-token";

/** How long a request to the route or the storage may take */
export const RUN_FILES_TIMEOUT_MS = 30_000;

/** How much of the end of a log is read: logs can be large */
export const LOG_TAIL_BYTES = 64 * 1024;

/**
 * An HTTP error of the route or the storage, with its status: the Cloud
 * Components show a `404` of a log of a run that hasn't ended as a log
 * that isn't there yet
 */
export class RunFilesHttpError extends Error {
    /**
     * @param status The HTTP status
     */
    constructor(readonly status: number) {
        super(
            status === 401
                ? "the service didn't accept your login (HTTP 401): sign in again"
                : `HTTP ${status}`,
        );
        this.name = "RunFilesHttpError";
    }
}

/**
 * The note before the end of a long log, from the `Content-Range` of a
 * partial answer
 * @param range The value of `Content-Range`, if any
 * @returns The note, or `null` if the answer starts at the log's start or
 *   its range is unknown
 */
function tailNote(range: string | null): string | null {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? "");
    if (!match || Number(match[1]) === 0) return null;
    const shown = Number(match[2]) - Number(match[1]) + 1;
    return `[Only the end of the log is shown: the last ${shown} bytes of ${match[3]}. Download the log for all of it.]`;
}

/**
 * Whether an answer is a redirect: the route has no inline (or JSON) mode
 * @param response The route's answer to a request with
 *   `redirect: "manual"`
 */
function isRedirect(response: Response): boolean {
    return (
        response.type === "opaqueredirect" ||
        (response.status >= 300 && response.status < 400)
    );
}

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
     * Whether the Cloud Components may offer a file for viewing and
     * downloading (e.g. a URL in a task's system logs)
     * @param uri URL of the file
     * @returns Whether it is a file on this service's run-files route
     */
    accepts(uri: string): boolean {
        return this.isRunFile(uri);
    }

    /**
     * Fetch an output file for a preview, from the route's inline mode
     * @param uri URL of the file on the service's run-files route
     * @param init `signal` aborts the requests
     * @returns The route's (or, without the inline mode, the storage's)
     *   response
     * @throws Error With a message for the user (`RunFilesHttpError` for
     *   HTTP errors), or the abort
     */
    async fetchOutput(
        uri: string,
        init?: { signal?: AbortSignal },
    ): Promise<Response> {
        const signal = init?.signal;
        this.check(uri);
        const limit = deadline(signal);
        let response: Response;
        try {
            response = await this.inline(uri, limit.signal, signal);
        } catch (err) {
            limit.release();
            throw err;
        } finally {
            // the deadline covers the answer's headers, not the file
            limit.stop();
        }
        // only a file to read is left to abort
        if (!response.ok) limit.release();
        if (isRedirect(response)) return this.fromStorage(uri, signal);
        if (response.status === 413)
            throw new Error("the file is too large to preview");
        if (!response.ok) throw new RunFilesHttpError(response.status);
        return response;
    }

    /**
     * Read the end of a log, from the route's inline mode
     * @param uri URL of the log on the service's run-files route
     * @param init `signal` aborts the requests
     * @returns The log; for a long log, its last `LOG_TAIL_BYTES` from the
     *   first full line on, after a note that says so
     * @throws Error With a message for the user (`RunFilesHttpError` for
     *   HTTP errors), or the abort
     */
    async readLog(
        uri: string,
        init?: { signal?: AbortSignal },
    ): Promise<string> {
        const signal = init?.signal;
        this.check(uri);
        const limit = deadline(signal);
        let response: Response;
        let text: string;
        try {
            response = await this.inline(
                uri,
                limit.signal,
                signal,
                `bytes=-${LOG_TAIL_BYTES}`,
            );
            if (isRedirect(response)) {
                limit.release();
                response = await this.fromStorage(uri, signal);
            }
            // a log that is empty has no range to send
            if (response.status === 416) return "";
            if (response.status === 413)
                throw new Error("the log is too large to show");
            if (!response.ok) throw new RunFilesHttpError(response.status);
            text = await response.text().catch((err: unknown) => {
                rethrowAbort(
                    err,
                    signal,
                    limit.signal,
                    "the service didn't answer in time",
                );
                throw new Error("the log couldn't be read");
            });
        } finally {
            limit.release();
        }
        const note =
            response.status === 206
                ? tailNote(response.headers.get("Content-Range"))
                : null;
        if (note === null) return text;
        // the range starts within a line (or a character): drop that part
        const start = text.indexOf("\n");
        return `${note}\n${start < 0 ? text : text.slice(start + 1)}`;
    }

    /**
     * Read a file from its link to the storage, for a service without the
     * inline mode
     * @param uri URL of the file on the service's run-files route
     * @param signal The caller's signal, if any
     * @returns The storage's response
     */
    private async fromStorage(
        uri: string,
        signal?: AbortSignal,
    ): Promise<Response> {
        const url = await this.link(uri, signal);
        const limit = deadline(signal);
        try {
            return await this.fetch(url, {
                credentials: "omit",
                signal: limit.signal,
            });
        } catch (err) {
            rethrowAbort(
                err,
                signal,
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

    /**
     * Ask the route's inline mode for a file, with the user's token
     * @param uri URL of the file on the service's run-files route
     * @param limited The request's signal, from `deadline`
     * @param signal The caller's signal, if any
     * @param range The value of `Range`, if any
     * @returns The route's answer; a redirect if it has no inline mode
     */
    private async inline(
        uri: string,
        limited: AbortSignal,
        signal?: AbortSignal,
        range?: string,
    ): Promise<Response> {
        const url = new URL(uri);
        url.searchParams.set("inline", "1");
        const headers = new Headers();
        if (range) headers.set("Range", range);
        const token = await this.getToken();
        if (token) headers.set("Authorization", `Bearer ${token}`);
        try {
            return await this.fetch(url.href, {
                headers,
                credentials: "omit",
                // a redirect goes to the storage, which the token mustn't
                // reach, and means that the service has no inline mode
                redirect: "manual",
                cache: "no-store",
                signal: limited,
            });
        } catch (err) {
            rethrowAbort(
                err,
                signal,
                limited,
                "the service didn't answer in time",
            );
            throw new Error("the service can't be reached");
        }
    }

    /**
     * Refuse a URI that isn't a file on this service's run-files route
     * @param uri The URI
     * @throws Error If it isn't one
     */
    private check(uri: string): void {
        if (!this.isRunFile(uri))
            throw new Error(
                "this output isn't a file of the run that Krini can fetch",
            );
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
        this.check(uri);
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
        if (isRedirect(response))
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
