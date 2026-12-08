import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    LOG_MAX_BYTES,
    LOG_TAIL_BYTES,
    RUN_FILES_TIMEOUT_MS,
    RunFilesHttpError,
    RunFilesOutputProvider,
} from "./run-files";

const base = "https://wes.example.org/ga4gh/wes/v1";
const file = `${base}/runs/r1/files/outputs/counts.tsv`;
const presigned =
    "https://s3.example.org/bucket/run/outputs/counts.tsv?X-Amz-Signature=abc";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

/** Whether a request goes to the inline mode of the run-files route */
const isInline = (url: string | URL | Request) =>
    new URL(String(url)).searchParams.get("inline") === "1";

/** The answer of a service without the inline mode: a redirect */
const redirect = () => new Response(null, { status: 302 });

/**
 * A fetch that answers the run-files route and the presigned URL
 * @param route Answer of the route's link (JSON) mode (an error: a
 *   network error)
 * @param storage Answer of the presigned URL (an error: a network error)
 * @param inline Answer of the route's inline mode (an error: a network
 *   error); by default a redirect, as from a service without that mode
 */
function fetcher(
    route: Response | Error,
    storage?: Response | Error,
    inline: Response | Error = redirect(),
) {
    return vi.fn(async (url: string | URL | Request) => {
        const reply = !String(url).startsWith(base)
            ? storage
            : isInline(url)
              ? inline
              : route;
        if (reply instanceof Error) throw reply;
        return reply as Response;
    }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}

const provider = (fetch: typeof globalThis.fetch, token = "tok") =>
    new RunFilesOutputProvider(base, async () => token, fetch);

describe("RunFilesOutputProvider.getDownloadUrl", () => {
    it("asks the run-files route for a link, with the user's token", async () => {
        const fetch = fetcher(
            json({ url: presigned, expires_at: "2026-12-06T20:00:00Z" }),
        );
        await expect(provider(fetch).getDownloadUrl(file)).resolves.toEqual({
            url: presigned,
            expiresAt: new Date("2026-12-06T20:00:00Z"),
        });
        expect(fetch).toHaveBeenCalledTimes(1);
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe(file);
        const headers = new Headers(init.headers);
        expect(headers.get("Accept")).toBe("application/json");
        expect(headers.get("Authorization")).toBe("Bearer tok");
        expect(init).toMatchObject({
            credentials: "omit",
            redirect: "manual",
            cache: "no-store",
        });
    });

    it("passes an expiry in the past on, for the Cloud Components to refuse", async () => {
        const fetch = fetcher(
            json({ url: presigned, expires_at: "2000-01-01T00:00:00Z" }),
        );
        await expect(provider(fetch).getDownloadUrl(file)).resolves.toEqual({
            url: presigned,
            expiresAt: new Date("2000-01-01T00:00:00Z"),
        });
    });

    it.each([
        ["no expiry", {}],
        ["a null expiry", { expires_at: null }],
        ["an expiry that isn't a date", { expires_at: "soon" }],
        ["an expiry that isn't a string", { expires_at: 900 }],
        ["a lifetime as a string", { expires_at: "900" }],
        ["a date without a time", { expires_at: "Dec 6" }],
        ["a time without a zone", { expires_at: "2026-12-06T20:00:00" }],
    ])("returns the link alone for %s", async (_, extra) => {
        const fetch = fetcher(json({ url: presigned, ...extra }));
        await expect(provider(fetch).getDownloadUrl(file)).resolves.toBe(
            presigned,
        );
    });

    it("sends no Authorization header without a token", async () => {
        const fetch = fetcher(json({ url: presigned }));
        await provider(fetch, "").getDownloadUrl(file);
        const headers = new Headers(fetch.mock.calls[0][1].headers);
        expect(headers.has("Authorization")).toBe(false);
    });

    it("accepts the base URL with a trailing slash", async () => {
        const fetch = fetcher(json({ url: presigned }));
        await expect(
            new RunFilesOutputProvider(
                `${base}/`,
                async () => "",
                fetch,
            ).getDownloadUrl(file),
        ).resolves.toBe(presigned);
    });

    it("asks a service at the origin's root", async () => {
        const root = "https://wes.example.org";
        // every request gets the link: the route is at the origin's root
        const fetch = vi.fn(
            async (_: string | URL | Request, _init?: RequestInit) =>
                json({ url: presigned }),
        ) as unknown as typeof globalThis.fetch & ReturnType<typeof vi.fn>;
        await expect(
            new RunFilesOutputProvider(
                `${root}/`,
                async () => "tok",
                fetch,
            ).getDownloadUrl(`${root}/runs/r1/files/outputs/a.txt`),
        ).resolves.toBe(presigned);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch.mock.calls[0][0]).toBe(
            `${root}/runs/r1/files/outputs/a.txt`,
        );
        expect(
            new Headers(fetch.mock.calls[0][1].headers).get("Authorization"),
        ).toBe("Bearer tok");
    });

    it("passes an abort while reading the answer on", async () => {
        const abort = new DOMException("aborted", "AbortError");
        const answer = new Response("{}");
        vi.spyOn(answer, "json").mockRejectedValue(abort);
        await expect(
            provider(fetcher(answer)).getDownloadUrl(file),
        ).rejects.toBe(abort);
    });

    it.each([
        ["an s3 URI", "s3://bucket/run/outputs/counts.tsv"],
        [
            "dot segments out of the route",
            `${base}/runs/r1/files/../../service-info`,
        ],
        [
            "encoded dot segments",
            `${base}/runs/r1/files/%2e%2e/%2e%2e/service-info`,
        ],
        [
            "another host",
            "https://other.example.org/ga4gh/wes/v1/runs/r1/files/outputs/a",
        ],
        ["another route", `${base}/runs/r1`],
        ["a run ID only", `${base}/runs//files/outputs/a`],
        ["plain http", file.replace("https:", "http:")],
        ["credentials", file.replace("https://", "https://user:pw@")],
        ["no URL", "counts.tsv"],
    ])("refuses %s without a request", async (_, uri) => {
        const fetch = fetcher(json({ url: presigned }));
        await expect(provider(fetch).getDownloadUrl(uri)).rejects.toThrow(
            "this output isn't a file of the run that Krini can fetch",
        );
        expect(fetch).not.toHaveBeenCalled();
    });

    it("says so when the service answers with a redirect only", async () => {
        const redirect = new Response(null, { status: 302 });
        await expect(
            provider(fetcher(redirect)).getDownloadUrl(file),
        ).rejects.toThrow("the service offers no download links (JSON mode)");
        const opaque = Object.defineProperty(
            new Response(null, { status: 200 }),
            "type",
            { value: "opaqueredirect" },
        );
        await expect(
            provider(fetcher(opaque)).getDownloadUrl(file),
        ).rejects.toThrow("the service offers no download links (JSON mode)");
    });

    it("reports the status of a failed request", async () => {
        const error = await provider(fetcher(json({}, 404)))
            .getDownloadUrl(file)
            .catch((err: unknown) => err);
        expect(error).toBeInstanceOf(RunFilesHttpError);
        expect(error).toMatchObject({ status: 404, message: "HTTP 404" });
    });

    it("reports a network error", async () => {
        await expect(
            provider(fetcher(new TypeError("offline"))).getDownloadUrl(file),
        ).rejects.toThrow("the service can't be reached");
    });

    it.each([
        ["not JSON", new Response("<html>", { status: 200 })],
        ["no url", json({ expires_at: "x" })],
        ["a non-https url", json({ url: "http://s3.example.org/a" })],
        ["a javascript url", json({ url: "javascript:alert(1)" })],
        ["an invalid url", json({ url: "not a url" })],
        [
            "a url with credentials",
            json({ url: "https://u:p@s3.example.org/a" }),
        ],
    ])("refuses an answer with %s", async (_, answer) => {
        await expect(
            provider(fetcher(answer)).getDownloadUrl(file),
        ).rejects.toThrow("the service's answer has no https link");
    });

    it("uses the session's token and the global fetch by default", async () => {
        const fetch = vi.fn(
            async (url: string | URL | Request, _?: RequestInit) =>
                String(url) === "/auth/api/token"
                    ? json({ access_token: "session" })
                    : json({ url: presigned }),
        );
        vi.stubGlobal("fetch", fetch);
        await expect(
            new RunFilesOutputProvider(base).getDownloadUrl(file),
        ).resolves.toBe(presigned);
        const headers = new Headers(fetch.mock.calls[1][1]?.headers);
        expect(headers.get("Authorization")).toBe("Bearer session");
    });
});

