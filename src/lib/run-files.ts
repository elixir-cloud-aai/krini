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
import type {
    DownloadLink,
    LogText,
    WesOutputProvider,
} from "@elixir-cloud/wes/providers";
import { getAccessToken, type TokenSource } from "@/lib/access-token";

/** A link from the route's JSON mode, with its expiry if the service names one */
type Link = { url: string; expiresAt?: Date };

/** An RFC 3339 timestamp, with its time zone (`Z` or an offset) */
const RFC3339 =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

/** How long a request to the route or the storage may take */
export const RUN_FILES_TIMEOUT_MS = 30_000;

/** How much of the end of a log is shown: logs can be large */
export const LOG_TAIL_BYTES = 64 * 1024;

/**
 * The most of a log that is read when the service sends all of it (no
 * inline mode, or no `Range`): longer logs aren't shown
 */
export const LOG_MAX_BYTES = 2 * 1024 * 1024;

/**
 * An HTTP error of the route or the storage, with its status (from
 * cloud-components#622 on, the Cloud Components show a `404` of a log of a
 * run that hasn't ended as a log that isn't there yet, by its `status`)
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

/** A request that didn't reach the service, e.g. one refused by CORS */
class Unreachable extends Error {}

/** A log above `LOG_MAX_BYTES` */
class TooLarge extends Error {}

/**
 * Where a partial answer starts, and the size of the whole file
 * @param range The value of `Content-Range`, if any
 * @returns `start` and `size`, or `null` if the range is unknown
 */
function contentRange(
    range: string | null,
): { start: number; size: number } | null {
    const match = /^bytes (\d+)-\d+\/(\d+)$/.exec(range ?? "");
    return match ? { start: Number(match[1]), size: Number(match[2]) } : null;
}

/**
 * The text of a log, or of its end
 *
 * The end is read with one byte more than `LOG_TAIL_BYTES`: if that byte
 * is a line break, the end starts with a full line; else its first line
 * is cut and dropped, unless nothing but whitespace follows it (a long
 * last line), so that a long log never shows as empty.
 * @param bytes The bytes read
 * @param partial Whether they start after the log's start (a partial
 *   answer whose range is unknown counts as one)
 * @param size Size of the whole log, if known
 * @returns The whole log as a string; or its end as a `LogText` with
 *   `truncated`, and the log's `size` if known, from which the Cloud
 *   Components say under the log that only its end is shown
 */
function tailOf(
    bytes: Uint8Array,
    partial: boolean,
    size: number | null,
): string | LogText {
    const decoder = new TextDecoder();
    if (!partial && bytes.length <= LOG_TAIL_BYTES + 1)
        return decoder.decode(bytes);
    const text = decoder.decode(
        bytes.subarray(Math.max(0, bytes.length - LOG_TAIL_BYTES - 1)),
    );
    const from = text.startsWith("\n") ? 1 : text.indexOf("\n") + 1;
    const rest = text.slice(from);
    return {
        text: rest.trim() === "" ? text : rest,
        ...(size === null ? {} : { size }),
        truncated: true,
    };
}

/**
 * Read a body, up to a size limit
 * @param response The response
 * @param max The most bytes to read
 * @param signal Stops the reading, which then fails with its reason
 * @returns The bytes
 * @throws TooLarge Above `max`; else the reason of `signal`, or the
 *   error of the body
 */
