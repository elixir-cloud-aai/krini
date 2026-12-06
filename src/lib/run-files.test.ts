import { describe, expect, it, vi } from "vitest";
import { RUN_FILES_TIMEOUT_MS, RunFilesOutputProvider } from "./run-files";

const base = "https://wes.example.org/ga4gh/wes/v1";
const file = `${base}/runs/r1/files/outputs/counts.tsv`;
const presigned =
    "https://s3.example.org/bucket/run/outputs/counts.tsv?X-Amz-Signature=abc";

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status });

/**
 * A fetch that answers the run-files route and the presigned URL
 * @param route Answer of the route (an error: a network error)
 * @param storage Answer of the presigned URL (an error: a network error)
 */
function fetcher(route: Response | Error, storage?: Response | Error) {
    return vi.fn(async (url: string | URL | Request) => {
        const reply = String(url).startsWith(base) ? route : storage;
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
        await expect(provider(fetch).getDownloadUrl(file)).resolves.toBe(
            presigned,
        );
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
        await expect(
            provider(fetcher(json({}, 404))).getDownloadUrl(file),
        ).rejects.toThrow("HTTP 404");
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
    /** Let every request time out at once, as `AbortSignal.timeout` would */
    function expire() {
        return vi
            .spyOn(AbortSignal, "timeout")
            .mockImplementation(() =>
                AbortSignal.abort(new DOMException("late", "TimeoutError")),
            );
    }

    /** A fetch that fails with the abort reason of its signal */
    const hanging = vi.fn(
        async (_: string | URL | Request, init?: RequestInit) => {
            throw init?.signal?.reason;
        },
    ) as unknown as typeof globalThis.fetch;

    it("gives up on a route that doesn't answer", async () => {
        const timeout = expire();
        await expect(provider(hanging).getDownloadUrl(file)).rejects.toThrow(
            "the service didn't answer in time",
        );
        expect(timeout).toHaveBeenCalledWith(RUN_FILES_TIMEOUT_MS);
    });

    it("gives up on a storage that doesn't answer", async () => {
        const fetch = fetcher(json({ url: presigned }));
        const storage = vi.fn(
            async (url: string | URL | Request, init?: RequestInit) => {
                if (String(url).startsWith(base)) return fetch(url, init);
                throw init?.signal?.reason;
            },
        ) as unknown as typeof globalThis.fetch;
        const signal = new AbortController().signal;
        const timeout = vi.spyOn(AbortSignal, "timeout");
        // the route answers in time, the storage doesn't
        timeout.mockImplementationOnce(() => new AbortController().signal);
        timeout.mockImplementationOnce(() =>
            AbortSignal.abort(new DOMException("late", "TimeoutError")),
        );
        await expect(
            provider(storage).fetchOutput(file, { signal }),
        ).rejects.toThrow("the storage didn't answer in time");
    });
});

describe("RunFilesOutputProvider.fetchOutput", () => {
    it("reads the file from its link, without credentials", async () => {
        const fetch = fetcher(json({ url: presigned }), new Response("a\tb\n"));
        const signal = new AbortController().signal;
        const response = await provider(fetch).fetchOutput(file, { signal });
        await expect(response.text()).resolves.toBe("a\tb\n");
        expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
        expect(fetch.mock.calls[1][0]).toBe(presigned);
        expect(fetch.mock.calls[1][1]).toEqual({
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