describe("RunFilesOutputProvider deadlines", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** A promise that fails with the abort reason of `signal` */
    const aborted = (signal?: AbortSignal | null) =>
        new Promise<never>((_, reject) => {
            if (signal?.aborted) reject(signal.reason);
            signal?.addEventListener("abort", () => reject(signal.reason));
        });

    /**
     * A fetch whose route and storage answer as given; "hang" waits for
     * the request's signal
     */
    function slow(
        route: "hang" | (() => Response),
        storage: "hang" | (() => Response) = "hang",
    ) {
        return vi.fn(
            async (url: string | URL | Request, init?: RequestInit) => {
                if (String(url).startsWith(base) && isInline(url))
                    return redirect();
                const reply = String(url).startsWith(base) ? route : storage;
                return reply === "hang" ? aborted(init?.signal) : reply();
            },
        ) as unknown as typeof globalThis.fetch;
    }

    /** An answer whose body never ends until `signal` aborts */
    function stalled(signal: () => AbortSignal | undefined) {
        const answer = new Response("{");
        vi.spyOn(answer, "json").mockImplementation(() => aborted(signal()));
        vi.spyOn(answer, "blob").mockImplementation(() => aborted(signal()));
        return answer;
    }

    /** The error message of `promise` once the deadline has passed */
    async function expire(promise: Promise<unknown>): Promise<string> {
        const error = promise.then(
            () => "",
            (err: unknown) => (err as Error).message,
        );
        await vi.advanceTimersByTimeAsync(RUN_FILES_TIMEOUT_MS);
        return error;
    }

    it("gives up on a route that doesn't answer", async () => {
        expect(await expire(provider(slow("hang")).getDownloadUrl(file))).toBe(
            "the service didn't answer in time",
        );
    });

    it("gives up on a route whose answer doesn't end", async () => {
        let signal: AbortSignal | undefined;
        const fetch = vi.fn(async (_: unknown, init?: RequestInit) => {
            signal = init?.signal ?? undefined;
            return stalled(() => signal);
        }) as unknown as typeof globalThis.fetch;
        expect(await expire(provider(fetch).getDownloadUrl(file))).toBe(
            "the service didn't answer in time",
        );
    });

    it("gives up on a storage that doesn't answer", async () => {
        const fetch = slow(() => json({ url: presigned }));
        expect(await expire(provider(fetch).fetchOutput(file))).toBe(
            "the storage didn't answer in time",
        );
    });

    it("reports a timeout that the browser calls a plain abort", async () => {
        const fetch = vi.fn(
            (_: unknown, init?: RequestInit) =>
                new Promise<never>((_resolve, reject) =>
                    init?.signal?.addEventListener("abort", () =>
                        reject(new DOMException("aborted", "AbortError")),
                    ),
                ),
        ) as unknown as typeof globalThis.fetch;
        expect(await expire(provider(fetch).getDownloadUrl(file))).toBe(
            "the service didn't answer in time",
        );
    });

    it("stops listening to the caller once it has the link", async () => {
        const caller = new AbortController();
        const remove = vi.spyOn(caller.signal, "removeEventListener");
        const fetch = slow(
            () => json({ url: presigned }),
            () => new Response("data"),
        );
        await provider(fetch).fetchOutput(file, { signal: caller.signal });
        // once after the inline mode's redirect, once with the link
        expect(remove).toHaveBeenCalledTimes(2);
    });

    it("lets a large file take longer than the deadline", async () => {
        const body = new Response("data");
        const fetch = slow(
            () => json({ url: presigned }),
            () => body,
        );
        const answer = await provider(fetch).fetchOutput(file);
        await vi.advanceTimersByTimeAsync(2 * RUN_FILES_TIMEOUT_MS);
        expect(await answer.text()).toBe("data");
        const init = vi.mocked(fetch).mock.calls[2][1];
        expect(init?.signal?.aborted).toBe(false);
    });

    it("passes the caller's abort on, with its reason", async () => {
        const caller = new AbortController();
        const reason = new Error("closed");
        const pending = provider(slow("hang")).getDownloadUrl(file);
        const answer = provider(slow("hang")).fetchOutput(file, {
            signal: caller.signal,
        });
        caller.abort(reason);
        await expect(answer).rejects.toBe(reason);
        expect(await expire(pending)).toBe("the service didn't answer in time");
    });

    it("passes a caller's abort on while the storage answers", async () => {
        const caller = new AbortController();
        const fetch = slow(() => json({ url: presigned }));
        const answer = provider(fetch).fetchOutput(file, {
            signal: caller.signal,
        });
        await vi.advanceTimersByTimeAsync(0);
        caller.abort("gone");
        await expect(answer).rejects.toBe("gone");
    });

    it("passes an abort from before the request on", async () => {
        const fetch = slow("hang");
        await expect(
            provider(fetch).fetchOutput(file, {
                signal: AbortSignal.abort("early"),
            }),
        ).rejects.toBe("early");
    });

    it("passes a caller's abort on while the answer is read", async () => {
        const caller = new AbortController();
        let signal: AbortSignal | undefined;
        const fetch = vi.fn(
            async (url: string | URL | Request, init?: RequestInit) => {
                if (isInline(url)) return redirect();
                signal = init?.signal ?? undefined;
                return stalled(() => signal);
            },
        ) as unknown as typeof globalThis.fetch;
        // getDownloadUrl takes no signal: only the deadline ends it
        expect(await expire(provider(fetch).getDownloadUrl(file))).toBe(
            "the service didn't answer in time",
        );
        const linked = provider(fetch).fetchOutput(file, {
            signal: caller.signal,
        });
        await vi.advanceTimersByTimeAsync(0);
        caller.abort("bye");
        await expect(linked).rejects.toBe("bye");
    });
});