async function readCapped(
    response: Response,
    max: number,
    signal: AbortSignal,
): Promise<Uint8Array> {
    if (!response.body) return new Uint8Array();
    const reader = response.body.getReader();
    const cancel = () => {
        reader.cancel(signal.reason).catch(() => undefined);
    };
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (signal.aborted) throw signal.reason;
            if (done) break;
            length += value.length;
            if (length > max) {
                cancel();
                throw new TooLarge("the log is too large to show");
            }
            chunks.push(value);
        }
    } finally {
        signal.removeEventListener("abort", cancel);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return bytes;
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
     * @returns The short-lived https link to the file in the storage:
     *   with its expiry (`expiresAt`, from which the Cloud Components say
     *   how long a copied link works) if the service names a valid
     *   `expires_at`, else the link alone
     * @throws Error With a message for the user
     */
    async getDownloadUrl(uri: string): Promise<string | DownloadLink> {
        const link = await this.link(uri);
        return link.expiresAt ? link : link.url;
    }

    /**
     * Whether the Cloud Components may offer a file that a run names
     * outside its outputs for viewing and downloading, e.g. a URL in a
     * task's system logs (`WesOutputProvider.accepts`)
     * @param uri URL of the file
     * @param context `runId`: the run whose logs name the file
     * @returns Whether it is a file of that run on this service's
     *   run-files route
     */
    accepts(uri: string, context: { runId: string }): boolean {
        return this.isRunFile(uri, context.runId);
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
     *
     * It asks for the last `LOG_TAIL_BYTES` (and one byte more, see
     * `tailOf`), and once more without `Range` if the request doesn't
     * reach the service (a service whose CORS settings don't allow
     * `Range`). A service without the inline mode sends the log from the
     * storage. A log that comes whole is read up to `LOG_MAX_BYTES`, and
     * only its end is shown.
     * @param uri URL of the log on the service's run-files route
     * @param init `signal` aborts the requests
     * @returns The log; for a long log, its end from the first full line
     *   on, as a `LogText` that says so (`truncated`, with the log's
     *   `size` if known)
     * @throws Error With a message for the user (`RunFilesHttpError` for
     *   HTTP errors), or the abort
     */
    async readLog(
        uri: string,
        init?: { signal?: AbortSignal },
    ): Promise<string | LogText> {
        const signal = init?.signal;
        this.check(uri);
        const limit = deadline(signal);
        let response: Response;
        try {
            response = await this.inline(
                uri,
                limit.signal,
                signal,
                `bytes=-${LOG_TAIL_BYTES + 1}`,
            ).catch((err: unknown) => {
                if (!(err instanceof Unreachable)) throw err;
                return this.inline(uri, limit.signal, signal);
            });
        } finally {
            // the body has a deadline of its own (`logText`)
            limit.release();
        }
        if (isRedirect(response)) {
            response = await this.fromStorage(uri, signal);
            if (!response.ok) throw new RunFilesHttpError(response.status);
            return this.logText(response, signal, "the storage");
        }
        // a log that is empty has no range to send
        if (response.status === 416) return "";
        if (response.status === 413)
            throw new Error("the log is too large to show");
        if (!response.ok) throw new RunFilesHttpError(response.status);
        // a partial answer whose range the browser doesn't see (CORS
        // settings that don't expose `Content-Range`) is a tail, too
        const range =
            response.status === 206
                ? (contentRange(response.headers.get("Content-Range")) ?? {
                      start: null,
                      size: null,
                  })
                : null;
        return this.logText(response, signal, "the service", range);
    }

    /**
     * Read the body of a log, within the deadline and `LOG_MAX_BYTES`
     * @param response The answer with the log, or a range of it
     * @param signal The caller's signal, if any
     * @param sender Who sends the body, for the message of a timeout
     * @param range Where a partial answer starts, and the log's size
     * @returns The log, or its end (`tailOf`)
     */
    private async logText(
        response: Response,
        signal: AbortSignal | undefined,
        sender: string,
        range: { start: number | null; size: number | null } | null = null,
    ): Promise<string | LogText> {
        const limit = deadline(signal);
        let bytes: Uint8Array;
        try {
            bytes = await readCapped(response, LOG_MAX_BYTES, limit.signal);
        } catch (err) {
            rethrowAbort(
                err,
                signal,
                limit.signal,
                `${sender} didn't answer in time`,
            );
            if (err instanceof TooLarge) throw err;
            throw new Error("the log couldn't be read");
        } finally {
            limit.release();
        }
        return range === null
            ? tailOf(bytes, false, bytes.length)
            : tailOf(bytes, range.start !== 0, range.size);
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
        const { url } = await this.link(uri, signal);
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
        await this.authorize(headers, limited, signal);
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
            throw new Unreachable("the service can't be reached");
        }
    }

    /**
     * Add the user's token to a request, within its deadline
     * @param headers Headers of the request
     * @param limited The request's signal, from `deadline`
     * @param signal The caller's signal, if any
     * @throws Error The caller's abort, a timeout, or the token source's
     *   error
     */
    private async authorize(
        headers: Headers,
        limited: AbortSignal,
        signal?: AbortSignal,
    ): Promise<void> {
        let token: string;
        try {
            // the token source may not answer: the deadline still holds
            token = await new Promise<string>((resolve, reject) => {
                const stop = () => reject(limited.reason);
                if (limited.aborted) return stop();
                limited.addEventListener("abort", stop, { once: true });
                this.getToken()
                    .then(resolve, reject)
                    .finally(() => limited.removeEventListener("abort", stop));
            });
        } catch (err) {
            rethrowAbort(
                err,
                signal,
                limited,
                "the login session didn't answer in time",
            );
            throw err;
        }
        if (token) headers.set("Authorization", `Bearer ${token}`);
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

    /**
     * Whether `uri` is a file on this service's run-files route
     * @param uri The URI
     * @param runId If given, the run that the file must belong to
     * @returns Whether it is one
     */
    isRunFile(uri: string, runId?: string): boolean {
        if (!URL.canParse(uri)) return false;
        const url = new URL(uri);
        if (url.protocol !== "https:" || url.username || url.password)
            return false;
        if (url.origin !== this.base.origin) return false;
        // without its trailing slash: "" for a service at the origin's root
        const basePath = this.base.pathname.replace(/\/+$/, "");
        const rest = url.pathname.slice(basePath.length);
        const match = /^\/runs\/([^/]+)\/files\/[^/]/.exec(rest);
        if (!url.pathname.startsWith(basePath) || !match) return false;
        if (runId === undefined) return true;
        try {
            return decodeURIComponent(match[1]) === runId;
        } catch {
            // not a run ID that the service could have named
            return false;
        }
    }

    private async link(uri: string, signal?: AbortSignal): Promise<Link> {
        this.check(uri);
        const headers = new Headers({ Accept: "application/json" });
        const limit = deadline(signal);
        try {
            await this.authorize(headers, limit.signal, signal);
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
    ): Promise<Link> {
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
        if (!response.ok) throw new RunFilesHttpError(response.status);
        const body: unknown = await response.json().catch((err) => {
            rethrowAbort(err, signal, limited, late);
            return null;
        });
        const { url, expires_at: expires } =
            (body as { url?: unknown; expires_at?: unknown } | null) ?? {};
        if (typeof url !== "string" || !URL.canParse(url))
            throw new Error("the service's answer has no https link");
        const link = new URL(url);
        if (link.protocol !== "https:" || link.username || link.password)
            throw new Error("the service's answer has no https link");
        // an expiry that isn't an RFC 3339 timestamp with a time zone is
        // left out, not an error: the link still works
        const expiresAt =
            typeof expires === "string" && RFC3339.test(expires)
                ? new Date(expires)
                : undefined;
        return expiresAt && !Number.isNaN(expiresAt.getTime())
            ? { url, expiresAt }
            : { url };
    }
}