describe("RunFilesOutputProvider.fetchOutput, without the inline mode", () => {
    it("reads the file from its link, without credentials", async () => {
        const fetch = fetcher(json({ url: presigned }), new Response("a\tb\n"));
        const signal = new AbortController().signal;
        const response = await provider(fetch).fetchOutput(file, { signal });
        await expect(response.text()).resolves.toBe("a\tb\n");
        expect(fetch.mock.calls[1][1].signal).toBeInstanceOf(AbortSignal);
        expect(fetch.mock.calls[2][0]).toBe(presigned);
        expect(fetch.mock.calls[2][1]).toEqual({
            credentials: "omit",
            signal: expect.any(AbortSignal),
        });
    });

    it("explains a storage that refuses cross-origin reads", async () => {
        const fetch = fetcher(json({ url: presigned }), new TypeError("CORS"));
        await expect(provider(fetch).fetchOutput(file)).rejects.toThrow(
            "the storage doesn't allow previews in the browser: download the file",
        );
    });

    it("passes an abort of the link request on", async () => {
        const abort = new DOMException("aborted", "AbortError");
        await expect(provider(fetcher(abort)).fetchOutput(file)).rejects.toBe(
            abort,
        );
    });

    it("passes an abort on", async () => {
        const abort = new DOMException("aborted", "AbortError");
        const fetch = fetcher(json({ url: presigned }), abort);
        await expect(provider(fetch).fetchOutput(file)).rejects.toBe(abort);
    });
});

/** The URL of `file` in the route's inline mode */
const inlineUrl = `${file}?inline=1`;

describe("RunFilesOutputProvider.accepts", () => {
    const run = { runId: "r1" };

    it("accepts the files of the run on the service's run-files route", () => {
        const files = provider(fetcher(json({})));
        expect(files.accepts(file, run)).toBe(true);
        expect(files.accepts(`${file}?versionId=2`, run)).toBe(true);
    });

    it("accepts a run ID that the URL encodes", () => {
        const files = provider(fetcher(json({})));
        expect(
            files.accepts(`${base}/runs/a%20b/files/logs/x`, { runId: "a b" }),
        ).toBe(true);
    });

    it.each([
        ["an s3 URI", "s3://bucket/run/outputs/counts.tsv"],
        ["another host", file.replace("wes.example.org", "other.example.org")],
        ["another route", `${base}/runs/r1`],
        ["another run", file.replace("/runs/r1/", "/runs/r2/")],
        [
            "a run ID that doesn't decode",
            file.replace("/runs/r1/", "/runs/%E0%A4%A/"),
        ],
        ["plain http", file.replace("https:", "http:")],
        ["no URL", "counts.tsv"],
    ])("refuses %s", (_, uri) => {
        expect(provider(fetcher(json({}))).accepts(uri, run)).toBe(false);
    });

    it("refuses files when no run is shown", () => {
        expect(provider(fetcher(json({}))).accepts(file, { runId: "" })).toBe(
            false,
        );
    });
});

describe("RunFilesOutputProvider.fetchOutput", () => {
    it("reads the file from the route's inline mode, with the token", async () => {
        const fetch = fetcher(json({}), undefined, new Response("<p>hi</p>"));
        const response = await provider(fetch).fetchOutput(file);
        await expect(response.text()).resolves.toBe("<p>hi</p>");
        expect(fetch).toHaveBeenCalledTimes(1);
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe(inlineUrl);
        const headers = new Headers(init.headers);
        expect(headers.get("Authorization")).toBe("Bearer tok");
        expect(headers.has("Range")).toBe(false);
        expect(init).toMatchObject({
            credentials: "omit",
            redirect: "manual",
            cache: "no-store",
        });
    });

    it("keeps the query of the file's URL", async () => {
        const fetch = fetcher(json({}), undefined, new Response("x"));
        await provider(fetch).fetchOutput(`${file}?versionId=2&inline=0`);
        expect(fetch.mock.calls[0][0]).toBe(`${file}?versionId=2&inline=1`);
    });

    it("sends no Authorization header without a token", async () => {
        const fetch = fetcher(json({}), undefined, new Response("x"));
        await provider(fetch, "").fetchOutput(file);
        const headers = new Headers(fetch.mock.calls[0][1].headers);
        expect(headers.has("Authorization")).toBe(false);
    });

    it("says that a file above the service's limit is too large", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            new Response(null, { status: 413 }),
        );
        await expect(provider(fetch).fetchOutput(file)).rejects.toThrow(
            "the file is too large to preview",
        );
    });

    it.each([
        [401, "the service didn't accept your login (HTTP 401): sign in again"],
        [404, "HTTP 404"],
        [502, "HTTP 502"],
    ])("reports HTTP %i with its status", async (status, message) => {
        const fetch = fetcher(
            json({}),
            undefined,
            new Response(null, { status }),
        );
        const error = await provider(fetch)
            .fetchOutput(file)
            .catch((err: unknown) => err);
        expect(error).toBeInstanceOf(RunFilesHttpError);
        expect(error).toMatchObject({ status, message });
    });

    it("reports a network error", async () => {
        const fetch = fetcher(json({}), undefined, new TypeError("offline"));
        await expect(provider(fetch).fetchOutput(file)).rejects.toThrow(
            "the service can't be reached",
        );
    });

    it("passes an abort of the inline request on", async () => {
        const abort = new DOMException("aborted", "AbortError");
        const fetch = fetcher(json({}), undefined, abort);
        await expect(provider(fetch).fetchOutput(file)).rejects.toBe(abort);
    });

    it("refuses other URIs without a request", async () => {
        const fetch = fetcher(json({}));
        await expect(
            provider(fetch).fetchOutput("s3://bucket/a"),
        ).rejects.toThrow(
            "this output isn't a file of the run that Krini can fetch",
        );
        expect(fetch).not.toHaveBeenCalled();
    });
});

/**
 * A partial answer of the inline mode
 * @param body The bytes of the range, as text
 * @param range The value of `Content-Range`
 */
const partial = (body: string, range: string | null) =>
    new Response(body, {
        status: 206,
        headers: range === null ? {} : { "Content-Range": range },
    });

/** A body that never ends, and fails to cancel */
const endless = () =>
    new Response(
        new ReadableStream<Uint8Array>({
            pull: () => undefined,
            cancel: () => {
                throw new Error("can't cancel");
            },
        }),
    );

describe("RunFilesOutputProvider.readLog", () => {
    it("asks the inline mode for the log's end, with the token", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            partial("all of it\n", "bytes 0-9/10"),
        );
        await expect(provider(fetch).readLog(file)).resolves.toBe(
            "all of it\n",
        );
        expect(fetch).toHaveBeenCalledTimes(1);
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe(inlineUrl);
        const headers = new Headers(init.headers);
        expect(headers.get("Range")).toBe(`bytes=-${LOG_TAIL_BYTES + 1}`);
        expect(headers.get("Authorization")).toBe("Bearer tok");
        expect(init).toMatchObject({
            credentials: "omit",
            redirect: "manual",
            cache: "no-store",
        });
    });

    it("returns only the end of a long log, as truncated", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            partial("rt of a line\nline 2\nline 3\n", "bytes 1000-1028/1029"),
        );
        await expect(provider(fetch).readLog(file)).resolves.toEqual({
            text: "line 2\nline 3\n",
            size: 1029,
            truncated: true,
        });
    });

    it("keeps the first line of an end that starts with a full line", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            partial("\nline 1\nline 2\n", "bytes 999-1013/1014"),
        );
        await expect(provider(fetch).readLog(file)).resolves.toEqual({
            text: "line 1\nline 2\n",
            size: 1014,
            truncated: true,
        });
    });

    it("keeps the end of a long log that is one line", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            partial("no newline", "bytes 5000-5009/5010"),
        );
        await expect(provider(fetch).readLog(file)).resolves.toEqual({
            text: "no newline",
            size: 5010,
            truncated: true,
        });
    });

    it.each([
        ["one line break", "\n"],
        ["only blank lines", "\n\n \n"],
    ])("keeps a cut last line that ends with %s", async (_, end) => {
        const fetch = fetcher(
            json({}),
            undefined,
            partial(`${"x".repeat(100)}${end}`, "bytes 5000-5100/5101"),
        );
        await expect(provider(fetch).readLog(file)).resolves.toStrictEqual({
            text: `${"x".repeat(100)}${end}`,
            size: 5101,
            truncated: true,
        });
    });

    it.each([
        ["no Content-Range", null],
        ["an unknown Content-Range", "bytes */10"],
    ])("shows a partial answer with %s as an end", async (_, range) => {
        const fetch = fetcher(
            json({}),
            undefined,
            partial("cut line\nline 2\n", range),
        );
        await expect(provider(fetch).readLog(file)).resolves.toStrictEqual({
            text: "line 2\n",
            truncated: true,
        });
    });

    it("shows a partial answer from the log's start as it is", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            partial("short\n", "bytes 0-5/6"),
        );
        await expect(provider(fetch).readLog(file)).resolves.toBe("short\n");
    });

    it("shows a partial answer without a body as empty", async () => {
        const fetch = fetcher(json({}), undefined, partial("", "bytes 0-0/1"));
        vi.spyOn(Response.prototype, "body", "get").mockReturnValue(null);
        await expect(provider(fetch).readLog(file)).resolves.toBe("");
    });

    it("shows a whole log that the service sends", async () => {
        const fetch = fetcher(json({}), undefined, new Response("whole\n"));
        await expect(provider(fetch).readLog(file)).resolves.toBe("whole\n");
    });

    it("shows only the end of a long whole log", async () => {
        const body = `${"a".repeat(LOG_TAIL_BYTES)}\nlast\n`;
        const fetch = fetcher(json({}), undefined, new Response(body));
        await expect(provider(fetch).readLog(file)).resolves.toEqual({
            text: "last\n",
            size: body.length,
            truncated: true,
        });
    });

    it("doesn't read a whole log above the limit", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            new Response(new Uint8Array(LOG_MAX_BYTES + 1)),
        );
        await expect(provider(fetch).readLog(file)).rejects.toThrow(
            "the log is too large to show",
        );
    });

    it("shows an empty log for a range that the log doesn't have", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            new Response(null, {
                status: 416,
                headers: { "Content-Range": "bytes */0" },
            }),
        );
        await expect(provider(fetch).readLog(file)).resolves.toBe("");
    });

    it("says that a log above the service's limit is too large", async () => {
        const fetch = fetcher(
            json({}),
            undefined,
            new Response(null, { status: 413 }),
        );
        await expect(provider(fetch).readLog(file)).rejects.toThrow(
            "the log is too large to show",
        );
    });

    it.each([
        [401, "the service didn't accept your login (HTTP 401): sign in again"],
        [404, "HTTP 404"],
        [500, "HTTP 500"],
    ])("reports HTTP %i with its status", async (status, message) => {
        const fetch = fetcher(
            json({}),
            undefined,
            new Response(null, { status }),
        );
        const error = await provider(fetch)
            .readLog(file)
            .catch((err: unknown) => err);
        expect(error).toBeInstanceOf(RunFilesHttpError);
        expect(error).toMatchObject({ status, message });
    });

    it("asks once more without Range if the request doesn't get through", async () => {
        const fetch = vi.fn(
            async (_: string | URL | Request, init?: RequestInit) => {
                if (new Headers(init?.headers).has("Range"))
                    throw new TypeError("CORS");
                return new Response("whole\n");
            },
        ) as unknown as typeof globalThis.fetch & ReturnType<typeof vi.fn>;
        await expect(provider(fetch).readLog(file)).resolves.toBe("whole\n");
        expect(fetch).toHaveBeenCalledTimes(2);
        expect(fetch.mock.calls[1][0]).toBe(inlineUrl);
        const headers = new Headers(fetch.mock.calls[1][1].headers);
        expect(headers.get("Authorization")).toBe("Bearer tok");
    });

    it("reports a service that can't be reached either way", async () => {
        const fetch = fetcher(json({}), undefined, new TypeError("offline"));
        await expect(provider(fetch).readLog(file)).rejects.toThrow(
            "the service can't be reached",
        );
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("passes an abort of the request on without asking again", async () => {
        const abort = new DOMException("aborted", "AbortError");
        const fetch = fetcher(json({}), undefined, abort);
        await expect(provider(fetch).readLog(file)).rejects.toBe(abort);
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("reads the log from its link without the inline mode", async () => {
        const fetch = fetcher(json({ url: presigned }), new Response("log\n"));
        await expect(provider(fetch).readLog(file)).resolves.toBe("log\n");
        expect(fetch.mock.calls[2][0]).toBe(presigned);
        expect(new Headers(fetch.mock.calls[2][1].headers).has("Range")).toBe(
            false,
        );
    });

    it("shows only the end of a long log from its link", async () => {
        const body = `${"b".repeat(LOG_TAIL_BYTES + 10)}\nend\n`;
        const fetch = fetcher(json({ url: presigned }), new Response(body));
        await expect(provider(fetch).readLog(file)).resolves.toEqual({
            text: "end\n",
            size: body.length,
            truncated: true,
        });
    });

    it("reports a failed read of the log from its link", async () => {
        const fetch = fetcher(
            json({ url: presigned }),
            new Response(null, { status: 403 }),
        );
        const error = await provider(fetch)
            .readLog(file)
            .catch((err: unknown) => err);
        expect(error).toMatchObject({ status: 403, message: "HTTP 403" });
    });

    it("refuses other URIs without a request", async () => {
        const fetch = fetcher(json({}));
        await expect(provider(fetch).readLog("s3://bucket/a")).rejects.toThrow(
            "this output isn't a file of the run that Krini can fetch",
        );
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe("RunFilesOutputProvider token deadlines", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** A token source that never answers */
    const stalled = () => new Promise<string>(() => undefined);

    it.each([
        ["a preview", (p: RunFilesOutputProvider) => p.fetchOutput(file)],
        ["a log", (p: RunFilesOutputProvider) => p.readLog(file)],
        [
            "a download link",
            (p: RunFilesOutputProvider) => p.getDownloadUrl(file),
        ],
    ])("gives up on a token that doesn't come for %s", async (_, call) => {
        const fetch = fetcher(json({}));
        const error = call(
            new RunFilesOutputProvider(base, stalled, fetch),
        ).then(
            () => "",
            (err: unknown) => (err as Error).message,
        );
        await vi.advanceTimersByTimeAsync(RUN_FILES_TIMEOUT_MS);
        expect(await error).toBe("the login session didn't answer in time");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("passes a caller's abort on while it waits for the token", async () => {
        const caller = new AbortController();
        const fetch = fetcher(json({}));
        const log = new RunFilesOutputProvider(base, stalled, fetch).readLog(
            file,
            { signal: caller.signal },
        );
        await vi.advanceTimersByTimeAsync(0);
        caller.abort("bye");
        await expect(log).rejects.toBe("bye");
        expect(fetch).not.toHaveBeenCalled();
    });

    it("passes the token source's error on", async () => {
        const broken = new Error("no session");
        const fetch = fetcher(json({}));
        await expect(
            new RunFilesOutputProvider(
                base,
                async () => {
                    throw broken;
                },
                fetch,
            ).readLog(file),
        ).rejects.toBe(broken);
    });
});

describe("RunFilesOutputProvider.readLog deadlines", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** The error message of `promise` once the deadline has passed */
    async function expire(promise: Promise<unknown>): Promise<string> {
        const error = promise.then(
            () => "",
            (err: unknown) => (err as Error).message,
        );
        await vi.advanceTimersByTimeAsync(RUN_FILES_TIMEOUT_MS);
        return error;
    }

    it("gives up on a service that doesn't answer", async () => {
        const fetch = vi.fn(
            (_: unknown, init?: RequestInit) =>
                new Promise<never>((_resolve, reject) =>
                    init?.signal?.addEventListener("abort", () =>
                        reject(init.signal?.reason),
                    ),
                ),
        ) as unknown as typeof globalThis.fetch;
        expect(await expire(provider(fetch).readLog(file))).toBe(
            "the service didn't answer in time",
        );
    });

    it("gives up on a log whose body doesn't end", async () => {
        const fetch = fetcher(json({}), undefined, endless());
        expect(await expire(provider(fetch).readLog(file))).toBe(
            "the service didn't answer in time",
        );
    });

    it("gives up on a storage whose body doesn't end", async () => {
        const fetch = fetcher(json({ url: presigned }), endless());
        expect(await expire(provider(fetch).readLog(file))).toBe(
            "the storage didn't answer in time",
        );
    });

    it("passes a caller's abort on while the body is read", async () => {
        const caller = new AbortController();
        const fetch = fetcher(json({}), undefined, endless());
        const log = provider(fetch).readLog(file, { signal: caller.signal });
        await vi.advanceTimersByTimeAsync(0);
        caller.abort("bye");
        await expect(log).rejects.toBe("bye");
    });

    it("passes a caller's abort from before the body is read on", async () => {
        const caller = new AbortController();
        const fetch = vi.fn(async () => {
            caller.abort("late");
            return endless();
        }) as unknown as typeof globalThis.fetch;
        await expect(
            provider(fetch).readLog(file, { signal: caller.signal }),
        ).rejects.toBe("late");
    });

    it("reports a body that breaks off", async () => {
        const answer = new Response(
            new ReadableStream<Uint8Array>({
                pull: (controller) => controller.error(new TypeError("reset")),
            }),
        );
        const fetch = fetcher(json({}), undefined, answer);
        await expect(provider(fetch).readLog(file)).rejects.toThrow(
            "the log couldn't be read",
        );
    });
});
